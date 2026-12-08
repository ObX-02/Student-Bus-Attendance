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

async function runBrowserOCR(file, statusCallback) {
    if (!window.Tesseract) {
        throw new Error("Tesseract OCR library failed to load. Check internet connection.");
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
                    getText(
                        `⏳ Reading text... ${pct}%`,
                        `⏳ متن پڑھا جا رہا ہے... ${pct}%`
                    )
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
    renderQuickAttendanceStudents();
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
        renderQuickAttendanceStudents();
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

    const updateProgress = msg => {
        showScanMessage(msg);
        if (source === "camera") setCameraMessage("scanner", msg);
    };

    updateProgress(getText("⏳ Scanning card & saving automatically...", "⏳ کارڈ اسکین ہو رہا ہے اور خودکار محفوظ ہو رہا ہے..."));

    try {
        const { extractedText, confidence } = await runBrowserOCR(file, updateProgress);

        const response = await fetch(`${API_BASE}/scan-student-card`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                routeId: selectedRouteId,
                extractedText,
                confidence
            })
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

function clearVoucherImage() {
    const input = document.getElementById("voucherImageInput");
    const preview = document.getElementById("voucherPreviewImage");
    const btn = document.getElementById("scanVoucherButton");
    if (input) input.value = "";
    if (preview) {
        preview.src = "";
        preview.hidden = true;
    }
    if (btn) btn.disabled = true;
}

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

    const filteredStudents = selectedRouteId
        ? students.filter(s => String(s.routeId) === String(selectedRouteId))
        : students;

    if (filteredStudents.length === 0) {
        tbody.innerHTML = `<tr><td colspan="5">${escapeHTML(getText("No students available for quick attendance.", "فوری حاضری کے لیے کوئی طالب علم موجود نہیں۔"))}</td></tr>`;
        return;
    }

    tbody.innerHTML = filteredStudents.map((s, idx) => {
        const alreadyMarked = todayAttendanceList.some(
            a => String(a.registrationNumber || "").toUpperCase() ===
                 String(s.registrationNumber || "").toUpperCase()
        );

        return `
            <tr>
                <td>${idx + 1}</td>
                <td><strong>${escapeHTML(s.studentName)}</strong></td>
                <td>${escapeHTML(s.registrationNumber)}</td>
                <td>${escapeHTML(s.routeName || "-")}</td>
                <td>
                    <button type="button"
                            class="edit-route-button"
                            ${alreadyMarked ? "disabled" : ""}
                            onclick="markStudentAttendance(${Number(s.id)})">
                        ${alreadyMarked
                            ? escapeHTML(getText("Present ✓", "حاضر ✓"))
                            : escapeHTML(getText("Mark Present", "حاضری لگائیں"))}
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
            body: JSON.stringify({
                studentId,
                routeId: selectedRouteId || undefined
            })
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
    } catch (error) {
        if (msgEl) {
            msgEl.style.color = "#c0392b";
            msgEl.textContent = error.message;
        }
        if (source === "camera") setCameraMessage("attendance", error.message, true);
    } finally {
        isScanning = false;
    }
}

// ==========================================
// EXCEL & ZIP DOWNLOADS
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

// ==========================================
// CAMERA HELPERS
// ==========================================

const cameraConfig = {
    scanner: {
        videoId: "scannerVideo",
        canvasId: "scannerCanvas",
        statusId: "scannerCameraStatus",
        startBtnId: "startScannerCameraButton",
        stopBtnId: "stopScannerCameraButton",
        captureBtnId: "captureCardButton",
        onCapture: file => scanStudentCard(file, "camera")
    },
    voucher: {
        videoId: "voucherVideo",
        canvasId: "voucherCanvas",
        statusId: "voucherCameraStatus",
        startBtnId: "startVoucherCameraButton",
        stopBtnId: "stopVoucherCameraButton",
        captureBtnId: "captureVoucherButton",
        onCapture: file => scanVoucherFile(file, "camera")
    },
    attendance: {
        videoId: "attendanceVideo",
        canvasId: "attendanceCanvas",
        statusId: "attendanceCameraStatus",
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
        const video = document.getElementById(cfg.videoId);
        const startBtn = document.getElementById(cfg.startBtnId);
        const stopBtn = document.getElementById(cfg.stopBtnId);
        const capBtn = document.getElementById(cfg.captureBtnId);
        if (video) {
            video.srcObject = null;
            video.hidden = true;
        }
        if (startBtn) startBtn.disabled = false;
        if (stopBtn) stopBtn.disabled = true;
        if (capBtn) capBtn.disabled = true;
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
    try {
        cameraStream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: { ideal: "environment" } },
            audio: false
        });
        activeCameraMode = mode;

        const video = document.getElementById(cfg.videoId);
        const startBtn = document.getElementById(cfg.startBtnId);
        const stopBtn = document.getElementById(cfg.stopBtnId);
        const capBtn = document.getElementById(cfg.captureBtnId);

        if (video) {
            video.srcObject = cameraStream;
            video.hidden = false;
            await video.play();
        }
        if (startBtn) startBtn.disabled = true;
        if (stopBtn) stopBtn.disabled = false;
        if (capBtn) capBtn.disabled = false;

        setCameraMessage(mode, getText("Camera ready.", "کیمرہ تیار ہے۔"), false);
    } catch (error) {
        setCameraMessage(mode, error.message || "Could not access camera.", true);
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
// SETTINGS
// ==========================================

async function loadSettings() {
    try {
        const res = await apiRequest(`${API_BASE}/settings`);
        const s = res.settings || {};
        const instInput = document.getElementById("instituteNameInput");
        const confInput = document.getElementById("minConfidenceInput");
        const reqCheck = document.getElementById("requirePaidVoucherInput");
        if (instInput) instInput.value = s.instituteName || "";
        if (confInput) confInput.value = s.minOcrConfidence ?? 30;
        if (reqCheck) reqCheck.checked = Boolean(s.requirePaidVoucherForAttendance);
    } catch (error) {
        console.error("Load settings error:", error);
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
    } catch (error) {
        if (msgEl) {
            msgEl.style.color = "#c0392b";
            msgEl.textContent = error.message;
        }
    }
}

// ==========================================
// INITIALIZATION & EVENT BINDINGS
// ==========================================

document.addEventListener("DOMContentLoaded", async () => {
    document.querySelectorAll(".nav-link").forEach(link => {
        link.addEventListener("click", e => {
            e.preventDefault();
            showPage(link.dataset.page);
        });
    });

    const langBtn = document.getElementById("languageToggle");
    if (langBtn) {
        langBtn.addEventListener("click", () => {
            setLanguage(currentLanguage === "en" ? "ur" : "en");
        });
    }

    const quickSelect = document.getElementById("quickRouteSelect");
    if (quickSelect) {
        quickSelect.addEventListener("change", e => handleRouteSelectionChange(e.target.value));
    }

    const scannerSelect = document.getElementById("scannerRouteSelect");
    if (scannerSelect) {
        scannerSelect.addEventListener("change", e => handleRouteSelectionChange(e.target.value));
    }

    const filterSelect = document.getElementById("filterStudentsByRoute");
    if (filterSelect) {
        filterSelect.addEventListener("change", () => renderStudents());
    }

    const routeForm = document.getElementById("routeForm");
    if (routeForm) {
        routeForm.addEventListener("submit", saveRoute);
    }

    const cancelEditBtn = document.getElementById("cancelEditButton");
    if (cancelEditBtn) {
        cancelEditBtn.addEventListener("click", resetRouteForm);
    }

    const cardInput = document.getElementById("studentCardImage");
    const scanCardBtn = document.getElementById("scanStudentCardButton");
    const cardPreview = document.getElementById("studentCardPreview");

    if (cardInput) {
        cardInput.addEventListener("change", () => {
            const file = cardInput.files?.[0];
            if (scanCardBtn) scanCardBtn.disabled = !file;
            if (cardPreview) {
                if (file) {
                    cardPreview.src = URL.createObjectURL(file);
                    cardPreview.hidden = false;
                } else {
                    cardPreview.hidden = true;
                }
            }
        });
    }

    if (scanCardBtn) {
        scanCardBtn.addEventListener("click", () => {
            const file = cardInput?.files?.[0];
            if (file) scanStudentCard(file, "upload");
        });
    }

    const voucherInput = document.getElementById("voucherImageInput");
    const scanVoucherBtn = document.getElementById("scanVoucherButton");
    const voucherPreview = document.getElementById("voucherPreviewImage");

    if (voucherInput) {
        voucherInput.addEventListener("change", () => {
            const file = voucherInput.files?.[0];
            if (scanVoucherBtn) scanVoucherBtn.disabled = !file;
            if (voucherPreview) {
                if (file) {
                    voucherPreview.src = URL.createObjectURL(file);
                    voucherPreview.hidden = false;
                } else {
                    voucherPreview.hidden = true;
                }
            }
        });
    }

    if (scanVoucherBtn) {
        scanVoucherBtn.addEventListener("click", () => {
            const file = voucherInput?.files?.[0];
            if (file) scanVoucherFile(file, "upload");
        });
    }

    const attendanceInput = document.getElementById("attendanceCardInput");
    const scanAttendanceBtn = document.getElementById("scanAttendanceCardButton");
    if (scanAttendanceBtn) {
        scanAttendanceBtn.addEventListener("click", () => {
            const file = attendanceInput?.files?.[0];
            if (file) scanAttendanceCard(file, "upload");
        });
    }

    const settingsForm = document.getElementById("settingsForm");
    if (settingsForm) {
        settingsForm.addEventListener("submit", saveSettings);
    }

    setLanguage(currentLanguage);
    await Promise.all([
        loadRoutes(),
        loadStudents(),
        loadVouchers(),
        loadAttendance()
    ]);
});