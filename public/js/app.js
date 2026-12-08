"use strict";

// ==========================================
// STUDENT BUS ATTENDANCE SYSTEM
// Frontend JavaScript
// ==========================================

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

// ==========================================
// GENERAL HELPERS
// ==========================================

function escapeHTML(value) {
    return String(value ?? "").replace(/[&<>"']/g, character => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#039;"
    })[character]);
}

function getText(en, ur) {
    return currentLanguage === "ur" ? ur : en;
}

async function apiRequest(url, options = {}) {
    const response = await fetch(url, options);

    let result;
    try {
        result = await response.json();
    } catch {
        result = {};
    }

    if (!response.ok) {
        throw new Error(
            result.message ||
            result.error ||
            `Request failed (${response.status})`
        );
    }

    return result;
}

function getArrayResponse(response, key) {
    if (Array.isArray(response)) return response;
    if (Array.isArray(response[key])) return response[key];
    return [];
}

// ==========================================
// LANGUAGE
// ==========================================

function setLanguage(language) {
    currentLanguage = language === "ur" ? "ur" : "en";
    localStorage.setItem("dashboardLanguage", currentLanguage);

    document.documentElement.lang = currentLanguage;
    document.body.dir = currentLanguage === "ur" ? "rtl" : "ltr";

    document.querySelectorAll("[data-en][data-ur]").forEach(element => {
        const value = element.dataset[currentLanguage];
        if (value !== undefined) {
            element.textContent = value;
        }
    });

    document.querySelectorAll("[data-en-placeholder][data-ur-placeholder]")
        .forEach(element => {
            const value = currentLanguage === "ur"
                ? element.dataset.urPlaceholder
                : element.dataset.enPlaceholder;

            if (value !== undefined) {
                element.placeholder = value;
            }
        });

    const languageButton = document.getElementById("languageToggle");
    if (languageButton) {
        languageButton.textContent = currentLanguage === "ur" ? "English" : "اردو";
    }

    populateRouteDropdowns();
    updateSelectedRouteDisplay();
    renderRoutes();
    renderStudents();
    renderVouchers();
    renderAttendance();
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

// ==========================================
// PAGE NAVIGATION
// ==========================================

function showPage(pageName) {
    const page = pageMapping[pageName];
    if (!page) return;

    document.querySelectorAll(".page-section").forEach(section => {
        section.hidden = true;
    });

    const selectedPage = document.getElementById(page.id);
    if (selectedPage) selectedPage.hidden = false;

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
        loadStudents();
        loadVouchers();
        loadAttendance();
    }
    if (pageName === "settings") loadSettings();
    if (pageName === "scanner" || pageName === "attendance") updateSelectedRouteDisplay();
}

// ==========================================
// ROUTE MANAGEMENT & EASY SELECTOR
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
    return routes.find(route => getRouteId(route) === String(selectedRouteId));
}

function populateRouteDropdowns() {
    const quickSelect = document.getElementById("quickRouteSelect");
    const scannerSelect = document.getElementById("scannerRouteSelect");
    const filterSelect = document.getElementById("filterStudentsByRoute");

    const defaultOption = `<option value="">${escapeHTML(
        getText("-- Select Bus Route --", "-- بس روٹ منتخب کریں --")
    )}</option>`;

    const routeOptionsHTML = routes.map(route => {
        const id = escapeHTML(getRouteId(route));
        const label = escapeHTML(formatRouteLabel(route));
        return `<option value="${id}">${label}</option>`;
    }).join("");

    if (quickSelect) {
        quickSelect.innerHTML = defaultOption + routeOptionsHTML;
        quickSelect.value = selectedRouteId || "";
    }

    if (scannerSelect) {
        scannerSelect.innerHTML = defaultOption + routeOptionsHTML;
        scannerSelect.value = selectedRouteId || "";
    }

    if (filterSelect) {
        const prevFilter = filterSelect.value;
        const allOption = `<option value="">${escapeHTML(
            getText("All Routes", "تمام روٹس")
        )}</option>`;
        filterSelect.innerHTML = allOption + routeOptionsHTML;
        filterSelect.value = prevFilter;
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

    if (quickSelect && quickSelect.value !== selectedRouteId) {
        quickSelect.value = selectedRouteId;
    }
    if (scannerSelect && scannerSelect.value !== selectedRouteId) {
        scannerSelect.value = selectedRouteId;
    }

    updateSelectedRouteDisplay();
}

function updateSelectedRouteDisplay() {
    const route = findSelectedRoute();

    const dashboardRoute = document.getElementById("selectedRoute");
    const scannerRoute = document.getElementById("scannerSelectedRoute");
    const attendanceRoute = document.getElementById("attendanceSelectedRoute");

    const routeText = route
        ? "✅ " + formatRouteLabel(route)
        : getText(
            "No route selected — please choose a route first",
            "کوئی روٹ منتخب نہیں — پہلے روٹ منتخب کریں"
        );

    if (dashboardRoute) dashboardRoute.textContent = routeText;
    if (scannerRoute) scannerRoute.textContent = routeText;
    if (attendanceRoute) attendanceRoute.textContent = routeText;
}

async function loadRoutes() {
    try {
        const response = await apiRequest(`${API_BASE}/routes`);
        routes = getArrayResponse(response, "routes");

        if (
            selectedRouteId &&
            !routes.some(route => getRouteId(route) === String(selectedRouteId))
        ) {
            selectedRouteId = "";
            localStorage.removeItem("selectedBusRouteId");
        }

        populateRouteDropdowns();
        renderRoutes();
        renderStudents();
        updateSelectedRouteDisplay();
    } catch (error) {
        console.error("Load routes error:", error);
        showRouteMessage(error.message, true);
    }
}

function renderRoutes() {
    const tableBody = document.getElementById("routesTableBody");
    const count = document.getElementById("routeCount");

    if (count) count.textContent = routes.length;
    if (!tableBody) return;

    if (routes.length === 0) {
        tableBody.innerHTML = `
            <tr>
                <td colspan="5">
                    ${escapeHTML(getText(
                        "No routes found. Add your first bus route above.",
                        "کوئی روٹ موجود نہیں۔ اوپر نیا بس روٹ شامل کریں۔"
                    ))}
                </td>
            </tr>
        `;
        return;
    }

    tableBody.innerHTML = routes.map((route, index) => {
        const id = escapeHTML(getRouteId(route));
        const name = escapeHTML(getRouteName(route));
        const number = escapeHTML(getRouteNumber(route));
        const status = route.active === false ? "Inactive" : "Active";

        return `
            <tr>
                <td>${index + 1}</td>
                <td><strong>${name}</strong></td>
                <td>${number || "-"}</td>
                <td><span class="route-status">${escapeHTML(status)}</span></td>
                <td>
                    <div class="route-actions">
                        <button type="button" class="edit-route-button" onclick="editRoute('${id}')">
                            ${escapeHTML(getText("Edit", "تبدیل کریں"))}
                        </button>
                        <button type="button" class="delete-route-button" onclick="deleteRoute('${id}')">
                            ${escapeHTML(getText("Delete", "حذف کریں"))}
                        </button>
                    </div>
                </td>
            </tr>
        `;
    }).join("");
}

function showRouteMessage(message, isError = false) {
    const element = document.getElementById("routeMessage");
    if (!element) return;
    element.textContent = message;
    element.style.color = isError ? "#c0392b" : "#16834a";
}

async function saveRoute(event) {
    event.preventDefault();

    const name = document.getElementById("routeName").value.trim();
    const routeNumber = document.getElementById("routeNumber").value.trim();

    if (!name) {
        showRouteMessage(getText("Please enter route name.", "براہ کرم روٹ کا نام لکھیں۔"), true);
        return;
    }

    const button = document.getElementById("saveRouteButton");
    if (button) button.disabled = true;

    try {
        const payload = { name, routeNumber };

        if (editingRouteId !== null) {
            await apiRequest(`${API_BASE}/routes/${encodeURIComponent(editingRouteId)}`, {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(payload)
            });
            showRouteMessage(getText("Route updated successfully.", "روٹ کامیابی سے تبدیل ہوگیا۔"));
        } else {
            const res = await apiRequest(`${API_BASE}/routes`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(payload)
            });
            if (!selectedRouteId && res.route?.id) {
                handleRouteSelectionChange(res.route.id);
            }
            showRouteMessage(getText("Route added successfully.", "روٹ کامیابی سے شامل ہوگیا۔"));
        }

        resetRouteForm();
        await loadRoutes();
        await loadStudents();
    } catch (error) {
        showRouteMessage(error.message, true);
    } finally {
        if (button) button.disabled = false;
    }
}

function editRoute(id) {
    const route = routes.find(item => getRouteId(item) === String(id));
    if (!route) return;

    editingRouteId = id;
    document.getElementById("routeName").value = getRouteName(route);
    document.getElementById("routeNumber").value = getRouteNumber(route);

    const saveButton = document.getElementById("saveRouteButton");
    const cancelButton = document.getElementById("cancelEditButton");

    if (saveButton) saveButton.textContent = getText("Update Route", "روٹ تبدیل کریں");
    if (cancelButton) cancelButton.hidden = false;

    showRouteMessage(getText("Editing selected route.", "منتخب روٹ میں تبدیلی کریں۔"));
    showPage("routes");
}

async function deleteRoute(id) {
    const confirmed = confirm(
        getText("Are you sure you want to delete this route?", "کیا آپ واقعی یہ روٹ حذف کرنا چاہتے ہیں؟")
    );
    if (!confirmed) return;

    try {
        await apiRequest(`${API_BASE}/routes/${encodeURIComponent(id)}`, { method: "DELETE" });
        if (String(selectedRouteId) === String(id)) {
            handleRouteSelectionChange("");
        }
        await loadRoutes();
        showRouteMessage(getText("Route deleted successfully.", "روٹ حذف ہوگیا۔"));
    } catch (error) {
        showRouteMessage(error.message, true);
    }
}

function resetRouteForm() {
    const form = document.getElementById("routeForm");
    if (form) form.reset();

    editingRouteId = null;
    const saveButton = document.getElementById("saveRouteButton");
    const cancelButton = document.getElementById("cancelEditButton");

    if (saveButton) saveButton.textContent = getText("Add Route", "روٹ شامل کریں");
    if (cancelButton) cancelButton.hidden = true;
}

// ==========================================
// STUDENT RECORDS (ROUTE BOXES) & RECENT ACTIVITY
// ==========================================

async function loadStudents() {
    try {
        const response = await apiRequest(`${API_BASE}/students`);
        students = getArrayResponse(response, "students");

        renderStudents();
        renderRecentActivity();
        renderQuickAttendanceStudents();

        const total = document.getElementById("totalStudents");
        if (total) total.textContent = students.length;
    } catch (error) {
        console.error("Load students error:", error);
    }
}

function renderStudents() {
    const container = document.getElementById("routeBoxesContainer");
    const count = document.getElementById("studentCount");
    const filterSelect = document.getElementById("filterStudentsByRoute");

    const filterRouteId = filterSelect?.value || "";
    const visibleStudents = filterRouteId
        ? students.filter(s => String(s.routeId) === String(filterRouteId))
        : students;

    if (count) count.textContent = visibleStudents.length;
    if (!container) return;

    const visibleRoutes = filterRouteId
        ? routes.filter(r => getRouteId(r) === String(filterRouteId))
        : routes;

    if (visibleRoutes.length === 0) {
        container.innerHTML = `
            <div style="background:#fbfbff; border:1px solid #e5e6f2; border-radius:14px; padding:24px; text-align:center;">
                ${escapeHTML(getText(
                    "No bus routes found. Add a route in Routes Management first.",
                    "کوئی بس روٹ موجود نہیں۔ پہلے روٹس سیکشن میں روٹ شامل کریں۔"
                ))}
            </div>
        `;
        return;
    }

    container.innerHTML = visibleRoutes.map(route => {
        const rId = getRouteId(route);
        const rLabel = formatRouteLabel(route);
        const routeStudents = students.filter(s => String(s.routeId) === rId);

        const rowsHTML = routeStudents.length
            ? routeStudents.map((student, index) => {
                const voucher = vouchers.find(
                    v => String(v.registrationNumber || "").toUpperCase() ===
                         String(student.registrationNumber || "").toUpperCase()
                );
                const feeLabel = voucher
                    ? (voucher.status === "Verified" ? "✅ Verified" : "⏳ Pending")
                    : "—";

                return `
                    <tr>
                        <td>${index + 1}</td>
                        <td><strong>${escapeHTML(student.studentName || "-")}</strong></td>
                        <td>${escapeHTML(student.registrationNumber || "-")}</td>
                        <td>${escapeHTML(student.cnic || "-")}</td>
                        <td>${escapeHTML(student.department || "-")}</td>
                        <td>${escapeHTML(student.semester || "-")}</td>
                        <td>${escapeHTML(feeLabel)}</td>
                    </tr>
                `;
            }).join("")
            : `
                <tr>
                    <td colspan="7" style="text-align:center; color:#8589a3;">
                        ${escapeHTML(getText(
                            "No students saved in this route box yet.",
                            "اس روٹ کے باکس میں ابھی تک کوئی طالب علم محفوظ نہیں ہوا۔"
                        ))}
                    </td>
                </tr>
            `;

        return `
            <div style="background:#ffffff; border:1.5px solid #d9d8f2; border-radius:14px; padding:18px; box-shadow:0 4px 14px rgba(57,52,119,0.05);">
                <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px; margin-bottom:14px; padding-bottom:10px; border-bottom:1px solid #ececf7;">
                    <div>
                        <h3 style="margin:0; color:#303451;">🚌 ${escapeHTML(rLabel)}</h3>
                        <small style="color:#6d728f;">
                            ${escapeHTML(getText("Students in this route box:", "اس روٹ باکس کے طلبہ:"))} <strong>${routeStudents.length}</strong>
                        </small>
                    </div>

                    <button type="button"
                            onclick="downloadRouteExcel('${escapeHTML(rId)}')"
                            style="background:#21966b; color:#ffffff; border:none; padding:9px 15px; border-radius:9px; font-size:12px; font-weight:bold; cursor:pointer;">
                        ${escapeHTML(getText("📥 Route Excel (.xlsx)", "📥 روٹ ایکسل فائل"))}
                    </button>
                </div>

                <div class="table-responsive">
                    <table class="routes-table">
                        <thead>
                            <tr>
                                <th>${escapeHTML(getText("No.", "نمبر"))}</th>
                                <th>${escapeHTML(getText("Student Name", "نام"))}</th>
                                <th>${escapeHTML(getText("Registration No.", "رجسٹریشن نمبر"))}</th>
                                <th>${escapeHTML(getText("CNIC", "شناختی کارڈ"))}</th>
                                <th>${escapeHTML(getText("Department", "شعبہ"))}</th>
                                <th>${escapeHTML(getText("Semester", "سمسٹر"))}</th>
                                <th>${escapeHTML(getText("Fee", "فیس"))}</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${rowsHTML}
                        </tbody>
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
        container.innerHTML = `
            <span>📋</span>
            <p>${escapeHTML(getText("No activity recorded yet.", "ابھی تک کوئی سرگرمی ریکارڈ نہیں ہوئی۔"))}</p>
        `;
        return;
    }

    container.className = "";
    const recent = [...students].reverse().slice(0, 5);

    container.innerHTML = recent.map(s => `
        <div style="display:flex; justify-content:space-between; align-items:center;
                    padding:12px 15px; border-bottom:1px solid #e9eaf3; font-size:13px;">
            <div>
                <strong>🪪 ${escapeHTML(s.studentName)}</strong>
                <span style="color:#8589a3;"> (${escapeHTML(s.registrationNumber)} • ${escapeHTML(s.semester || "")})</span>
            </div>
            <span style="background:#eeebff; color:#393477; padding:5px 11px; border-radius:15px; font-weight:bold; font-size:12px;">
                🚌 ${escapeHTML(s.routeName || "-")}
            </span>
        </div>
    `).join("");
}

// ==========================================
// STUDENT ID SCANNER (AUTO-SAVE)
// ==========================================

function showScanMessage(message, isError = false) {
    const element = document.getElementById("studentScanMessage");
    if (!element) return;
    element.textContent = message;
    element.style.color = isError ? "#c0392b" : "#16834a";
}

function displayScanResults(result) {
    const resultBox = document.getElementById("studentScanResult");
    if (resultBox) resultBox.hidden = false;

    const student = result.student || result.extractedFields || {};

    const nameInput = document.getElementById("scannedStudentName");
    const registrationInput = document.getElementById("scannedRegistrationNumber");
    const cnicInput = document.getElementById("scannedCNICNumber");
    const departmentInput = document.getElementById("scannedDepartment");
    const semesterInput = document.getElementById("scannedSemester");
    const confidence = document.getElementById("studentScanConfidence");
    const extractedText = document.getElementById("studentExtractedText");
    const missingAlert = document.getElementById("scanMissingAlert");

    if (nameInput) nameInput.value = student.studentName || result.studentName || "";
    if (registrationInput) registrationInput.value = student.registrationNumber || result.registrationNumber || "";
    if (cnicInput) cnicInput.value = student.cnic || result.cnicNumber || "";
    if (departmentInput) departmentInput.value = student.department || result.department || "";
    if (semesterInput) semesterInput.value = student.semester || result.semester || "";

    if (confidence) {
        confidence.textContent = result.confidence !== undefined ? `${result.confidence}%` : "-";
    }
    if (extractedText) {
        extractedText.value = result.extractedText || "";
    }
    if (missingAlert) {
        if (!result.success && result.message) {
            missingAlert.hidden = false;
            missingAlert.textContent = result.message;
        } else {
            missingAlert.hidden = true;
            missingAlert.textContent = "";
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
    const scanButton = document.getElementById("scanStudentCardButton");
    const captureButton = document.getElementById("captureCardButton");
    if (scanButton) scanButton.disabled = true;
    if (captureButton) captureButton.disabled = true;

    const scanningMsg = getText("⏳ Scanning card & saving automatically...", "⏳ کارڈ اسکین ہو رہا ہے اور خودکار محفوظ ہو رہا ہے...");
    showScanMessage(scanningMsg);
    if (source === "camera") setCameraMessage("scanner", scanningMsg);

    const formData = new FormData();
    formData.append("image", file);
    formData.append("routeId", selectedRouteId);

    try {
        const response = await fetch(`${API_BASE}/scan-student-card`, { method: "POST", body: formData });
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
    } catch (error) {
        console.error("Student scan error:", error);
        showScanMessage(error.message, true);
        if (source === "camera") setCameraMessage("scanner", error.message, true);
    } finally {
        isScanning = false;
        if (scanButton) {
            const fileInput = document.getElementById("studentCardImage");
            scanButton.disabled = !fileInput?.files?.length;
        }
        if (captureButton) captureButton.disabled = false;
    }
}

// ==========================================
// FEE VOUCHER SCANNER & LIST
// ==========================================

async function loadVouchers() {
    try {
        const response = await apiRequest(`${API_BASE}/vouchers`);
        vouchers = getArrayResponse(response, "vouchers");

        renderVouchers();
        renderStudents();
        renderQuickAttendanceStudents();

        const verifiedCount = vouchers.filter(v => v.status === "Verified").length;
        const pendingCount = vouchers.filter(v => v.status !== "Verified").length;

        const verEl = document.getElementById("verifiedVouchers");
        const penEl = document.getElementById("pendingVerification");
        if (verEl) verEl.textContent = verifiedCount;
        if (penEl) penEl.textContent = pendingCount;
    } catch (error) {
        console.error("Load vouchers error:", error);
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

    const busyMsg = getText("⏳ Scanning fee voucher...", "⏳ فیس واؤچر اسکین ہو رہا ہے...");
    if (msgEl) {
        msgEl.style.color = "#5356a6";
        msgEl.textContent = busyMsg;
    }
    if (source === "camera") setCameraMessage("voucher", busyMsg, false);

    const formData = new FormData();
    formData.append("image", file);

    try {
        const response = await fetch(`${API_BASE}/scan-voucher`, { method: "POST", body: formData });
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
    } catch (error) {
        if (msgEl) {
            msgEl.style.color = "#c0392b";
            msgEl.textContent = error.message;
        }
        if (source === "camera") setCameraMessage("voucher", error.message, true);
    } finally {
        isScanning = false;
        if (btn) {
            const input = document.getElementById("voucherImageInput");
            btn.disabled = !input?.files?.length;
        }
    }
}

async function toggleVoucherStatus(id) {
    try {
        await apiRequest(`${API_BASE}/vouchers/${id}/verify`, { method: "PUT" });
        await loadVouchers();
    } catch (error) {
        alert(error.message);
    }
}

// ==========================================
// BUS ATTENDANCE MODULE
// ==========================================

async function loadAttendance() {
    try {
        const response = await apiRequest(`${API_BASE}/attendance`);
        todayAttendanceList = getArrayResponse(response, "attendance");

        const dateEl = document.getElementById("attendanceDateDisplay");
        if (dateEl && response.date) {
            dateEl.textContent = `Date: ${response.date}`;
        }

        const todayStat = document.getElementById("todayAttendance");
        if (todayStat) todayStat.textContent = todayAttendanceList.length;

        renderAttendance();
        renderQuickAttendanceStudents();
    } catch (error) {
        console.error("Load attendance error:", error);
    }
}

function renderAttendance() {
    const tbody = document.getElementById("attendanceTableBody");
    const countEl = document.getElementById("attendanceCount");
    if (countEl) countEl.textContent = todayAttendanceList.length;
    if (!tbody) return;

    if (todayAttendanceList.length === 0) {
        tbody.innerHTML = `<tr><td colspan="7">${escapeHTML(getText("No attendance marked today yet.", "آج ابھی تک کوئی حاضری نہیں لگی۔"))}</td></tr>`;
        return;
    }

    tbody.innerHTML = todayAttendanceList.map((rec, idx) => `
        <tr>
            <td>${idx + 1}</td>
            <td>${escapeHTML(rec.time || "-")}</td>
            <td><strong>${escapeHTML(rec.studentName)}</strong></td>
            <td>${escapeHTML(rec.registrationNumber)}</td>
            <td>${escapeHTML(rec.semester || "-")}</td>
            <td>${escapeHTML(rec.routeName || "-")}</td>
            <td><span class="route-status">${escapeHTML(rec.status || "Present")}</span></td>
        </tr>
    `).join("");
}

function renderQuickAttendanceStudents() {
    const tbody = document.getElementById("quickAttendanceStudentsBody");
    if (!tbody) return;

    if (students.length === 0) {
        tbody.innerHTML = `<tr><td colspan="7">${escapeHTML(getText("No registered students yet. Scan student ID cards first.", "ابھی تک کوئی طالب علم رجسٹرڈ نہیں۔"))}</td></tr>`;
        return;
    }

    tbody.innerHTML = students.map((s, idx) => {
        const isPresent = todayAttendanceList.some(
            a => String(a.registrationNumber).toUpperCase() === String(s.registrationNumber).toUpperCase()
        );
        const voucher = vouchers.find(
            v => String(v.registrationNumber).toUpperCase() === String(s.registrationNumber).toUpperCase()
        );
        const feeVerified = voucher && voucher.status === "Verified";

        return `
            <tr>
                <td>${idx + 1}</td>
                <td><strong>${escapeHTML(s.studentName)}</strong></td>
                <td>${escapeHTML(s.registrationNumber)}</td>
                <td>${escapeHTML(s.semester || "-")}</td>
                <td>${escapeHTML(s.routeName || "-")}</td>
                <td>
                    <span style="${feeVerified ? "color:#21966b; font-weight:bold;" : "color:#c86d2d;"}">
                        ${feeVerified ? "✅ Paid" : "⏳ Pending"}
                    </span>
                </td>
                <td>
                    ${
                        isPresent
                            ? `<span class="route-status">✓ Present</span>`
                            : `<button type="button" class="action-button" style="padding:7px 13px; font-size:12px;"
                                       onclick="markStudentPresent(${Number(s.id)})">
                                   ${escapeHTML(getText("Mark Present", "حاضر لگائیں"))}
                               </button>`
                    }
                </td>
            </tr>
        `;
    }).join("");
}

async function markStudentPresent(studentId) {
    const msgEl = document.getElementById("attendanceMessage");
    try {
        const res = await apiRequest(`${API_BASE}/attendance/mark`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ studentId, routeId: selectedRouteId })
        });
        if (msgEl) {
            msgEl.style.color = "#16834a";
            msgEl.textContent = res.message;
        }
        await loadAttendance();
    } catch (error) {
        if (msgEl) {
            msgEl.style.color = "#c0392b";
            msgEl.textContent = error.message;
        }
    }
}

async function scanAttendanceFile(file, source = "upload") {
    const msgEl = document.getElementById("attendanceMessage");
    const btn = document.getElementById("scanAttendanceButton");

    if (!file || isScanning) return;

    if (!selectedRouteId) {
        const msg = getText("Please select a bus route from Dashboard or Scanner first!", "پہلے ڈیش بورڈ یا اسکینر سے بس روٹ منتخب کریں!");
        if (msgEl) {
            msgEl.style.color = "#c0392b";
            msgEl.textContent = msg;
        }
        if (source === "camera") setCameraMessage("attendance", msg, true);
        return;
    }

    isScanning = true;
    if (btn) btn.disabled = true;

    const busyMsg = getText("⏳ Scanning card for attendance...", "⏳ حاضری کے لیے کارڈ اسکین ہو رہا ہے...");
    if (msgEl) {
        msgEl.style.color = "#5356a6";
        msgEl.textContent = busyMsg;
    }
    if (source === "camera") setCameraMessage("attendance", busyMsg, false);

    const formData = new FormData();
    formData.append("image", file);
    formData.append("routeId", selectedRouteId);

    try {
        const response = await fetch(`${API_BASE}/attendance/scan`, { method: "POST", body: formData });
        const result = await response.json();

        if (!response.ok || !result.success) {
            throw new Error(result.message || "Attendance scan failed.");
        }

        if (msgEl) {
            msgEl.style.color = "#16834a";
            msgEl.textContent = result.message;
        }
        if (source === "camera") setCameraMessage("attendance", result.message, false);

        if (source === "upload") clearAttendanceCardImage();
        await loadStudents();
        await loadAttendance();
    } catch (error) {
        if (msgEl) {
            msgEl.style.color = "#c0392b";
            msgEl.textContent = error.message;
        }
        if (source === "camera") setCameraMessage("attendance", error.message, true);
    } finally {
        isScanning = false;
        if (btn) {
            const input = document.getElementById("attendanceCardInput");
            btn.disabled = !input?.files?.length;
        }
    }
}

// ==========================================
// SETTINGS MODULE
// ==========================================

async function loadSettings() {
    try {
        const res = await apiRequest(`${API_BASE}/settings`);
        const s = res.settings || {};
        const instInput = document.getElementById("settingInstituteName");
        const confInput = document.getElementById("settingMinConfidence");
        const reqCheck = document.getElementById("settingRequireVoucher");
        const sideTitle = document.getElementById("sidebarInstituteName");

        if (instInput) instInput.value = s.instituteName || "Student Bus";
        if (confInput) confInput.value = s.minOcrConfidence || 30;
        if (reqCheck) reqCheck.checked = Boolean(s.requirePaidVoucherForAttendance);
        if (sideTitle && s.instituteName) sideTitle.textContent = s.instituteName;
    } catch (error) {
        console.error("Settings load error:", error);
    }
}

async function saveSettings(event) {
    event.preventDefault();
    const msgEl = document.getElementById("settingsMessage");

    const payload = {
        instituteName: document.getElementById("settingInstituteName")?.value.trim(),
        minOcrConfidence: Number(document.getElementById("settingMinConfidence")?.value),
        requirePaidVoucherForAttendance: Boolean(document.getElementById("settingRequireVoucher")?.checked)
    };

    try {
        const res = await apiRequest(`${API_BASE}/settings`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload)
        });
        if (msgEl) {
            msgEl.style.color = "#16834a";
            msgEl.textContent = res.message;
        }
        await loadSettings();
    } catch (error) {
        if (msgEl) {
            msgEl.style.color = "#c0392b";
            msgEl.textContent = error.message;
        }
    }
}

// ==========================================
// IMAGE PREVIEWS (SCANNER, VOUCHER, ATTENDANCE)
// ==========================================

function setupImagePreview(inputId, previewId, containerId, buttonId, messageSetter, readyText) {
    const input = document.getElementById(inputId);
    const preview = document.getElementById(previewId);
    const container = document.getElementById(containerId);
    const button = document.getElementById(buttonId);
    const file = input?.files?.[0];

    if (!file) {
        if (container) container.hidden = true;
        if (button) button.disabled = true;
        return;
    }

    if (preview) {
        if (preview.src && preview.src.startsWith("blob:")) URL.revokeObjectURL(preview.src);
        preview.src = URL.createObjectURL(file);
    }
    if (container) container.hidden = false;
    if (button) button.disabled = false;
    if (messageSetter) messageSetter(readyText, false);
}

function handleStudentImageSelection() {
    setupImagePreview(
        "studentCardImage",
        "studentCardPreview",
        "studentCardPreviewContainer",
        "scanStudentCardButton",
        showScanMessage,
        getText("Image selected. Click Scan & Auto-Save Image.", "تصویر منتخب ہوگئی۔ اب اسکین بٹن دبائیں۔")
    );
}

function clearStudentImage() {
    const fileInput = document.getElementById("studentCardImage");
    const preview = document.getElementById("studentCardPreview");
    const previewContainer = document.getElementById("studentCardPreviewContainer");
    const scanButton = document.getElementById("scanStudentCardButton");
    const resultBox = document.getElementById("studentScanResult");
    const missingAlert = document.getElementById("scanMissingAlert");

    if (fileInput) fileInput.value = "";
    if (preview) {
        if (preview.src.startsWith("blob:")) URL.revokeObjectURL(preview.src);
        preview.removeAttribute("src");
    }
    if (previewContainer) previewContainer.hidden = true;
    if (scanButton) scanButton.disabled = true;
    if (resultBox) resultBox.hidden = true;
    if (missingAlert) {
        missingAlert.hidden = true;
        missingAlert.textContent = "";
    }
    showScanMessage("");
}

function handleVoucherImageSelection() {
    setupImagePreview(
        "voucherImageInput",
        "voucherPreview",
        "voucherPreviewContainer",
        "scanVoucherButton",
        (txt, err) => {
            const el = document.getElementById("voucherMessage");
            if (el) {
                el.textContent = txt;
                el.style.color = err ? "#c0392b" : "#16834a";
            }
        },
        getText("Voucher image selected. Ready to verify.", "واؤچر کی تصویر منتخب ہوگئی۔")
    );
}

function clearVoucherImage() {
    const fileInput = document.getElementById("voucherImageInput");
    const preview = document.getElementById("voucherPreview");
    const container = document.getElementById("voucherPreviewContainer");
    const button = document.getElementById("scanVoucherButton");

    if (fileInput) fileInput.value = "";
    if (preview) {
        if (preview.src.startsWith("blob:")) URL.revokeObjectURL(preview.src);
        preview.removeAttribute("src");
    }
    if (container) container.hidden = true;
    if (button) button.disabled = true;
}

function handleAttendanceCardSelection() {
    setupImagePreview(
        "attendanceCardInput",
        "attendancePreview",
        "attendancePreviewContainer",
        "scanAttendanceButton",
        (txt, err) => {
            const el = document.getElementById("attendanceMessage");
            if (el) {
                el.textContent = txt;
                el.style.color = err ? "#c0392b" : "#16834a";
            }
        },
        getText("Card image selected. Ready to mark attendance.", "کارڈ کی تصویر منتخب ہوگئی۔")
    );
}

function clearAttendanceCardImage() {
    const fileInput = document.getElementById("attendanceCardInput");
    const preview = document.getElementById("attendancePreview");
    const container = document.getElementById("attendancePreviewContainer");
    const button = document.getElementById("scanAttendanceButton");

    if (fileInput) fileInput.value = "";
    if (preview) {
        if (preview.src.startsWith("blob:")) URL.revokeObjectURL(preview.src);
        preview.removeAttribute("src");
    }
    if (container) container.hidden = true;
    if (button) button.disabled = true;
}

// ==========================================
// SHARED LIVE CAMERA (SCANNER, VOUCHER, ATTENDANCE)
// ==========================================

const cameraConfig = {
    scanner: {
        containerId: "cameraPreviewContainer",
        videoId: "studentCardVideo",
        canvasId: "studentCardCanvas",
        startBtnId: "startCameraButton",
        captureBtnId: "captureCardButton",
        stopBtnId: "stopCameraButton",
        msgId: "cameraMessage",
        requiresRoute: true,
        onCapture: async file => scanStudentCard(file, "camera")
    },
    voucher: {
        containerId: "voucherCameraContainer",
        videoId: "voucherVideo",
        canvasId: "voucherCanvas",
        startBtnId: "startVoucherCameraButton",
        captureBtnId: "captureVoucherButton",
        stopBtnId: "stopVoucherCameraButton",
        msgId: "voucherCameraMessage",
        requiresRoute: false,
        onCapture: async file => scanVoucherFile(file, "camera")
    },
    attendance: {
        containerId: "attendanceCameraContainer",
        videoId: "attendanceVideo",
        canvasId: "attendanceCanvas",
        startBtnId: "startAttendanceCameraButton",
        captureBtnId: "captureAttendanceButton",
        stopBtnId: "stopAttendanceCameraButton",
        msgId: "attendanceCameraMessage",
        requiresRoute: true,
        onCapture: async file => scanAttendanceFile(file, "camera")
    }
};

function setCameraMessage(mode, message, isError = false) {
    const cfg = cameraConfig[mode];
    if (!cfg) return;
    const el = document.getElementById(cfg.msgId);
    if (!el) return;
    el.textContent = message;
    el.style.color = isError ? "#c0392b" : "#16834a";
}

function showCameraMessage(message, isError = false) {
    setCameraMessage("scanner", message, isError);
}

async function startCameraForMode(mode) {
    const cfg = cameraConfig[mode];
    if (!cfg) return;

    if (cfg.requiresRoute && !selectedRouteId) {
        setCameraMessage(
            mode,
            getText("Please select a bus route first!", "براہ کرم پہلے بس روٹ منتخب کریں!"),
            true
        );
        return;
    }

    if (!navigator.mediaDevices?.getUserMedia) {
        setCameraMessage(
            mode,
            getText("Camera is not supported by this browser.", "اس براؤزر میں کیمرہ دستیاب نہیں۔"),
            true
        );
        return;
    }

    stopCamera();

    try {
        cameraStream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: "environment" },
            audio: false
        });
        activeCameraMode = mode;

        const video = document.getElementById(cfg.videoId);
        const container = document.getElementById(cfg.containerId);

        video.srcObject = cameraStream;
        if (container) container.hidden = false;

        document.getElementById(cfg.startBtnId).hidden = true;
        document.getElementById(cfg.captureBtnId).hidden = false;
        document.getElementById(cfg.stopBtnId).hidden = false;

        setCameraMessage(
            mode,
            getText("Camera ready. Hold document clearly and tap Capture.", "کیمرہ تیار ہے۔ واضح تصویر لیں۔"),
            false
        );
    } catch {
        setCameraMessage(
            mode,
            getText("Unable to open camera. Please allow camera permission.", "کیمرہ نہیں کھل سکا۔ اجازت دیں۔"),
            true
        );
    }
}

function stopCamera() {
    if (cameraStream) {
        cameraStream.getTracks().forEach(track => track.stop());
        cameraStream = null;
    }

    Object.keys(cameraConfig).forEach(mode => {
        const cfg = cameraConfig[mode];
        const video = document.getElementById(cfg.videoId);
        if (video) {
            video.pause();
            video.srcObject = null;
        }
        const container = document.getElementById(cfg.containerId);
        const startBtn = document.getElementById(cfg.startBtnId);
        const captureBtn = document.getElementById(cfg.captureBtnId);
        const stopBtn = document.getElementById(cfg.stopBtnId);

        if (container) container.hidden = true;
        if (startBtn) startBtn.hidden = false;
        if (captureBtn) captureBtn.hidden = true;
        if (stopBtn) stopBtn.hidden = true;
    });

    activeCameraMode = null;
}

async function captureFromMode(mode) {
    const cfg = cameraConfig[mode];
    if (!cfg) return;

    const video = document.getElementById(cfg.videoId);
    const canvas = document.getElementById(cfg.canvasId);

    if (!video || !canvas || !video.videoWidth) {
        setCameraMessage(mode, getText("Camera is not ready yet.", "کیمرہ ابھی تیار نہیں ہے۔"), true);
        return;
    }

    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);

    canvas.toBlob(async blob => {
        if (!blob) {
            setCameraMessage(mode, getText("Could not capture image.", "تصویر نہیں لی جا سکی۔"), true);
            return;
        }
        const file = new File([blob], `${mode}-capture.jpg`, { type: "image/jpeg" });
        await cfg.onCapture(file);
    }, "image/jpeg", 0.95);
}

// Keep backward compatibility
async function startCamera() {
    return startCameraForMode("scanner");
}
async function captureStudentCard() {
    return captureFromMode("scanner");
}

function downloadExcelFile() {
    window.location.href = `${API_BASE}/export-excel`;
}

function downloadRouteExcel(routeId) {
    if (!routeId) return;
    window.location.href = `${API_BASE}/export-route-excel/${encodeURIComponent(routeId)}`;
}

function downloadAllRoutesZip() {
    window.location.href = `${API_BASE}/export-all-routes-zip`;
}

// ==========================================
// EVENT LISTENERS
// ==========================================

document.addEventListener("DOMContentLoaded", async () => {

    document.getElementById("languageToggle")?.addEventListener("click", () => {
        setLanguage(currentLanguage === "en" ? "ur" : "en");
    });

    document.querySelectorAll(".nav-link").forEach(link => {
        link.addEventListener("click", event => {
            event.preventDefault();
            showPage(link.dataset.page);
        });
    });

    document.querySelectorAll("[data-open-page]").forEach(button => {
        button.addEventListener("click", () => {
            showPage(button.dataset.openPage);
        });
    });

    // Route selectors
    document.getElementById("quickRouteSelect")
        ?.addEventListener("change", e => handleRouteSelectionChange(e.target.value));
    document.getElementById("scannerRouteSelect")
        ?.addEventListener("change", e => handleRouteSelectionChange(e.target.value));
    document.getElementById("filterStudentsByRoute")
        ?.addEventListener("change", renderStudents);

    // Route form
    document.getElementById("routeForm")?.addEventListener("submit", saveRoute);
    document.getElementById("cancelEditButton")?.addEventListener("click", resetRouteForm);

    // Student ID scanner (upload + live camera)
    document.getElementById("studentCardImage")?.addEventListener("change", handleStudentImageSelection);
    document.getElementById("scanStudentCardButton")?.addEventListener("click", () => {
        const file = document.getElementById("studentCardImage")?.files?.[0];
        scanStudentCard(file, "upload");
    });
    document.getElementById("clearStudentCardButton")?.addEventListener("click", clearStudentImage);
    document.getElementById("startCameraButton")?.addEventListener("click", () => startCameraForMode("scanner"));
    document.getElementById("captureCardButton")?.addEventListener("click", () => captureFromMode("scanner"));
    document.getElementById("stopCameraButton")?.addEventListener("click", stopCamera);

    // Fee Voucher scanner (upload + live camera)
    document.getElementById("voucherImageInput")?.addEventListener("change", handleVoucherImageSelection);
    document.getElementById("scanVoucherButton")?.addEventListener("click", () => {
        const file = document.getElementById("voucherImageInput")?.files?.[0];
        scanVoucherFile(file, "upload");
    });
    document.getElementById("clearVoucherButton")?.addEventListener("click", clearVoucherImage);
    document.getElementById("startVoucherCameraButton")?.addEventListener("click", () => startCameraForMode("voucher"));
    document.getElementById("captureVoucherButton")?.addEventListener("click", () => captureFromMode("voucher"));
    document.getElementById("stopVoucherCameraButton")?.addEventListener("click", stopCamera);

    // Attendance scanner (upload + live camera)
    document.getElementById("attendanceCardInput")?.addEventListener("change", handleAttendanceCardSelection);
    document.getElementById("scanAttendanceButton")?.addEventListener("click", () => {
        const file = document.getElementById("attendanceCardInput")?.files?.[0];
        scanAttendanceFile(file, "upload");
    });
    document.getElementById("clearAttendanceCardButton")?.addEventListener("click", clearAttendanceCardImage);
    document.getElementById("startAttendanceCameraButton")?.addEventListener("click", () => startCameraForMode("attendance"));
    document.getElementById("captureAttendanceButton")?.addEventListener("click", () => captureFromMode("attendance"));
    document.getElementById("stopAttendanceCameraButton")?.addEventListener("click", stopCamera);

    // Settings
    document.getElementById("settingsForm")?.addEventListener("submit", saveSettings);

    // Excel downloads
    document.getElementById("exportExcelButton")?.addEventListener("click", downloadExcelFile);
    document.getElementById("exportAllRoutesZipButton")?.addEventListener("click", downloadAllRoutesZip);

    // Initial load
    setLanguage(currentLanguage);
    await loadSettings();
    await loadRoutes();
    await loadVouchers();
    await loadStudents();
    await loadAttendance();
    showPage("dashboard");

});