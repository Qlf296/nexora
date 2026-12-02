/**
 * ZARA Utrecht — Google Sheets Apps Script v6.9
 * Sheet ID : 1ikUvLkxX45taYpzC_Ams4BRWNjCelzfu6w9O742QT5Y
 *
 * Changes vs v6.8:
 *  - lockSchedule trigger moved: Saturday 16:00 → FRIDAY 16:00
 *  - Staff can only edit their own availability row (column B = badge match)
 *  - Schedule output columns are protected (admin/TL only)
 *  - Added unlockForAdmin() helper
 *
 * HOW TO DEPLOY:
 *  1. Open the Google Sheet → Extensions → Apps Script
 *  2. Replace ALL existing code with this file
 *  3. Run setupTriggers() ONCE manually to register the Friday 16:00 trigger
 *  4. Run setupProtections() ONCE to lock schedule columns
 *  5. Keep the sheet open for collaborators to see the lock banner
 */

// ─────────────────────────────────────────────────────────────────────────────
// CONFIG
// ─────────────────────────────────────────────────────────────────────────────
const CONFIG = {
  SHEET_ID:        "1ikUvLkxX45taYpzC_Ams4BRWNjCelzfu6w9O742QT5Y",
  SHEET_AVAIL:     "Availability",   // tab where staff fill their availability
  SHEET_SCHEDULE:  "Schedule",       // tab where the generated schedule is pasted
  SHEET_HISTORY:   "History",        // audit log tab
  BADGE_COL:        2,               // column B = badge number
  NAME_COL:         3,               // column C = name
  AVAIL_START_COL:  4,               // column D = Monday availability
  AVAIL_END_COL:   10,               // column J = Sunday availability
  SCHEDULE_LOCK_COL_START: 4,        // lock from column D onward on Schedule tab
  ADMIN_EMAIL:     "halimbelkacem27@gmail.com",
  LOCK_DAY:         5,               // 5 = Friday (1=Mon...7=Sun in Apps Script)
  LOCK_HOUR:       16,               // 16:00
  NOTIFICATION_EMAIL: "halimbelkacem27@gmail.com",
};

// ─────────────────────────────────────────────────────────────────────────────
// TRIGGER SETUP  — run this ONCE after deploying
// ─────────────────────────────────────────────────────────────────────────────
function setupTriggers() {
  // Remove all existing triggers to avoid duplicates
  ScriptApp.getProjectTriggers().forEach(t => ScriptApp.deleteTrigger(t));

  // ✅ FRIDAY 16:00 lock (was Saturday 16:00 in v6.8)
  ScriptApp.newTrigger("lockSchedule")
    .timeBased()
    .everyWeeks(1)
    .onWeekDay(ScriptApp.WeekDay.FRIDAY)
    .atHour(CONFIG.LOCK_HOUR)
    .create();

  // Sunday 09:00 — unlock for new week planning
  ScriptApp.newTrigger("unlockForPlanning")
    .timeBased()
    .everyWeeks(1)
    .onWeekDay(ScriptApp.WeekDay.SUNDAY)
    .atHour(9)
    .create();

  // On edit — enforce row-level permissions
  ScriptApp.newTrigger("onSheetEdit")
    .forSpreadsheet(SpreadsheetApp.getActiveSpreadsheet())
    .onEdit()
    .create();

  Logger.log("✓ Triggers configured: Friday 16:00 lock, Sunday 09:00 unlock, onEdit guard");
}

// ─────────────────────────────────────────────────────────────────────────────
// LOCK SCHEDULE — called automatically every Friday at 16:00
// ─────────────────────────────────────────────────────────────────────────────
function lockSchedule() {
  const ss = SpreadsheetApp.openById(CONFIG.SHEET_ID);
  const availSheet = ss.getSheetByName(CONFIG.SHEET_AVAIL);
  if (!availSheet) return;

  // Lock the entire availability range
  const lock = availSheet.getRange(
    2, CONFIG.AVAIL_START_COL,
    availSheet.getLastRow() - 1,
    CONFIG.AVAIL_END_COL - CONFIG.AVAIL_START_COL + 1
  );
  const protection = lock.protect().setDescription("Locked — Friday 16:00");
  protection.removeEditors(protection.getEditors());

  // Keep admin editable
  if (protection.canDomainEdit()) protection.setDomainEdit(false);
  protection.addEditor(CONFIG.ADMIN_EMAIL);

  // Log to history
  _log(ss, "LOCK", "Availability locked at Friday 16:00 — Week of " + _getMondayISO());

  // Send confirmation email (no accidental sends — only on actual trigger run)
  if (_isTriggeredRun()) {
    MailApp.sendEmail({
      to: CONFIG.NOTIFICATION_EMAIL,
      subject: "✅ ZARA Utrecht — Planning verrouillé",
      body: `Le planning de la semaine du ${_getMondayISO()} a été verrouillé le vendredi à 16h00.\n\nAucune modification n'est possible sauf par l'administrateur.\n\nNEXORA Auto-Scheduler v6.9`,
    });
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// UNLOCK FOR PLANNING — called automatically every Sunday at 09:00
// ─────────────────────────────────────────────────────────────────────────────
function unlockForPlanning() {
  const ss = SpreadsheetApp.openById(CONFIG.SHEET_ID);
  const availSheet = ss.getSheetByName(CONFIG.SHEET_AVAIL);
  if (!availSheet) return;

  // Remove all protections on the availability tab
  availSheet.getProtections(SpreadsheetApp.ProtectionType.RANGE)
    .forEach(p => p.remove());

  _log(ss, "UNLOCK", "Availability unlocked for new week — " + _getMondayISO(1));
}

// ─────────────────────────────────────────────────────────────────────────────
// ADMIN UNLOCK — run manually to override a lock
// ─────────────────────────────────────────────────────────────────────────────
function unlockForAdmin() {
  const ss = SpreadsheetApp.openById(CONFIG.SHEET_ID);
  const availSheet = ss.getSheetByName(CONFIG.SHEET_AVAIL);
  if (!availSheet) return;
  availSheet.getProtections(SpreadsheetApp.ProtectionType.RANGE)
    .forEach(p => p.remove());
  _log(ss, "ADMIN_UNLOCK", "Manual unlock by " + Session.getActiveUser().getEmail());
  SpreadsheetApp.getUi().alert("✅ Feuille déverrouillée par l'administrateur.");
}

// ─────────────────────────────────────────────────────────────────────────────
// ON EDIT — row-level permission guard
// Staff can only edit their own availability row (matched by badge in col B)
// ─────────────────────────────────────────────────────────────────────────────
function onSheetEdit(e) {
  if (!e) return;
  const sheet = e.range.getSheet();
  if (sheet.getName() !== CONFIG.SHEET_AVAIL) return;

  const editedRow = e.range.getRow();
  if (editedRow < 2) return; // header row

  // Check if the sheet is currently locked
  const protections = sheet.getProtections(SpreadsheetApp.ProtectionType.RANGE);
  if (protections.length > 0) {
    // Sheet is locked — revert the change
    e.range.setValue(e.oldValue || "");
    return;
  }

  // Identify the editor's badge from their email
  const editorEmail = Session.getActiveUser().getEmail();
  if (editorEmail === CONFIG.ADMIN_EMAIL) return; // admins can edit anything

  // Find the row that belongs to this editor
  const data = sheet.getDataRange().getValues();
  const editorBadge = _getBadgeForEmail(editorEmail, data);
  if (!editorBadge) return; // unknown user — allow (they'll be blocked by sheet-level perms)

  // Get the badge on the edited row
  const rowBadge = String(data[editedRow - 1][CONFIG.BADGE_COL - 1] || "").trim();
  if (rowBadge !== String(editorBadge).trim()) {
    // Editing someone else's row — revert
    e.range.setValue(e.oldValue || "");
    SpreadsheetApp.getActiveSpreadsheet()
      .toast("⚠️ Vous ne pouvez modifier que votre propre ligne.", "Accès refusé", 3);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// SETUP PROTECTIONS — run ONCE to protect Schedule output columns
// ─────────────────────────────────────────────────────────────────────────────
function setupProtections() {
  const ss = SpreadsheetApp.openById(CONFIG.SHEET_ID);
  const schedSheet = ss.getSheetByName(CONFIG.SHEET_SCHEDULE);
  if (!schedSheet) {
    Logger.log("Schedule sheet not found — skipping protection setup");
    return;
  }

  // Remove existing protections
  schedSheet.getProtections(SpreadsheetApp.ProtectionType.RANGE).forEach(p => p.remove());

  // Protect the schedule output range (all data columns)
  const prot = schedSheet.getRange(1, CONFIG.SCHEDULE_LOCK_COL_START, schedSheet.getMaxRows(),
    schedSheet.getMaxColumns() - CONFIG.SCHEDULE_LOCK_COL_START + 1)
    .protect()
    .setDescription("Schedule output — admin only");
  prot.removeEditors(prot.getEditors());
  if (prot.canDomainEdit()) prot.setDomainEdit(false);
  prot.addEditor(CONFIG.ADMIN_EMAIL);

  Logger.log("✓ Schedule tab protected — admin only: " + CONFIG.ADMIN_EMAIL);
}

// ─────────────────────────────────────────────────────────────────────────────
// EXPORT AVAILABILITY TO JSON — called by NEXORA server via web app URL
// Deploy as Web App: Execute as me, Anyone can access
// ─────────────────────────────────────────────────────────────────────────────
function doGet(e) {
  const ss = SpreadsheetApp.openById(CONFIG.SHEET_ID);
  const sheet = ss.getSheetByName(CONFIG.SHEET_AVAIL);
  if (!sheet) return _jsonResponse({ error: "Sheet not found" });

  const data = sheet.getDataRange().getValues();
  if (data.length < 2) return _jsonResponse({ employees: [] });

  const headers = data[0];
  const dayHeaders = headers.slice(CONFIG.AVAIL_START_COL - 1, CONFIG.AVAIL_END_COL);

  const employees = data.slice(1)
    .filter(row => row[CONFIG.BADGE_COL - 1]) // must have a badge
    .map(row => {
      const badge = String(row[CONFIG.BADGE_COL - 1]).trim();
      const name  = String(row[CONFIG.NAME_COL - 1]).trim();
      const avail = {};
      dayHeaders.forEach((day, i) => {
        const val = String(row[CONFIG.AVAIL_START_COL - 1 + i] || "").trim();
        avail[day] = val || "available";
      });
      return { badge, name, availability: avail };
    });

  return _jsonResponse({ employees, exportedAt: new Date().toISOString(), week: _getMondayISO() });
}

// ─────────────────────────────────────────────────────────────────────────────
// HELPERS
// ─────────────────────────────────────────────────────────────────────────────
function _getMondayISO(weeksAhead) {
  const now = new Date();
  const day = now.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  now.setDate(now.getDate() + diff + (weeksAhead || 0) * 7);
  return Utilities.formatDate(now, "UTC", "yyyy-MM-dd");
}

function _isTriggeredRun() {
  // Returns true when called from a time-driven trigger, not manually
  try {
    return Session.getActiveUser().getEmail() === "";
  } catch (_) {
    return true;
  }
}

function _getBadgeForEmail(email, sheetData) {
  // Look up badge from a hypothetical "Staff" tab or the data itself
  // Here we simply check if the email appears in column A (index 0)
  for (let i = 1; i < sheetData.length; i++) {
    if (String(sheetData[i][0]).toLowerCase() === email.toLowerCase()) {
      return String(sheetData[i][CONFIG.BADGE_COL - 1]).trim();
    }
  }
  return null;
}

function _log(ss, action, detail) {
  let hist = ss.getSheetByName(CONFIG.SHEET_HISTORY);
  if (!hist) {
    hist = ss.insertSheet(CONFIG.SHEET_HISTORY);
    hist.appendRow(["Timestamp", "Action", "User", "Detail"]);
  }
  hist.appendRow([
    new Date().toISOString(),
    action,
    Session.getActiveUser().getEmail() || "trigger",
    detail,
  ]);
}

function _jsonResponse(data) {
  return ContentService
    .createTextOutput(JSON.stringify(data))
    .setMimeType(ContentService.MimeType.JSON);
}
