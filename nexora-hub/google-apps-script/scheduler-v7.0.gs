/**
 * ZARA Utrecht — Google Sheets Apps Script v7.0
 * Sheet ID : 1ikUvLkxX45taYpzC_Ams4BRWNjCelzfu6w9O742QT5Y
 *
 * Changes vs v6.9:
 *  ✅ FIX 1 — lockSchedule() removes existing lock protections before creating a new one
 *             (prevents protection stacking when trigger fires twice)
 *  ✅ FIX 2 — onSheetEdit() only blocks edits when the WEEKLY lock (description contains
 *             "Friday 16:00") is active, not when the permanent Schedule protection exists
 *  ✅ FIX 3 — setupTriggers() only deletes THIS SCRIPT's triggers (by handler name),
 *             not all triggers on the spreadsheet
 *  ✅ FIX 4 — lockSchedule() checks MailApp.getRemainingDailyQuota() before sending email
 *  ✅ FIX 5 — doGet() wrapped in try/catch — always returns structured JSON, never a 500
 *  ✅ IMPROVEMENT — HTML email (more readable than plain text)
 *  ✅ IMPROVEMENT — TEST_MODE flag to test email logic without firing real emails
 *  ✅ IMPROVEMENT — _log() silently skips if History tab can't be created (no crash)
 *
 * HOW TO DEPLOY:
 *  1. Open the Google Sheet → Extensions → Apps Script
 *  2. Replace ALL existing code with this file
 *  3. Run setupTriggers() ONCE manually to register the Friday 16:00 trigger
 *  4. Run setupProtections() ONCE to lock schedule columns
 */

// ─────────────────────────────────────────────────────────────────────────────
// CONFIG
// ─────────────────────────────────────────────────────────────────────────────
const CONFIG = {
  SHEET_ID:        "1ikUvLkxX45taYpzC_Ams4BRWNjCelzfu6w9O742QT5Y",
  SHEET_AVAIL:     "Availability",
  SHEET_SCHEDULE:  "Schedule",
  SHEET_HISTORY:   "History",
  BADGE_COL:        2,               // column B = badge number
  NAME_COL:         3,               // column C = name
  EMAIL_COL:        1,               // column A = email address (used for row-level guard)
  AVAIL_START_COL:  4,               // column D = Monday availability
  AVAIL_END_COL:   10,               // column J = Sunday availability
  SCHEDULE_LOCK_COL_START: 4,
  ADMIN_EMAIL:     "halimbelkacem27@gmail.com",
  LOCK_DAY:         5,               // 5 = Friday
  LOCK_HOUR:       16,               // 16:00
  NOTIFICATION_EMAIL: "halimbelkacem27@gmail.com",
  LOCK_PROTECTION_DESC: "Locked — Friday 16:00",  // ← used to identify weekly locks vs permanent ones
  TEST_MODE:        false,           // set true to log emails instead of sending them
};

// ─────────────────────────────────────────────────────────────────────────────
// TRIGGER SETUP — run this ONCE after deploying
// ✅ FIX 3: only removes THIS SCRIPT's own triggers, not all triggers on the sheet
// ─────────────────────────────────────────────────────────────────────────────
const MANAGED_TRIGGERS = ["lockSchedule", "unlockForPlanning", "onSheetEdit"];

function setupTriggers() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();

  // Remove only the triggers managed by this script
  ScriptApp.getProjectTriggers().forEach(t => {
    if (MANAGED_TRIGGERS.includes(t.getHandlerFunction())) {
      ScriptApp.deleteTrigger(t);
    }
  });

  // Friday 16:00 — lock availability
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
    .forSpreadsheet(ss)
    .onEdit()
    .create();

  Logger.log("✓ Triggers configured: Friday 16:00 lock, Sunday 09:00 unlock, onEdit guard");
}

// ─────────────────────────────────────────────────────────────────────────────
// LOCK SCHEDULE — called automatically every Friday at 16:00
// ✅ FIX 1: clears existing weekly lock before creating a new one (no stacking)
// ✅ FIX 4: checks Gmail quota before sending
// ─────────────────────────────────────────────────────────────────────────────
function lockSchedule() {
  const ss = SpreadsheetApp.openById(CONFIG.SHEET_ID);
  const availSheet = ss.getSheetByName(CONFIG.SHEET_AVAIL);
  if (!availSheet) { Logger.log("ERROR: Availability sheet not found"); return; }

  // ✅ Remove any existing WEEKLY lock protections (avoid stacking)
  _removeWeeklyLocks(availSheet);

  // Create the new weekly lock
  const lock = availSheet.getRange(
    2, CONFIG.AVAIL_START_COL,
    availSheet.getLastRow() - 1,
    CONFIG.AVAIL_END_COL - CONFIG.AVAIL_START_COL + 1
  );
  const protection = lock.protect().setDescription(CONFIG.LOCK_PROTECTION_DESC);
  protection.removeEditors(protection.getEditors());
  if (protection.canDomainEdit()) protection.setDomainEdit(false);
  protection.addEditor(CONFIG.ADMIN_EMAIL);

  // Log to history
  _log(ss, "LOCK", "Availability locked — Week of " + _getMondayISO());

  // Send confirmation email
  if (_isTriggeredRun()) {
    // ✅ FIX 4: check quota before sending
    if (MailApp.getRemainingDailyQuota() < 1) {
      _log(ss, "EMAIL_SKIP", "Gmail daily quota exhausted — lock email not sent");
      Logger.log("WARNING: Gmail quota exhausted, lock email not sent");
      return;
    }

    const weekOf = _getMondayISO();
    if (CONFIG.TEST_MODE) {
      Logger.log("[TEST_MODE] Would send lock email for week of " + weekOf);
    } else {
      MailApp.sendEmail({
        to:       CONFIG.NOTIFICATION_EMAIL,
        subject:  "✅ ZARA Utrecht — Planning verrouillé (" + weekOf + ")",
        htmlBody: _buildLockEmail(weekOf),
      });
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// UNLOCK FOR PLANNING — called automatically every Sunday at 09:00
// ─────────────────────────────────────────────────────────────────────────────
function unlockForPlanning() {
  const ss = SpreadsheetApp.openById(CONFIG.SHEET_ID);
  const availSheet = ss.getSheetByName(CONFIG.SHEET_AVAIL);
  if (!availSheet) return;

  // Only remove WEEKLY lock protections, not permanent ones
  _removeWeeklyLocks(availSheet);

  _log(ss, "UNLOCK", "Availability unlocked for new week — " + _getMondayISO(1));
}

// ─────────────────────────────────────────────────────────────────────────────
// ADMIN UNLOCK — run manually to override a lock mid-week
// ─────────────────────────────────────────────────────────────────────────────
function unlockForAdmin() {
  const ss = SpreadsheetApp.openById(CONFIG.SHEET_ID);
  const availSheet = ss.getSheetByName(CONFIG.SHEET_AVAIL);
  if (!availSheet) return;
  _removeWeeklyLocks(availSheet);
  _log(ss, "ADMIN_UNLOCK", "Manual unlock by " + Session.getActiveUser().getEmail());
  SpreadsheetApp.getUi().alert("✅ Feuille déverrouillée par l'administrateur.");
}

// ─────────────────────────────────────────────────────────────────────────────
// ON EDIT — row-level permission guard
// ✅ FIX 2: only blocks when the WEEKLY lock is active (not the permanent Schedule protection)
// ─────────────────────────────────────────────────────────────────────────────
function onSheetEdit(e) {
  if (!e) return;
  const sheet = e.range.getSheet();
  if (sheet.getName() !== CONFIG.SHEET_AVAIL) return;

  const editedRow = e.range.getRow();
  if (editedRow < 2) return; // header row

  // ✅ Check only for WEEKLY locks (description = "Locked — Friday 16:00")
  const isWeeklyLocked = sheet
    .getProtections(SpreadsheetApp.ProtectionType.RANGE)
    .some(p => p.getDescription() === CONFIG.LOCK_PROTECTION_DESC);

  if (isWeeklyLocked) {
    e.range.setValue(e.oldValue !== undefined ? e.oldValue : "");
    SpreadsheetApp.getActiveSpreadsheet()
      .toast("🔒 Planning verrouillé jusqu'à dimanche 09h00.", "Accès refusé", 4);
    return;
  }

  // Row-level guard: staff can only edit their own row
  const editorEmail = Session.getActiveUser().getEmail();
  if (editorEmail === CONFIG.ADMIN_EMAIL) return; // admin = full access

  const data = sheet.getDataRange().getValues();
  const editorBadge = _getBadgeForEmail(editorEmail, data);
  if (!editorBadge) return; // unknown user — fall through to sheet-level perms

  const rowBadge = String(data[editedRow - 1][CONFIG.BADGE_COL - 1] || "").trim();
  if (rowBadge !== String(editorBadge).trim()) {
    e.range.setValue(e.oldValue !== undefined ? e.oldValue : "");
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

  // Remove existing protections on Schedule tab
  schedSheet.getProtections(SpreadsheetApp.ProtectionType.RANGE).forEach(p => p.remove());

  const numCols = schedSheet.getMaxColumns() - CONFIG.SCHEDULE_LOCK_COL_START + 1;
  const prot = schedSheet
    .getRange(1, CONFIG.SCHEDULE_LOCK_COL_START, schedSheet.getMaxRows(), numCols)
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
// ✅ FIX 5: wrapped in try/catch — always returns structured JSON
// ─────────────────────────────────────────────────────────────────────────────
function doGet(e) {
  try {
    const ss = SpreadsheetApp.openById(CONFIG.SHEET_ID);
    const sheet = ss.getSheetByName(CONFIG.SHEET_AVAIL);
    if (!sheet) return _jsonResponse({ error: "Sheet not found" });

    const data = sheet.getDataRange().getValues();
    if (data.length < 2) return _jsonResponse({ employees: [], week: _getMondayISO() });

    const headers = data[0];
    const dayHeaders = headers.slice(CONFIG.AVAIL_START_COL - 1, CONFIG.AVAIL_END_COL);

    const employees = data.slice(1)
      .filter(row => row[CONFIG.BADGE_COL - 1])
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

    return _jsonResponse({
      employees,
      count:      employees.length,
      exportedAt: new Date().toISOString(),
      week:       _getMondayISO(),
    });

  } catch (err) {
    // ✅ Always return JSON — never expose a raw 500
    return _jsonResponse({ error: err.message, stack: err.stack });
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// HELPERS
// ─────────────────────────────────────────────────────────────────────────────

/** Remove only the weekly-lock protections (description = CONFIG.LOCK_PROTECTION_DESC) */
function _removeWeeklyLocks(sheet) {
  sheet
    .getProtections(SpreadsheetApp.ProtectionType.RANGE)
    .filter(p => p.getDescription() === CONFIG.LOCK_PROTECTION_DESC)
    .forEach(p => p.remove());
}

/** Returns ISO date of the Monday of the current (or +weeksAhead) week */
function _getMondayISO(weeksAhead) {
  const now  = new Date();
  const day  = now.getDay();                      // 0=Sun, 1=Mon...6=Sat
  const diff = day === 0 ? -6 : 1 - day;         // offset to Monday
  now.setDate(now.getDate() + diff + (weeksAhead || 0) * 7);
  return Utilities.formatDate(now, "UTC", "yyyy-MM-dd");
}

/** Returns true when called from a time-driven trigger (not manually) */
function _isTriggeredRun() {
  try {
    return Session.getActiveUser().getEmail() === "";
  } catch (_) {
    return true;
  }
}

/**
 * Find the badge for a given email address.
 * Expects column A (index 0) of Availability sheet to contain the staff email.
 * Returns the badge string from column B, or null if not found.
 */
function _getBadgeForEmail(email, sheetData) {
  for (let i = 1; i < sheetData.length; i++) {
    if (String(sheetData[i][CONFIG.EMAIL_COL - 1]).toLowerCase() === email.toLowerCase()) {
      return String(sheetData[i][CONFIG.BADGE_COL - 1]).trim();
    }
  }
  return null;
}

/** Append a row to the History audit log (creates the tab if missing) */
function _log(ss, action, detail) {
  try {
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
  } catch (err) {
    Logger.log("_log failed: " + err.message);
  }
}

/** Build the HTML lock confirmation email */
function _buildLockEmail(weekOf) {
  return `
  <div style="font-family:Arial,sans-serif;max-width:480px;margin:0 auto;">
    <div style="background:#1a1a2e;padding:20px 24px;border-radius:8px 8px 0 0;">
      <h2 style="color:#fff;margin:0;font-size:18px;">🔒 Planning verrouillé</h2>
      <p style="color:#aaa;margin:4px 0 0;font-size:13px;">ZARA Utrecht · NEXORA Auto-Scheduler v7.0</p>
    </div>
    <div style="background:#f9f9f9;padding:20px 24px;border:1px solid #e0e0e0;border-top:none;border-radius:0 0 8px 8px;">
      <p style="margin:0 0 12px;">Le planning de la semaine du <strong>${weekOf}</strong> a été verrouillé automatiquement le <strong>vendredi à 16h00</strong>.</p>
      <p style="margin:0 0 12px;color:#555;">Aucune modification n'est possible jusqu'au <strong>dimanche à 09h00</strong>.</p>
      <p style="margin:0;color:#555;">En cas d'urgence, contactez l'administrateur ou utilisez <code>unlockForAdmin()</code> dans Apps Script.</p>
    </div>
  </div>`;
}

/** Wrap any object as a JSON ContentService response */
function _jsonResponse(data) {
  return ContentService
    .createTextOutput(JSON.stringify(data))
    .setMimeType(ContentService.MimeType.JSON);
}
