/**
 * ZARA Utrecht — Google Sheets Apps Script v7.1
 * Sheet ID : 1ikUvLkxX45taYpzC_Ams4BRWNjCelzfu6w9O742QT5Y
 *
 * ══════════════════════════════════════════════════════
 *  NOUVEAU WORKFLOW HEBDOMADAIRE
 * ══════════════════════════════════════════════════════
 *
 *  LUNDI 09:00  →  Déverrouillement automatique
 *                  + Email envoyé à TOUS les staff avec le lien Google Sheet
 *                  + "Indiquez vos indisponibilités avant vendredi 16h00"
 *
 *  LUNDI → VENDREDI 15:59  →  Chaque staff peut écrire sur SA propre ligne
 *
 *  VENDREDI 16:00  →  Verrouillage automatique
 *                     + Email de confirmation à l'admin
 *                     Personne ne peut plus écrire (sauf admin via unlockForAdmin)
 *
 *  LUNDI SUIVANT 09:00  →  Cycle recommence
 *
 * ══════════════════════════════════════════════════════
 *  CHANGES vs v7.0
 * ══════════════════════════════════════════════════════
 *  ✅ WORKFLOW — unlock passe de dimanche 09h00 → lundi 09h00
 *  ✅ NEW      — sendWeeklySchedule() : déverrouille + envoie le lien à tout le staff
 *  ✅ FIX      — onSheetEdit vérifie que la ligne éditée est dans la plage du lock
 *                (les nouveaux staff ajoutés en bas peuvent écrire)
 *  ✅ FIX      — message toast corrigé : "jusqu'au lundi 09h00" (plus "dimanche")
 *
 * ══════════════════════════════════════════════════════
 *  HOW TO DEPLOY
 * ══════════════════════════════════════════════════════
 *  1. Extensions → Apps Script → remplace TOUT le code → Save
 *  2. Run setupTriggers()   ONCE  (enregistre les triggers lundi + vendredi)
 *  3. Run setupProtections() ONCE (protège les colonnes Schedule)
 *  4. Pour tester l'email sans attendre lundi : run sendWeeklySchedule() manuellement
 */

// ─────────────────────────────────────────────────────────────────────────────
// CONFIG
// ─────────────────────────────────────────────────────────────────────────────
const CONFIG = {
  SHEET_ID:        "1ikUvLkxX45taYpzC_Ams4BRWNjCelzfu6w9O742QT5Y",
  SHEET_URL:       "https://docs.google.com/spreadsheets/d/1ikUvLkxX45taYpzC_Ams4BRWNjCelzfu6w9O742QT5Y/edit",
  SHEET_AVAIL:     "Availability",
  SHEET_SCHEDULE:  "Schedule",
  SHEET_HISTORY:   "History",
  EMAIL_COL:        1,               // colonne A = adresse email du staff
  BADGE_COL:        2,               // colonne B = badge
  NAME_COL:         3,               // colonne C = nom
  AVAIL_START_COL:  4,               // colonne D = disponibilité lundi
  AVAIL_END_COL:   10,               // colonne J = disponibilité dimanche
  SCHEDULE_LOCK_COL_START: 4,
  ADMIN_EMAIL:     "halimbelkacem27@gmail.com",
  LOCK_HOUR:       16,               // vendredi 16:00 → verrouillage
  UNLOCK_HOUR:      9,               // lundi   09:00 → déverrouillage + envoi du lien
  NOTIFICATION_EMAIL: "halimbelkacem27@gmail.com",
  LOCK_PROTECTION_DESC: "Locked — Friday 16:00",
  TEST_MODE:        false,           // true → log les emails au lieu de les envoyer
};

// ─────────────────────────────────────────────────────────────────────────────
// TRIGGER SETUP — run ONCE after deploying
// ─────────────────────────────────────────────────────────────────────────────
const MANAGED_TRIGGERS = ["lockSchedule", "sendWeeklySchedule", "onSheetEdit"];

function setupTriggers() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();

  // Supprime uniquement les triggers de CE script
  ScriptApp.getProjectTriggers().forEach(t => {
    if (MANAGED_TRIGGERS.includes(t.getHandlerFunction())) {
      ScriptApp.deleteTrigger(t);
    }
  });

  // ── VENDREDI 16:00 → verrouillage ────────────────────────────────────────
  ScriptApp.newTrigger("lockSchedule")
    .timeBased()
    .everyWeeks(1)
    .onWeekDay(ScriptApp.WeekDay.FRIDAY)
    .atHour(CONFIG.LOCK_HOUR)
    .create();

  // ── LUNDI 09:00 → déverrouillage + envoi du lien à tout le staff ─────────
  ScriptApp.newTrigger("sendWeeklySchedule")
    .timeBased()
    .everyWeeks(1)
    .onWeekDay(ScriptApp.WeekDay.MONDAY)
    .atHour(CONFIG.UNLOCK_HOUR)
    .create();

  // ── ON EDIT → garde de permissions par ligne ──────────────────────────────
  ScriptApp.newTrigger("onSheetEdit")
    .forSpreadsheet(ss)
    .onEdit()
    .create();

  Logger.log("✓ Triggers : vendredi 16h00 lock | lundi 09h00 unlock+email | onEdit guard");
}

// ─────────────────────────────────────────────────────────────────────────────
// LUNDI 09:00 — déverrouiller + envoyer le lien à tout le staff
// ─────────────────────────────────────────────────────────────────────────────
function sendWeeklySchedule() {
  const ss        = SpreadsheetApp.openById(CONFIG.SHEET_ID);
  const availSheet = ss.getSheetByName(CONFIG.SHEET_AVAIL);
  if (!availSheet) { Logger.log("ERROR: Availability sheet not found"); return; }

  // 1. Déverrouiller la feuille
  _removeWeeklyLocks(availSheet);
  _log(ss, "UNLOCK", "Feuille déverrouillée — Semaine du " + _getMondayISO());

  // 2. Lire tous les staff (email + nom) depuis la tab Availability
  const data  = availSheet.getDataRange().getValues();
  const staff = data.slice(1).filter(row => {
    const email = String(row[CONFIG.EMAIL_COL - 1]).trim();
    return email && email.includes("@");
  }).map(row => ({
    email: String(row[CONFIG.EMAIL_COL - 1]).trim(),
    name:  String(row[CONFIG.NAME_COL  - 1]).trim() || "Équipe",
  }));

  if (staff.length === 0) {
    _log(ss, "EMAIL_SKIP", "Aucun email trouvé dans la colonne A");
    Logger.log("WARNING: no staff emails found in column A");
    return;
  }

  // 3. Vérifier le quota Gmail (besoin d'au moins staff.length emails)
  const quota = MailApp.getRemainingDailyQuota();
  if (quota < staff.length) {
    _log(ss, "EMAIL_SKIP", `Quota insuffisant (${quota} restant, ${staff.length} nécessaires)`);
    Logger.log(`WARNING: Gmail quota too low (${quota}/${staff.length})`);
    return;
  }

  // 4. Calculer les dates de la semaine
  const mondayISO  = _getMondayISO();           // semaine en cours (lundi)
  const fridayISO  = _getFridayISO();           // vendredi de cette semaine

  // 5. Envoyer un email à chaque staff
  const sentList = [];
  staff.forEach(member => {
    if (CONFIG.TEST_MODE) {
      Logger.log(`[TEST_MODE] Would email ${member.name} <${member.email}>`);
    } else {
      try {
        MailApp.sendEmail({
          to:       member.email,
          subject:  `📋 ZARA Utrecht — Vos disponibilités (semaine du ${mondayISO})`,
          htmlBody: _buildStaffEmail(member.name, mondayISO, fridayISO),
        });
        sentList.push(member.email);
      } catch (err) {
        Logger.log(`ERROR sending to ${member.email}: ${err.message}`);
        _log(ss, "EMAIL_ERROR", `${member.email} — ${err.message}`);
      }
    }
  });

  // 6. Envoyer un résumé à l'admin
  if (!CONFIG.TEST_MODE && quota >= staff.length + 1) {
    MailApp.sendEmail({
      to:       CONFIG.NOTIFICATION_EMAIL,
      subject:  `✅ ZARA Utrecht — ${sentList.length} staff notifiés (semaine du ${mondayISO})`,
      htmlBody: _buildAdminSummaryEmail(mondayISO, fridayISO, sentList),
    });
  }

  _log(ss, "EMAILS_SENT", `${sentList.length}/${staff.length} emails envoyés — Semaine du ${mondayISO}`);
  Logger.log(`✓ ${sentList.length} staff emails sent for week of ${mondayISO}`);
}

// ─────────────────────────────────────────────────────────────────────────────
// VENDREDI 16:00 — verrouiller la feuille
// ─────────────────────────────────────────────────────────────────────────────
function lockSchedule() {
  const ss         = SpreadsheetApp.openById(CONFIG.SHEET_ID);
  const availSheet = ss.getSheetByName(CONFIG.SHEET_AVAIL);
  if (!availSheet) { Logger.log("ERROR: Availability sheet not found"); return; }

  // Supprimer les locks hebdo existants avant d'en créer un nouveau
  _removeWeeklyLocks(availSheet);

  // Créer le lock sur toute la plage de disponibilité
  const lock = availSheet.getRange(
    2, CONFIG.AVAIL_START_COL,
    availSheet.getLastRow() - 1,
    CONFIG.AVAIL_END_COL - CONFIG.AVAIL_START_COL + 1
  );
  const protection = lock.protect().setDescription(CONFIG.LOCK_PROTECTION_DESC);
  protection.removeEditors(protection.getEditors());
  if (protection.canDomainEdit()) protection.setDomainEdit(false);
  protection.addEditor(CONFIG.ADMIN_EMAIL);

  _log(ss, "LOCK", "Feuille verrouillée — Semaine du " + _getMondayISO());

  // Email de confirmation à l'admin
  if (_isTriggeredRun()) {
    if (MailApp.getRemainingDailyQuota() < 1) {
      _log(ss, "EMAIL_SKIP", "Quota Gmail épuisé — email de lock non envoyé");
      return;
    }
    const weekOf = _getMondayISO();
    if (CONFIG.TEST_MODE) {
      Logger.log("[TEST_MODE] Would send lock email for week of " + weekOf);
    } else {
      MailApp.sendEmail({
        to:       CONFIG.NOTIFICATION_EMAIL,
        subject:  `🔒 ZARA Utrecht — Planning verrouillé (${weekOf})`,
        htmlBody: _buildLockEmail(weekOf),
      });
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// ADMIN UNLOCK — run manually to override a lock mid-week
// ─────────────────────────────────────────────────────────────────────────────
function unlockForAdmin() {
  const ss         = SpreadsheetApp.openById(CONFIG.SHEET_ID);
  const availSheet = ss.getSheetByName(CONFIG.SHEET_AVAIL);
  if (!availSheet) return;
  _removeWeeklyLocks(availSheet);
  _log(ss, "ADMIN_UNLOCK", "Déverrouillage manuel par " + Session.getActiveUser().getEmail());
  SpreadsheetApp.getUi().alert("✅ Feuille déverrouillée par l'administrateur.");
}

// ─────────────────────────────────────────────────────────────────────────────
// ON EDIT — garde de permissions par ligne
// Vérifie que la ligne éditée EST dans la plage du lock (fix : nouveaux staff en bas)
// ─────────────────────────────────────────────────────────────────────────────
function onSheetEdit(e) {
  if (!e) return;
  const sheet = e.range.getSheet();
  if (sheet.getName() !== CONFIG.SHEET_AVAIL) return;

  const editedRow = e.range.getRow();
  if (editedRow < 2) return; // ligne d'en-tête

  // ✅ Vérifie si LA LIGNE ÉDITÉE est dans la plage du lock hebdomadaire
  const isWeeklyLocked = sheet
    .getProtections(SpreadsheetApp.ProtectionType.RANGE)
    .filter(p => p.getDescription() === CONFIG.LOCK_PROTECTION_DESC)
    .some(p => {
      const r = p.getRange();
      return editedRow >= r.getRow() && editedRow <= r.getLastRow();
    });

  if (isWeeklyLocked) {
    e.range.setValue(e.oldValue !== undefined ? e.oldValue : "");
    SpreadsheetApp.getActiveSpreadsheet()
      .toast("🔒 Planning verrouillé jusqu'au lundi 09h00.", "Accès refusé", 4);
    return;
  }

  // Garde par ligne : chaque staff ne peut modifier que sa propre ligne
  const editorEmail = Session.getActiveUser().getEmail();
  if (editorEmail === CONFIG.ADMIN_EMAIL) return;

  const data        = sheet.getDataRange().getValues();
  const editorBadge = _getBadgeForEmail(editorEmail, data);
  if (!editorBadge) return; // inconnu → géré par les permissions de la feuille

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
  const ss        = SpreadsheetApp.openById(CONFIG.SHEET_ID);
  const schedSheet = ss.getSheetByName(CONFIG.SHEET_SCHEDULE);
  if (!schedSheet) { Logger.log("Schedule sheet not found — skipping"); return; }

  schedSheet.getProtections(SpreadsheetApp.ProtectionType.RANGE).forEach(p => p.remove());

  const numCols = schedSheet.getMaxColumns() - CONFIG.SCHEDULE_LOCK_COL_START + 1;
  const prot = schedSheet
    .getRange(1, CONFIG.SCHEDULE_LOCK_COL_START, schedSheet.getMaxRows(), numCols)
    .protect()
    .setDescription("Schedule output — admin only");
  prot.removeEditors(prot.getEditors());
  if (prot.canDomainEdit()) prot.setDomainEdit(false);
  prot.addEditor(CONFIG.ADMIN_EMAIL);

  Logger.log("✓ Schedule tab protégé — admin uniquement : " + CONFIG.ADMIN_EMAIL);
}

// ─────────────────────────────────────────────────────────────────────────────
// EXPORT AVAILABILITY TO JSON — web app endpoint (NEXORA server)
// Deploy as Web App : Execute as me, Anyone can access
// ─────────────────────────────────────────────────────────────────────────────
function doGet(e) {
  try {
    const ss    = SpreadsheetApp.openById(CONFIG.SHEET_ID);
    const sheet = ss.getSheetByName(CONFIG.SHEET_AVAIL);
    if (!sheet) return _jsonResponse({ error: "Sheet not found" });

    const data       = sheet.getDataRange().getValues();
    if (data.length < 2) return _jsonResponse({ employees: [], week: _getMondayISO() });

    const headers    = data[0];
    const dayHeaders = headers.slice(CONFIG.AVAIL_START_COL - 1, CONFIG.AVAIL_END_COL);

    const employees = data.slice(1)
      .filter(row => row[CONFIG.BADGE_COL - 1])
      .map(row => {
        const badge = String(row[CONFIG.BADGE_COL - 1]).trim();
        const name  = String(row[CONFIG.NAME_COL  - 1]).trim();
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
    return _jsonResponse({ error: err.message, stack: err.stack });
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// HELPERS
// ─────────────────────────────────────────────────────────────────────────────

function _removeWeeklyLocks(sheet) {
  sheet
    .getProtections(SpreadsheetApp.ProtectionType.RANGE)
    .filter(p => p.getDescription() === CONFIG.LOCK_PROTECTION_DESC)
    .forEach(p => p.remove());
}

function _getMondayISO(weeksAhead) {
  const now  = new Date();
  const day  = now.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  now.setDate(now.getDate() + diff + (weeksAhead || 0) * 7);
  return Utilities.formatDate(now, "UTC", "yyyy-MM-dd");
}

function _getFridayISO() {
  const now  = new Date();
  const day  = now.getDay();
  const diff = day === 0 ? -2 : 5 - day;   // vendredi de la semaine en cours
  now.setDate(now.getDate() + diff);
  return Utilities.formatDate(now, "UTC", "yyyy-MM-dd");
}

function _isTriggeredRun() {
  try { return Session.getActiveUser().getEmail() === ""; }
  catch (_) { return true; }
}

function _getBadgeForEmail(email, sheetData) {
  for (let i = 1; i < sheetData.length; i++) {
    if (String(sheetData[i][CONFIG.EMAIL_COL - 1]).toLowerCase() === email.toLowerCase()) {
      return String(sheetData[i][CONFIG.BADGE_COL - 1]).trim();
    }
  }
  return null;
}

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

// ─────────────────────────────────────────────────────────────────────────────
// EMAIL TEMPLATES
// ─────────────────────────────────────────────────────────────────────────────

/** Email envoyé à chaque staff le lundi matin */
function _buildStaffEmail(name, mondayISO, fridayISO) {
  return `
  <div style="font-family:Arial,sans-serif;max-width:520px;margin:0 auto;">
    <div style="background:#1a1a2e;padding:20px 24px;border-radius:8px 8px 0 0;">
      <h2 style="color:#fff;margin:0;font-size:18px;">📋 Vos disponibilités — Semaine du ${mondayISO}</h2>
      <p style="color:#aaa;margin:6px 0 0;font-size:13px;">ZARA Utrecht · NEXORA Auto-Scheduler v7.1</p>
    </div>
    <div style="background:#f9f9f9;padding:20px 24px;border:1px solid #e0e0e0;border-top:none;border-radius:0 0 8px 8px;">
      <p style="margin:0 0 14px;">Bonjour <strong>${name}</strong>,</p>
      <p style="margin:0 0 14px;">
        Le planning de la semaine du <strong>${mondayISO}</strong> est en cours de préparation.<br>
        Merci d'indiquer vos <strong>indisponibilités</strong> directement dans la feuille Google Sheets
        avant le <strong>vendredi ${fridayISO} à 16h00</strong>.
      </p>
      <div style="text-align:center;margin:20px 0;">
        <a href="${CONFIG.SHEET_URL}"
           style="background:#1a1a2e;color:#fff;padding:12px 28px;border-radius:6px;
                  text-decoration:none;font-size:15px;font-weight:bold;">
          📝 Ouvrir ma feuille de disponibilités
        </a>
      </div>
      <p style="margin:16px 0 6px;font-size:13px;color:#777;">
        ⚠️ Après le <strong>vendredi à 16h00</strong>, la feuille sera verrouillée automatiquement
        et aucune modification ne sera possible jusqu'au lundi suivant.
      </p>
      <hr style="border:none;border-top:1px solid #e0e0e0;margin:16px 0;">
      <p style="margin:0;font-size:12px;color:#aaa;">
        ZARA Utrecht · Envoyé automatiquement par NEXORA · Ne pas répondre à cet email
      </p>
    </div>
  </div>`;
}

/** Email récapitulatif envoyé à l'admin le lundi */
function _buildAdminSummaryEmail(mondayISO, fridayISO, sentList) {
  const listHtml = sentList.map(e => `<li style="margin:2px 0;font-size:13px;">${e}</li>`).join("");
  return `
  <div style="font-family:Arial,sans-serif;max-width:520px;margin:0 auto;">
    <div style="background:#0d6e3f;padding:20px 24px;border-radius:8px 8px 0 0;">
      <h2 style="color:#fff;margin:0;font-size:18px;">✅ ${sentList.length} staff notifiés</h2>
      <p style="color:#a8f0c6;margin:6px 0 0;font-size:13px;">Semaine du ${mondayISO} · NEXORA v7.1</p>
    </div>
    <div style="background:#f9f9f9;padding:20px 24px;border:1px solid #e0e0e0;border-top:none;border-radius:0 0 8px 8px;">
      <p style="margin:0 0 12px;">
        La feuille de disponibilités a été <strong>déverrouillée</strong> et le lien envoyé à
        <strong>${sentList.length} membre(s)</strong> de l'équipe.
      </p>
      <p style="margin:0 0 8px;font-size:13px;color:#555;">
        Délai : jusqu'au <strong>vendredi ${fridayISO} à 16h00</strong>
      </p>
      <details style="margin-top:14px;">
        <summary style="cursor:pointer;font-size:13px;color:#1a1a2e;font-weight:bold;">
          Voir la liste des destinataires
        </summary>
        <ul style="margin:8px 0 0 0;padding-left:20px;">${listHtml}</ul>
      </details>
    </div>
  </div>`;
}

/** Email de confirmation envoyé à l'admin le vendredi */
function _buildLockEmail(weekOf) {
  return `
  <div style="font-family:Arial,sans-serif;max-width:480px;margin:0 auto;">
    <div style="background:#1a1a2e;padding:20px 24px;border-radius:8px 8px 0 0;">
      <h2 style="color:#fff;margin:0;font-size:18px;">🔒 Planning verrouillé</h2>
      <p style="color:#aaa;margin:4px 0 0;font-size:13px;">ZARA Utrecht · NEXORA Auto-Scheduler v7.1</p>
    </div>
    <div style="background:#f9f9f9;padding:20px 24px;border:1px solid #e0e0e0;border-top:none;border-radius:0 0 8px 8px;">
      <p style="margin:0 0 12px;">
        La feuille de disponibilités pour la semaine du <strong>${weekOf}</strong>
        a été verrouillée automatiquement le <strong>vendredi à 16h00</strong>.
      </p>
      <p style="margin:0 0 12px;color:#555;">
        Aucune modification n'est possible jusqu'au <strong>lundi suivant à 09h00</strong>.
      </p>
      <p style="margin:0;color:#555;">
        En cas d'urgence, utilisez <code>unlockForAdmin()</code> dans Apps Script.
      </p>
    </div>
  </div>`;
}

function _jsonResponse(data) {
  return ContentService
    .createTextOutput(JSON.stringify(data))
    .setMimeType(ContentService.MimeType.JSON);
}
