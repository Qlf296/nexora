/**
 * ZARA Utrecht — Google Sheets Apps Script v7.3
 * Sheet ID : 1ikUvLkxX45taYpzC_Ams4BRWNjCelzfu6w9O742QT5Y
 *
 * ✅ v7.3 FIX CRITIQUE — getActiveSpreadsheet() → openById()
 *    Script standalone : getActiveSpreadsheet() retourne null → crash.
 *    Toutes les fonctions utilisent maintenant openById(CONFIG.SHEET_ID).
 *
 * STRUCTURE RÉELLE DE LA FEUILLE :
 *   Tab availability : "Sheet1"
 *   Tab planning     : "vaction plan"
 *   Colonne A        : badge
 *   Colonne B        : nom
 *   Colonne K (11)   : email
 *   Colonne D→J      : disponibilités lun→dim
 *   Données dès ligne 3 (lignes 1-2 = en-têtes)
 *
 * WORKFLOW :
 *   Lundi 09:00    → unlock + email à tout le staff avec le lien
 *   Lun→Ven 15:59  → chaque staff écrit ses indisponibilités sur SA ligne
 *   Vendredi 16:00 → lock automatique jusqu'au lundi suivant
 *
 * DEPLOY :
 *   1. Extensions → Apps Script → remplace TOUT → Save (Ctrl+S)
 *   2. Run setupTriggers()    ONCE
 *   3. Run setupProtections() ONCE
 *   4. Pour tester l'email   → run sendWeeklySchedule()
 */

// ─────────────────────────────────────────────────────────────────────────────
// CONFIG
// ─────────────────────────────────────────────────────────────────────────────
const CONFIG = {
  SHEET_ID:        "1ikUvLkxX45taYpzC_Ams4BRWNjCelzfu6w9O742QT5Y",
  SHEET_URL:       "https://docs.google.com/spreadsheets/d/1ikUvLkxX45taYpzC_Ams4BRWNjCelzfu6w9O742QT5Y/edit",

  SHEET_AVAIL:     "Sheet1",
  SHEET_SCHEDULE:  "vaction plan",
  SHEET_HISTORY:   "History",

  BADGE_COL:        1,    // colonne A
  NAME_COL:         2,    // colonne B
  EMAIL_COL:        11,   // colonne K
  AVAIL_START_COL:  4,    // colonne D = lundi
  AVAIL_END_COL:   10,    // colonne J = dimanche
  DATA_START_ROW:   3,    // lignes 1-2 = en-têtes, données dès ligne 3

  SCHEDULE_LOCK_COL_START: 4,
  ADMIN_EMAIL:     "halimbelkacem27@gmail.com",
  LOCK_HOUR:       16,
  UNLOCK_HOUR:      9,
  NOTIFICATION_EMAIL: "halimbelkacem27@gmail.com",
  LOCK_PROTECTION_DESC: "Locked — Friday 16:00",
  TEST_MODE:        false,
};

// ─────────────────────────────────────────────────────────────────────────────
// TRIGGER SETUP — run ONCE
// ✅ FIX : openById() au lieu de getActiveSpreadsheet() (script standalone)
// ─────────────────────────────────────────────────────────────────────────────
const MANAGED_TRIGGERS = ["lockSchedule", "sendWeeklySchedule", "onSheetEdit"];

function setupTriggers() {
  // ✅ openById() — fonctionne dans un script standalone
  const ss = SpreadsheetApp.openById(CONFIG.SHEET_ID);

  // Supprimer uniquement les triggers de ce script
  ScriptApp.getProjectTriggers().forEach(function(t) {
    if (MANAGED_TRIGGERS.indexOf(t.getHandlerFunction()) !== -1) {
      ScriptApp.deleteTrigger(t);
    }
  });

  // Vendredi 16:00 → verrouillage
  ScriptApp.newTrigger("lockSchedule")
    .timeBased()
    .everyWeeks(1)
    .onWeekDay(ScriptApp.WeekDay.FRIDAY)
    .atHour(CONFIG.LOCK_HOUR)
    .create();

  // Lundi 09:00 → déverrouillage + email à tout le staff
  ScriptApp.newTrigger("sendWeeklySchedule")
    .timeBased()
    .everyWeeks(1)
    .onWeekDay(ScriptApp.WeekDay.MONDAY)
    .atHour(CONFIG.UNLOCK_HOUR)
    .create();

  // On Edit → garde de permissions par ligne
  ScriptApp.newTrigger("onSheetEdit")
    .forSpreadsheet(ss)   // ✅ passe l'objet ss (non-null)
    .onEdit()
    .create();

  Logger.log("✓ Triggers créés : vendredi 16h00 lock | lundi 09h00 unlock+email | onEdit");
}

// ─────────────────────────────────────────────────────────────────────────────
// LUNDI 09:00 — déverrouiller + envoyer le lien à tout le staff
// ─────────────────────────────────────────────────────────────────────────────
function sendWeeklySchedule() {
  const ss         = SpreadsheetApp.openById(CONFIG.SHEET_ID);
  const availSheet = ss.getSheetByName(CONFIG.SHEET_AVAIL);
  if (!availSheet) {
    Logger.log("ERROR: onglet '" + CONFIG.SHEET_AVAIL + "' introuvable");
    return;
  }

  // 1. Déverrouiller
  _removeWeeklyLocks(availSheet);
  _log(ss, "UNLOCK", "Feuille déverrouillée — Semaine du " + _getMondayISO());

  // 2. Lire les emails (colonne K)
  const data  = availSheet.getDataRange().getValues();
  const staff = data.slice(CONFIG.DATA_START_ROW - 1).filter(function(row) {
    var email = String(row[CONFIG.EMAIL_COL - 1]).trim();
    return email && email.indexOf("@") !== -1;
  }).map(function(row) {
    return {
      email: String(row[CONFIG.EMAIL_COL - 1]).trim(),
      name:  String(row[CONFIG.NAME_COL  - 1]).trim() || "Équipe",
    };
  });

  if (staff.length === 0) {
    Logger.log("WARNING: aucun email trouvé en colonne K");
    _log(ss, "EMAIL_SKIP", "Aucun email trouvé colonne K");
    return;
  }

  Logger.log(staff.length + " staff trouvés");

  // 3. Vérifier quota
  var quota = MailApp.getRemainingDailyQuota();
  if (quota < staff.length) {
    Logger.log("WARNING: quota insuffisant (" + quota + "/" + staff.length + ")");
    _log(ss, "EMAIL_SKIP", "Quota insuffisant: " + quota + " dispo, " + staff.length + " nécessaires");
    return;
  }

  // 4. Dates
  var mondayISO = _getMondayISO();
  var fridayISO = _getFridayISO();

  // 5. Email à chaque staff
  var sentList = [];
  staff.forEach(function(member) {
    if (CONFIG.TEST_MODE) {
      Logger.log("[TEST] Would email " + member.name + " <" + member.email + ">");
    } else {
      try {
        MailApp.sendEmail({
          to:       member.email,
          subject:  "📋 ZARA Utrecht — Vos disponibilités (semaine du " + mondayISO + ")",
          htmlBody: _buildStaffEmail(member.name, mondayISO, fridayISO),
        });
        sentList.push(member.email);
        Logger.log("✓ Email → " + member.email);
      } catch (err) {
        Logger.log("ERROR → " + member.email + " : " + err.message);
        _log(ss, "EMAIL_ERROR", member.email + " — " + err.message);
      }
    }
  });

  // 6. Résumé admin
  if (!CONFIG.TEST_MODE && sentList.length > 0 && MailApp.getRemainingDailyQuota() >= 1) {
    MailApp.sendEmail({
      to:       CONFIG.NOTIFICATION_EMAIL,
      subject:  "✅ ZARA Utrecht — " + sentList.length + " staff notifiés (semaine du " + mondayISO + ")",
      htmlBody: _buildAdminSummaryEmail(mondayISO, fridayISO, sentList),
    });
  }

  _log(ss, "EMAILS_SENT", sentList.length + "/" + staff.length + " envoyés — Semaine du " + mondayISO);
  Logger.log("✓ Done : " + sentList.length + "/" + staff.length + " notifiés");
}

// ─────────────────────────────────────────────────────────────────────────────
// VENDREDI 16:00 — verrouiller
// ─────────────────────────────────────────────────────────────────────────────
function lockSchedule() {
  const ss         = SpreadsheetApp.openById(CONFIG.SHEET_ID);
  const availSheet = ss.getSheetByName(CONFIG.SHEET_AVAIL);
  if (!availSheet) { Logger.log("ERROR: '" + CONFIG.SHEET_AVAIL + "' introuvable"); return; }

  _removeWeeklyLocks(availSheet);

  var lastRow = availSheet.getLastRow();
  var numRows = lastRow - CONFIG.DATA_START_ROW + 1;
  if (numRows < 1) { Logger.log("Pas de lignes à verrouiller"); return; }

  var lock = availSheet.getRange(
    CONFIG.DATA_START_ROW,
    CONFIG.AVAIL_START_COL,
    numRows,
    CONFIG.AVAIL_END_COL - CONFIG.AVAIL_START_COL + 1
  );
  var protection = lock.protect().setDescription(CONFIG.LOCK_PROTECTION_DESC);
  protection.removeEditors(protection.getEditors());
  if (protection.canDomainEdit()) protection.setDomainEdit(false);
  protection.addEditor(CONFIG.ADMIN_EMAIL);

  _log(ss, "LOCK", "Verrouillé — Semaine du " + _getMondayISO());
  Logger.log("✓ Lock appliqué (" + numRows + " lignes, D:J)");

  if (_isTriggeredRun()) {
    if (MailApp.getRemainingDailyQuota() < 1) {
      _log(ss, "EMAIL_SKIP", "Quota épuisé");
      return;
    }
    var weekOf = _getMondayISO();
    if (CONFIG.TEST_MODE) {
      Logger.log("[TEST] Would send lock email for " + weekOf);
    } else {
      MailApp.sendEmail({
        to:       CONFIG.NOTIFICATION_EMAIL,
        subject:  "🔒 ZARA Utrecht — Planning verrouillé (" + weekOf + ")",
        htmlBody: _buildLockEmail(weekOf),
      });
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// ADMIN UNLOCK — run manually
// ─────────────────────────────────────────────────────────────────────────────
function unlockForAdmin() {
  const ss         = SpreadsheetApp.openById(CONFIG.SHEET_ID);
  const availSheet = ss.getSheetByName(CONFIG.SHEET_AVAIL);
  if (!availSheet) return;
  _removeWeeklyLocks(availSheet);
  _log(ss, "ADMIN_UNLOCK", "Manuel par " + Session.getActiveUser().getEmail());
  SpreadsheetApp.getUi().alert("✅ Feuille déverrouillée.");
}

// ─────────────────────────────────────────────────────────────────────────────
// ON EDIT — garde par ligne
// ─────────────────────────────────────────────────────────────────────────────
function onSheetEdit(e) {
  if (!e) return;
  var sheet = e.range.getSheet();
  if (sheet.getName() !== CONFIG.SHEET_AVAIL) return;

  var editedRow = e.range.getRow();
  if (editedRow < CONFIG.DATA_START_ROW) return;

  // Vérifie si la ligne éditée est dans la plage du lock
  var isWeeklyLocked = sheet
    .getProtections(SpreadsheetApp.ProtectionType.RANGE)
    .filter(function(p) { return p.getDescription() === CONFIG.LOCK_PROTECTION_DESC; })
    .some(function(p) {
      var r = p.getRange();
      return editedRow >= r.getRow() && editedRow <= r.getLastRow();
    });

  if (isWeeklyLocked) {
    e.range.setValue(e.oldValue !== undefined ? e.oldValue : "");
    SpreadsheetApp.getActiveSpreadsheet()
      .toast("🔒 Planning verrouillé jusqu'au lundi 09h00.", "Accès refusé", 4);
    return;
  }

  var editorEmail = Session.getActiveUser().getEmail();
  if (editorEmail === CONFIG.ADMIN_EMAIL) return;

  var data        = sheet.getDataRange().getValues();
  var editorBadge = _getBadgeForEmail(editorEmail, data);
  if (!editorBadge) return;

  var rowBadge = String(data[editedRow - 1][CONFIG.BADGE_COL - 1] || "").trim();
  if (rowBadge !== String(editorBadge).trim()) {
    e.range.setValue(e.oldValue !== undefined ? e.oldValue : "");
    SpreadsheetApp.getActiveSpreadsheet()
      .toast("⚠️ Vous ne pouvez modifier que votre propre ligne.", "Accès refusé", 3);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// SETUP PROTECTIONS — run ONCE
// ─────────────────────────────────────────────────────────────────────────────
function setupProtections() {
  const ss         = SpreadsheetApp.openById(CONFIG.SHEET_ID);
  const schedSheet = ss.getSheetByName(CONFIG.SHEET_SCHEDULE);
  if (!schedSheet) {
    Logger.log("Onglet '" + CONFIG.SHEET_SCHEDULE + "' introuvable — skipping");
    return;
  }

  schedSheet.getProtections(SpreadsheetApp.ProtectionType.RANGE)
    .forEach(function(p) { p.remove(); });

  var numCols = schedSheet.getMaxColumns() - CONFIG.SCHEDULE_LOCK_COL_START + 1;
  var prot = schedSheet
    .getRange(1, CONFIG.SCHEDULE_LOCK_COL_START, schedSheet.getMaxRows(), numCols)
    .protect()
    .setDescription("Schedule output — admin only");
  prot.removeEditors(prot.getEditors());
  if (prot.canDomainEdit()) prot.setDomainEdit(false);
  prot.addEditor(CONFIG.ADMIN_EMAIL);

  Logger.log("✓ '" + CONFIG.SHEET_SCHEDULE + "' protégé — admin uniquement");
}

// ─────────────────────────────────────────────────────────────────────────────
// EXPORT JSON — NEXORA web app endpoint
// ─────────────────────────────────────────────────────────────────────────────
function doGet(e) {
  try {
    const ss    = SpreadsheetApp.openById(CONFIG.SHEET_ID);
    const sheet = ss.getSheetByName(CONFIG.SHEET_AVAIL);
    if (!sheet) return _jsonResponse({ error: "Onglet '" + CONFIG.SHEET_AVAIL + "' introuvable" });

    var data = sheet.getDataRange().getValues();
    if (data.length < CONFIG.DATA_START_ROW) {
      return _jsonResponse({ employees: [], week: _getMondayISO() });
    }

    // Noms des jours depuis la ligne 2 (index 1)
    var dayHeaders = data[1].slice(CONFIG.AVAIL_START_COL - 1, CONFIG.AVAIL_END_COL);

    var employees = data.slice(CONFIG.DATA_START_ROW - 1)
      .filter(function(row) { return row[CONFIG.BADGE_COL - 1]; })
      .map(function(row) {
        var badge = String(row[CONFIG.BADGE_COL - 1]).trim();
        var name  = String(row[CONFIG.NAME_COL  - 1]).trim();
        var avail = {};
        dayHeaders.forEach(function(day, i) {
          var val = String(row[CONFIG.AVAIL_START_COL - 1 + i] || "").trim();
          avail[day] = val || "available";
        });
        return { badge: badge, name: name, availability: avail };
      });

    return _jsonResponse({
      employees:  employees,
      count:      employees.length,
      exportedAt: new Date().toISOString(),
      week:       _getMondayISO(),
    });

  } catch (err) {
    return _jsonResponse({ error: err.message });
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// HELPERS
// ─────────────────────────────────────────────────────────────────────────────

function _removeWeeklyLocks(sheet) {
  sheet
    .getProtections(SpreadsheetApp.ProtectionType.RANGE)
    .filter(function(p) { return p.getDescription() === CONFIG.LOCK_PROTECTION_DESC; })
    .forEach(function(p) { p.remove(); });
}

function _getMondayISO(weeksAhead) {
  var now  = new Date();
  var day  = now.getDay();
  var diff = day === 0 ? -6 : 1 - day;
  now.setDate(now.getDate() + diff + (weeksAhead || 0) * 7);
  return Utilities.formatDate(now, "UTC", "yyyy-MM-dd");
}

function _getFridayISO() {
  var now  = new Date();
  var day  = now.getDay();
  var diff = day === 0 ? -2 : 5 - day;
  now.setDate(now.getDate() + diff);
  return Utilities.formatDate(now, "UTC", "yyyy-MM-dd");
}

function _isTriggeredRun() {
  try { return Session.getActiveUser().getEmail() === ""; }
  catch (e) { return true; }
}

function _getBadgeForEmail(email, sheetData) {
  for (var i = CONFIG.DATA_START_ROW - 1; i < sheetData.length; i++) {
    if (String(sheetData[i][CONFIG.EMAIL_COL - 1]).toLowerCase() === email.toLowerCase()) {
      return String(sheetData[i][CONFIG.BADGE_COL - 1]).trim();
    }
  }
  return null;
}

function _log(ss, action, detail) {
  try {
    var hist = ss.getSheetByName(CONFIG.SHEET_HISTORY);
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

// ─────────────────────────────────────────────────────────────────────────────
// EMAIL TEMPLATES
// ─────────────────────────────────────────────────────────────────────────────

function _buildStaffEmail(name, mondayISO, fridayISO) {
  return '<div style="font-family:Arial,sans-serif;max-width:520px;margin:0 auto;">'
    + '<div style="background:#1a1a2e;padding:20px 24px;border-radius:8px 8px 0 0;">'
    + '<h2 style="color:#fff;margin:0;font-size:18px;">📋 Vos disponibilités — Semaine du ' + mondayISO + '</h2>'
    + '<p style="color:#aaa;margin:6px 0 0;font-size:13px;">ZARA Utrecht · NEXORA Auto-Scheduler v7.3</p>'
    + '</div>'
    + '<div style="background:#f9f9f9;padding:20px 24px;border:1px solid #e0e0e0;border-top:none;border-radius:0 0 8px 8px;">'
    + '<p style="margin:0 0 14px;">Bonjour <strong>' + name + '</strong>,</p>'
    + '<p style="margin:0 0 14px;">Le planning de la semaine du <strong>' + mondayISO + '</strong> est en cours de préparation.<br>'
    + 'Merci d\'indiquer vos <strong>indisponibilités</strong> avant le <strong>vendredi ' + fridayISO + ' à 16h00</strong>.</p>'
    + '<div style="text-align:center;margin:20px 0;">'
    + '<a href="' + CONFIG.SHEET_URL + '" '
    + 'style="background:#1a1a2e;color:#fff;padding:12px 28px;border-radius:6px;text-decoration:none;font-size:15px;font-weight:bold;">'
    + '📝 Ouvrir ma feuille</a>'
    + '</div>'
    + '<p style="margin:16px 0 0;font-size:13px;color:#777;">'
    + '⚠️ Après le <strong>vendredi 16h00</strong>, la feuille est verrouillée jusqu\'au lundi 09h00.</p>'
    + '<hr style="border:none;border-top:1px solid #e0e0e0;margin:16px 0;">'
    + '<p style="margin:0;font-size:12px;color:#aaa;">ZARA Utrecht · NEXORA · Ne pas répondre à cet email</p>'
    + '</div></div>';
}

function _buildAdminSummaryEmail(mondayISO, fridayISO, sentList) {
  var listHtml = sentList.map(function(e) {
    return '<li style="margin:2px 0;font-size:13px;">' + e + '</li>';
  }).join("");
  return '<div style="font-family:Arial,sans-serif;max-width:520px;margin:0 auto;">'
    + '<div style="background:#0d6e3f;padding:20px 24px;border-radius:8px 8px 0 0;">'
    + '<h2 style="color:#fff;margin:0;font-size:18px;">✅ ' + sentList.length + ' staff notifiés</h2>'
    + '<p style="color:#a8f0c6;margin:6px 0 0;font-size:13px;">Semaine du ' + mondayISO + ' · NEXORA v7.3</p>'
    + '</div>'
    + '<div style="background:#f9f9f9;padding:20px 24px;border:1px solid #e0e0e0;border-top:none;border-radius:0 0 8px 8px;">'
    + '<p style="margin:0 0 12px;">Feuille <strong>déverrouillée</strong> · lien envoyé à <strong>'
    + sentList.length + ' membre(s)</strong>.</p>'
    + '<p style="margin:0 0 8px;font-size:13px;color:#555;">Délai : vendredi <strong>' + fridayISO + '</strong> à 16h00</p>'
    + '<details style="margin-top:14px;"><summary style="cursor:pointer;font-size:13px;color:#1a1a2e;font-weight:bold;">'
    + 'Voir les destinataires</summary>'
    + '<ul style="margin:8px 0 0;padding-left:20px;">' + listHtml + '</ul></details>'
    + '</div></div>';
}

function _buildLockEmail(weekOf) {
  return '<div style="font-family:Arial,sans-serif;max-width:480px;margin:0 auto;">'
    + '<div style="background:#1a1a2e;padding:20px 24px;border-radius:8px 8px 0 0;">'
    + '<h2 style="color:#fff;margin:0;font-size:18px;">🔒 Planning verrouillé</h2>'
    + '<p style="color:#aaa;margin:4px 0 0;font-size:13px;">ZARA Utrecht · NEXORA v7.3</p>'
    + '</div>'
    + '<div style="background:#f9f9f9;padding:20px 24px;border:1px solid #e0e0e0;border-top:none;border-radius:0 0 8px 8px;">'
    + '<p style="margin:0 0 12px;">La feuille de la semaine du <strong>' + weekOf
    + '</strong> a été verrouillée le <strong>vendredi à 16h00</strong>.</p>'
    + '<p style="margin:0 0 12px;color:#555;">Aucune modification jusqu\'au <strong>lundi suivant à 09h00</strong>.</p>'
    + '<p style="margin:0;color:#555;">Urgence : <code>unlockForAdmin()</code> dans Apps Script.</p>'
    + '</div></div>';
}

function _jsonResponse(data) {
  return ContentService
    .createTextOutput(JSON.stringify(data))
    .setMimeType(ContentService.MimeType.JSON);
}
