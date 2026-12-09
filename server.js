"use strict";

const express = require("express");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const XLSX = require("xlsx");
const archiver = require("archiver");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: "15mb" }));
app.use(express.urlencoded({ extended: true, limit: "15mb" }));
app.use(express.static(path.join(__dirname, "public")));

// ==========================================
// DATA STORAGE (JSON FILE PERSISTENCE)
// ==========================================

const dataDir = process.env.VERCEL
    ? path.join("/tmp", "bus-attendance-data")
    : path.join(__dirname, "data");

const dbFile = path.join(dataDir, "db.json");

function ensureDb() {
    fs.mkdirSync(dataDir, { recursive: true });
    if (!fs.existsSync(dbFile)) {
        const initialData = {
            routes: [],
            students: [],
            vouchers: [],
            attendance: [],
            settings: {
                instituteName: "Student Bus Attendance System",
                minOcrConfidence: 30,
                requirePaidVoucherForAttendance: false
            }
        };
        fs.writeFileSync(dbFile, JSON.stringify(initialData, null, 2), "utf8");
    }
}

function readDb() {
    ensureDb();
    try {
        const raw = fs.readFileSync(dbFile, "utf8");
        const parsed = JSON.parse(raw);
        return {
            routes: Array.isArray(parsed.routes) ? parsed.routes : [],
            students: Array.isArray(parsed.students) ? parsed.students : [],
            vouchers: Array.isArray(parsed.vouchers) ? parsed.vouchers : [],
            attendance: Array.isArray(parsed.attendance) ? parsed.attendance : [],
            settings: {
                instituteName: parsed.settings?.instituteName || "Student Bus Attendance System",
                minOcrConfidence: Number(parsed.settings?.minOcrConfidence ?? 30),
                requirePaidVoucherForAttendance: Boolean(parsed.settings?.requirePaidVoucherForAttendance)
            }
        };
    } catch {
        return {
            routes: [],
            students: [],
            vouchers: [],
            attendance: [],
            settings: {
                instituteName: "Student Bus Attendance System",
                minOcrConfidence: 30,
                requirePaidVoucherForAttendance: false
            }
        };
    }
}

function writeDb(data) {
    ensureDb();
    fs.writeFileSync(dbFile, JSON.stringify(data, null, 2), "utf8");
}

function nextId(list) {
    if (!Array.isArray(list) || list.length === 0) return 1;
    const maxNum = list.reduce((max, item) => {
        const n = Number(item.id);
        return Number.isFinite(n) && n > max ? n : max;
    }, 0);
    return maxNum + 1;
}

function todayDateStr() {
    const now = new Date();
    return now.toISOString().slice(0, 10);
}

function currentTimeStr() {
    return new Date().toLocaleTimeString("en-US", {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit"
    });
}

// ==========================================
// OCR TEXT PARSERS (STUDENT CARD & VOUCHER)
// ==========================================

function calculateSemester(text) {
    const semMatch = text.match(/\b(?:semester|sem)\s*[:\-]?\s*(\d{1,2}|[ivx]{1,4})\b/i);
    if (semMatch) {
        return `Semester ${semMatch[1].toUpperCase()}`;
    }

    const yearMatch = text.match(/\b(?:20\d{2})\s*[-–/]\s*(20\d{2})\b/) || text.match(/\b(20\d{2})\b/);
    if (yearMatch) {
        const startYear = Number(yearMatch[1]);
        const now = new Date();
        const currentYear = now.getFullYear();
        const month = now.getMonth() + 1; // 1-12
        if (startYear >= 2015 && startYear <= currentYear) {
            const yearsPassed = currentYear - startYear;
            const halfYear = month >= 9 ? 1 : 0;
            const sem = Math.min(Math.max(yearsPassed * 2 + halfYear + 1, 1), 12);
            return `Semester ${sem}`;
        }
    }
    return "";
}

function parseStudentCardText(rawText) {
    const text = String(rawText || "");
    const lines = text
        .split(/\r?\n/)
        .map(l => l.trim())
        .filter(Boolean);

    // CNIC: 12345-1234567-1 or 13 digits
    const cnicMatch =
        text.match(/\b\d{5}[-\s]?\d{7}[-\s]?\d\b/) ||
        text.match(/\b\d{13}\b/);
    const cnic = cnicMatch ? cnicMatch[0].replace(/\s+/g, "") : "";

    // Registration Number: e.g. BSCS-22-045, 2021-GCUF-1234, FA22-BCS-012, etc.
    const regLineMatch = text.match(
        /\b(?:reg(?:istration)?\.?\s*(?:no\.?|number|#)?\s*[:\-]?\s*)([A-Z0-9][A-Z0-9\-/]{3,24})\b/i
    );
    const regCodeMatch =
        regLineMatch?.[1] ||
        text.match(/\b(?:FA|SP|SU|BS|MS|CS|IT|SE|EE|ME|BBA|MBA|ADP|GCUF|IUB|BZU|PU|VU)\s*[-/]?\s*\d{2,4}\s*[-/]?\s*[A-Z]{0,6}\s*[-/]?\s*\d{1,5}\b/i)?.[0] ||
        text.match(/\b\d{2,4}[-/][A-Z]{2,6}[-/]\d{1,6}\b/i)?.[0] ||
        "";
    const registrationNumber = regCodeMatch.trim().toUpperCase();

    // Student Name
    const nameLabeledMatch = text.match(
        /\b(?:student\s*name|name)\s*[:\-]?\s*([A-Za-z][A-Za-z\s.]{1,50})/i
    );
    let studentName = nameLabeledMatch ? nameLabeledMatch[1].trim() : "";

    if (!studentName) {
        const skipWords =
            /university|college|institute|identity|student|card|registration|reg\.?|cnic|nic|department|dept|semester|session|blood|group|valid|expiry|address|phone|mobile|pakistan/i;
        for (const line of lines) {
            if (skipWords.test(line)) continue;
            if (/\d/.test(line)) continue;
            if (/^[A-Za-z][A-Za-z\s.]{2,40}$/.test(line)) {
                studentName = line;
                break;
            }
        }
    }

    // Department
    const deptLabeledMatch = text.match(
        /\b(?:department|dept\.?|program|faculty)\s*[:\-]?\s*([A-Za-z0-9&().,\s-]{2,50})/i
    );
    let department = deptLabeledMatch ? deptLabeledMatch[1].trim() : "";
    if (!department) {
        const deptKeywordMatch = text.match(
            /\b(computer\s*science|information\s*technology|software\s*engineering|zoology|botany|chemistry|physics|mathematics|english|economics|business\s*administration|electrical\s*engineering|mechanical\s*engineering|bs\s*[a-z]{2,10})\b/i
        );
        if (deptKeywordMatch) department = deptKeywordMatch[1].trim();
    }

    const semester = calculateSemester(text);

    return {
        studentName,
        registrationNumber,
        cnic,
        department,
        semester
    };
}

function parseVoucherText(rawText) {
    const text = String(rawText || "");

    const regMatch =
        text.match(/\b(?:reg(?:istration)?\.?\s*(?:no\.?|number|#)?\s*[:\-]?\s*)([A-Z0-9][A-Z0-9\-/]{3,24})\b/i) ||
        text.match(/\b(?:FA|SP|SU|BS|MS|CS|IT|SE|EE|ME|BBA|MBA|ADP)\s*[-/]?\s*\d{2,4}\s*[-/]?\s*[A-Z]{0,6}\s*[-/]?\s*\d{1,5}\b/i);
    const registrationNumber = (regMatch?.[1] || regMatch?.[0] || "").trim().toUpperCase();

    const nameMatch = text.match(/\b(?:student\s*name|name)\s*[:\-]?\s*([A-Za-z][A-Za-z\s.]{1,50})/i);
    const studentName = nameMatch ? nameMatch[1].trim() : "Unknown Student";

    const voucherMatch =
        text.match(/\b(?:voucher|challan|receipt|slip)\s*(?:no\.?|number|#)?\s*[:\-]?\s*([A-Z0-9\-/]{3,24})\b/i);
    const voucherNumber = voucherMatch ? voucherMatch[1].trim().toUpperCase() : `V-${Date.now().toString().slice(-6)}`;

    const amountMatch =
        text.match(/\b(?:amount|total|fee|rs\.?|pkr)\s*[:\-]?\s*([\d,]+(?:\.\d{1,2})?)\b/i);
    const amount = amountMatch ? amountMatch[1].trim() : "0";

    const isPaid = /\b(paid|deposited|received|cleared|verified|stamped)\b/i.test(text);

    return {
        studentName,
        registrationNumber,
        voucherNumber,
        amount,
        status: isPaid ? "Verified" : "Pending"
    };
}

// ==========================================
// ROUTES API
// ==========================================

app.get("/api/routes", (req, res) => {
    const db = readDb();
    res.json({ routes: db.routes });
});

app.post("/api/routes", (req, res) => {
    const { name, routeNumber } = req.body || {};
    const cleanName = String(name || "").trim();
    const cleanNum = String(routeNumber || "").trim();

    if (!cleanName) {
        return res.status(400).json({ success: false, message: "Route name is required." });
    }

    const db = readDb();
    const newRoute = {
        id: nextId(db.routes),
        name: cleanName,
        routeNumber: cleanNum,
        active: true,
        createdAt: new Date().toISOString()
    };
    db.routes.push(newRoute);
    writeDb(db);

    res.status(201).json({ success: true, message: "Route added.", route: newRoute });
});

app.put("/api/routes/:id", (req, res) => {
    const idParam = String(req.params.id);
    const { name, routeNumber } = req.body || {};
    const cleanName = String(name || "").trim();
    const cleanNum = String(routeNumber || "").trim();

    const db = readDb();
    const idx = db.routes.findIndex(r => String(r.id) === idParam);
    if (idx === -1) {
        return res.status(404).json({ success: false, message: "Route not found." });
    }
    if (!cleanName) {
        return res.status(400).json({ success: false, message: "Route name is required." });
    }

    db.routes[idx].name = cleanName;
    db.routes[idx].routeNumber = cleanNum;
    writeDb(db);

    res.json({ success: true, message: "Route updated.", route: db.routes[idx] });
});

app.delete("/api/routes/:id", (req, res) => {
    const idParam = String(req.params.id);
    const db = readDb();
    const before = db.routes.length;
    db.routes = db.routes.filter(r => String(r.id) !== idParam);
    if (db.routes.length === before) {
        return res.status(404).json({ success: false, message: "Route not found." });
    }
    writeDb(db);
    res.json({ success: true, message: "Route deleted." });
});

// ==========================================
// STUDENTS & SCANNING API
// ==========================================

app.get("/api/students", (req, res) => {
    const db = readDb();
    res.json({ students: db.students });
});

app.post("/api/scan-student-card", (req, res) => {
    const { routeId, extractedText, confidence, imageBase64 } = req.body || {};
    const cleanText = String(extractedText || "").trim();
    const confValue = Number(confidence ?? 0);

    if (!cleanText && !imageBase64) {
        return res.status(400).json({
            success: false,
            message: "Please upload or capture a student ID card image."
        });
    }

    const db = readDb();
    const route = db.routes.find(r => String(r.id) === String(routeId));
    if (!route) {
        return res.status(400).json({
            success: false,
            message: "Please select a valid bus route first."
        });
    }

    const parsed = parseStudentCardText(cleanText);

    if (!parsed.registrationNumber && !parsed.studentName) {
        return res.status(422).json({
            success: false,
            message: "Could not detect Student Name or Registration Number clearly. Please try a clearer image.",
            extractedText: cleanText,
            confidence: confValue,
            extractedFields: parsed
        });
    }

    const regKey = parsed.registrationNumber.toUpperCase();
    const existingIndex = regKey
        ? db.students.findIndex(
              s => String(s.registrationNumber || "").toUpperCase() === regKey
          )
        : -1;

    if (existingIndex !== -1) {
        const existing = db.students[existingIndex];
        existing.studentName = parsed.studentName || existing.studentName;
        existing.cnic = parsed.cnic || existing.cnic;
        existing.department = parsed.department || existing.department;
        existing.semester = parsed.semester || existing.semester;
        existing.routeId = route.id;
        existing.routeName = route.routeNumber ? `${route.name} (${route.routeNumber})` : route.name;
        existing.updatedAt = new Date().toISOString();
        writeDb(db);

        return res.json({
            success: true,
            alreadyExists: true,
            message: `Student already registered (${existing.registrationNumber}) — updated route & details.`,
            student: existing,
            extractedText: cleanText,
            confidence: confValue
        });
    }

    const newStudent = {
        id: nextId(db.students),
        studentName: parsed.studentName || "Unknown Student",
        registrationNumber: parsed.registrationNumber || `TEMP-${Date.now().toString().slice(-5)}`,
        cnic: parsed.cnic || "",
        department: parsed.department || "",
        semester: parsed.semester || "",
        routeId: route.id,
        routeName: route.routeNumber ? `${route.name} (${route.routeNumber})` : route.name,
        createdAt: new Date().toISOString()
    };

    db.students.push(newStudent);
    writeDb(db);

    res.status(201).json({
        success: true,
        alreadyExists: false,
        message: `Saved ${newStudent.studentName} (${newStudent.registrationNumber}) to ${newStudent.routeName}.`,
        student: newStudent,
        extractedText: cleanText,
        confidence: confValue
    });
});

// ==========================================
// VOUCHERS API
// ==========================================

app.get("/api/vouchers", (req, res) => {
    const db = readDb();
    res.json({ vouchers: db.vouchers });
});

app.post("/api/scan-voucher", (req, res) => {
    const { extractedText, imageBase64 } = req.body || {};
    const cleanText = String(extractedText || "").trim();

    if (!cleanText && !imageBase64) {
        return res.status(400).json({
            success: false,
            message: "Please upload or capture a fee voucher image."
        });
    }

    const parsed = parseVoucherText(cleanText);
    const db = readDb();

    const newVoucher = {
        id: nextId(db.vouchers),
        studentName: parsed.studentName,
        registrationNumber: parsed.registrationNumber || "-",
        voucherNumber: parsed.voucherNumber,
        amount: parsed.amount,
        status: parsed.status,
        scannedAt: new Date().toISOString()
    };

    db.vouchers.push(newVoucher);
    writeDb(db);

    res.status(201).json({
        success: true,
        message: `Voucher ${newVoucher.voucherNumber} recorded (${newVoucher.status}).`,
        voucher: newVoucher
    });
});

app.put("/api/vouchers/:id/verify", (req, res) => {
    const idParam = String(req.params.id);
    const db = readDb();
    const voucher = db.vouchers.find(v => String(v.id) === idParam);
    if (!voucher) {
        return res.status(404).json({ success: false, message: "Voucher not found." });
    }
    voucher.status = voucher.status === "Verified" ? "Pending" : "Verified";
    writeDb(db);
    res.json({ success: true, message: `Voucher marked ${voucher.status}.`, voucher });
});

// ==========================================
// ATTENDANCE API
// ==========================================

app.get("/api/attendance", (req, res) => {
    const db = readDb();
    const today = todayDateStr();
    const todayRecords = db.attendance.filter(a => a.date === today);
    res.json({ date: today, attendance: todayRecords });
});

function recordAttendanceForStudent(db, student, overrideRouteId) {
    const today = todayDateStr();

    if (db.settings.requirePaidVoucherForAttendance) {
        const reg = String(student.registrationNumber || "").toUpperCase();
        const hasVerified = db.vouchers.some(
            v => String(v.registrationNumber || "").toUpperCase() === reg && v.status === "Verified"
        );
        if (!hasVerified) {
            return {
                ok: false,
                statusCode: 400,
                message: `Fee voucher is not verified for ${student.studentName} (${student.registrationNumber}).`
            };
        }
    }

    const alreadyMarked = db.attendance.some(
        a =>
            a.date === today &&
            String(a.registrationNumber || "").toUpperCase() ===
                String(student.registrationNumber || "").toUpperCase()
    );

    if (alreadyMarked) {
        return {
            ok: true,
            statusCode: 200,
            message: `${student.studentName} (${student.registrationNumber}) is already marked Present today.`
        };
    }

    const chosenRoute =
        db.routes.find(r => String(r.id) === String(overrideRouteId)) ||
        db.routes.find(r => String(r.id) === String(student.routeId));

    const routeLabel = chosenRoute
        ? chosenRoute.routeNumber
            ? `${chosenRoute.name} (${chosenRoute.routeNumber})`
            : chosenRoute.name
        : student.routeName || "-";

    const record = {
        id: nextId(db.attendance),
        studentId: student.id,
        studentName: student.studentName,
        registrationNumber: student.registrationNumber,
        routeId: chosenRoute ? chosenRoute.id : student.routeId || null,
        routeName: routeLabel,
        date: today,
        time: currentTimeStr(),
        status: "Present"
    };

    db.attendance.push(record);
    writeDb(db);

    return {
        ok: true,
        statusCode: 201,
        message: `Marked Present: ${student.studentName} (${student.registrationNumber}).`,
        record
    };
}

app.post("/api/attendance/mark", (req, res) => {
    const { studentId, routeId } = req.body || {};
    const db = readDb();
    const student = db.students.find(s => String(s.id) === String(studentId));
    if (!student) {
        return res.status(404).json({ success: false, message: "Student not found." });
    }

    const outcome = recordAttendanceForStudent(db, student, routeId);
    res.status(outcome.statusCode).json({
        success: outcome.ok,
        message: outcome.message,
        record: outcome.record
    });
});

app.post("/api/attendance/scan", (req, res) => {
    const { extractedText, routeId, imageBase64 } = req.body || {};
    const cleanText = String(extractedText || "").trim();

    if (!cleanText && !imageBase64) {
        return res.status(400).json({
            success: false,
            message: "Please upload or capture a student ID card image."
        });
    }

    const parsed = parseStudentCardText(cleanText);
    const db = readDb();

    let student = null;
    if (parsed.registrationNumber) {
        student = db.students.find(
            s =>
                String(s.registrationNumber || "").toUpperCase() ===
                parsed.registrationNumber.toUpperCase()
        );
    }
    if (!student && parsed.cnic) {
        student = db.students.find(
            s => String(s.cnic || "").replace(/\D/g, "") === parsed.cnic.replace(/\D/g, "")
        );
    }
    if (!student && parsed.studentName) {
        student = db.students.find(
            s =>
                String(s.studentName || "").toLowerCase() ===
                parsed.studentName.toLowerCase()
        );
    }

    if (!student) {
        return res.status(404).json({
            success: false,
            message:
                "Student record not found. Please scan the student card in Student Scanner first."
        });
    }

    const outcome = recordAttendanceForStudent(db, student, routeId);
    res.status(outcome.statusCode).json({
        success: outcome.ok,
        message: outcome.message,
        record: outcome.record
    });
});

// ==========================================
// SETTINGS & EXCEL / ZIP EXPORTS
// ==========================================

app.get("/api/settings", (req, res) => {
    const db = readDb();
    res.json({ settings: db.settings });
});

app.put("/api/settings", (req, res) => {
    const db = readDb();
    const { instituteName, minOcrConfidence, requirePaidVoucherForAttendance } = req.body || {};

    if (typeof instituteName === "string" && instituteName.trim()) {
        db.settings.instituteName = instituteName.trim();
    }
    if (minOcrConfidence !== undefined) {
        const n = Number(minOcrConfidence);
        if (Number.isFinite(n)) db.settings.minOcrConfidence = n;
    }
    if (requirePaidVoucherForAttendance !== undefined) {
        db.settings.requirePaidVoucherForAttendance = Boolean(requirePaidVoucherForAttendance);
    }

    writeDb(db);
    res.json({ success: true, message: "Settings saved.", settings: db.settings });
});

function buildStudentRowsForRoute(db, routeId) {
    return db.students
        .filter(s => String(s.routeId) === String(routeId))
        .map((s, idx) => ({
            No: idx + 1,
            "Student Name": s.studentName || "",
            "Registration No.": s.registrationNumber || "",
            CNIC: s.cnic || "",
            Department: s.department || "",
            Semester: s.semester || "",
            Route: s.routeName || ""
        }));
}

app.get("/api/export-excel", (req, res) => {
    const db = readDb();
    const wb = XLSX.utils.book_new();

    const masterRows = db.students.map((s, idx) => ({
        No: idx + 1,
        "Student Name": s.studentName || "",
        "Registration No.": s.registrationNumber || "",
        CNIC: s.cnic || "",
        Department: s.department || "",
        Semester: s.semester || "",
        Route: s.routeName || ""
    }));

    const ws = XLSX.utils.json_to_sheet(
        masterRows.length ? masterRows : [{ "Student Name": "", "Registration No.": "" }]
    );
    XLSX.utils.book_append_sheet(wb, ws, "All Students");

    const buf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" });
    res.setHeader(
        "Content-Type",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    );
    res.setHeader("Content-Disposition", 'attachment; filename="Master-Students.xlsx"');
    res.send(buf);
});

app.get("/api/export-route-excel/:routeId", (req, res) => {
    const db = readDb();
    const route = db.routes.find(r => String(r.id) === String(req.params.routeId));
    if (!route) {
        return res.status(404).send("Route not found");
    }

    const rows = buildStudentRowsForRoute(db, route.id);
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet(
        rows.length ? rows : [{ "Student Name": "", "Registration No.": "" }]
    );
    XLSX.utils.book_append_sheet(wb, ws, "Route Students");

    const buf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" });
    const safeName = String(route.name || "Route").replace(/[^a-zA-Z0-9_-]/g, "_");
    res.setHeader(
        "Content-Type",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    );
    res.setHeader("Content-Disposition", `attachment; filename="${safeName}.xlsx"`);
    res.send(buf);
});

app.get("/api/export-all-routes-zip", (req, res) => {
    const db = readDb();
    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", 'attachment; filename="All-Routes-Students.zip"');

    const archive = archiver("zip", { zlib: { level: 9 } });
    archive.on("error", err => {
        console.error("ZIP error:", err);
        if (!res.headersSent) res.status(500).send("ZIP generation failed");
    });

    archive.pipe(res);

    for (const route of db.routes) {
        const rows = buildStudentRowsForRoute(db, route.id);
        const wb = XLSX.utils.book_new();
        const ws = XLSX.utils.json_to_sheet(
            rows.length ? rows : [{ "Student Name": "", "Registration No.": "" }]
        );
        XLSX.utils.book_append_sheet(wb, ws, "Students");
        const buf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" });
        const safeName = String(route.name || `Route-${route.id}`).replace(/[^a-zA-Z0-9_-]/g, "_");
        archive.append(buf, { name: `${safeName}.xlsx` });
    }

    archive.finalize();
});

// ==========================================
// FALLBACK & SERVER START
// ==========================================

app.get("*", (req, res) => {
    res.sendFile(path.join(__dirname, "public", "index.html"));
});

if (!process.env.VERCEL) {
    app.listen(PORT, () => {
        console.log(`Server running on http://localhost:${PORT}`);
    });
}

module.exports = app;