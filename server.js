"use strict";

const express = require("express");
const multer = require("multer");
const sharp = require("sharp");
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const XLSX = require("xlsx");
const { createWorker } = require("tesseract.js");

const app = express();
const PORT = process.env.PORT || 3000;
const HOST = process.env.HOST || "0.0.0.0";

const isVercel = Boolean(process.env.VERCEL);
const BASE_STORAGE_DIR = isVercel ? "/tmp" : __dirname;

// ==================================
// FOLDERS AND FILES
// ==================================

const DATA_DIR = path.join(BASE_STORAGE_DIR, "data");
const UPLOAD_DIR = path.join(BASE_STORAGE_DIR, "uploads");
const ROUTE_EXCEL_DIR = path.join(DATA_DIR, "routes_excel");

for (const folder of [DATA_DIR, UPLOAD_DIR, ROUTE_EXCEL_DIR]) {
    if (!fs.existsSync(folder)) {
        fs.mkdirSync(folder, { recursive: true });
    }
}

const studentsFile = path.join(DATA_DIR, "students.json");
const attendanceFile = path.join(DATA_DIR, "attendance.json");
const vouchersFile = path.join(DATA_DIR, "vouchers.json");
const routesFile = path.join(DATA_DIR, "routes.json");
const settingsFile = path.join(DATA_DIR, "settings.json");
const excelFile = path.join(DATA_DIR, "Student_Bus_Records.xlsx");

function initializeFile(file, defaultContent = "[]") {
    if (!fs.existsSync(file)) {
        fs.writeFileSync(file, defaultContent, "utf8");
    }
}

[studentsFile, attendanceFile, vouchersFile, routesFile].forEach(f => initializeFile(f, "[]"));
initializeFile(
    settingsFile,
    JSON.stringify(
        {
            instituteName: "University Transport Service",
            minOcrConfidence: 30,
            requirePaidVoucherForAttendance: false
        },
        null,
        2
    )
);

// ==================================
// JSON DATABASE FUNCTIONS
// ==================================

function readData(file) {
    try {
        const content = fs.readFileSync(file, "utf8");
        const data = JSON.parse(content);
        if (!Array.isArray(data)) {
            throw new Error("Invalid data format");
        }
        return data;
    } catch (error) {
        throw new Error("Unable to read data file: " + path.basename(file));
    }
}

function readSettings() {
    try {
        const content = fs.readFileSync(settingsFile, "utf8");
        return JSON.parse(content);
    } catch {
        return {
            instituteName: "University Transport Service",
            minOcrConfidence: 30,
            requirePaidVoucherForAttendance: false
        };
    }
}

function writeData(file, data) {
    const tempFile = file + ".tmp";
    fs.writeFileSync(tempFile, JSON.stringify(data, null, 2), "utf8");
    fs.renameSync(tempFile, file);
}

// ==================================
// EXCEL WORKBOOK & SEPARATE ROUTE EXCEL SYSTEM
// ==================================

const studentHeaders = [
    "Sr. No.",
    "Student Name",
    "Registration Number",
    "CNIC",
    "Department",
    "Semester",
    "Bus Route",
    "Fee Status",
    "Scanned Date"
];

const colWidths = [
    { wch: 8 },
    { wch: 25 },
    { wch: 22 },
    { wch: 18 },
    { wch: 24 },
    { wch: 16 },
    { wch: 22 },
    { wch: 18 },
    { wch: 15 }
];

function safeSheetName(name, usedNames) {
    let cleanName = String(name || "Route")
        .replace(/[\\/?*[\]:]/g, "-")
        .trim();

    if (!cleanName) cleanName = "Route";
    cleanName = cleanName.substring(0, 31);

    let finalName = cleanName;
    let counter = 1;

    while (usedNames.has(finalName.toLowerCase())) {
        const suffix = `_${counter++}`;
        finalName = cleanName.substring(0, 31 - suffix.length) + suffix;
    }

    usedNames.add(finalName.toLowerCase());
    return finalName;
}

function safeFileBaseName(name) {
    const cleaned = String(name || "Route")
        .replace(/[<>:"/\\|?*\x00-\x1F]/g, "_")
        .replace(/\s+/g, "_")
        .replace(/_+/g, "_")
        .replace(/^_+|_+$/g, "");
    return cleaned || "Route";
}

function getRouteExcelFilePath(route) {
    const base = safeFileBaseName(route.name);
    const numPart = route.routeNumber ? `_${safeFileBaseName(route.routeNumber)}` : "";
    return path.join(ROUTE_EXCEL_DIR, `${base}${numPart}_Route_${route.id}.xlsx`);
}

function formatStudentRow(student, index, vouchers) {
    const studentVoucher = vouchers.find(
        v =>
            String(v.registrationNumber || "").toUpperCase() ===
            String(student.registrationNumber || "").toUpperCase()
    );
    const feeStatus = studentVoucher
        ? studentVoucher.status === "Verified"
            ? "Verified (Paid)"
            : "Pending Verification"
        : "Not Submitted";

    return [
        index + 1,
        String(student.studentName || ""),
        String(student.registrationNumber || ""),
        String(student.cnic || ""),
        String(student.department || ""),
        String(student.semester || ""),
        String(student.routeName || ""),
        feeStatus,
        student.createdAt ? new Date(student.createdAt).toLocaleDateString("en-PK") : ""
    ];
}

function writeSingleRouteExcel(route, routeStudents, vouchers) {
    const workbook = XLSX.utils.book_new();
    const rows = [studentHeaders];
    routeStudents.forEach((student, idx) => {
        rows.push(formatStudentRow(student, idx, vouchers));
    });

    const sheet = XLSX.utils.aoa_to_sheet(rows);
    sheet["!cols"] = colWidths;
    const sheetName = safeSheetName(route.name, new Set());
    XLSX.utils.book_append_sheet(workbook, sheet, sheetName);

    const filePath = getRouteExcelFilePath(route);
    XLSX.writeFile(workbook, filePath);
    return filePath;
}

function syncExcelFile() {
    const students = readData(studentsFile);
    const routes = readData(routesFile);
    const vouchers = readData(vouchersFile);
    const attendance = readData(attendanceFile);

    const workbook = XLSX.utils.book_new();

    const studentRows = [studentHeaders];
    students.forEach((student, idx) => {
        studentRows.push(formatStudentRow(student, idx, vouchers));
    });
    const studentsSheet = XLSX.utils.aoa_to_sheet(studentRows);
    studentsSheet["!cols"] = colWidths;
    XLSX.utils.book_append_sheet(workbook, studentsSheet, "Students");

    const usedNames = new Set(["students", "attendance", "fee vouchers"]);
    const activeRouteExcelPaths = new Set();

    routes.forEach(route => {
        const sheetName = safeSheetName(route.name, usedNames);
        const routeRows = [studentHeaders];

        const routeStudents = students.filter(
            student => String(student.routeId) === String(route.id)
        );

        routeStudents.forEach((student, idx) => {
            routeRows.push(formatStudentRow(student, idx, vouchers));
        });

        const routeSheet = XLSX.utils.aoa_to_sheet(routeRows);
        routeSheet["!cols"] = colWidths;
        XLSX.utils.book_append_sheet(workbook, routeSheet, sheetName);

        const singleFilePath = writeSingleRouteExcel(route, routeStudents, vouchers);
        activeRouteExcelPaths.add(path.resolve(singleFilePath));
    });

    if (fs.existsSync(ROUTE_EXCEL_DIR)) {
        for (const existingFile of fs.readdirSync(ROUTE_EXCEL_DIR)) {
            const fullPath = path.resolve(path.join(ROUTE_EXCEL_DIR, existingFile));
            if (!activeRouteExcelPaths.has(fullPath) && fs.existsSync(fullPath)) {
                fs.unlinkSync(fullPath);
            }
        }
    }

    const attendanceHeaders = [
        "Sr. No.",
        "Date",
        "Time",
        "Student Name",
        "Registration Number",
        "Department",
        "Semester",
        "Bus Route",
        "Status"
    ];
    const attendanceRows = [attendanceHeaders];
    attendance.forEach((rec, idx) => {
        attendanceRows.push([
            idx + 1,
            rec.date || "",
            rec.time || "",
            rec.studentName || "",
            rec.registrationNumber || "",
            rec.department || "",
            rec.semester || "",
            rec.routeName || "",
            rec.status || "Present"
        ]);
    });
    const attendanceSheet = XLSX.utils.aoa_to_sheet(attendanceRows);
    attendanceSheet["!cols"] = [
        { wch: 8 }, { wch: 14 }, { wch: 12 }, { wch: 25 },
        { wch: 22 }, { wch: 22 }, { wch: 16 }, { wch: 22 }, { wch: 12 }
    ];
    XLSX.utils.book_append_sheet(workbook, attendanceSheet, "Attendance");

    const voucherHeaders = [
        "Sr. No.",
        "Student Name",
        "Registration Number",
        "CNIC",
        "Voucher / Challan No.",
        "Amount (PKR)",
        "Status",
        "Bus Route",
        "Scanned Date"
    ];
    const voucherRows = [voucherHeaders];
    vouchers.forEach((v, idx) => {
        voucherRows.push([
            idx + 1,
            v.studentName || "",
            v.registrationNumber || "",
            v.cnic || "",
            v.voucherNumber || "-",
            v.amount || "-",
            v.status || "Pending",
            v.routeName || "-",
            v.createdAt ? new Date(v.createdAt).toLocaleDateString("en-PK") : ""
        ]);
    });
    const vouchersSheet = XLSX.utils.aoa_to_sheet(voucherRows);
    vouchersSheet["!cols"] = [
        { wch: 8 }, { wch: 25 }, { wch: 22 }, { wch: 18 },
        { wch: 22 }, { wch: 15 }, { wch: 18 }, { wch: 22 }, { wch: 15 }
    ];
    XLSX.utils.book_append_sheet(workbook, vouchersSheet, "Fee Vouchers");

    XLSX.writeFile(workbook, excelFile);
}

// ==================================
// ZERO-DEPENDENCY ZIP BUILDER
// ==================================

const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
        let c = i;
        for (let k = 0; k < 8; k++) {
            c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        }
        table[i] = c >>> 0;
    }
    return table;
})();

function crc32(buf) {
    let crc = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
        crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
}

function buildZipBuffer(entries) {
    const localParts = [];
    const centralParts = [];
    let offset = 0;

    for (const entry of entries) {
        const nameBuf = Buffer.from(entry.name, "utf8");
        const dataBuf = entry.data;
        const checksum = crc32(dataBuf);
        const compressedBuf = zlib.deflateRawSync(dataBuf);

        const localHeader = Buffer.alloc(30);
        localHeader.writeUInt32LE(0x04034b50, 0);
        localHeader.writeUInt16LE(20, 4);
        localHeader.writeUInt16LE(0x0800, 6);
        localHeader.writeUInt16LE(8, 8);
        localHeader.writeUInt16LE(0, 10);
        localHeader.writeUInt16LE(0x0021, 12);
        localHeader.writeUInt32LE(checksum, 14);
        localHeader.writeUInt32LE(compressedBuf.length, 18);
        localHeader.writeUInt32LE(dataBuf.length, 22);
        localHeader.writeUInt16LE(nameBuf.length, 26);
        localHeader.writeUInt16LE(0, 28);

        localParts.push(localHeader, nameBuf, compressedBuf);

        const centralHeader = Buffer.alloc(46);
        centralHeader.writeUInt32LE(0x02014b50, 0);
        centralHeader.writeUInt16LE(20, 4);
        centralHeader.writeUInt16LE(20, 6);
        centralHeader.writeUInt16LE(0x0800, 8);
        centralHeader.writeUInt16LE(8, 10);
        centralHeader.writeUInt16LE(0, 12);
        centralHeader.writeUInt16LE(0x0021, 14);
        centralHeader.writeUInt32LE(checksum, 16);
        centralHeader.writeUInt32LE(compressedBuf.length, 20);
        centralHeader.writeUInt32LE(dataBuf.length, 24);
        centralHeader.writeUInt16LE(nameBuf.length, 28);
        centralHeader.writeUInt16LE(0, 30);
        centralHeader.writeUInt16LE(0, 32);
        centralHeader.writeUInt16LE(0, 34);
        centralHeader.writeUInt16LE(0, 36);
        centralHeader.writeUInt32LE(0, 38);
        centralHeader.writeUInt32LE(offset, 42);

        centralParts.push(centralHeader, nameBuf);
        offset += localHeader.length + nameBuf.length + compressedBuf.length;
    }

    const centralDirBuf = Buffer.concat(centralParts);
    const endRecord = Buffer.alloc(22);
    endRecord.writeUInt32LE(0x06054b50, 0);
    endRecord.writeUInt16LE(0, 4);
    endRecord.writeUInt16LE(0, 6);
    endRecord.writeUInt16LE(entries.length, 8);
    endRecord.writeUInt16LE(entries.length, 10);
    endRecord.writeUInt32LE(centralDirBuf.length, 12);
    endRecord.writeUInt32LE(offset, 16);
    endRecord.writeUInt16LE(0, 20);

    return Buffer.concat([...localParts, centralDirBuf, endRecord]);
}

try {
    syncExcelFile();
} catch (error) {
    console.error("Excel initialization error:", error.message);
}

// ==================================
// MIDDLEWARE & UPLOAD CONFIG
// ==================================

app.use(express.json({ limit: "2mb" }));
app.use(express.static(path.join(__dirname, "public")));

const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 10 * 1024 * 1024, files: 1 },
    fileFilter: (req, file, cb) => {
        const allowed = ["image/jpeg", "image/png", "image/webp"];
        if (allowed.includes(file.mimetype)) {
            cb(null, true);
        } else {
            cb(new Error("Invalid file format. Please upload a JPG, PNG, or WEBP image."));
        }
    }
});

// ==================================
// OCR WORKER
// ==================================

let ocrWorkerPromise = null;

async function getOCRWorker() {
    if (!ocrWorkerPromise) {
        ocrWorkerPromise = createWorker("eng").catch(error => {
            ocrWorkerPromise = null;
            throw error;
        });
    }
    return ocrWorkerPromise;
}

async function runOCR(buffer) {
    const metadata = await sharp(buffer).metadata();
    if (!metadata.width || !metadata.height || metadata.width < 200 || metadata.height < 150) {
        const err = new Error(
            `Image resolution (${metadata.width || 0}x${metadata.height || 0}px) is too small. Use a clearer photo.`
        );
        err.status = 422;
        throw err;
    }

    const processedImage = await sharp(buffer)
        .rotate()
        .resize({
            width: 2200,
            height: 2200,
            fit: "inside",
            withoutEnlargement: false
        })
        .grayscale()
        .normalize()
        .sharpen({ sigma: 1.2 })
        .png()
        .toBuffer();

    const worker = await getOCRWorker();
    const ocrResult = await worker.recognize(processedImage);

    return {
        extractedText: String(ocrResult.data.text || "").trim(),
        confidence: Math.round(ocrResult.data.confidence || 0)
    };
}

// ==================================
// SMART UNIVERSITY ID & SEMESTER PARSER
// ==================================

function cleanText(value) {
    return String(value || "")
        .replace(/\s+/g, " ")
        .replace(/^[\s:;|#\-.*]+/, "")
        .replace(/[\s:;|#\-.*]+$/, "")
        .trim();
}

function normalizeDigits(str) {
    return String(str || "")
        .replace(/[OoQD]/g, "0")
        .replace(/[Il|]/g, "1")
        .replace(/[Ss]/g, "5")
        .replace(/[Bb]/g, "8");
}

function formatOrdinalSemester(num) {
    const n = Number(num);
    if (!Number.isInteger(n) || n < 1 || n > 12) return null;
    if (n === 1) return "1st Semester";
    if (n === 2) return "2nd Semester";
    if (n === 3) return "3rd Semester";
    return `${n}th Semester`;
}

function calculateSemesterFromSession(startYear, endYear = null, intakeTerm = "fall") {
    const now = new Date();
    const currentYear = now.getFullYear();
    const currentMonth = now.getMonth() + 1;

    let currentTermIndex;
    if (currentMonth >= 9) {
        currentTermIndex = currentYear * 2 + 1;
    } else if (currentMonth <= 2) {
        currentTermIndex = (currentYear - 1) * 2 + 1;
    } else {
        currentTermIndex = currentYear * 2;
    }

    const intakeTermIndex =
        String(intakeTerm).toLowerCase() === "spring"
            ? startYear * 2
            : startYear * 2 + 1;

    const semesterNumber = currentTermIndex - intakeTermIndex + 1;

    if (semesterNumber < 1) {
        return "1st Semester";
    }

    const maxSemesters = endYear && endYear > startYear ? (endYear - startYear) * 2 : 8;
    if (semesterNumber > maxSemesters) {
        return "Completed";
    }

    return formatOrdinalSemester(semesterNumber) || `${semesterNumber}th Semester`;
}

function findCNIC(text) {
    const candidates = text.match(/\b[0-9OoIl|]{5}[-\s]?[0-9OoIl|]{7}[-\s]?[0-9OoIl|]{1}\b/g) || [];
    for (const raw of candidates) {
        const digits = normalizeDigits(raw).replace(/\D/g, "");
        if (/^\d{13}$/.test(digits)) {
            return `${digits.slice(0, 5)}-${digits.slice(5, 12)}-${digits.slice(12)}`;
        }
    }
    return null;
}

function findRegistrationNumber(text, lines) {
    const labeled = extractLabeledValue(
        lines,
        "reg(?:istration)?\\s*(?:no\\.?|number|#)?|roll\\s*(?:no\\.?|number|#)?|student\\s*id|id\\s*no\\.?"
    );
    if (labeled) {
        const cleanedLabel = labeled.replace(/\s+/g, "").toUpperCase();
        if (cleanedLabel.length >= 4 && /\d/.test(cleanedLabel)) {
            return cleanedLabel;
        }
    }

    const patterns = [
        /\b20\d{2}\s*[-/]\s*[A-Z]{2,8}\s*[-/]\s*\d{2,6}\b/i,
        /\b[FS]?\d{2,4}\s*[-/]\s*[A-Z]{2,8}\s*[-/]\s*\d{2,6}\b/i,
        /\b[A-Z]{2,6}\s*[-/]\s*[A-Z]{2,6}\s*[-/]\s*\d{2,4}\s*[-/]\s*\d{2,5}\b/i,
        /\b[A-Z]{2,6}\s*[-/]\s*\d{2,4}\s*[-/]\s*\d{2,6}\b/i
    ];

    for (const pattern of patterns) {
        const match = text.match(pattern);
        if (match) {
            return match[0].replace(/\s+/g, "").replace(/\//g, "-").toUpperCase();
        }
    }

    return null;
}

function extractLabeledValue(lines, labelPattern) {
    const labelRegex = new RegExp(
        "^\\s*(?:" + labelPattern + ")\\s*[:#\\-\\.]?\\s*(.*)$",
        "i"
    );

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line) continue;

        const match = line.match(labelRegex);
        if (!match) continue;

        let value = cleanText(match[1]);

        if (!value && i + 1 < lines.length) {
            value = cleanText(lines[i + 1]);
        }

        if (!value) continue;

        if (
            /^(student\s*)?name|^father|^s\/o|^d\/o|^department|^dept\.?|^semester|^sem\.?|^registration|^reg\.?|^cnic|^session|^valid/i.test(value)
        ) {
            continue;
        }

        return value;
    }

    return null;
}

function findStudentName(lines) {
    let name = extractLabeledValue(
        lines,
        "student\\s*name|name\\s*of\\s*student|name"
    );

    if (!name) {
        for (let i = 1; i < lines.length; i++) {
            if (/^(?:father'?s?\s*name|s\/o|d\/o|w\/o)\b/i.test(lines[i])) {
                const candidate = cleanText(lines[i - 1]);
                if (
                    candidate.length >= 3 &&
                    candidate.length <= 45 &&
                    /^[A-Za-z\s.]+$/.test(candidate) &&
                    !/university|college|institute|department|card|identity|student|valid|session|campus/i.test(candidate)
                ) {
                    name = candidate;
                    break;
                }
            }
        }
    }

    if (!name) {
        for (const rawLine of lines) {
            const candidate = cleanText(rawLine);
            if (
                /^[A-Z][a-zA-Z]+(?:\s+[A-Z][a-zA-Z]+){1,3}$/.test(candidate) &&
                candidate.length >= 5 &&
                candidate.length <= 40 &&
                !/university|college|institute|department|faculty|student|identity|card|campus|dera|ghazi|khan|punjab|pakistan|session|principal|registrar/i.test(candidate)
            ) {
                name = candidate;
                break;
            }
        }
    }

    if (!name) return null;

    name = name
        .replace(/\b(?:father'?s?\s*name|s\/o|d\/o|father)\b.*$/i, "")
        .replace(/\b(?:registration|reg\.?|cnic|department|semester|roll)\b.*$/i, "")
        .trim();

    name = cleanText(name);

    if (!name || name.length < 3 || !/[a-zA-Z]{2,}/.test(name) || /\d{3,}/.test(name)) {
        return null;
    }

    return name;
}

function findDepartment(lines) {
    let department = extractLabeledValue(
        lines,
        "department\\s*(?:of)?|dept\\.?\\s*(?:of)?|program(?:me)?|discipline|faculty"
    );

    if (!department) {
        for (const line of lines) {
            const deptMatch = line.match(/\b(?:department|dept\.?)\s+of\s+([A-Za-z\s&]+)$/i);
            if (deptMatch) {
                department = cleanText(deptMatch[1]);
                break;
            }
            const degreeMatch = line.match(/\b(?:BS|B\.Sc|M\.Sc|MS|M\.Phil|PhD|BBA|MBA|B\.Ed)\s+([A-Za-z\s&]{3,35})/i);
            if (degreeMatch) {
                department = cleanText(degreeMatch[0]);
                break;
            }
        }
    }

    if (!department) return null;

    department = cleanText(department)
        .replace(/\b(?:semester|sem\.?|session|reg\.?|cnic)\b.*$/i, "")
        .trim();

    if (department.length < 2 || /^\d+$/.test(department)) return null;
    return department;
}

function findSemester(lines, text, registrationNumber = null) {
    const labeledSem = extractLabeledValue(lines, "semester|sem\\.?");
    if (labeledSem) {
        const rangeInLabel = labeledSem.match(/(20\d{2})\s*[-–/]\s*(20\d{2}|\d{2})/);
        if (rangeInLabel) {
            const startY = Number(rangeInLabel[1]);
            const endRaw = rangeInLabel[2];
            const endY = endRaw.length === 2 ? Number("20" + endRaw) : Number(endRaw);
            return calculateSemesterFromSession(startY, endY, "fall");
        }

        const numMatch = labeledSem.match(/\b([1-9]|1[0-2])(?:st|nd|rd|th)?\b/i);
        if (numMatch) {
            return formatOrdinalSemester(numMatch[1]);
        }

        const romanMap = { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6, VII: 7, VIII: 8 };
        const romanMatch = labeledSem.toUpperCase().match(/\b(VIII|VII|VI|IV|V|III|II|I)\b/);
        if (romanMatch && romanMap[romanMatch[1]]) {
            return formatOrdinalSemester(romanMap[romanMatch[1]]);
        }
    }

    const directSemMatch =
        text.match(/\b([1-9]|1[0-2])(?:st|nd|rd|th)\s*sem(?:ester)?\b/i) ||
        text.match(/\bsem(?:ester)?\s*[-:#]?\s*([1-9]|1[0-2])\b/i);

    if (directSemMatch) {
        return formatOrdinalSemester(directSemMatch[1]);
    }

    const sessionRangeMatch = text.match(
        /\b(?:session|batch|valid\s*upto|duration)?\s*[:#-]?\s*(20\d{2})\s*[-–/]\s*(20\d{2}|\d{2})\b/i
    );
    if (sessionRangeMatch) {
        const startYear = Number(sessionRangeMatch[1]);
        const endRaw = sessionRangeMatch[2];
        const endYear = endRaw.length === 2 ? Number("20" + endRaw) : Number(endRaw);
        const intake = /spring/i.test(text) ? "spring" : "fall";
        if (startYear >= 2018 && startYear <= new Date().getFullYear()) {
            return calculateSemesterFromSession(startYear, endYear, intake);
        }
    }

    const termYearMatch = text.match(/\b(fall|spring)\s*[-/]?\s*(20\d{2})\b/i);
    if (termYearMatch) {
        const intake = termYearMatch[1].toLowerCase();
        const startYear = Number(termYearMatch[2]);
        if (startYear >= 2018 && startYear <= new Date().getFullYear()) {
            return calculateSemesterFromSession(startYear, null, intake);
        }
    }

    if (registrationNumber) {
        const regYearMatch = registrationNumber.match(/\b(20\d{2})\b/) || registrationNumber.match(/^[FS](\d{2})[-/]/i);
        if (regYearMatch) {
            const rawY = regYearMatch[1];
            const startYear = rawY.length === 2 ? Number("20" + rawY) : Number(rawY);
            const intake = /^S\d{2}/i.test(registrationNumber) ? "spring" : "fall";
            if (startYear >= 2018 && startYear <= new Date().getFullYear()) {
                return calculateSemesterFromSession(startYear, null, intake);
            }
        }
    }

    return null;
}

function extractStudentInformation(text) {
    const lines = String(text || "")
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(Boolean);

    const registrationNumber = findRegistrationNumber(text, lines);

    return {
        studentName: findStudentName(lines),
        registrationNumber,
        cnic: findCNIC(text),
        department: findDepartment(lines),
        semester: findSemester(lines, text, registrationNumber)
    };
}

// ==================================
// FEE VOUCHER PARSER
// ==================================

function extractVoucherInformation(text) {
    const lines = String(text || "")
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(Boolean);

    const registrationNumber = findRegistrationNumber(text, lines);
    const cnic = findCNIC(text);
    const studentName = findStudentName(lines);

    let voucherNumber = extractLabeledValue(
        lines,
        "voucher\\s*(?:no\\.?|number|#)?|challan\\s*(?:no\\.?|number|#)?|receipt\\s*(?:no\\.?|number|#)?|slip\\s*(?:no\\.?|#)"
    );
    if (!voucherNumber) {
        const vMatch = text.match(/\b(?:VCH|CHL|INV|RCP)[-\s]?\d{4,12}\b/i) || text.match(/\b\d{7,12}\b/);
        if (vMatch) voucherNumber = vMatch[0].replace(/\s+/g, "").toUpperCase();
    }

    let amount = null;
    const amountMatch =
        text.match(/(?:total|net\s*payable|amount|fee|rs\.?|pkr)\s*[:#-]?\s*(?:rs\.?|pkr)?\s*([1-9]\d{2,5}(?:,\d{3})*(?:\.\d{2})?)/i);
    if (amountMatch) {
        amount = amountMatch[1];
    }

    const isPaid = /\b(?:paid|received|verified|deposited|cash\s*received|bank\s*copy|cleared)\b/i.test(text);

    return {
        studentName,
        registrationNumber,
        cnic,
        voucherNumber,
        amount,
        isPaid
    };
}

// ==================================
// SAVE STUDENT AUTOMATICALLY
// ==================================

function saveScannedStudent(information, routeId) {
    const routes = readData(routesFile);
    const selectedRoute = routes.find(
        route => String(route.id) === String(routeId) && route.active !== false
    );

    if (!selectedRoute) {
        return {
            success: false,
            status: 400,
            message: "Selected bus route was not found or is inactive."
        };
    }

    const students = readData(studentsFile);
    const registrationNumber = information.registrationNumber.toUpperCase();
    const cleanCnicDigits = information.cnic.replace(/\D/g, "");

    const existingStudent = students.find(student => {
        const sameReg =
            String(student.registrationNumber || "").trim().toUpperCase() === registrationNumber;
        const sameCnic =
            String(student.cnic || "").replace(/\D/g, "") === cleanCnicDigits;
        return sameReg || sameCnic;
    });

    if (existingStudent) {
        return {
            success: true,
            alreadyExists: true,
            message: `Already Saved: ${existingStudent.studentName} (${existingStudent.registrationNumber}) is already in "${existingStudent.routeName}".`,
            student: existingStudent
        };
    }

    const newStudent = {
        id: Math.max(0, ...students.map(student => Number(student.id) || 0)) + 1,
        studentName: information.studentName,
        registrationNumber,
        cnic: information.cnic,
        department: information.department,
        semester: information.semester,
        routeId: selectedRoute.id,
        routeName: selectedRoute.name,
        createdAt: new Date().toISOString()
    };

    students.push(newStudent);
    writeData(studentsFile, students);
    syncExcelFile();

    return {
        success: true,
        alreadyExists: false,
        message: `Saved! ${newStudent.studentName} (${newStudent.semester}) added inside "${selectedRoute.name}" box and separate Excel file updated.`,
        student: newStudent
    };
}

// ==================================
// ROUTES MANAGEMENT API
// ==================================

app.get("/api/health", (req, res) => {
    res.json({ success: true, time: new Date().toISOString() });
});

app.get("/api/routes", (req, res, next) => {
    try {
        res.json({ success: true, routes: readData(routesFile) });
    } catch (error) {
        next(error);
    }
});

app.post("/api/routes", (req, res, next) => {
    try {
        const name = String(req.body.name || "").trim();
        const routeNumber = String(req.body.routeNumber || "").trim();

        if (!name) {
            return res.status(400).json({ success: false, message: "Route name is required." });
        }

        const routes = readData(routesFile);
        if (routes.some(r => String(r.name).toLowerCase() === name.toLowerCase())) {
            return res.status(409).json({ success: false, message: "A bus route with this name already exists." });
        }

        const newRoute = {
            id: Math.max(0, ...routes.map(r => Number(r.id) || 0)) + 1,
            name,
            routeNumber,
            active: true
        };

        routes.push(newRoute);
        writeData(routesFile, routes);
        syncExcelFile();

        res.status(201).json({ success: true, message: "Route added successfully.", route: newRoute });
    } catch (error) {
        next(error);
    }
});

app.put("/api/routes/:id", (req, res, next) => {
    try {
        const id = Number(req.params.id);
        const name = String(req.body.name || "").trim();
        const routeNumber = String(req.body.routeNumber || "").trim();

        if (!Number.isInteger(id) || id < 1 || !name) {
            return res.status(400).json({ success: false, message: "Valid route ID and name are required." });
        }

        const routes = readData(routesFile);
        const index = routes.findIndex(r => Number(r.id) === id);

        if (index === -1) {
            return res.status(404).json({ success: false, message: "Route not found." });
        }

        if (routes.some((r, i) => i !== index && String(r.name).toLowerCase() === name.toLowerCase())) {
            return res.status(409).json({ success: false, message: "Another route already uses this name." });
        }

        routes[index].name = name;
        routes[index].routeNumber = routeNumber;

        const students = readData(studentsFile);
        let changed = false;
        students.forEach(s => {
            if (Number(s.routeId) === id && s.routeName !== name) {
                s.routeName = name;
                changed = true;
            }
        });
        if (changed) writeData(studentsFile, students);

        writeData(routesFile, routes);
        syncExcelFile();

        res.json({ success: true, message: "Route updated successfully.", route: routes[index] });
    } catch (error) {
        next(error);
    }
});

app.delete("/api/routes/:id", (req, res, next) => {
    try {
        const id = Number(req.params.id);
        if (!Number.isInteger(id) || id < 1) {
            return res.status(400).json({ success: false, message: "Invalid route ID." });
        }

        const routes = readData(routesFile);
        if (!routes.some(item => Number(item.id) === id)) {
            return res.status(404).json({ success: false, message: "Route not found." });
        }

        const students = readData(studentsFile);
        if (students.some(student => Number(student.routeId) === id)) {
            return res.status(409).json({
                success: false,
                message: "Cannot delete route because students are assigned to it."
            });
        }

        writeData(routesFile, routes.filter(item => Number(item.id) !== id));
        syncExcelFile();

        res.json({ success: true, message: "Route deleted successfully." });
    } catch (error) {
        next(error);
    }
});

// ==================================
// STUDENT ID CARD SCAN & AUTO-SAVE
// ==================================

app.post("/api/scan-student-card", upload.single("image"), async (req, res, next) => {
    try {
        if (!req.file) {
            return res.status(400).json({
                success: false,
                message: "Please upload or capture a student ID card image."
            });
        }

        const routeId = req.body.routeId;
        if (!routeId) {
            return res.status(400).json({
                success: false,
                message: "Please select a bus route first."
            });
        }

        const settings = readSettings();
        const minConfidence = Number(settings.minOcrConfidence) || 30;
        const { extractedText, confidence } = await runOCR(req.file.buffer);
        const extractedFields = extractStudentInformation(extractedText);

        const missingFields = [];
        if (!extractedFields.studentName) missingFields.push("Student Name");
        if (!extractedFields.registrationNumber) missingFields.push("Registration Number");
        if (!extractedFields.cnic) missingFields.push("CNIC");
        if (!extractedFields.department) missingFields.push("Department");
        if (!extractedFields.semester) missingFields.push("Semester");

        if (confidence < minConfidence && missingFields.length > 0) {
            return res.status(422).json({
                success: false,
                message: `Scan clarity is low (${confidence}%). Missing: ${missingFields.join(", ")}. Please hold the card clearly in good light.`,
                confidence,
                extractedText,
                extractedFields
            });
        }

        if (!extractedFields.studentName || !extractedFields.registrationNumber || !extractedFields.cnic) {
            return res.status(422).json({
                success: false,
                message: `Could not detect required fields: ${missingFields.join(", ")}. Please try again with a clearer image.`,
                confidence,
                extractedText,
                extractedFields
            });
        }

        const saveResult = saveScannedStudent(
            {
                studentName: extractedFields.studentName,
                registrationNumber: extractedFields.registrationNumber,
                cnic: extractedFields.cnic,
                department: extractedFields.department || "General",
                semester: extractedFields.semester || "1st Semester"
            },
            routeId
        );

        if (!saveResult.success) {
            return res.status(saveResult.status || 400).json({
                success: false,
                message: saveResult.message,
                confidence,
                extractedText,
                extractedFields
            });
        }

        return res.json({
            success: true,
            alreadyExists: Boolean(saveResult.alreadyExists),
            message: saveResult.message,
            confidence,
            extractedText,
            extractedFields,
            student: saveResult.student
        });
    } catch (error) {
        next(error);
    }
});

// ==================================
// STUDENTS & EXCEL ENDPOINTS
// ==================================

app.get("/api/students", (req, res, next) => {
    try {
        const routeId = req.query.routeId;
        let students = readData(studentsFile);
        if (routeId) {
            students = students.filter(s => String(s.routeId) === String(routeId));
        }
        res.json({ success: true, students });
    } catch (error) {
        next(error);
    }
});

app.get("/api/export-excel", (req, res, next) => {
    try {
        syncExcelFile();
        if (!fs.existsSync(excelFile)) {
            return res.status(404).json({ success: false, message: "Master Excel file not found." });
        }
        res.download(excelFile, "Student_Bus_Records.xlsx");
    } catch (error) {
        next(error);
    }
});

app.get("/api/export-route-excel/:routeId", (req, res, next) => {
    try {
        const routes = readData(routesFile);
        const route = routes.find(r => String(r.id) === String(req.params.routeId));
        if (!route) {
            return res.status(404).json({ success: false, message: "Route not found." });
        }

        syncExcelFile();
        const filePath = getRouteExcelFilePath(route);
        if (!fs.existsSync(filePath)) {
            return res.status(404).json({ success: false, message: "Route Excel file not found." });
        }

        res.download(filePath, path.basename(filePath));
    } catch (error) {
        next(error);
    }
});

app.get("/api/export-all-routes-zip", (req, res, next) => {
    try {
        syncExcelFile();
        const routes = readData(routesFile);
        const entries = [];

        for (const route of routes) {
            const filePath = getRouteExcelFilePath(route);
            if (fs.existsSync(filePath)) {
                entries.push({
                    name: path.basename(filePath),
                    data: fs.readFileSync(filePath)
                });
            }
        }

        const zipBuffer = buildZipBuffer(entries);
        res.setHeader("Content-Type", "application/zip");
        res.setHeader("Content-Disposition", 'attachment; filename="All_Bus_Routes_Excel.zip"');
        res.send(zipBuffer);
    } catch (error) {
        next(error);
    }
});

// ==================================
// FEE VOUCHERS ENDPOINTS
// ==================================

app.get("/api/vouchers", (req, res, next) => {
    try {
        res.json({ success: true, vouchers: readData(vouchersFile) });
    } catch (error) {
        next(error);
    }
});

app.post("/api/scan-voucher", upload.single("image"), async (req, res, next) => {
    try {
        if (!req.file) {
            return res.status(400).json({ success: false, message: "Please select or capture a fee voucher image." });
        }

        const { extractedText } = await runOCR(req.file.buffer);
        const info = extractVoucherInformation(extractedText);
        const students = readData(studentsFile);
        const vouchers = readData(vouchersFile);

        const matchedStudent = students.find(s => {
            const sameReg =
                info.registrationNumber &&
                String(s.registrationNumber || "").toUpperCase() === info.registrationNumber.toUpperCase();
            const sameCnic =
                info.cnic &&
                String(s.cnic || "").replace(/\D/g, "") === info.cnic.replace(/\D/g, "");
            return sameReg || sameCnic;
        });

        const regNo = info.registrationNumber || matchedStudent?.registrationNumber || "UNKNOWN";
        const studentName = info.studentName || matchedStudent?.studentName || "Unknown Student";
        const cnic = info.cnic || matchedStudent?.cnic || "-";
        const voucherNumber = info.voucherNumber || `VCH-${Date.now().toString().slice(-6)}`;
        const amount = info.amount || "-";
        const status = info.isPaid ? "Verified" : "Pending";

        const existingIndex = vouchers.findIndex(
            v =>
                (voucherNumber && String(v.voucherNumber).toUpperCase() === voucherNumber.toUpperCase()) ||
                (regNo !== "UNKNOWN" && String(v.registrationNumber).toUpperCase() === regNo.toUpperCase())
        );

        let savedVoucher;
        if (existingIndex !== -1) {
            vouchers[existingIndex] = {
                ...vouchers[existingIndex],
                studentName: studentName !== "Unknown Student" ? studentName : vouchers[existingIndex].studentName,
                registrationNumber: regNo !== "UNKNOWN" ? regNo : vouchers[existingIndex].registrationNumber,
                cnic: cnic !== "-" ? cnic : vouchers[existingIndex].cnic,
                voucherNumber,
                amount: amount !== "-" ? amount : vouchers[existingIndex].amount,
                status: status === "Verified" ? "Verified" : vouchers[existingIndex].status,
                routeName: matchedStudent?.routeName || vouchers[existingIndex].routeName || "-"
            };
            savedVoucher = vouchers[existingIndex];
        } else {
            savedVoucher = {
                id: Math.max(0, ...vouchers.map(v => Number(v.id) || 0)) + 1,
                studentName,
                registrationNumber: regNo,
                cnic,
                voucherNumber,
                amount,
                status,
                routeName: matchedStudent?.routeName || "-",
                createdAt: new Date().toISOString()
            };
            vouchers.push(savedVoucher);
        }

        writeData(vouchersFile, vouchers);
        syncExcelFile();

        res.json({
            success: true,
            message: `Voucher ${savedVoucher.voucherNumber} (${savedVoucher.registrationNumber}) processed — Status: ${savedVoucher.status}.`,
            voucher: savedVoucher
        });
    } catch (error) {
        next(error);
    }
});

app.put("/api/vouchers/:id/verify", (req, res, next) => {
    try {
        const id = Number(req.params.id);
        const vouchers = readData(vouchersFile);
        const idx = vouchers.findIndex(v => Number(v.id) === id);

        if (idx === -1) {
            return res.status(404).json({ success: false, message: "Voucher not found." });
        }

        vouchers[idx].status = vouchers[idx].status === "Verified" ? "Pending" : "Verified";
        writeData(vouchersFile, vouchers);
        syncExcelFile();

        res.json({
            success: true,
            message: `Voucher status updated to ${vouchers[idx].status}.`,
            voucher: vouchers[idx]
        });
    } catch (error) {
        next(error);
    }
});

// ==================================
// ATTENDANCE ENDPOINTS
// ==================================

function getTodayDateString() {
    return new Date().toISOString().slice(0, 10);
}

function getCurrentTimeString() {
    return new Date().toLocaleTimeString("en-PK", {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit"
    });
}

function recordAttendanceForStudent(student, routeId) {
    const settings = readSettings();
    const vouchers = readData(vouchersFile);
    const routes = readData(routesFile);

    const hasPaidVoucher = vouchers.some(
        v =>
            v.status === "Verified" &&
            String(v.registrationNumber || "").toUpperCase() ===
                String(student.registrationNumber || "").toUpperCase()
    );

    if (settings.requirePaidVoucherForAttendance && !hasPaidVoucher) {
        return {
            success: false,
            status: 403,
            message: `Attendance blocked: ${student.studentName} (${student.registrationNumber}) does not have a Verified fee voucher.`
        };
    }

    const selectedRoute = routes.find(r => String(r.id) === String(routeId || student.routeId));
    const routeName = selectedRoute?.name || student.routeName || "-";
    const today = getTodayDateString();
    const attendance = readData(attendanceFile);

    const alreadyMarked = attendance.some(
        rec =>
            rec.date === today &&
            String(rec.registrationNumber || "").toUpperCase() ===
                String(student.registrationNumber || "").toUpperCase()
    );

    if (alreadyMarked) {
        return {
            success: true,
            alreadyMarked: true,
            message: `${student.studentName} (${student.registrationNumber}) is already marked Present for today.`
        };
    }

    const record = {
        id: Math.max(0, ...attendance.map(r => Number(r.id) || 0)) + 1,
        date: today,
        time: getCurrentTimeString(),
        studentId: student.id,
        studentName: student.studentName,
        registrationNumber: student.registrationNumber,
        department: student.department || "",
        semester: student.semester || "",
        routeId: selectedRoute?.id || student.routeId || null,
        routeName,
        status: "Present"
    };

    attendance.push(record);
    writeData(attendanceFile, attendance);
    syncExcelFile();

    return {
        success: true,
        alreadyMarked: false,
        message: `Present marked for ${student.studentName} (${student.registrationNumber}) on ${routeName}.`,
        record
    };
}

app.get("/api/attendance", (req, res, next) => {
    try {
        const today = getTodayDateString();
        const attendance = readData(attendanceFile).filter(rec => rec.date === today);
        res.json({ success: true, date: today, attendance });
    } catch (error) {
        next(error);
    }
});

app.post("/api/attendance/mark", (req, res, next) => {
    try {
        const studentId = Number(req.body.studentId);
        const students = readData(studentsFile);
        const student = students.find(s => Number(s.id) === studentId);

        if (!student) {
            return res.status(404).json({ success: false, message: "Student not found." });
        }

        const result = recordAttendanceForStudent(student, req.body.routeId);
        if (!result.success) {
            return res.status(result.status || 400).json({ success: false, message: result.message });
        }

        res.json(result);
    } catch (error) {
        next(error);
    }
});

app.post("/api/attendance/scan", upload.single("image"), async (req, res, next) => {
    try {
        if (!req.file) {
            return res.status(400).json({ success: false, message: "Please select or capture a student ID card image." });
        }

        const { extractedText } = await runOCR(req.file.buffer);
        const info = extractStudentInformation(extractedText);
        const students = readData(studentsFile);

        let student = students.find(s => {
            const sameReg =
                info.registrationNumber &&
                String(s.registrationNumber || "").toUpperCase() === info.registrationNumber.toUpperCase();
            const sameCnic =
                info.cnic &&
                String(s.cnic || "").replace(/\D/g, "") === info.cnic.replace(/\D/g, "");
            return sameReg || sameCnic;
        });

        if (!student && req.body.routeId && info.studentName && info.registrationNumber && info.cnic) {
            const saved = saveScannedStudent(
                {
                    studentName: info.studentName,
                    registrationNumber: info.registrationNumber,
                    cnic: info.cnic,
                    department: info.department || "General",
                    semester: info.semester || "1st Semester"
                },
                req.body.routeId
            );
            if (saved.success && saved.student) {
                student = saved.student;
            }
        }

        if (!student) {
            return res.status(404).json({
                success: false,
                message: "Student not found in records. Please scan ID card in Student Scanner first."
            });
        }

        const result = recordAttendanceForStudent(student, req.body.routeId);
        if (!result.success) {
            return res.status(result.status || 400).json({ success: false, message: result.message });
        }

        res.json(result);
    } catch (error) {
        next(error);
    }
});

// ==================================
// SETTINGS ENDPOINTS
// ==================================

app.get("/api/settings", (req, res, next) => {
    try {
        res.json({ success: true, settings: readSettings() });
    } catch (error) {
        next(error);
    }
});

app.put("/api/settings", (req, res, next) => {
    try {
        const current = readSettings();
        const updated = {
            instituteName: String(req.body.instituteName || current.instituteName || "University Transport Service").trim(),
            minOcrConfidence: Math.min(80, Math.max(15, Number(req.body.minOcrConfidence) || 30)),
            requirePaidVoucherForAttendance: Boolean(req.body.requirePaidVoucherForAttendance)
        };
        const tempFile = settingsFile + ".tmp";
        fs.writeFileSync(tempFile, JSON.stringify(updated, null, 2), "utf8");
        fs.renameSync(tempFile, settingsFile);

        res.json({ success: true, message: "Settings saved successfully.", settings: updated });
    } catch (error) {
        next(error);
    }
});

// ==================================
// ERROR HANDLING & SERVER START
// ==================================

app.use((err, req, res, next) => {
    const status = err.status || (err instanceof multer.MulterError ? 400 : 500);
    console.error("Server Error:", err);
    res.status(status).json({
        success: false,
        message: err.message || "Internal server error."
    });
});

if (!isVercel) {
    const server = app.listen(PORT, HOST, () => {
        console.log("----------------------------------");
        console.log("Student Bus Attendance System");
        console.log(`Server running on http://${HOST}:${PORT}`);
        console.log(`Master Excel: ${path.relative(__dirname, excelFile)}`);
        console.log(`Per-Route Excels: ${path.relative(__dirname, ROUTE_EXCEL_DIR)}/`);
        console.log("----------------------------------");
    });

    server.on("error", err => {
        if (err.code === "EADDRINUSE") {
            console.error(`Port ${PORT} is already in use. Stop the other Node process or run with PORT=3001 node server.js`);
        } else {
            console.error("HTTP Server error:", err);
        }
    });
}

process.on("uncaughtException", err => {
    console.error("Uncaught Exception:", err);
});

process.on("unhandledRejection", reason => {
    console.error("Unhandled Rejection:", reason);
});

module.exports = app;