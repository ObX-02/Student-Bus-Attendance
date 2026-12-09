"use strict";

const API_BASE = "/api";

let currentLanguage = localStorage.getItem("dashboardLanguage") || "en";
let routes = [];
let students = [];
let vouchers = [];
let todayAttendanceList = [];
let editingRouteId = null;
let selectedRouteId = localStorage.getItem("selectedBusRouteId") || "";
let cameraStream = null;
let activeCameraMode = null; // "scanner" | "voucher" | "attendance"
let isScanning = false;

const pageMapping = {
    dashboard: {
        id: "dashboardPage",
        title: { en: "Dashboard", ur: "ڈیش بورڈ" },
        subtitle: {
            en: "Welcome to Student Bus Attendance System",
            ur: "اسٹوڈنٹ بس حاضری سسٹم میں خوش آمدید"
        }
    },
    scanner: {
        id: "scannerPage",
        title: { en: "Student Scanner", ur: "اسٹوڈنٹ اسکینر" },
        subtitle: {
            en: "Scan student ID cards",
            ur: "طلبہ کے شناختی کارڈ اسکین کریں"
        }
    },
    voucher: {
        id: "voucherPage",
        title: { en: "Fee Voucher", ur: "فیس واؤچر" },
        subtitle: {
            en: "Scan and verify student fee vouchers",
            ur: "طلبہ کے فیس واؤچر اسکین اور تصدیق کریں"
        }
    },
    attendance: {
        id: "attendancePage",
        title: { en: "Attendance", ur: "حاضری" },
        subtitle: {
            en: "Daily student bus attendance",
            ur: "طلبہ کی روزانہ بس حاضری"
        }
    },
    students: {
        id: "studentsPage",
        title: { en: "Student Records", ur: "طلبہ کا ریکارڈ" },
        subtitle: {
            en: "Route boxes & saved student records",
            ur: "روٹ باکسز اور محفوظ طلبہ کا ریکارڈ"
        }
    },
    routes: {
        id: "routesPage",
        title: { en: "Routes Management", ur: "روٹس کا انتظام" },
        subtitle: {
            en: "Manage your bus routes",
            ur: "اپنے بس روٹس کا انتظام کریں"
        }
    },
    settings: {
        id: "settingsPage",
        title: { en: "Settings", ur: "ترتیبات" },
        subtitle: {
            en: "System settings",
            ur: "سسٹم کی ترتیبات"
        }
    }
};

function escapeHTML(value) {
    return String(value ?? "").replace(/[&<>"']/g, ch => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#039;"
    })[ch]);
}

function getText(en, ur) {
    return currentLanguage === "ur" ? ur : en;
}

async function apiRequest(url, options = {}) {
    const response = await fetch(url, options);
    let result = {};
    try {
        result = await response.json();
    } catch {
        result = {};
    }
    if (!response.ok) {
        throw new Error(result.message || result.error || `Request failed (${response.status})`);
    }
    return result;
}

function getArrayResponse(response, key) {
    if (Array.isArray(response)) return response;
    if (Array.isArray(response[key])) return response[key];
    return [];
}

async function runBrowserOCR(file, statusCallback) {
    if (!window.Tesseract) {
        throw new Error("Tesseract OCR script did not load. Check internet connection or script tag.");
    }

    const result = await window.Tesseract.recognize(file, "eng", {
        logger: info => {
            if (
                typeof statusCallback === "function" &&
                info.status === "recognizing text" &&
                typeof info.progress === "number"
            ) {
                const pct = Math.round(info.progress * 100);
                statusCallback(
                    getText(`⏳ Reading text... ${pct}%`, `⏳ متن پڑھا جا رہا ہے... ${pct}%`)
                );
            }
        }
    });

    return {
        extractedText: String(result?.data?.text || "").trim(),
        confidence: Math.round(result?.data?.confidence || 0)
    };
}

// ==========================================
// LANGUAGE & NAVIGATION
// ==========================================

function setLanguage(language) {
    currentLanguage = language === "ur" ? "ur" : "en";
    localStorage.setItem("dashboardLanguage", currentLanguage);

    document.documentElement.lang = currentLanguage;
    document.body.dir = currentLanguage === "ur" ? "rtl" : "ltr";

    document.querySelectorAll("[data-en][data-ur]").forEach(el => {
        if (el.dataset[currentLanguage] !== undefined) {
            el.textContent = el.dataset[currentLanguage];
        }
    });

    const langBtn = document.getElementById("languageToggle");
    if (langBtn) {
        langBtn.textContent = currentLanguage === "ur" ? "English" : "اردو";
    }

    populateRouteDropdowns();
    updateSelectedRouteDisplay();
    renderRoutes();
    renderStudents();
    renderVouchers();
    renderAttendance();
    renderQuickAttendanceStudents();
    updatePageHeader();
}

function updatePageHeader() {
    const activeLink = document.querySelector(".nav-link.active");
    const pageName = activeLink?.dataset.page || "dashboard";
    const page = pageMapping[pageName];
    if (!page) return;

    const title = document.getElementById("pageTitle");
    const subtitle = document.getElementById("pageSubtitle");
    if (title) title.textContent = page.title[currentLanguage];
    if (subtitle) subtitle.textContent = page.subtitle[currentLanguage];
}

function showPage(pageName) {
    const page = pageMapping[pageName];
    if (!page) return;

    document.querySelectorAll(".page-section").forEach(sec => {
        sec.hidden = true;
    });

    const target = document.getElementById(page.id);
    if (target) target.hidden = false;

    document.querySelectorAll(".nav-link").forEach(link => {
        link.classList.toggle("active", link.dataset.page === pageName);
    });

    updatePageHeader();

    if (!["scanner", "voucher", "attendance"].includes(pageName) || activeCameraMode !== pageName) {
        stopCamera();
    }

    if (pageName === "students") {
        loadRoutes();
        loadStudents();
        loadVouchers();
    }
    if (pageName === "routes") loadRoutes();
    if (pageName === "voucher") loadVouchers();
    if (pageName === "attendance") {
        loadRoutes();
        loadStudents();
        loadVouchers();
        loadAttendance();
    }
    if (pageName === "settings") loadSettings();
    if (pageName === "scanner" || pageName === "attendance") {
        populateRouteDropdowns();
        updateSelectedRouteDisplay();
    }
}

// ==========================================
// ROUTES
// ==========================================

function getRouteId(route) {
    return String(route.id ?? route._id ?? "");
}

function getRouteName(route) {
    return route.name || route.routeName || "Unnamed Route";
}

function getRouteNumber(route) {
    return route.routeNumber || "";
}

function formatRouteLabel(route) {
    const name = getRouteName(route);
    const num = getRouteNumber(route);
    return num ? `${name} (${num})` : name;
}

function findSelectedRoute() {
    return routes.find(r => getRouteId(r) === String(selectedRouteId));
}

function populateRouteDropdowns() {
    const quickSelect = document.getElementById("quickRouteSelect");
    const scannerSelect = document.getElementById("scannerRouteSelect");
    const filterSelect = document.getElementById("filterStudentsByRoute");

    const defaultOption = `<option value="">${escapeHTML(
        getText("-- Select Bus Route --", "-- بس روٹ منتخب کریں --")
    )}</option>`;

    const optionsHTML = routes.map(route => {
        const id = escapeHTML(getRouteId(route));
        const label = escapeHTML(formatRouteLabel(route));
        return `<option value="${id}">${label}</option>`;
    }).join("");

    if (quickSelect) {
        quickSelect.innerHTML = defaultOption + optionsHTML;
        quickSelect.value = selectedRouteId || "";
    }
    if (scannerSelect) {
        scannerSelect.innerHTML = defaultOption + optionsHTML;
        scannerSelect.value = selectedRouteId || "";
    }
    if (filterSelect) {
        const prev = filterSelect.value;
        const allOpt = `<option value="">${escapeHTML(getText("All Routes", "تمام روٹس"))}</option>`;
        filterSelect.innerHTML = allOpt + optionsHTML;
        filterSelect.value = prev;
    }
}

function handleRouteSelectionChange(newRouteId) {
    selectedRouteId = String(newRouteId || "");
    if (selectedRouteId) {
        localStorage.setItem("selectedBusRouteId", selectedRouteId);
    } else {
        localStorage.removeItem("selectedBusRouteId");
    }

    const quickSelect = document.getElementById("quickRouteSelect");
    const scannerSelect = document.getElementById("scannerRouteSelect");
    if (quickSelect && quickSelect.value !== selectedRouteId) quickSelect.value = selectedRouteId;
    if (scannerSelect && scannerSelect.value !== selectedRouteId) scannerSelect.value = selectedRouteId;

    updateSelectedRouteDisplay();
    renderQuickAttendanceStudents();
}

function updateSelectedRouteDisplay() {
    const route = findSelectedRoute();
    const routeText = route
        ? "✅ " + formatRouteLabel(route)
        : getText("No route selected — please choose a route first", "کوئی روٹ منتخب نہیں — پہلے روٹ منتخب کریں");

    const dashboardRoute = document.getElementById("selectedRoute");
    const scannerRoute = document.getElementById("scannerSelectedRoute");
    const attendanceRoute = document.getElementById("attendanceSelectedRoute");

    if (dashboardRoute) dashboardRoute.textContent = routeText;
    if (scannerRoute) scannerRoute.textContent = routeText;
    if (attendanceRoute) attendanceRoute.textContent = routeText;
}

async function loadRoutes() {
    try {
        const res = await apiRequest(`${API_BASE}/routes`);
        routes = getArrayResponse(res, "routes");

        if (selectedRouteId && !routes.some(r => getRouteId(r) === String(selectedRouteId))) {
            selectedRouteId = "";
            localStorage.removeItem("selectedBusRouteId");
        }

        populateRouteDropdowns();
        renderRoutes();
        renderStudents();
        renderQuickAttendanceStudents();
        updateSelectedRouteDisplay();
    } catch (err) {
        console.error("Load routes error:", err);
        showRouteMessage(err.message, true);
    }
}

function renderRoutes() {
    const tbody = document.getElementById("routesTableBody");
    const count = document.getElementById("routeCount");
    if (count) count.textContent = routes.length;
    if (!tbody) return;

    if (routes.length === 0) {
        tbody.innerHTML = `<tr><td colspan="5">${escapeHTML(getText("No routes found. Add your first bus route above.", "کوئی روٹ موجود نہیں۔ اوپر نیا بس روٹ شامل کریں۔"))}</td></tr>`;
        return;
    }

    tbody.innerHTML = routes.map((route, idx) => {
        const id = escapeHTML(getRouteId(route));
        const name = escapeHTML(getRouteName(route));
        const num = escapeHTML(getRouteNumber(route));
        const status = route.active === false ? "Inactive" : "Active";

        return `
            <tr>
                <td>${idx + 1}</td>
                <td><strong>${name}</strong></td>
                <td>${num || "-"}</td>
                <td><span class="route-status">${escapeHTML(status)}</span></td>
                <td>
                    <div class="route-actions">
                        <button type="button" class="edit-route-button" onclick="editRoute('${id}')">${escapeHTML(getText("Edit", "تبدیل کریں"))}</button>
                        <button type="button" class="delete-route-button" onclick="deleteRoute('${id}')">${escapeHTML(getText("Delete", "حذف کریں"))}</button>
                    </div>
                </td>
            </tr>
        `;
    }).join("");
}

function showRouteMessage(message, isError = false) {
    const el = document.getElementById("routeMessage");
    if (!el) return;
    el.textContent = message;
    el.style.color = isError ? "#c0392b" : "#16834a";
}

async function saveRoute(event) {
    event.preventDefault();
    const name = document.getElementById("routeName")?.value.trim() || "";
    const routeNumber = document.getElementById("routeNumber")?.value.trim() || "";

    if (!name) {
        showRouteMessage(getText("Please enter route name.", "براہ کرم روٹ کا نام لکھیں۔"), true);
        return;
    }

    const btn = document.getElementById("saveRouteButton");
    if (btn) btn.disabled = true;

    try {
        if (editingRouteId !== null) {
            await apiRequest(`${API_BASE}/routes/${encodeURIComponent(editingRouteId)}`, {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ name, routeNumber })
            });
            showRouteMessage(getText("Route updated successfully.", "روٹ کامیابی سے تبدیل ہوگیا۔"));
        } else {
            const res = await apiRequest(`${API_BASE}/routes`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ name, routeNumber })
            });
            if (!selectedRouteId && res.route?.id) {
                handleRouteSelectionChange(res.route.id);
            }
            showRouteMessage(getText("Route added successfully.", "روٹ کامیابی سے شامل ہوگیا۔"));
        }
        resetRouteForm();
        await loadRoutes();
        await loadStudents();
    } catch (err) {
        showRouteMessage(err.message, true);
    } finally {
        if (btn) btn.disabled = false;
    }
}

function editRoute(id) {
    const route = routes.find(item => getRouteId(item) === String(id));
    if (!route) return;
    editingRouteId = id;
    document.getElementById("routeName").value = getRouteName(route);
    document.getElementById("routeNumber").value = getRouteNumber(route);
    const saveBtn = document.getElementById("saveRouteButton");
    const cancelBtn = document.getElementById("cancelEditButton");
    if (saveBtn) saveBtn.textContent = getText("Update Route", "روٹ تبدیل کریں");
    if (cancelBtn) cancelBtn.hidden = false;
    showPage("routes");
}

async function deleteRoute(id) {
    if (!confirm(getText("Are you sure you want to delete this route?", "کیا آپ واقعی یہ روٹ حذف کرنا چاہتے ہیں؟"))) return;
    try {
        await apiRequest(`${API_BASE}/routes/${encodeURIComponent(id)}`, { method: "DELETE" });
        if (String(selectedRouteId) === String(id)) handleRouteSelectionChange("");
        await loadRoutes();
        showRouteMessage(getText("Route deleted successfully.", "روٹ حذف ہوگیا۔"));
    } catch (err) {
        showRouteMessage(err.message, true);
    }
}

function resetRouteForm() {
    document.getElementById("routeForm")?.reset();
    editingRouteId = null;
    const saveBtn = document.getElementById("saveRouteButton");
    const cancelBtn = document.getElementById("cancelEditButton");
    if (saveBtn) saveBtn.textContent = getText("Add Route", "روٹ شامل کریں");
    if (cancelBtn) cancelBtn.hidden = true;
}

// ==========================================
// STUDENTS & RECENT ACTIVITY
// ==========================================

async function loadStudents() {
    try {
        const res = await apiRequest(`${API_BASE}/students`);
        students = getArrayResponse(res, "students");
        renderStudents();
        renderRecentActivity();
        renderQuickAttendanceStudents();
        const total = document.getElementById("totalStudents");
        if (total) total.textContent = students.length;
    } catch (err) {
        console.error("Load students error:", err);
    }
}

function renderStudents() {
    const container = document.getElementById("routeBoxesContainer");
    const count = document.getElementById("studentCount");
    const filterVal = document.getElementById("filterStudentsByRoute")?.value || "";
    const visibleStudents = filterVal ? students.filter(s => String(s.routeId) === String(filterVal)) : students;
    if (count) count.textContent = visibleStudents.length;
    if (!container) return;

    const visibleRoutes = filterVal ? routes.filter(r => getRouteId(r) === String(filterVal)) : routes;
    if (visibleRoutes.length === 0) {
        container.innerHTML = `<div style="background:#fbfbff; border:1px solid #e5e6f2; border-radius:14px; padding:24px; text-align:center;">${escapeHTML(getText("No bus routes found. Add a route in Routes Management first.", "کوئی بس روٹ موجود نہیں۔ پہلے روٹس سیکشن میں روٹ شامل کریں۔"))}</div>`;
        return;
    }

    container.innerHTML = visibleRoutes.map(route => {
        const rId = getRouteId(route);
        const rLabel = formatRouteLabel(route);
        const routeStudents = students.filter(s => String(s.routeId) === rId);

        const rowsHTML = routeStudents.length
            ? routeStudents.map((st, i) => {
                const v = vouchers.find(x => String(x.registrationNumber || "").toUpperCase() === String(st.registrationNumber || "").toUpperCase());
                const feeLabel = v ? (v.status === "Verified" ? "✅ Verified" : "⏳ Pending") : "—";
                return `
                    <tr>
                        <td>${i + 1}</td>
                        <td><strong>${escapeHTML(st.studentName || "-")}</strong></td>
                        <td>${escapeHTML(st.registrationNumber || "-")}</td>
                        <td>${escapeHTML(st.cnic || "-")}</td>
                        <td>${escapeHTML(st.department || "-")}</td>
                        <td>${escapeHTML(st.semester || "-")}</td>
                        <td>${escapeHTML(feeLabel)}</td>
                    </tr>
                `;
            }).join("")
            : `<tr><td colspan="7" style="text-align:center; color:#8589a3;">${escapeHTML(getText("No students saved in this route box yet.", "اس روٹ کے باکس میں ابھی تک کوئی طالب علم محفوظ نہیں ہوا۔"))}</td></tr>`;

        return `
            <div style="background:#ffffff; border:1.5px solid #d9d8f2; border-radius:14px; padding:18px; margin-bottom:16px;">
                <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px; margin-bottom:12px;">
                    <div>
                        <h3 style="margin:0; color:#303451;">🚌 ${escapeHTML(rLabel)}</h3>
                        <small style="color:#6d728f;">${escapeHTML(getText("Students in this route box:", "اس روٹ باکس کے طلبہ:"))} <strong>${routeStudents.length}</strong></small>
                    </div>
                    <button type="button" onclick="downloadRouteExcel('${escapeHTML(rId)}')" style="background:#21966b; color:#fff; border:none; padding:9px 15px; border-radius:9px; font-size:12px; font-weight:bold; cursor:pointer;">
                        ${escapeHTML(getText("📥 Route Excel (.xlsx)", "📥 روٹ ایکسل فائل"))}
                    </button>
                </div>
                <div class="table-responsive">
                    <table class="routes-table">
                        <thead>
                            <tr>
                                <th>No.</th>
                                <th>Student Name</th>
                                <th>Registration No.</th>
                                <th>CNIC</th>
                                <th>Department</th>
                                <th>Semester</th>
                                <th>Fee</th>
                            </tr>
                        </thead>
                        <tbody>${rowsHTML}</tbody>
                    </table>
                </div>
            </div>
        `;
    }).join("");
}

function renderRecentActivity() {
    const container = document.getElementById("recentActivityList");
    if (!container) return;
    if (students.length === 0) {
        container.className = "empty-state";
        container.innerHTML = `<span>📋</span><p>${escapeHTML(getText("No activity recorded yet.", "ابھی تک کوئی سرگرمی ریکارڈ نہیں ہوئی۔"))}</p>`;
        return;
    }
    container.className = "";
    const recent = [...students].reverse().slice(0, 5);
    container.innerHTML = recent.map(s => `
        <div style="display:flex; justify-content:space-between; align-items:center; padding:12px 15px; border-bottom:1px solid #e9eaf3; font-size:13px;">
            <div><strong>🪪 ${escapeHTML(s.studentName)}</strong> <span style="color:#8589a3;">(${escapeHTML(s.registrationNumber)})</span></div>
            <span style="background:#eeebff; color:#393477; padding:5px 11px; border-radius:15px; font-weight:bold; font-size:12px;">🚌 ${escapeHTML(s.routeName || "-")}</span>
        </div>
    `).join("");
}

// ==========================================
// STUDENT ID SCANNER
// ==========================================

function showScanMessage(message, isError = false) {
    const el = document.getElementById("studentScanMessage");
    if (!el) return;
    el.textContent = message;
    el.style.color = isError ? "#c0392b" : "#16834a";
}

function clearStudentCardSelection() {
    const input = document.getElementById("studentCardImage");
    const previewWrap = document.getElementById("studentCardPreviewContainer");
    const previewImg = document.getElementById("studentCardPreview");
    const scanBtn = document.getElementById("scanStudentCardButton");
    if (input) input.value = "";
    if (previewImg) previewImg.src = "";
    if (previewWrap) previewWrap.hidden = true;
    if (scanBtn) scanBtn.disabled = true;
    showScanMessage("");
}

function displayScanResults(result) {
    const resultBox = document.getElementById("studentScanResult");
    if (resultBox) resultBox.hidden = false;
    const st = result.student || result.extractedFields || {};

    const setVal = (id, v) => {
        const el = document.getElementById(id);
        if (el) el.value = v || "";
    };
    setVal("scannedStudentName", st.studentName || result.studentName);
    setVal("scannedRegistrationNumber", st.registrationNumber || result.registrationNumber);
    setVal("scannedCNICNumber", st.cnic || result.cnicNumber);
    setVal("scannedDepartment", st.department || result.department);
    setVal("scannedSemester", st.semester || result.semester);

    const conf = document.getElementById("studentScanConfidence");
    if (conf) conf.textContent = result.confidence !== undefined ? `${result.confidence}%` : "-";

    const ext = document.getElementById("studentExtractedText");
    if (ext) ext.value = result.extractedText || "";

    const alertEl = document.getElementById("scanMissingAlert");
    if (alertEl) {
        if (!result.success && result.message) {
            alertEl.hidden = false;
            alertEl.textContent = result.message;
        } else {
            alertEl.hidden = true;
            alertEl.textContent = "";
        }
    }
}

async function scanStudentCard(file, source = "upload") {
    if (isScanning) return;

    if (!selectedRouteId) {
        const msg = getText(
            "Please select your bus route first from the dropdown above!",
            "براہ کرم پہلے اوپر دی گئی فہرست سے اپنا بس روٹ منتخب کریں!"
        );
        showScanMessage(msg, true);
        setCameraMessage("scanner", msg, true);
        return;
    }

    if (!file) {
        showScanMessage(getText("Please select an ID card image.", "کارڈ کی تصویر منتخب کریں۔"), true);
        return;
    }

    isScanning = true;
    const scanBtn = document.getElementById("scanStudentCardButton");
    const capBtn = document.getElementById("captureCardButton");
    if (scanBtn) scanBtn.disabled = true;
    if (capBtn) capBtn.disabled = true;

    const updateProgress = msg => {
        showScanMessage(msg, false);
        if (source === "camera") setCameraMessage("scanner", msg, false);
    };

    updateProgress(getText("⏳ Scanning card & saving automatically...", "⏳ کارڈ اسکین ہو رہا ہے اور خودکار محفوظ ہو رہا ہے..."));

    try {
        const { extractedText, confidence } = await runBrowserOCR(file, updateProgress);

        const response = await fetch(`${API_BASE}/scan-student-card`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ routeId: selectedRouteId, extractedText, confidence })
        });

        let result = {};
        try {
            result = await response.json();
        } catch {
            throw new Error("Invalid server response.");
        }

        if (!response.ok || !result.success) {
            if (result.extractedText || result.confidence !== undefined || result.message) {
                displayScanResults(result);
            }
            throw new Error(result.message || "Could not scan ID card.");
        }

        displayScanResults(result);
        showScanMessage(result.message, Boolean(result.alreadyExists));
        if (source === "camera") setCameraMessage("scanner", result.message, Boolean(result.alreadyExists));
        await loadStudents();
    } catch (err) {
        console.error("Student scan error:", err);
        showScanMessage(err.message, true);
        if (source === "camera") setCameraMessage("scanner", err.message, true);
    } finally {
        isScanning = false;
        if (scanBtn) {
            const fi = document.getElementById("studentCardImage");
            scanBtn.disabled = !fi?.files?.length;
        }
        if (capBtn) capBtn.disabled = false;
    }
}

// ==========================================
// VOUCHERS
// ==========================================

function clearVoucherImage() {
    const input = document.getElementById("voucherImageInput");
    const previewWrap = document.getElementById("voucherPreviewContainer");
    const previewImg = document.getElementById("voucherPreview");
    const btn = document.getElementById("scanVoucherButton");
    if (input) input.value = "";
    if (previewImg) previewImg.src = "";
    if (previewWrap) previewWrap.hidden = true;
    if (btn) btn.disabled = true;
}

async function loadVouchers() {
    try {
        const res = await apiRequest(`${API_BASE}/vouchers`);
        vouchers = getArrayResponse(res, "vouchers");
        renderVouchers();
        renderStudents();
        renderQuickAttendanceStudents();

        const verEl = document.getElementById("verifiedVouchers");
        const penEl = document.getElementById("pendingVerification");
        if (verEl) verEl.textContent = vouchers.filter(v => v.status === "Verified").length;
        if (penEl) penEl.textContent = vouchers.filter(v => v.status !== "Verified").length;
    } catch (err) {
        console.error("Load vouchers error:", err);
    }
}

function renderVouchers() {
    const tbody = document.getElementById("vouchersTableBody");
    const countEl = document.getElementById("voucherCount");
    if (countEl) countEl.textContent = vouchers.length;
    if (!tbody) return;

    if (vouchers.length === 0) {
        tbody.innerHTML = `<tr><td colspan="7">${escapeHTML(getText("No fee vouchers scanned yet.", "ابھی تک کوئی فیس واؤچر اسکین نہیں ہوا۔"))}</td></tr>`;
        return;
    }

    tbody.innerHTML = vouchers.map((v, idx) => {
        const isVer = v.status === "Verified";
        const badgeStyle = isVer
            ? "background:#e4f7ef; color:#21966b; padding:5px 10px; border-radius:12px; font-weight:bold; font-size:11px;"
            : "background:#fff0e8; color:#c86d2d; padding:5px 10px; border-radius:12px; font-weight:bold; font-size:11px;";

        return `
            <tr>
                <td>${idx + 1}</td>
                <td><strong>${escapeHTML(v.studentName)}</strong></td>
                <td>${escapeHTML(v.registrationNumber)}</td>
                <td>${escapeHTML(v.voucherNumber)}</td>
                <td>${escapeHTML(v.amount)}</td>
                <td><span style="${badgeStyle}">${escapeHTML(v.status)}</span></td>
                <td>
                    <button type="button" class="edit-route-button" onclick="toggleVoucherStatus(${Number(v.id)})">
                        ${isVer ? "Mark Pending" : "Verify Now"}
                    </button>
                </td>
            </tr>
        `;
    }).join("");
}

async function scanVoucherFile(file, source = "upload") {
    const msgEl = document.getElementById("voucherMessage");
    const btn = document.getElementById("scanVoucherButton");
    if (!file || isScanning) return;

    isScanning = true;
    if (btn) btn.disabled = true;

    const updateProgress = msg => {
        if (msgEl) {
            msgEl.style.color = "#5356a6";
            msgEl.textContent = msg;
        }
        if (source === "camera") setCameraMessage("voucher", msg, false);
    };

    updateProgress(getText("⏳ Scanning fee voucher...", "⏳ فیس واؤچر اسکین ہو رہا ہے..."));

    try {
        const { extractedText } = await runBrowserOCR(file, updateProgress);
        const response = await fetch(`${API_BASE}/scan-voucher`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ extractedText })
        });
        const result = await response.json();
        if (!response.ok || !result.success) {
            throw new Error(result.message || "Could not verify fee voucher.");
        }
        if (msgEl) {
            msgEl.style.color = "#16834a";
            msgEl.textContent = result.message;
        }
        if (source === "camera") setCameraMessage("voucher", result.message, false);
        if (source === "upload") clearVoucherImage();
        await loadVouchers();
    } catch (err) {
        if (msgEl) {
            msgEl.style.color = "#c0392b";
            msgEl.textContent = err.message;
        }
        if (source === "camera") setCameraMessage("voucher", err.message, true);
    } finally {
        isScanning = false;
        if (btn) {
            const inp = document.getElementById("voucherImageInput");
            btn.disabled = !inp?.files?.length;
        }
    }
}

async function toggleVoucherStatus(id) {
    try {
        await apiRequest(`${API_BASE}/vouchers/${id}/verify`, { method: "PUT" });
        await loadVouchers();
    } catch (err) {
        alert(err.message);
    }
}

// ==========================================
// ATTENDANCE
// ==========================================

async function loadAttendance() {
    try {
        const res = await apiRequest(`${API_BASE}/attendance`);
        todayAttendanceList = getArrayResponse(res, "attendance");
        const dateEl = document.getElementById("attendanceDateDisplay");
        if (dateEl && res.date) dateEl.textContent = `Date: ${res.date}`;
        const todayStat = document.getElementById("todayAttendance");
        if (todayStat) todayStat.textContent = todayAttendanceList.length;
        renderAttendance();
        renderQuickAttendanceStudents();
    } catch (err) {
        console.error("Load attendance error:", err);
    }
}

function renderAttendance() {
    const tbody = document.getElementById("attendanceTableBody");
    const countEl = document.getElementById("attendanceCount");
    if (countEl) countEl.textContent = todayAttendanceList.length;
    if (!tbody) return;

    if (todayAttendanceList.length === 0) {
        tbody.innerHTML = `<tr><td colspan="7">${escapeHTML(getText("No attendance marked today yet.", "آج ابھی تک کوئی حاضری درج نہیں ہوئی۔"))}</td></tr>`;
        return;
    }

    tbody.innerHTML = todayAttendanceList.map((rec, idx) => `
        <tr>
            <td>${idx + 1}</td>
            <td><strong>${escapeHTML(rec.studentName)}</strong></td>
            <td>${escapeHTML(rec.registrationNumber)}</td>
            <td>${escapeHTML(rec.routeName || "-")}</td>
            <td>${escapeHTML(rec.time || "-")}</td>
            <td><span style="background:#e4f7ef; color:#21966b; padding:4px 10px; border-radius:12px; font-weight:bold; font-size:11px;">${escapeHTML(rec.status || "Present")}</span></td>
            <td>${escapeHTML(rec.date || "-")}</td>
        </tr>
    `).join("");
}

function renderQuickAttendanceStudents() {
    const tbody = document.getElementById("quickAttendanceTableBody");
    if (!tbody) return;

    const list = selectedRouteId
        ? students.filter(s => String(s.routeId) === String(selectedRouteId))
        : students;

    if (list.length === 0) {
        tbody.innerHTML = `<tr><td colspan="7">${escapeHTML(getText("No students available for quick attendance.", "فوری حاضری کے لیے کوئی طالب علم موجود نہیں۔"))}</td></tr>`;
        return;
    }

    tbody.innerHTML = list.map((s, idx) => {
        const marked = todayAttendanceList.some(
            a => String(a.registrationNumber || "").toUpperCase() === String(s.registrationNumber || "").toUpperCase()
        );
        const v = vouchers.find(
            x => String(x.registrationNumber || "").toUpperCase() === String(s.registrationNumber || "").toUpperCase()
        );
        const feeStatus = v ? (v.status === "Verified" ? "✅ Verified" : "⏳ Pending") : "—";

        return `
            <tr>
                <td>${idx + 1}</td>
                <td><strong>${escapeHTML(s.studentName)}</strong></td>
                <td>${escapeHTML(s.registrationNumber)}</td>
                <td>${escapeHTML(s.semester || "-")}</td>
                <td>${escapeHTML(s.routeName || "-")}</td>
                <td>${escapeHTML(feeStatus)}</td>
                <td>
                    <button type="button" class="edit-route-button" ${marked ? "disabled" : ""} onclick="markStudentAttendance(${Number(s.id)})">
                        ${marked ? escapeHTML(getText("Present ✓", "حاضر ✓")) : escapeHTML(getText("Mark Present", "حاضری لگائیں"))}
                    </button>
                </td>
            </tr>
        `;
    }).join("");
}

async function markStudentAttendance(studentId) {
    const msgEl = document.getElementById("attendanceMessage");
    try {
        const res = await apiRequest(`${API_BASE}/attendance/mark`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ studentId, routeId: selectedRouteId || undefined })
        });
        if (msgEl) {
            msgEl.style.color = "#16834a";
            msgEl.textContent = res.message;
        }
        await loadAttendance();
    } catch (err) {
        if (msgEl) {
            msgEl.style.color = "#c0392b";
            msgEl.textContent = err.message;
        }
    }
}

async function scanAttendanceCard(file, source = "upload") {
    if (!file || isScanning) return;
    const msgEl = document.getElementById("attendanceMessage");
    isScanning = true;

    const updateProgress = msg => {
        if (msgEl) {
            msgEl.style.color = "#5356a6";
            msgEl.textContent = msg;
        }
        if (source === "camera") setCameraMessage("attendance", msg, false);
    };

    updateProgress(getText("⏳ Scanning ID card for attendance...", "⏳ حاضری کے لیے شناختی کارڈ اسکین ہو رہا ہے..."));

    try {
        const { extractedText } = await runBrowserOCR(file, updateProgress);
        const payload = { extractedText };
        if (selectedRouteId) payload.routeId = selectedRouteId;

        const response = await fetch(`${API_BASE}/attendance/scan`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload)
        });
        const result = await response.json();
        if (!response.ok || !result.success) {
            throw new Error(result.message || "Could not mark attendance from card.");
        }
        if (msgEl) {
            msgEl.style.color = "#16834a";
            msgEl.textContent = result.message;
        }
        if (source === "camera") setCameraMessage("attendance", result.message, false);
        await loadStudents();
        await loadAttendance();
    } catch (err) {
        if (msgEl) {
            msgEl.style.color = "#c0392b";
            msgEl.textContent = err.message;
        }
        if (source === "camera") setCameraMessage("attendance", err.message, true);
    } finally {
        isScanning = false;
    }
}

// ==========================================
// DOWNLOADS & CAMERA (MATCHED TO YOUR HTML)
// ==========================================

function downloadMasterExcel() {
    window.location.href = `${API_BASE}/export-excel`;
}

function downloadRouteExcel(routeId) {
    if (!routeId) return;
    window.location.href = `${API_BASE}/export-route-excel/${encodeURIComponent(routeId)}`;
}

function downloadAllRoutesZip() {
    window.location.href = `${API_BASE}/export-all-routes-zip`;
}

const cameraConfig = {
    scanner: {
        containerId: "cameraPreviewContainer",
        videoId: "studentCardVideo",
        canvasId: "studentCardCanvas",
        statusId: "cameraMessage",
        startBtnId: "startCameraButton",
        stopBtnId: "stopCameraButton",
        captureBtnId: "captureCardButton",
        onCapture: file => scanStudentCard(file, "camera")
    },
    voucher: {
        containerId: "voucherCameraContainer",
        videoId: "voucherVideo",
        canvasId: "voucherCanvas",
        statusId: "voucherCameraMessage",
        startBtnId: "startVoucherCameraButton",
        stopBtnId: "stopVoucherCameraButton",
        captureBtnId: "captureVoucherButton",
        onCapture: file => scanVoucherFile(file, "camera")
    },
    attendance: {
        containerId: "attendanceCameraContainer",
        videoId: "attendanceVideo",
        canvasId: "attendanceCanvas",
        statusId: "attendanceCameraMessage",
        startBtnId: "startAttendanceCameraButton",
        stopBtnId: "stopAttendanceCameraButton",
        captureBtnId: "captureAttendanceButton",
        onCapture: file => scanAttendanceCard(file, "camera")
    }
};

function setCameraMessage(mode, message, isError = false) {
    const cfg = cameraConfig[mode];
    if (!cfg) return;
    const el = document.getElementById(cfg.statusId);
    if (!el) return;
    el.textContent = message;
    el.style.color = isError ? "#c0392b" : "#16834a";
}

function stopCamera() {
    if (cameraStream) {
        cameraStream.getTracks().forEach(track => track.stop());
        cameraStream = null;
    }
    Object.keys(cameraConfig).forEach(mode => {
        const cfg = cameraConfig[mode];
        const wrap = document.getElementById(cfg.containerId);
        const video = document.getElementById(cfg.videoId);
        const startBtn = document.getElementById(cfg.startBtnId);
        const stopBtn = document.getElementById(cfg.stopBtnId);
        const capBtn = document.getElementById(cfg.captureBtnId);

        if (video) video.srcObject = null;
        if (wrap) wrap.hidden = true;
        if (startBtn) startBtn.hidden = false;
        if (stopBtn) stopBtn.hidden = true;
        if (capBtn) capBtn.hidden = true;
    });
    activeCameraMode = null;
}

async function startCamera(mode) {
    const cfg = cameraConfig[mode];
    if (!cfg) return;

    if (!navigator.mediaDevices?.getUserMedia) {
        setCameraMessage(mode, getText("Camera is not supported in this browser.", "اس براؤزر میں کیمرہ سپورٹ نہیں ہے۔"), true);
        return;
    }

    stopCamera();
    setCameraMessage(mode, getText("⏳ Opening camera...", "⏳ کیمرہ کھل رہا ہے..."), false);

    try {
        cameraStream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: { ideal: "environment" } },
            audio: false
        });
        activeCameraMode = mode;

        const wrap = document.getElementById(cfg.containerId);
        const video = document.getElementById(cfg.videoId);
        const startBtn = document.getElementById(cfg.startBtnId);
        const stopBtn = document.getElementById(cfg.stopBtnId);
        const capBtn = document.getElementById(cfg.captureBtnId);

        if (wrap) wrap.hidden = false;
        if (video) {
            video.srcObject = cameraStream;
            await video.play();
        }
        if (startBtn) startBtn.hidden = true;
        if (stopBtn) stopBtn.hidden = false;
        if (capBtn) capBtn.hidden = false;

        setCameraMessage(mode, getText("✅ Camera ready.", "✅ کیمرہ تیار ہے۔"), false);
    } catch (err) {
        setCameraMessage(mode, err.message || "Could not access camera.", true);
    }
}

function captureFromCamera(mode) {
    const cfg = cameraConfig[mode];
    if (!cfg) return;
    const video = document.getElementById(cfg.videoId);
    const canvas = document.getElementById(cfg.canvasId);
    if (!video || !canvas || !video.videoWidth) return;

    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

    canvas.toBlob(blob => {
        if (!blob) return;
        const file = new File([blob], `${mode}-capture.png`, { type: "image/png" });
        cfg.onCapture(file);
    }, "image/png");
}

// ==========================================
// SETTINGS & INIT
// ==========================================

async function loadSettings() {
    try {
        const res = await apiRequest(`${API_BASE}/settings`);
        const s = res.settings || {};
        const inst = document.getElementById("instituteNameInput");
        const conf = document.getElementById("minConfidenceInput");
        const req = document.getElementById("requirePaidVoucherInput");
        if (inst) inst.value = s.instituteName || "";
        if (conf) conf.value = s.minOcrConfidence ?? 30;
        if (req) req.checked = Boolean(s.requirePaidVoucherForAttendance);
    } catch (err) {
        console.error("Load settings error:", err);
    }
}

async function saveSettings(event) {
    event.preventDefault();
    const msgEl = document.getElementById("settingsMessage");
    try {
        const payload = {
            instituteName: document.getElementById("instituteNameInput")?.value?.trim(),
            minOcrConfidence: Number(document.getElementById("minConfidenceInput")?.value || 30),
            requirePaidVoucherForAttendance: Boolean(document.getElementById("requirePaidVoucherInput")?.checked)
        };
        const res = await apiRequest(`${API_BASE}/settings`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload)
        });
        if (msgEl) {
            msgEl.style.color = "#16834a";
            msgEl.textContent = res.message || "Settings saved.";
        }
    } catch (err) {
        if (msgEl) {
            msgEl.style.color = "#c0392b";
            msgEl.textContent = err.message;
        }
    }
}

document.addEventListener("DOMContentLoaded", async () => {
    document.querySelectorAll(".nav-link").forEach(link => {
        link.addEventListener("click", e => {
            e.preventDefault();
            showPage(link.dataset.page);
        });
    });

    document.querySelectorAll("[data-open-page]").forEach(btn => {
        btn.addEventListener("click", () => showPage(btn.dataset.openPage));
    });

    document.getElementById("languageToggle")?.addEventListener("click", () => {
        setLanguage(currentLanguage === "en" ? "ur" : "en");
    });

    document.getElementById("quickRouteSelect")?.addEventListener("change", e => handleRouteSelectionChange(e.target.value));
    document.getElementById("scannerRouteSelect")?.addEventListener("change", e => handleRouteSelectionChange(e.target.value));
    document.getElementById("filterStudentsByRoute")?.addEventListener("change", () => renderStudents());

    document.getElementById("routeForm")?.addEventListener("submit", saveRoute);
    document.getElementById("cancelEditButton")?.addEventListener("click", resetRouteForm);

    // Camera buttons
    document.getElementById("startCameraButton")?.addEventListener("click", () => startCamera("scanner"));
    document.getElementById("captureCardButton")?.addEventListener("click", () => captureFromCamera("scanner"));
    document.getElementById("stopCameraButton")?.addEventListener("click", stopCamera);

    document.getElementById("startVoucherCameraButton")?.addEventListener("click", () => startCamera("voucher"));
    document.getElementById("captureVoucherButton")?.addEventListener("click", () => captureFromCamera("voucher"));
    document.getElementById("stopVoucherCameraButton")?.addEventListener("click", stopCamera);

    document.getElementById("startAttendanceCameraButton")?.addEventListener("click", () => startCamera("attendance"));
    document.getElementById("captureAttendanceButton")?.addEventListener("click", () => captureFromCamera("attendance"));
    document.getElementById("stopAttendanceCameraButton")?.addEventListener("click", stopCamera);

    // Student card upload
    const cardInput = document.getElementById("studentCardImage");
    const scanCardBtn = document.getElementById("scanStudentCardButton");
    const cardPreviewWrap = document.getElementById("studentCardPreviewContainer");
    const cardPreviewImg = document.getElementById("studentCardPreview");

    cardInput?.addEventListener("change", () => {
        const file = cardInput.files?.[0];
        if (scanCardBtn) scanCardBtn.disabled = !file;
        if (file && cardPreviewImg && cardPreviewWrap) {
            cardPreviewImg.src = URL.createObjectURL(file);
            cardPreviewWrap.hidden = false;
        } else if (cardPreviewWrap) {
            cardPreviewWrap.hidden = true;
        }
    });

    scanCardBtn?.addEventListener("click", () => {
        const file = cardInput?.files?.[0];
        if (file) scanStudentCard(file, "upload");
    });

    document.getElementById("clearStudentCardButton")?.addEventListener("click", clearStudentCardSelection);

    // Voucher upload
    const voucherInput = document.getElementById("voucherImageInput");
    const scanVoucherBtn = document.getElementById("scanVoucherButton");
    const voucherPreviewWrap = document.getElementById("voucherPreviewContainer");
    const voucherPreviewImg = document.getElementById("voucherPreview");

    voucherInput?.addEventListener("change", () => {
        const file = voucherInput.files?.[0];
        if (scanVoucherBtn) scanVoucherBtn.disabled = !file;
        if (file && voucherPreviewImg && voucherPreviewWrap) {
            voucherPreviewImg.src = URL.createObjectURL(file);
            voucherPreviewWrap.hidden = false;
        } else if (voucherPreviewWrap) {
            voucherPreviewWrap.hidden = true;
        }
    });

    scanVoucherBtn?.addEventListener("click", () => {
        const file = voucherInput?.files?.[0];
        if (file) scanVoucherFile(file, "upload");
    });

    document.getElementById("clearVoucherButton")?.addEventListener("click", clearVoucherImage);

    // Attendance card upload
    const attInput = document.getElementById("attendanceCardInput");
    const scanAttBtn = document.getElementById("scanAttendanceButton");
    const attPreviewWrap = document.getElementById("attendancePreviewContainer");
    const attPreviewImg = document.getElementById("attendancePreview");

    attInput?.addEventListener("change", () => {
        const file = attInput.files?.[0];
        if (scanAttBtn) scanAttBtn.disabled = !file;
        if (file && attPreviewImg && attPreviewWrap) {
            attPreviewImg.src = URL.createObjectURL(file);
            attPreviewWrap.hidden = false;
        } else if (attPreviewWrap) {
            attPreviewWrap.hidden = true;
        }
    });

    scanAttBtn?.addEventListener("click", () => {
        const file = attInput?.files?.[0];
        if (file) scanAttendanceCard(file, "upload");
    });

    document.getElementById("clearAttendanceCardButton")?.addEventListener("click", () => {
        if (attInput) attInput.value = "";
        if (attPreviewImg) attPreviewImg.src = "";
        if (attPreviewWrap) attPreviewWrap.hidden = true;
        if (scanAttBtn) scanAttBtn.disabled = true;
    });

    document.getElementById("settingsForm")?.addEventListener("submit", saveSettings);

    setLanguage(currentLanguage);
    await Promise.all([loadRoutes(), loadStudents(), loadVouchers(), loadAttendance()]);
});