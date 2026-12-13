// NEXORA Hub v2 — SPA client
"use strict";

// ══ STATE ══════════════════════════════════════════════════════════════
const NXR = {
  chatHistory: [],
  attachments: [],
  settings: JSON.parse(localStorage.getItem("nxr_settings") || "{}"),
  auditLog: JSON.parse(localStorage.getItem("nxr_audit") || "[]"),
};

// ══ UTILITIES ══════════════════════════════════════════════════════════

function esc(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function el(id) {
  return document.getElementById(id);
}

function toast(msg, duration = 2400) {
  const t = el("toast");
  if (!t) return;
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(t._tid);
  t._tid = setTimeout(() => t.classList.remove("show"), duration);
}

function addAudit(icon, msg) {
  const ts = new Date().toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
  NXR.auditLog.unshift({ ts, icon, msg, iso: new Date().toISOString() });
  if (NXR.auditLog.length > 100) NXR.auditLog.pop();
  localStorage.setItem("nxr_audit", JSON.stringify(NXR.auditLog));
}

async function apiFetch(path) {
  const resp = await fetch(path);
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  return resp.json();
}

function fmtPct(n) {
  const v = Number(n) || 0;
  return (v >= 0 ? "+" : "") + v.toFixed(2) + "%";
}

function fmtPrice(p, currency) {
  if (p === null || p === undefined || p === "") return "—";
  const v = Number(p);
  if (isNaN(v)) return "—";
  return (
    (currency === "EUR" ? "€" : "$") +
    v.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  );
}

// ══ THEME ══════════════════════════════════════════════════════════════

function applyTheme(t) {
  document.body.classList.toggle("light", t === "light");
  const btn = el("themeBtn");
  if (btn) btn.textContent = t === "light" ? "☀️" : "🌙";
  localStorage.setItem("nxr_theme", t);
  // Propagate theme to embedded ZARA HUB iframe so both always match
  try {
    const doc = el("toolFrameInditex")?.contentDocument;
    if (doc?.body) doc.body.classList.toggle("light", t === "light");
  } catch (_) {}
  try {
    const doc = el("toolFrameSunday")?.contentDocument;
    if (doc?.body) doc.body.classList.toggle("light", t === "light");
  } catch (_) {}
}

function initTheme() {
  const stored = localStorage.getItem("nxr_theme");
  if (stored === "light" || stored === "dark") {
    applyTheme(stored);
    return;
  }
  applyTheme(window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark");
}

el("themeBtn")?.addEventListener("click", () =>
  applyTheme(document.body.classList.contains("light") ? "dark" : "light"),
);
el("themeLight")?.addEventListener("click", () => applyTheme("light"));
el("themeDark")?.addEventListener("click", () => applyTheme("dark"));

initTheme();

// ══ SIDEBAR & MORE DRAWER ═══════════════════════════════════════════════

function openSidebar() {
  el("sidebar")?.classList.add("open");
  el("sidebarOverlay")?.classList.add("show");
  document.body.style.overflow = "hidden";
}

function closeSidebar() {
  el("sidebar")?.classList.remove("open");
  el("sidebarOverlay")?.classList.remove("show");
  document.body.style.overflow = "";
}

function openMoreDrawer() {
  el("moreDrawer")?.classList.add("open");
  el("moreBackdrop")?.classList.add("show");
  document.body.style.overflow = "hidden";
}

function closeMoreDrawer() {
  el("moreDrawer")?.classList.remove("open");
  el("moreBackdrop")?.classList.remove("show");
  document.body.style.overflow = "";
}

el("menuBtn")?.addEventListener("click", () => {
  if (el("sidebar")?.classList.contains("open")) {
    closeSidebar();
  } else {
    openSidebar();
  }
});

el("sidebarOverlay")?.addEventListener("click", closeSidebar);
el("moreBackdrop")?.addEventListener("click", closeMoreDrawer);

el("tabMore")?.addEventListener("click", () => {
  if (el("moreDrawer")?.classList.contains("open")) {
    closeMoreDrawer();
  } else {
    openMoreDrawer();
  }
});

// ══ TAB NAVIGATION ══════════════════════════════════════════════════════

// Pages that live inside the "More" drawer (not primary tab bar items)
const MORE_PAGES = new Set([
  "page-inbox",
  "page-biz",
  "page-intel",
  "page-fin",
  "page-auto",
  "page-mem",
]);

const allPages = document.querySelectorAll(".page");

// Gather ALL nav clickable items: tab bar + sidebar items + more drawer items
const allNavItems = document.querySelectorAll(
  ".tab[data-page], .snav-item[data-page], .more-item[data-page]",
);

// Keep allTabs as alias for backward compat
const allTabs = document.querySelectorAll(".tab[data-page]");

function showPage(pageId) {
  // Auto-exit ZARA fullscreen when navigating away from Work
  if (pageId !== "page-work") exitZaraFullscreen();

  // Show/hide pages
  allPages.forEach((p) => p.classList.toggle("active", p.id === pageId));

  // Update all nav items
  allNavItems.forEach((t) => t.classList.toggle("active", t.dataset.page === pageId));

  // Handle "More" tab active state
  const moreTab = el("tabMore");
  if (moreTab) {
    moreTab.classList.toggle("active", MORE_PAGES.has(pageId));
    moreTab.classList.toggle("has-active", MORE_PAGES.has(pageId));
  }

  localStorage.setItem("nxr_tab", pageId);

  // Close drawers/overlay
  closeMoreDrawer();
  closeSidebar();

  onPageEnter(pageId);
}

function onPageEnter(pageId) {
  switch (pageId) {
    case "page-cmd":
      renderCmd();
      break;
    case "page-inbox":
      renderInbox();
      break;
    case "page-biz":
      renderBiz();
      break;
    case "page-intel":
      renderIntel();
      break;
    case "page-fin":
      renderFinance();
      break;
    case "page-work":
      renderWork();
      break;
    case "page-life":
      loadDailyLifeFrame();
      break;
    case "page-auto":
      renderAuto();
      break;
    case "page-mem":
      renderSettings();
      break;
  }
}

// Wire all nav items — support data-work-mode for items that land on page-work
// and immediately activate a specific dock mode (e.g. Operations Manager)
allNavItems.forEach((t) =>
  t.addEventListener("click", () => {
    showPage(t.dataset.page);
    if (t.dataset.workMode) showWorkMode(t.dataset.workMode);
  }),
);

// Refresh buttons
el("refreshCmd")?.addEventListener("click", renderCmd);
el("refreshInbox")?.addEventListener("click", renderInbox);
el("refreshBiz")?.addEventListener("click", renderBiz);
el("refreshFin")?.addEventListener("click", renderFinance);
el("refreshWork")?.addEventListener("click", renderWork);
el("refreshLife")?.addEventListener("click", loadDailyLifeFrame);

el("refreshAudit")?.addEventListener("click", renderAuditLog);

// ══ ROUTER PILL ═════════════════════════════════════════════════════════

function updateRouterPill(tier, label) {
  const cls = tier === "pro" ? "dot-pro" : tier === "free" ? "dot-free" : "dot-off";
  ["routerDot", "chatDot", "sidebarDot"].forEach((id) => {
    const d = el(id);
    if (d) d.className = "dot " + cls;
  });
  if (el("routerLabel"))
    el("routerLabel").textContent = tier === "pro" ? "Pro" : tier === "free" ? "Free" : "—";
  if (el("sidebarRouterLabel"))
    el("sidebarRouterLabel").textContent =
      tier === "pro" ? "Pro" : tier === "free" ? label || "Free" : "AI Router";
  if (el("chatModel")) el("chatModel").textContent = label || "—";
}

async function fetchRouterStatus() {
  try {
    const s = await apiFetch("/api/router/status");
    updateRouterPill(s.lastTier, s.lastProviderLabel || s.lastModel);
    const total = (s.requestsFree || 0) + (s.requestsPro || 0);
    const cost = Number(s.estimatedCostUSD) || 0;
    if (el("cmStatReqs")) el("cmStatReqs").textContent = total;
    if (el("cmStatCost"))
      el("cmStatCost").textContent = "$" + (cost < 1 ? cost.toFixed(4) : cost.toFixed(2));
    if (el("cmStatModel"))
      el("cmStatModel").textContent =
        s.lastTier === "pro" ? "Pro" : s.lastTier === "free" ? "Free" : "—";
    return s;
  } catch (_) {
    /* silent – connection may be starting */
  }
}

// ══ CHAT ════════════════════════════════════════════════════════════════

function appendMessage(role, text) {
  const container = el("chatMessages");
  if (!container) return null;
  const wrap = document.createElement("div");
  wrap.className = "msg msg-" + role;
  const bubble = document.createElement("div");
  bubble.className = "msg-bubble";
  bubble.textContent = text;
  wrap.appendChild(bubble);
  container.appendChild(wrap);
  container.scrollTop = container.scrollHeight;
  return bubble;
}

function autoResize() {
  const ta = el("chatInput");
  if (!ta) return;
  ta.style.height = "auto";
  ta.style.height = Math.min(ta.scrollHeight, 140) + "px";
}

el("chatInput")?.addEventListener("input", autoResize);
el("chatInput")?.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    el("chatForm")?.requestSubmit();
  }
});

el("attachBtn")?.addEventListener("click", () => el("fileInput")?.click());
el("fileInput")?.addEventListener("change", () => {
  Array.from(el("fileInput").files || []).forEach((f) => NXR.attachments.push({ name: f.name }));
  el("fileInput").value = "";
  renderAttachments();
});

function renderAttachments() {
  const bar = el("chatAttachments");
  if (!bar) return;
  bar.innerHTML = "";
  if (!NXR.attachments.length) {
    bar.hidden = true;
    return;
  }
  bar.hidden = false;
  NXR.attachments.forEach((a, i) => {
    const chip = document.createElement("div");
    chip.className = "chip";
    chip.innerHTML = `<span>📎 ${esc(a.name)}</span><button type="button" data-idx="${i}">✕</button>`;
    chip.querySelector("button").addEventListener("click", () => {
      NXR.attachments.splice(i, 1);
      renderAttachments();
    });
    bar.appendChild(chip);
  });
}

el("chatForm")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const raw = (el("chatInput")?.value || "").trim();
  if (!raw && !NXR.attachments.length) return;

  let text = raw;
  if (NXR.attachments.length) {
    const names = NXR.attachments.map((a) => a.name).join(", ");
    text = (raw ? raw + "\n\n" : "") + "[Pièces jointes: " + names + "]";
  }

  appendMessage("user", text);
  NXR.chatHistory.push({ role: "user", content: text });
  el("chatInput").value = "";
  autoResize();
  NXR.attachments = [];
  renderAttachments();

  const tierChoice = el("tierSelect")?.value || "auto";
  const body = { messages: NXR.chatHistory };
  if (tierChoice !== "auto") body.tier = tierChoice;

  el("sendBtn").disabled = true;
  const bubble = appendMessage("assistant", "…");
  if (bubble) bubble.textContent = "";

  try {
    const resp = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

    const tierH = resp.headers.get("X-Nexora-Tier");
    const modelH = resp.headers.get("X-Nexora-Model");
    if (tierH) updateRouterPill(tierH, modelH);

    if (!resp.ok || !resp.body) {
      let d = "";
      try {
        d = (await resp.json()).detail || "";
      } catch (_) {}
      if (bubble) bubble.textContent = `⚠️ Erreur (${resp.status})${d ? " — " + d : ""}`;
      return;
    }

    const reader = resp.body.getReader();
    const dec = new TextDecoder();
    let buf = "",
      full = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const lines = buf.split("\n");
      buf = lines.pop();
      for (const line of lines) {
        const tr = line.trim();
        if (!tr.startsWith("data:")) continue;
        const pay = tr.slice(5).trim();
        if (pay === "[DONE]") continue;
        try {
          const delta = JSON.parse(pay)?.choices?.[0]?.delta?.content;
          if (delta) {
            full += delta;
            if (bubble) bubble.textContent = full;
            const cm = el("chatMessages");
            if (cm) cm.scrollTop = cm.scrollHeight;
          }
        } catch (_) {}
      }
    }
    if (!full) full = "(réponse vide)";
    NXR.chatHistory.push({ role: "assistant", content: full });
    addAudit("💬", `Chat: "${text.slice(0, 60)}…"`);
  } catch (err) {
    if (bubble) bubble.textContent = "⚠️ Erreur réseau: " + (err?.message || err);
  } finally {
    el("sendBtn").disabled = false;
    fetchRouterStatus();
  }
});

// ══ COMMAND CENTER — PREMIUM HOME ═══════════════════════════════════════

// English WMO weather descriptions
const WMO_EN = {
  0: "Clear sky",
  1: "Mainly clear",
  2: "Partly cloudy",
  3: "Overcast",
  45: "Fog",
  48: "Icy fog",
  51: "Light drizzle",
  53: "Moderate drizzle",
  55: "Dense drizzle",
  61: "Light rain",
  63: "Moderate rain",
  65: "Heavy rain",
  71: "Light snow",
  73: "Moderate snow",
  75: "Heavy snow",
  80: "Light showers",
  81: "Moderate showers",
  82: "Heavy showers",
  95: "Thunderstorm",
  96: "Thunderstorm + hail",
  99: "Thunderstorm + heavy hail",
};

function wmoEmoji(c) {
  if (c === 0) return "☀️";
  if (c <= 2) return "🌤️";
  if (c === 3) return "☁️";
  if (c <= 48) return "🌫️";
  if (c <= 55) return "🌦️";
  if (c <= 65) return "🌧️";
  if (c <= 75) return "❄️";
  if (c <= 82) return "🌧️";
  return "⛈️";
}

function wmoDesc(c) {
  return WMO_EN[c] || "";
}

function fmtHomeTime(iso) {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  } catch (_) {
    return "—";
  }
}

function ago(iso) {
  if (!iso) return "";
  const diff = Math.round((Date.now() - new Date(iso)) / 60000);
  if (diff < 1) return "just now";
  if (diff < 60) return `${diff}m ago`;
  return `${Math.round(diff / 60)}h ago`;
}

async function renderCmd() {
  const wrap = el("homeWrap");
  if (!wrap) return;

  // ── Build skeleton immediately ──
  const now = new Date();
  const h = now.getHours();
  const greeting =
    h < 5 ? "Good night" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
  const dateStr = now.toLocaleDateString("en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  });

  wrap.innerHTML = `
  <!-- A: Welcome Header -->
  <div class="home-header" id="homeHeader">
    <div class="home-greeting">${greeting}, Halim</div>
    <div class="home-datestr">${dateStr}</div>
    <div class="home-header-stats" id="homeHeaderStats">
      <span class="home-hstat"><div class="home-hstat-dot off"></div>Loading…</span>
    </div>
  </div>

  <!-- Quick Actions -->
  <div class="home-quick">
    <button class="home-qa primary" onclick="showPage('page-chat')">✦ Ask NEXORA</button>
    <button class="home-qa" onclick="showPage('page-life')">🚆 Journey Planner</button>
    <button class="home-qa" onclick="showPage('page-work')">🏢 Work — ZARA</button>
    <button class="home-qa" onclick="showPage('page-fin')">💰 Finance</button>
    <button class="home-qa" onclick="showPage('page-inbox')">📬 Communications</button>
    <button class="home-qa" onclick="showPage('page-mem')">⚙️ Settings</button>
  </div>

  <!-- Main Grid -->
  <div class="home-grid">

    <!-- Left column -->
    <div>
      <!-- B: Daily Briefing -->
      <div class="home-card" style="margin-bottom:14px">
        <div class="home-card-head">
          <span class="home-card-title">Daily Briefing</span>
          <button class="home-card-action" onclick="renderCmd()">↺ Refresh</button>
        </div>
        <div class="home-card-body" id="homeBriefing">
          <div class="home-loading"><div class="home-spinner"></div>Generating briefing…</div>
        </div>
      </div>

      <!-- E: Workspace Overview -->
      <div class="home-card" style="margin-bottom:14px">
        <div class="home-card-head">
          <span class="home-card-title">Workspace Overview</span>
          <button class="home-card-action" onclick="showPage('page-work')">Open Work →</button>
        </div>
        <div class="home-card-body" id="homeWorkspace">
          <div class="home-loading"><div class="home-spinner"></div>Loading work data…</div>
        </div>
      </div>

      <!-- F: Communications -->
      <div class="home-card">
        <div class="home-card-head">
          <span class="home-card-title">Communications</span>
          <button class="home-card-action" onclick="showPage('page-inbox')">Open →</button>
        </div>
        <div class="home-card-body" id="homeComms"></div>
      </div>
    </div>

    <!-- Right column -->
    <div>
      <!-- C: Priorities -->
      <div class="home-card" style="margin-bottom:14px">
        <div class="home-card-head">
          <span class="home-card-title">Priorities</span>
        </div>
        <div class="home-card-body" id="homePriorities">
          <div class="home-loading"><div class="home-spinner"></div>Checking priorities…</div>
        </div>
      </div>

      <!-- G: Daily Life -->
      <div class="home-card" style="margin-bottom:14px">
        <div class="home-card-head">
          <span class="home-card-title">Daily Life</span>
          <button class="home-card-action" onclick="showPage('page-life')">Open →</button>
        </div>
        <div class="home-card-body" id="homeLife">
          <div class="home-loading"><div class="home-spinner"></div>Loading transport…</div>
        </div>
      </div>

      <!-- H: System Status -->
      <div class="home-card">
        <div class="home-card-head">
          <span class="home-card-title">NEXORA Brain</span>
        </div>
        <div class="home-card-body" id="homeSystem">
          <div class="home-loading"><div class="home-spinner"></div>Checking AI status…</div>
        </div>
      </div>
    </div>

  </div><!-- .home-grid -->

  <!-- AI Command Bar -->
  <div class="home-ai-bar" id="homeAiBar">
    <div class="home-ai-label">✦ NEXORA Command</div>
    <div class="home-ai-prompts" id="homeAiPrompts">
      <span class="home-ai-prompt" data-prompt="Prepare my day">📅 Prepare my day</span>
      <span class="home-ai-prompt" data-prompt="What needs my attention right now?">🎯 What needs attention?</span>
      <span class="home-ai-prompt" data-prompt="Summarize my important tasks">📋 My tasks</span>
      <span class="home-ai-prompt" data-prompt="Show active projects status">📈 Project status</span>
      <span class="home-ai-prompt" data-prompt="Find the best train from Arnhem to Utrecht Central">🚆 Best train now</span>
    </div>
    <div class="home-ai-input-row">
      <input class="home-ai-input" id="homeAiInput" placeholder="Ask NEXORA anything…" autocomplete="off" spellcheck="false">
      <button class="home-ai-send" id="homeAiSendBtn">▶</button>
    </div>
  </div>`;

  // Wire AI command bar
  wireHomeAiBar();

  // Fetch all data in parallel
  const [briefingResult, teamResult, routerResult, nsResult] = await Promise.allSettled([
    apiFetch("/api/life/briefing"),
    apiFetch("/api/widgets/team"),
    apiFetch("/api/router/status"),
    apiFetch("/api/widgets/ns"),
  ]);

  // ── A: Header stats (populated after data arrives) ──
  renderHomeHeader(briefingResult, nsResult);

  // ── B: Daily Briefing ──
  renderHomeBriefing(briefingResult);

  // ── C: Priorities ──
  renderHomePriorities(briefingResult);

  // ── E: Workspace ──
  renderHomeWorkspace(teamResult);

  // ── F: Communications ──
  renderHomeComms();

  // ── G: Daily Life ──
  renderHomeLife(briefingResult, nsResult);

  // ── H: System Status ──
  renderHomeSystem(routerResult);
}

function renderHomeHeader(briefingResult, nsResult) {
  const stats = el("homeHeaderStats");
  if (!stats) return;
  const chips = [];

  const b = briefingResult.status === "fulfilled" ? briefingResult.value : null;
  const ns = nsResult.status === "fulfilled" ? nsResult.value : null;

  // Weather chip
  if (b?.weather) {
    const w = b.weather;
    const icon = wmoEmoji(w.code || 0);
    const temp = w.temp != null ? `${Math.round(w.temp)}°C` : "—";
    chips.push(`<span class="home-hstat">${icon} ${temp} Arnhem</span>`);
  } else {
    chips.push(`<span class="home-hstat">☁️ Arnhem</span>`);
  }

  // Priorities chip
  const taskCount = b?.openTasks?.length || 0;
  const hasDisruptions = b?.disruptions?.length > 0;
  if (taskCount > 0) {
    chips.push(`<span class="home-hstat clickable" onclick="el('homePriorities').scrollIntoView({behavior:'smooth'})">
      <div class="home-hstat-dot wrn"></div>${taskCount} task${taskCount > 1 ? "s" : ""} pending
    </span>`);
  } else {
    chips.push(`<span class="home-hstat"><div class="home-hstat-dot ok"></div>All clear</span>`);
  }

  // Transport chip
  if (hasDisruptions) {
    chips.push(`<span class="home-hstat clickable" onclick="showPage('page-life')">
      <div class="home-hstat-dot wrn"></div>${b.disruptions.length} transport notice${b.disruptions.length > 1 ? "s" : ""}
    </span>`);
  } else if (ns && !ns.demo && ns.departures?.length) {
    const next = ns.departures[0];
    const time = fmtHomeTime(next.plannedDepartureTime || next.time);
    chips.push(`<span class="home-hstat clickable" onclick="showPage('page-life')">
      <div class="home-hstat-dot ok"></div>🚆 ${time} Arnhem → Utrecht
    </span>`);
  }

  stats.innerHTML = chips.join("");
}

function renderHomeBriefing(briefingResult) {
  const box = el("homeBriefing");
  if (!box) return;

  if (briefingResult.status !== "fulfilled") {
    box.innerHTML = `<div class="home-empty"><span class="home-empty-ic">⚠️</span>Briefing unavailable — server unreachable.</div>`;
    return;
  }

  const data = briefingResult.value;
  const items = [];

  // Build contextual items from actual data
  if (data.weather) {
    const w = data.weather;
    const temp = Math.round(w.temp);
    const desc = wmoDesc(w.code || 0);
    const precip = w.precipPct > 50 ? ` · Rain likely (${w.precipPct}%)` : "";
    items.push({
      ic: wmoEmoji(w.code || 0),
      title: `${temp}°C — ${desc}`,
      desc: `Arnhem${precip}`,
      page: "page-life",
    });
  }

  if (data.disruptions?.length > 0) {
    data.disruptions.slice(0, 2).forEach((d) => {
      items.push({
        ic: "⚠️",
        title: d.title || "Transport disruption",
        desc: d.description?.slice(0, 90) || "Check NS for details",
        page: "page-life",
      });
    });
  } else {
    items.push({
      ic: "✅",
      title: "No transport disruptions",
      desc: "Arnhem → Utrecht route is clear",
      page: "page-life",
    });
  }

  if (data.openTasks?.length > 0) {
    const high = data.openTasks.filter((t) => t.priority === "high");
    if (high.length) {
      high.slice(0, 2).forEach((t) => {
        items.push({
          ic: "🔴",
          title: t.title,
          desc: "High priority task · Daily Life",
          page: "page-life",
        });
      });
    } else {
      items.push({
        ic: "📋",
        title: `${data.openTasks.length} open task${data.openTasks.length > 1 ? "s" : ""}`,
        desc: "No high-priority items",
        page: "page-life",
      });
    }
  } else {
    items.push({
      ic: "✅",
      title: "No open tasks",
      desc: "All tasks completed",
      page: "page-life",
    });
  }

  // AI summary text at top
  const briefText = data.briefing
    ? `<div class="home-briefing-text">${esc(data.briefing)}</div>`
    : "";

  const itemsHtml = items
    .map(
      (it) => `
    <div class="home-briefing-item" onclick="showPage('${it.page}')">
      <span class="home-briefing-item-ic">${it.ic}</span>
      <div class="home-briefing-item-body">
        <div class="home-briefing-item-title">${esc(it.title)}</div>
        <div class="home-briefing-item-desc">${esc(it.desc)}</div>
      </div>
      <span class="home-briefing-item-arrow">›</span>
    </div>`,
    )
    .join("");

  const ts = data.generatedAt
    ? `<div class="home-briefing-ts">Updated ${ago(data.generatedAt)}</div>`
    : "";

  box.innerHTML = briefText + itemsHtml + ts;
}

function renderHomePriorities(briefingResult) {
  const box = el("homePriorities");
  if (!box) return;

  const data = briefingResult.status === "fulfilled" ? briefingResult.value : null;
  const tasks = data?.openTasks || [];

  if (!tasks.length) {
    box.innerHTML = `<div class="home-empty"><span class="home-empty-ic">✅</span>No pending priorities.<br>Your system is clear.</div>`;
    return;
  }

  const priorityOrder = { high: 0, normal: 1, low: 2 };
  const sorted = [...tasks].sort(
    (a, b) => (priorityOrder[a.priority] ?? 1) - (priorityOrder[b.priority] ?? 1),
  );

  box.innerHTML = sorted
    .slice(0, 6)
    .map((t) => {
      const prio = t.priority === "high" ? "high" : t.priority === "low" ? "low" : "normal";
      const label = prio === "high" ? "HIGH" : prio === "low" ? "LOW" : "NORMAL";
      return `
    <div class="home-priority">
      <div class="home-prio-dot ${prio}"></div>
      <div class="home-priority-body">
        <div class="home-priority-title">${esc(t.title)}</div>
        <div class="home-priority-meta">${t.due_date ? `Due ${t.due_date}` : "No deadline"} · Daily Life</div>
      </div>
      <span class="home-priority-badge ${prio}">${label}</span>
    </div>`;
    })
    .join("");

  if (tasks.length > 6) {
    box.innerHTML += `<div class="home-briefing-ts" style="margin-top:10px">+${tasks.length - 6} more tasks — <span class="home-card-action" onclick="showPage('page-life')" style="cursor:pointer">View all →</span></div>`;
  }
}

function renderHomeWorkspace(teamResult) {
  const box = el("homeWorkspace");
  if (!box) return;

  const team = teamResult.status === "fulfilled" ? teamResult.value : null;

  const modules = [
    {
      ic: "🏢",
      name: "Work — ZARA Utrecht",
      status:
        team && !team.demo
          ? `${team.teamSize ?? "?"} team members · ${team.todayAbsences?.length ?? 0} absent today`
          : "Logistics Hub · Store 9329",
      badge: team && !team.demo ? "ACTIVE" : "OPEN",
      badgeCls: "ok",
      page: "page-work",
    },
    {
      ic: "🗺",
      name: "Operations Manager",
      status: "Regional stores · Visit planner · Follow-ups",
      badge: "OPEN",
      badgeCls: "",
      page: "page-work",
      mode: "ops",
    },
    {
      ic: "📈",
      name: "Projects & Growth",
      status: "GitHub · Analytics · Community",
      badge: "OPEN",
      badgeCls: "",
      page: "page-biz",
    },
    {
      ic: "🌍",
      name: "Intelligence",
      status: "Markets · News · NL Immigration",
      badge: "OPEN",
      badgeCls: "",
      page: "page-intel",
    },
  ];

  box.innerHTML = modules
    .map(
      (m) => `
    <div class="home-work-module" onclick="showPage('${m.page}')${m.mode ? `;showWorkMode('${m.mode}')` : ""}">
      <span class="home-wm-ic">${m.ic}</span>
      <div class="home-wm-body">
        <div class="home-wm-name">${esc(m.name)}</div>
        <div class="home-wm-status">${esc(m.status)}</div>
      </div>
      <span class="home-wm-badge ${m.badgeCls}">${m.badge}</span>
    </div>`,
    )
    .join("");

  // Show ZARA team details if available
  if (team && !team.demo && team.todayAbsences?.length) {
    const names = team.todayAbsences
      .slice(0, 3)
      .map((a) => a.name?.split(",")[1]?.trim() || a.name)
      .join(", ");
    box.innerHTML =
      `<div class="home-disruption" style="background:rgba(251,191,36,.08);border-color:rgba(251,191,36,.15);margin-bottom:12px"><span class="home-disruption-ic">👤</span><span>Absent today: ${esc(names)}${team.todayAbsences.length > 3 ? ` +${team.todayAbsences.length - 3}` : ""}</span></div>` +
      box.innerHTML;
  }
}

function renderHomeComms() {
  const box = el("homeComms");
  if (!box) return;

  const channels = [
    { ic: "✈️", name: "Telegram", key1: "tgram1_url", key2: "tgram2_url", win: "nexora-tgram" },
    { ic: "📱", name: "WhatsApp", key1: "wa1_url", key2: "wa2_url", win: "nexora-wa" },
    { ic: "📸", name: "Instagram", key1: "insta1_url", key2: "insta2_url", win: "nexora-insta" },
  ];

  box.innerHTML =
    channels
      .map((c) => {
        const url =
          NXR.settings[c.key1] ||
          (c.name === "Telegram"
            ? "https://web.telegram.org"
            : c.name === "WhatsApp"
              ? "https://web.whatsapp.com"
              : "https://www.instagram.com");
        return `
    <div class="home-comm-launcher">
      <span class="home-comm-ic">${c.ic}</span>
      <span class="home-comm-name">${esc(c.name)}</span>
      <button class="home-comm-btn" onclick="window.open('${esc(url)}','${esc(c.win)}','noopener')">Open ↗</button>
    </div>`;
      })
      .join("") +
    `<p class="home-comm-note">⚠️ Messages require your explicit approval before sending. NEXORA never sends automatically.</p>`;
}

function renderHomeLife(briefingResult, nsResult) {
  const box = el("homeLife");
  if (!box) return;

  const b = briefingResult.status === "fulfilled" ? briefingResult.value : null;
  const ns = nsResult.status === "fulfilled" ? nsResult.value : null;

  let html = "";

  // Weather
  if (b?.weather) {
    const w = b.weather;
    html += `
    <div class="home-weather-row">
      <span class="home-weather-ic">${wmoEmoji(w.code || 0)}</span>
      <div>
        <div class="home-weather-temp">${Math.round(w.temp)}°</div>
        <div class="home-weather-desc">${wmoDesc(w.code || 0)}${w.precipPct > 50 ? ` · Rain ${w.precipPct}%` : ""}</div>
      </div>
    </div>`;
  }

  // Disruptions
  if (b?.disruptions?.length) {
    b.disruptions.slice(0, 2).forEach((d) => {
      html += `<div class="home-disruption"><span class="home-disruption-ic">⚠️</span><span>${esc(d.title || "Transport notice")}</span></div>`;
    });
  }

  // Trains
  if (ns && !ns.demo && ns.departures?.length) {
    html += ns.departures
      .slice(0, 4)
      .map((d) => {
        const time = fmtHomeTime(d.plannedDepartureTime || d.time);
        const dest = d.direction || d.destination || "Utrecht Centraal";
        const track = d.plannedTrack || d.track || "?";
        const delay =
          d.actualDepartureTime && d.plannedDepartureTime
            ? Math.round(
                (new Date(d.actualDepartureTime) - new Date(d.plannedDepartureTime)) / 60000,
              )
            : d.delayMinutes || 0;
        const cancelled = d.cancelled || d.status === "CANCELLED";
        return `
      <div class="home-transport-row" onclick="showPage('page-life')" ${cancelled ? 'style="opacity:.4;text-decoration:line-through"' : ""}>
        <div>
          <div class="home-train-time">${esc(time)}</div>
          ${delay > 0 ? `<div class="home-train-delay">+${delay}′</div>` : ""}
        </div>
        <div class="home-train-dest">${esc(dest.slice(0, 28))}</div>
        <div class="home-train-track">spoor ${esc(String(track))}</div>
      </div>`;
      })
      .join("");
  } else if (ns?.demo) {
    html += `<div class="home-empty" style="padding:14px 0"><span style="font-size:12px">NS API not configured — <span class="home-card-action" onclick="showPage('page-mem')" style="cursor:pointer">Set up key →</span></span></div>`;
  } else {
    html += `<div class="home-empty" style="padding:14px 0"><span class="home-empty-ic">🚆</span>Transport unavailable</div>`;
  }

  html += `<div style="margin-top:12px"><button class="home-qa" style="width:100%;justify-content:center;border-radius:10px" onclick="showPage('page-life')">🗺 Open Journey Planner</button></div>`;

  box.innerHTML = html;
}

function renderHomeSystem(routerResult) {
  const box = el("homeSystem");
  if (!box) return;

  if (routerResult.status !== "fulfilled") {
    box.innerHTML = `<div class="home-empty"><span class="home-empty-ic">⚡</span>AI system status unavailable</div>`;
    return;
  }

  const s = routerResult.value;
  const tier = s.lastTier || "—";
  const model = s.lastProviderLabel || s.lastModel || "—";
  const total = (s.requestsFree || 0) + (s.requestsPro || 0);
  const cost = Number(s.estimatedCostUSD) || 0;
  const isActive = tier === "free" || tier === "pro";

  // Also update the topbar pill
  updateRouterPill(tier, model);

  const rows = [
    { label: "AI Router", val: isActive ? "Active" : "Standby", cls: isActive ? "ok" : "off" },
    {
      label: "Active model",
      val: model !== "—" ? model : "Not used yet",
      cls: model !== "—" ? "ok" : "off",
    },
    {
      label: "Tier",
      val: tier === "pro" ? "Pro" : tier === "free" ? "Free" : "—",
      cls: tier === "pro" ? "ok" : tier === "free" ? "" : "off",
    },
    { label: "Requests", val: total > 0 ? String(total) : "None yet", cls: "" },
    {
      label: "Est. cost",
      val: total > 0 ? `$${cost < 1 ? cost.toFixed(4) : cost.toFixed(2)}` : "—",
      cls: "",
    },
    { label: "Memory", val: "Supabase Cloud", cls: "ok" },
    { label: "Sync", val: "EU West", cls: "ok" },
  ];

  box.innerHTML = rows
    .map(
      (r) => `
    <div class="home-sys-row">
      <span class="home-sys-label">${esc(r.label)}</span>
      <span class="home-sys-val ${r.cls}">${esc(r.val)}</span>
    </div>`,
    )
    .join("");
}

function wireHomeAiBar() {
  const input = el("homeAiInput");
  const sendBtn = el("homeAiSendBtn");
  if (!input || !sendBtn) return;

  // Prompt chips
  document.querySelectorAll(".home-ai-prompt[data-prompt]").forEach((chip) => {
    chip.addEventListener("click", () => {
      input.value = chip.dataset.prompt;
      input.focus();
    });
  });

  function sendToChat() {
    const text = input.value.trim();
    if (!text) return;
    // Navigate to chat and pre-fill
    showPage("page-chat");
    const chatInput = el("chatInput");
    if (chatInput) {
      chatInput.value = text;
      chatInput.dispatchEvent(new Event("input"));
      chatInput.focus();
    }
    input.value = "";
  }

  sendBtn.addEventListener("click", sendToChat);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendToChat();
    }
  });
}

// ══ COMMUNICATIONS / INBOX ══════════════════════════════════════════════

function openAccount(url, windowName) {
  const w = window.open(url, windowName, "noopener");
  if (w) w.focus();
}

function renderInbox() {
  const messaging = [
    {
      ic: "✈️",
      name: "Telegram",
      slots: [
        {
          label: "Compte 1",
          url: NXR.settings["tgram1_url"] || "https://web.telegram.org",
          win: "nexora-tgram-1",
        },
        {
          label: "Compte 2",
          url: NXR.settings["tgram2_url"] || "https://web.telegram.org",
          win: "nexora-tgram-2",
        },
      ],
    },
    {
      ic: "📱",
      name: "WhatsApp",
      slots: [
        {
          label: "Compte 1",
          url: NXR.settings["wa1_url"] || "https://web.whatsapp.com",
          win: "nexora-wa-1",
        },
        {
          label: "Compte 2",
          url: NXR.settings["wa2_url"] || "https://web.whatsapp.com",
          win: "nexora-wa-2",
        },
      ],
    },
    {
      ic: "📸",
      name: "Instagram",
      slots: [
        {
          label: "Compte 1",
          url: NXR.settings["insta1_url"] || "https://www.instagram.com",
          win: "nexora-insta-1",
        },
        {
          label: "Compte 2",
          url: NXR.settings["insta2_url"] || "https://www.instagram.com",
          win: "nexora-insta-2",
        },
      ],
    },
  ];

  const lp = el("inboxLaunchPads");
  if (lp) {
    lp.innerHTML = messaging
      .map(
        (p) => `
      <div class="launchpad-card">
        <div class="launchpad-head">
          <span class="launchpad-head-icon">${p.ic}</span>
          ${esc(p.name)}
        </div>
        <div class="launchpad-slots">
          ${p.slots
            .map(
              (s) => `
          <div class="launchpad-slot">
            <div>
              <div class="launchpad-label">${esc(s.label)}</div>
              <div class="launchpad-url">${esc(s.url)}</div>
            </div>
            <button class="launchpad-btn" data-url="${esc(s.url)}" data-win="${esc(s.win)}">
              Ouvrir ↗
            </button>
          </div>`,
            )
            .join("")}
        </div>
      </div>`,
      )
      .join("");

    lp.querySelectorAll(".launchpad-btn[data-url]").forEach((btn) => {
      btn.addEventListener("click", () => openAccount(btn.dataset.url, btn.dataset.win));
    });
  }

  const socials = [
    { ic: "💼", name: "LinkedIn", url: "https://www.linkedin.com", win: "nexora-linkedin" },
    { ic: "🔴", name: "Reddit", url: "https://www.reddit.com", win: "nexora-reddit" },
    { ic: "✖️", name: "X / Twitter", url: "https://x.com", win: "nexora-x" },
  ];

  const sb = el("inboxSocials");
  if (sb) {
    sb.innerHTML =
      `<div class="card">` +
      socials
        .map(
          (s) => `
      <div class="list-row">
        <span>${s.ic} ${esc(s.name)}</span>
        <button class="launchpad-btn" style="padding:5px 11px;font-size:11px"
          data-url="${esc(s.url)}" data-win="${esc(s.win)}">Ouvrir ↗</button>
      </div>`,
        )
        .join("") +
      `</div>`;

    sb.querySelectorAll(".launchpad-btn[data-url]").forEach((btn) => {
      btn.addEventListener("click", () => openAccount(btn.dataset.url, btn.dataset.win));
    });
  }

  const approvalBox = el("inboxApprovalSettings");
  if (approvalBox) {
    approvalBox.innerHTML = `
      <div class="card">
        <div class="card-head"><span class="card-title">Niveaux d'approbation</span></div>
        <div class="approval-card">
          <div class="approval-level level-1">L1 — Toujours demander</div>
          <div class="approval-msg">Rédige une réponse, attend la validation manuelle avant envoi. Pour les contacts importants ou les sujets sensibles.</div>
        </div>
        <div class="approval-card">
          <div class="approval-level level-2">L2 — Conditionnel</div>
          <div class="approval-msg">Réponses automatiques dans des périmètres pré-approuvés (contacts de confiance, sujets définis).</div>
        </div>
        <div class="approval-card" style="margin-bottom:0">
          <div class="approval-level level-3">L3 — Automatique</div>
          <div class="approval-msg">Accusés de réception routiniers à faible risque sans intervention humaine.</div>
        </div>
      </div>`;
  }
}

// ══ FREE AI PROVIDERS (Settings) ════════════════════════════════════════

async function renderProviders() {
  const box = el("aiProvidersCard");
  if (!box) return;
  try {
    const data = await apiFetch("/api/router/providers");
    const all = [...(data.providers || []), data.litellm].filter(Boolean);
    box.innerHTML =
      all
        .map((p) => {
          const routerStatus = p.routerStatus || (p.configured ? "ACTIVE" : "NOT_CONFIGURED");
          let statusBadge;
          if (routerStatus === "ACTIVE") {
            statusBadge = `<span class="badge b-ok" style="font-size:9px">✓ Actif</span>`;
          } else if (routerStatus === "STANDBY") {
            statusBadge = `<span class="badge b-w" style="font-size:9px">⏸ Standby</span>`;
          } else {
            statusBadge = `<span class="badge b-off" style="font-size:9px">Non configuré</span>`;
          }
          const tierBadge =
            p.tier === "pro"
              ? `<span class="badge b-w" style="font-size:9px">Pro</span>`
              : `<span class="badge b-live" style="font-size:9px">Gratuit</span>`;
          return `
        <div class="provider-row">
          <div class="provider-info">
            <div class="provider-name">${esc(p.name)}</div>
            <div class="provider-meta">${esc(p.specialty || "")}</div>
            <div class="provider-meta" style="margin-top:2px">${esc(p.freeLimit || "")}</div>
            ${
              p.envKey
                ? `<div class="provider-meta" style="margin-top:4px">Env : <span class="provider-env">${esc(p.envKey)}</span></div>`
                : ""
            }
          </div>
          <div class="provider-actions">
            ${statusBadge} ${tierBadge}
            ${
              p.getKey
                ? `<a href="${esc(p.getKey)}" target="_blank" rel="noopener" class="provider-link">Obtenir clé →</a>`
                : ""
            }
          </div>
        </div>`;
        })
        .join("") +
      `<div class="alert a-info" style="margin-top:12px;font-size:11.5px;margin-bottom:0">
        <span class="ai">💡</span>
        <span>Cascade automatique : Groq → Gemini → OpenRouter → NVIDIA → Cohere → LiteLLM/Claude.
        <br><code style="font-size:10px">GROQ_API_KEY=gsk_... node server.js</code></span>
      </div>`;
  } catch (_) {
    if (box)
      box.innerHTML = `<div class="alert a-w"><span class="ai">⚠️</span><span>Impossible de charger le statut des fournisseurs.</span></div>`;
  }
}

// ══ BUSINESS & GROWTH ═══════════════════════════════════════════════════

async function renderBiz() {
  try {
    const data = await apiFetch("/api/widgets/github?user=Qlf296");
    const badge = data.demo
      ? '<span class="badge b-demo">demo</span>'
      : '<span class="badge b-live">live</span>';
    const rows =
      (data.repos || [])
        .map(
          (r) =>
            `<div class="list-row">
        <a href="${r.url}" target="_blank" rel="noopener">${esc(r.name)}</a>
        <span>★ ${r.stars}</span>
      </div>`,
        )
        .join("") || '<span class="loading-txt">Aucun dépôt trouvé.</span>';
    el("bizGithub").innerHTML = `
      <div class="card">
        <div class="card-head"><span class="card-title">GitHub — Qlf296</span>${badge}</div>
        ${rows}
        ${data.note ? `<div class="loading-txt" style="margin-top:8px">${esc(data.note)}</div>` : ""}
      </div>`;
  } catch (_) {
    el("bizGithub").innerHTML =
      `<div class="alert a-d"><span class="ai">⚠️</span><span>GitHub inaccessible.</span></div>`;
  }

  try {
    const data = await apiFetch("/api/widgets/reddit?sub=webdev");
    const badge = data.demo
      ? '<span class="badge b-demo">demo</span>'
      : '<span class="badge b-live">live</span>';
    const rows = (data.posts || [])
      .map(
        (p) =>
          `<div class="list-row">
        <a href="${p.url}" target="_blank" rel="noopener">${esc(p.title.slice(0, 90))}</a>
        <span>↑${p.score}</span>
      </div>`,
      )
      .join("");
    el("bizReddit").innerHTML = `
      <div class="card">
        <div class="card-head"><span class="card-title">r/webdev</span>${badge}</div>
        ${rows}
      </div>`;
  } catch (_) {
    el("bizReddit").innerHTML =
      `<div class="alert a-d"><span class="ai">⚠️</span><span>Reddit inaccessible.</span></div>`;
  }
}

// ══ INTELLIGENCE ════════════════════════════════════════════════════════

// ══ INTELLIGENCE — PERSONAL GLOBAL INTELLIGENCE CENTER ═══════════════════

const INTEL_TABS = [
  { id: "overview", icon: "🏠", label: "Overview" },
  { id: "global", icon: "🌍", label: "Global" },
  { id: "markets", icon: "📈", label: "Markets" },
  { id: "algeria", icon: "🇩🇿", label: "Algeria" },
  { id: "ukraine", icon: "🇺🇦", label: "Ukraine" },
  { id: "netherlands", icon: "🇳🇱", label: "Netherlands" },
  { id: "immigration", icon: "🛂", label: "IND & Immigration" },
  { id: "tech", icon: "🤖", label: "Tech & AI" },
  { id: "research", icon: "🔬", label: "Research" },
  { id: "watchlists", icon: "📡", label: "Watchlists" },
  { id: "saved", icon: "🔖", label: "Saved" },
];

const INTEL_CAT_ICONS = {
  world: "🌍",
  europe: "🇪🇺",
  algeria: "🇩🇿",
  ukraine: "🇺🇦",
  nl: "🇳🇱",
  tech: "🤖",
  business: "📊",
  immigration: "🛂",
};

function intelRelTime(dateStr) {
  if (!dateStr) return "";
  const diff = Date.now() - new Date(dateStr).getTime();
  const m = Math.floor(diff / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

function intelArticleHTML(a, cat) {
  const icon = INTEL_CAT_ICONS[cat] || "📰";
  return `<div class="intel-article" onclick="intelOpenArticle('${encodeURIComponent(a.link || "")}')">
    <div class="intel-article-ic">${icon}</div>
    <div class="intel-article-body">
      <div class="intel-article-title"><a href="${esc(a.link || "#")}" target="_blank" rel="noopener" onclick="event.stopPropagation()">${esc(a.title || "")}</a></div>
      <div class="intel-article-meta">
        <span class="intel-article-source">${esc(a.source || "")}</span>
        <span class="intel-article-time">${intelRelTime(a.pubDate)}</span>
      </div>
      ${a.summary ? `<div class="intel-article-summary">${esc(a.summary)}</div>` : ""}
      <div class="intel-article-actions">
        <a href="${esc(a.link || "#")}" target="_blank" rel="noopener" class="intel-article-btn">Read →</a>
        <button class="intel-article-btn save" onclick="event.stopPropagation();intelSaveArticle(${encodeURIComponent(JSON.stringify({ title: a.title, url: a.link, source: a.source, summary: a.summary, category: cat }))})">🔖 Save</button>
      </div>
    </div>
  </div>`;
}

function intelOpenArticle(encodedUrl) {
  const url = decodeURIComponent(encodedUrl);
  if (url && url !== "#") window.open(url, "_blank", "noopener");
}

async function intelSaveArticle(encodedData) {
  try {
    const data = JSON.parse(decodeURIComponent(encodedData));
    await apiFetch("/api/intel/saved", { method: "POST", body: JSON.stringify(data) });
    showToast("Article saved to Intelligence");
  } catch (_) {
    showToast("Save failed", "error");
  }
}

async function intelDeleteSaved(id) {
  try {
    await apiFetch(`/api/intel/saved?id=${id}`, { method: "DELETE" });
    renderIntelTab("saved");
  } catch (_) {}
}

async function intelDeleteWatchlist(id) {
  try {
    await apiFetch(`/api/intel/watchlists?id=${id}`, { method: "DELETE" });
    renderIntelTab("watchlists");
  } catch (_) {}
}

function showIntelTab(tabId) {
  document
    .querySelectorAll(".intel-tab")
    .forEach((t) => t.classList.toggle("active", t.dataset.tab === tabId));
  document
    .querySelectorAll(".intel-section")
    .forEach((s) => s.classList.toggle("active", s.id === `intel-sec-${tabId}`));
  window._intelActiveTab = tabId;
  renderIntelTab(tabId);
}

async function renderIntelTab(tabId) {
  const sec = el(`intel-sec-${tabId}`);
  if (!sec) return;
  sec.innerHTML = `<div class="intel-loading">⟳ Loading ${tabId}…</div>`;

  try {
    if (tabId === "overview") await renderIntelOverview(sec);
    else if (tabId === "global") await renderIntelFeed(sec, "world", "World News");
    else if (tabId === "markets") await renderIntelMarkets(sec);
    else if (tabId === "algeria")
      await renderIntelCountry(
        sec,
        "algeria",
        "🇩🇿",
        "Algeria",
        "Official sources · APS · BBC Africa · DW",
      );
    else if (tabId === "ukraine")
      await renderIntelCountry(
        sec,
        "ukraine",
        "🇺🇦",
        "Ukraine",
        "Ukrinform (official) · BBC Europe",
      );
    else if (tabId === "netherlands")
      await renderIntelCountry(sec, "nl", "🇳🇱", "Netherlands", "DutchNews.nl · BBC Europe");
    else if (tabId === "immigration") await renderIntelImmigration(sec);
    else if (tabId === "tech") await renderIntelFeed(sec, "tech", "Technology & AI");
    else if (tabId === "research") await renderIntelResearch(sec);
    else if (tabId === "watchlists") await renderIntelWatchlists(sec);
    else if (tabId === "saved") await renderIntelSaved(sec);
  } catch (err) {
    sec.innerHTML = `<div class="intel-empty"><span class="intel-empty-ic">⚠️</span>Error loading: ${esc(err.message)}</div>`;
  }
}

async function renderIntelOverview(sec) {
  const [ovData, mkData] = await Promise.allSettled([
    apiFetch("/api/intel/overview"),
    apiFetch("/api/intel/markets"),
  ]);

  const ov = ovData.status === "fulfilled" ? ovData.value : null;
  const mk = mkData.status === "fulfilled" ? mkData.value : null;

  let html = "";

  // Market snapshot
  if (mk) {
    const btc = mk.crypto?.find((c) => c.symbol === "BTC");
    const eth = mk.crypto?.find((c) => c.symbol === "ETH");
    const eur = mk.fx?.find((f) => f.pair === "EUR/USD");
    const sp = mk.indices?.find((i) => i.symbol === "SPX");
    const aex = mk.indices?.find((i) => i.symbol === "AEX");

    const mkStat = (label, val, chg) => {
      const c = chg != null ? (chg >= 0 ? "#34d399" : "#f87171") : "var(--txt3)";
      const sign = chg != null ? (chg >= 0 ? "+" : "") : "";
      const sub =
        chg != null
          ? `<div class="intel-stat-sub" style="color:${c}">${sign}${chg.toFixed(2)}%</div>`
          : `<div class="intel-stat-sub">—</div>`;
      return `<div class="intel-stat"><div class="intel-stat-label">${label}</div><div class="intel-stat-value">${val}</div>${sub}</div>`;
    };

    html += `<div class="intel-overview-grid">
      ${btc ? mkStat("Bitcoin", "$" + (btc.priceUsd || 0).toLocaleString(), btc.change24h) : ""}
      ${eur ? mkStat("EUR/USD", eur.rate.toFixed(4), null) : ""}
      ${sp ? mkStat("S&P 500", sp.close.toLocaleString(), sp.change) : ""}
      ${aex ? mkStat("AEX", aex.close.toFixed(1), aex.change) : ""}
    </div>`;
  }

  // Top briefing
  const articles = ov?.briefing || [];
  if (articles.length > 0) {
    html += `<div class="intel-card">
      <div class="intel-card-head">
        <span class="intel-card-title">📰 Today's Briefing</span>
        <span class="intel-ts">Updated ${intelRelTime(ov?.fetchedAt)}</span>
      </div>
      <div class="intel-card-body">${articles.map((a) => intelArticleHTML(a, "world")).join("")}</div>
    </div>`;
  } else {
    html += `<div class="intel-empty"><span class="intel-empty-ic">📡</span>Loading world briefing…<br><small>RSS feeds may take a moment on first load.</small></div>`;
  }

  // Quick links
  html += `<div class="intel-card">
    <div class="intel-card-head"><span class="intel-card-title">🔗 Official Sources</span></div>
    <div class="intel-card-body">
      ${[
        {
          name: "IND — Netherlands",
          url: "https://ind.nl/en",
          desc: "Immigration & Naturalisation Service",
        },
        {
          name: "Rijksoverheid.nl",
          url: "https://www.rijksoverheid.nl",
          desc: "Official Dutch Government",
        },
        {
          name: "EC — Migration & Asylum",
          url: "https://home-affairs.ec.europa.eu/policies/migration-and-asylum_en",
          desc: "EU Commission policy",
        },
        {
          name: "APS Algeria",
          url: "https://www.aps.dz/en",
          desc: "Official Algerian News Agency",
        },
        {
          name: "Ukrinform",
          url: "https://www.ukrinform.net",
          desc: "Official Ukrainian News Agency",
        },
      ]
        .map(
          ({ name, url, desc }) => `
        <div class="intel-official-link">
          <div>
            <div class="intel-official-name">${esc(name)}</div>
            <div class="intel-official-desc">${esc(desc)}</div>
          </div>
          <a href="${esc(url)}" target="_blank" rel="noopener" class="intel-article-btn">Open →</a>
        </div>`,
        )
        .join("")}
    </div>
  </div>`;

  sec.innerHTML = html;
}

async function renderIntelFeed(sec, cat, title) {
  const data = await apiFetch(`/api/intel/feeds?cat=${cat}&limit=20`);
  const articles = data.articles || [];
  const sources = data.sources || [];

  let html = `<div style="margin-bottom:14px;display:flex;flex-wrap:wrap;gap:6px;align-items:center">`;
  sources.forEach((s) => {
    html += `<span class="intel-source-pill official">📡 ${esc(s)}</span>`;
  });
  html += `</div>`;

  if (articles.length === 0) {
    html += `<div class="intel-empty"><span class="intel-empty-ic">📡</span>No articles loaded yet.<br><small>RSS feeds may take a moment. Try refreshing.</small></div>`;
  } else {
    html += `<div class="intel-card">
      <div class="intel-card-head">
        <span class="intel-card-title">${title} · ${articles.length} articles</span>
        <span class="intel-ts">${intelRelTime(data.fetchedAt)}</span>
      </div>
      <div class="intel-card-body">${articles.map((a) => intelArticleHTML(a, cat)).join("")}</div>
    </div>`;
  }

  sec.innerHTML = html;
}

async function renderIntelCountry(sec, cat, flag, name, sourceDesc) {
  const data = await apiFetch(`/api/intel/feeds?cat=${cat}&limit=20`);
  const articles = data.articles || [];

  let html = `<div class="intel-country-header">
    <span class="intel-country-flag">${flag}</span>
    <div>
      <div class="intel-country-name">${name}</div>
      <div class="intel-country-desc">${sourceDesc}</div>
    </div>
  </div>`;

  const sources = data.sources || [];
  html += `<div style="margin-bottom:14px;display:flex;flex-wrap:wrap;gap:6px">`;
  sources.forEach((s) => {
    html += `<span class="intel-source-pill official">📡 ${esc(s)}</span>`;
  });
  html += `</div>`;

  if (articles.length === 0) {
    html += `<div class="intel-empty"><span class="intel-empty-ic">📡</span>No recent articles.<br><small>Try again in a moment.</small></div>`;
  } else {
    html += `<div class="intel-card">
      <div class="intel-card-head">
        <span class="intel-card-title">${articles.length} articles</span>
        <span class="intel-ts">${intelRelTime(data.fetchedAt)}</span>
      </div>
      <div class="intel-card-body">${articles.map((a) => intelArticleHTML(a, cat)).join("")}</div>
    </div>`;
  }

  sec.innerHTML = html;
}

async function renderIntelMarkets(sec) {
  const mk = await apiFetch("/api/intel/markets");

  let html = `<div class="intel-alert info"><span class="intel-alert-ic">ℹ️</span>
    <span>Market data sourced from: ${(mk.sources || []).join(", ") || "unavailable"}. ${mk.fetchedAt ? `Last updated: ${intelRelTime(mk.fetchedAt)}` : ""}</span>
  </div>`;

  // Crypto
  if (mk.crypto?.length > 0) {
    html += `<div class="intel-market-block" style="margin-bottom:12px">
      <div class="intel-market-block-title">Cryptocurrency (CoinGecko)</div>
      ${mk.crypto
        .map((c) => {
          const chg = c.change24h;
          const up = chg == null ? null : chg >= 0;
          return `<div class="intel-market-row">
          <span class="intel-market-symbol">${esc(c.symbol)}</span>
          <span class="intel-market-name">${esc(c.name)}</span>
          <span class="intel-market-price">$${c.priceUsd ? c.priceUsd.toLocaleString(undefined, { maximumFractionDigits: 2 }) : "—"}</span>
          <span class="intel-market-chg ${up === null ? "na" : up ? "up" : "dn"}">${chg != null ? (chg >= 0 ? "+" : "") + chg.toFixed(2) + "%" : "—"}</span>
          <span class="intel-market-status live">live</span>
        </div>`;
        })
        .join("")}
    </div>`;
  }

  // FX
  if (mk.fx?.length > 0) {
    html += `<div class="intel-market-block" style="margin-bottom:12px">
      <div class="intel-market-block-title">Exchange Rates (ExchangeRate-API)</div>
      ${mk.fx
        .map(
          (f) => `<div class="intel-market-row">
        <span class="intel-market-symbol">${esc(f.pair)}</span>
        <span class="intel-market-name"></span>
        <span class="intel-market-price">${f.rate.toFixed(4)}</span>
        <span class="intel-market-chg na">—</span>
        <span class="intel-market-status live">live</span>
      </div>`,
        )
        .join("")}
    </div>`;
  }

  // Indices
  if (mk.indices?.length > 0) {
    html += `<div class="intel-market-block" style="margin-bottom:12px">
      <div class="intel-market-block-title">Indices (Stooq — previous close)</div>
      ${mk.indices
        .map((i) => {
          const up = i.change == null ? null : i.change >= 0;
          return `<div class="intel-market-row">
          <span class="intel-market-symbol">${esc(i.symbol)}</span>
          <span class="intel-market-name">${esc(i.name)}</span>
          <span class="intel-market-price">${i.close.toLocaleString(undefined, { maximumFractionDigits: 2 })}</span>
          <span class="intel-market-chg ${up === null ? "na" : up ? "up" : "dn"}">${i.change != null ? (i.change >= 0 ? "+" : "") + i.change.toFixed(2) + "%" : "—"}</span>
          <span class="intel-market-status delayed">delayed</span>
        </div>`;
        })
        .join("")}
    </div>`;
  }

  // ETFs
  if (mk.etfs?.length > 0) {
    const liveEtfs = mk.etfs.filter((e) => e.status !== "unavailable");
    const naEtfs = mk.etfs.filter((e) => e.status === "unavailable");
    if (liveEtfs.length > 0) {
      html += `<div class="intel-market-block" style="margin-bottom:12px">
        <div class="intel-market-block-title">ETF Watchlist (Yahoo Finance)</div>
        ${liveEtfs
          .map((e) => {
            const up = e.change == null ? null : e.change >= 0;
            return `<div class="intel-market-row">
            <span class="intel-market-symbol">${esc(e.symbol)}</span>
            <span class="intel-market-name"></span>
            <span class="intel-market-price">${e.close ? e.close.toFixed(2) + " " + (e.currency || "") : "—"}</span>
            <span class="intel-market-chg ${up === null ? "na" : up ? "up" : "dn"}">${e.change != null ? (e.change >= 0 ? "+" : "") + e.change.toFixed(2) + "%" : "—"}</span>
            <span class="intel-market-status ${e.status}">${e.status}</span>
          </div>`;
          })
          .join("")}
      </div>`;
    }
    if (naEtfs.length > 0) {
      html += `<div class="intel-alert warning"><span class="intel-alert-ic">⚠️</span>
        <span>Yahoo Finance unavailable for: ${naEtfs.map((e) => e.symbol).join(", ")}. This is a known intermittent issue. Stooq indices are always available as an alternative.</span>
      </div>`;
    }
  }

  if (!mk.crypto?.length && !mk.fx?.length && !mk.indices?.length) {
    html += `<div class="intel-empty"><span class="intel-empty-ic">📊</span>Market data temporarily unavailable.<br><small>All free-tier data sources unreachable. Try refreshing.</small></div>`;
  }

  sec.innerHTML = html;
}

async function renderIntelImmigration(sec) {
  const data = await apiFetch("/api/intel/immigration");

  let html = `<div class="intel-country-header">
    <span class="intel-country-flag">🛂</span>
    <div>
      <div class="intel-country-name">IND & Immigration</div>
      <div class="intel-country-desc">Official sources only · No speculation · Always verify at ind.nl</div>
    </div>
  </div>`;

  html += `<div class="intel-alert warning"><span class="intel-alert-ic">⚠️</span>
    <span><strong>Important:</strong> Immigration status and policy can change. Always verify current information directly at <a href="https://ind.nl/en" target="_blank" rel="noopener" style="color:var(--acc)">ind.nl</a> or through the official EU Commission. NEXORA never provides official legal advice.</span>
  </div>`;

  // Official sources
  const official = data.official_sources || [];
  if (official.length > 0) {
    html += `<div class="intel-card">
      <div class="intel-card-head"><span class="intel-card-title">🏛️ Official Sources</span></div>
      <div class="intel-card-body">
        ${official
          .map(
            ({ name, url }) => `
          <div class="intel-official-link">
            <div>
              <div class="intel-official-name">${esc(name)}</div>
            </div>
            <a href="${esc(url)}" target="_blank" rel="noopener" class="intel-article-btn">Open →</a>
          </div>`,
          )
          .join("")}
      </div>
    </div>`;
  }

  // Filtered news
  const articles = data.articles || [];
  if (articles.length > 0) {
    html += `<div class="intel-card">
      <div class="intel-card-head">
        <span class="intel-card-title">📰 Immigration News</span>
        <span class="intel-ts">${intelRelTime(data.fetchedAt)}</span>
      </div>
      <div class="intel-card-body">${articles.map((a) => intelArticleHTML(a, "immigration")).join("")}</div>
    </div>`;
  } else {
    html += `<div class="intel-empty"><span class="intel-empty-ic">📡</span>No immigration-specific articles right now.<br><small>Check official sources directly.</small></div>`;
  }

  sec.innerHTML = html;
}

async function renderIntelResearch(sec) {
  sec.innerHTML = `<div class="intel-ai-bar">
    <div class="intel-ai-label">🔬 NEXORA Intelligence Analyst</div>
    <div class="intel-ai-chips" id="intelResearchChips">
      <span class="intel-ai-chip" onclick="intelChipQuery(this)">What's happening in Algeria?</span>
      <span class="intel-ai-chip" onclick="intelChipQuery(this)">Ukraine war situation today</span>
      <span class="intel-ai-chip" onclick="intelChipQuery(this)">Netherlands immigration policy updates</span>
      <span class="intel-ai-chip" onclick="intelChipQuery(this)">Top AI developments this week</span>
      <span class="intel-ai-chip" onclick="intelChipQuery(this)">European market outlook</span>
      <span class="intel-ai-chip" onclick="intelChipQuery(this)">Bitcoin price analysis</span>
    </div>
    <div class="intel-ai-row">
      <input id="intelResearchInput" class="intel-ai-input" type="text" placeholder="Ask NEXORA about world events, markets, geopolitics…" />
      <button id="intelResearchSend" class="intel-ai-send" onclick="intelStreamResearch()">➤</button>
    </div>
    <div id="intelResearchResponse" class="intel-ai-response" style="display:none"></div>
  </div>
  <div class="intel-card">
    <div class="intel-card-head"><span class="intel-card-title">ℹ️ About NEXORA Intelligence Analyst</span></div>
    <div class="intel-card-body" style="padding:12px 16px;font-size:12.5px;color:var(--txt2);line-height:1.6">
      <p>NEXORA Intelligence Analyst uses AI to synthesize global information. It draws on its training knowledge and your context.</p>
      <p style="margin-top:8px"><strong>Accuracy notice:</strong> AI analysis may not reflect the latest real-time events. Always verify critical information through official sources. NEXORA never fabricates sources or presents speculation as confirmed information.</p>
    </div>
  </div>`;

  const input = el("intelResearchInput");
  if (input) {
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") intelStreamResearch();
    });
  }
}

function intelChipQuery(el) {
  const input = document.getElementById("intelResearchInput");
  if (input) {
    input.value = el.textContent;
    intelStreamResearch();
  }
}

async function intelStreamResearch() {
  const input = el("intelResearchInput");
  const btn = el("intelResearchSend");
  const responseDiv = el("intelResearchResponse");
  if (!input || !btn || !responseDiv) return;

  const q = input.value.trim();
  if (!q) return;

  btn.disabled = true;
  responseDiv.style.display = "block";
  responseDiv.innerHTML = `<span style="color:var(--txt3)">⟳ Analyzing…</span>`;

  const systemPrompt = `You are NEXORA Intelligence Analyst, a world-class geopolitical and market intelligence analyst. You provide concise, accurate, balanced analysis of world events, markets, and geopolitics. You draw on verified information and clearly distinguish between confirmed facts and analysis. You never fabricate news or present speculation as confirmed. You are helpful to a user based in the Netherlands who has connections to Algeria and follows Ukraine closely. Keep responses focused and under 300 words unless asked for more detail.`;

  try {
    const res = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        messages: [{ role: "user", content: q }],
        systemPrompt,
        stream: true,
      }),
    });

    if (!res.body) throw new Error("No response body");
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let full = "";
    responseDiv.innerHTML = "";

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = decoder.decode(value);
      const lines = chunk.split("\n");
      for (const line of lines) {
        if (line.startsWith("data: ")) {
          const raw = line.slice(6).trim();
          if (raw === "[DONE]") continue;
          try {
            const parsed = JSON.parse(raw);
            const delta = parsed.choices?.[0]?.delta?.content || parsed.delta?.text || "";
            if (delta) {
              full += delta;
              responseDiv.innerHTML = full.replace(/\n/g, "<br>");
            }
          } catch (_) {}
        }
      }
    }
    if (!full)
      responseDiv.innerHTML = `<span style="color:var(--txt3)">No response received.</span>`;
  } catch (err) {
    responseDiv.innerHTML = `<span style="color:var(--dan)">⚠️ Error: ${esc(err.message)}</span>`;
  } finally {
    btn.disabled = false;
  }
}

async function renderIntelWatchlists(sec) {
  let watchlists = [];
  try {
    watchlists = await apiFetch("/api/intel/watchlists");
  } catch (_) {}

  let html = `<div class="intel-card" style="margin-bottom:14px">
    <div class="intel-card-head"><span class="intel-card-title">➕ Add Watchlist</span></div>
    <div class="intel-card-body" style="padding:12px 16px">
      <form onsubmit="intelAddWatchlist(event)" style="display:flex;gap:8px;flex-wrap:wrap">
        <input id="intelWlName" class="fin-input" type="text" placeholder="Name (e.g. Algeria Energy)" required style="flex:1;min-width:140px" />
        <select id="intelWlCat" class="fin-select">
          <option value="world">World</option>
          <option value="algeria">Algeria</option>
          <option value="ukraine">Ukraine</option>
          <option value="nl">Netherlands</option>
          <option value="tech">Tech</option>
          <option value="business">Business</option>
        </select>
        <input id="intelWlKw" class="fin-input" type="text" placeholder="Keywords (comma-separated)" style="flex:2;min-width:140px" />
        <button class="fin-btn fin-btn-primary" type="submit">Add</button>
      </form>
    </div>
  </div>`;

  if (watchlists.length > 0) {
    html += `<div class="intel-card">
      <div class="intel-card-head"><span class="intel-card-title">📡 My Watchlists (${watchlists.length})</span></div>
      <div class="intel-card-body">
        ${watchlists
          .map(
            (w) => `<div class="intel-watchlist">
          <div class="intel-watchlist-ic">${esc(w.icon || "📡")}</div>
          <div>
            <div class="intel-watchlist-name">${esc(w.name)}</div>
            <div class="intel-watchlist-cat">${esc(w.category || "")} ${w.keywords ? "· " + esc(w.keywords) : ""}</div>
          </div>
          <button class="intel-watchlist-del" onclick="intelDeleteWatchlist(${w.id})">🗑</button>
        </div>`,
          )
          .join("")}
      </div>
    </div>`;
  } else {
    html += `<div class="intel-empty"><span class="intel-empty-ic">📡</span>No watchlists yet.<br><small>Add one above to track topics.</small></div>`;
  }

  sec.innerHTML = html;
}

async function intelAddWatchlist(e) {
  e.preventDefault();
  const name = el("intelWlName")?.value.trim();
  const cat = el("intelWlCat")?.value;
  const kw = el("intelWlKw")?.value.trim();
  if (!name) return;
  try {
    await apiFetch("/api/intel/watchlists", {
      method: "POST",
      body: JSON.stringify({
        name,
        category: cat,
        keywords: kw,
        icon: INTEL_CAT_ICONS[cat] || "📡",
      }),
    });
    renderIntelTab("watchlists");
  } catch (err) {
    showToast("Failed: " + err.message, "error");
  }
}

async function renderIntelSaved(sec) {
  let saved = [];
  try {
    saved = await apiFetch("/api/intel/saved");
  } catch (_) {}

  if (saved.length === 0) {
    sec.innerHTML = `<div class="intel-empty"><span class="intel-empty-ic">🔖</span>No saved articles.<br><small>Click "🔖 Save" on any article to save it here.</small></div>`;
    return;
  }

  sec.innerHTML = `<div class="intel-card">
    <div class="intel-card-head"><span class="intel-card-title">🔖 Saved Intelligence (${saved.length})</span></div>
    <div class="intel-card-body">
      ${saved
        .map(
          (a) => `<div class="intel-saved-item">
        <div>
          <div class="intel-saved-title"><a href="${esc(a.url || "#")}" target="_blank" rel="noopener">${esc(a.title || "Untitled")}</a></div>
          <div class="intel-saved-meta">${esc(a.source || "")} · ${intelRelTime(a.saved_at)} · ${esc(a.category || "")}</div>
        </div>
        <button class="intel-watchlist-del" onclick="intelDeleteSaved(${a.id})">🗑</button>
      </div>`,
        )
        .join("")}
    </div>
  </div>`;
}

function showToast(msg, type = "info") {
  // Reuse existing toast or create a simple one
  const t = document.createElement("div");
  t.style.cssText = `position:fixed;bottom:80px;left:50%;transform:translateX(-50%);
    background:var(--card);border:1px solid var(--cb);border-radius:var(--r);
    padding:10px 18px;font-size:13px;font-weight:600;color:var(--txt);
    box-shadow:0 4px 20px rgba(0,0,0,.18);z-index:9999;animation:fadeIn .2s;`;
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 2500);
}

async function renderIntel() {
  const wrap = el("intelWrap");
  if (!wrap) return;

  const tabsHTML = INTEL_TABS.map(
    (t) =>
      `<div class="intel-tab${t.id === "overview" ? " active" : ""}" data-tab="${t.id}" onclick="showIntelTab('${t.id}')">${t.icon} ${t.label}</div>`,
  ).join("");

  const sectionsHTML = INTEL_TABS.map(
    (t) =>
      `<div class="intel-section${t.id === "overview" ? " active" : ""}" id="intel-sec-${t.id}">
      <div class="intel-loading">⟳ Loading…</div>
    </div>`,
  ).join("");

  wrap.innerHTML = `<div class="intel-wrap">
    <div class="intel-topbar">
      <div>
        <div class="intel-title">🧠 Global Intelligence</div>
        <div class="intel-subtitle">Real news · Official sources · AI analysis</div>
      </div>
      <div class="intel-topbar-right">
        <span class="intel-ts" id="intelTs"></span>
        <button class="intel-refresh" id="intelRefreshBtn" onclick="renderIntelTab(window._intelActiveTab||'overview')">↺ Refresh</button>
      </div>
    </div>
    <div class="intel-tabs">${tabsHTML}</div>
    <div class="intel-content">${sectionsHTML}</div>
  </div>`;

  window._intelActiveTab = "overview";
  renderIntelTab("overview");
}

// ══ FINANCE & INVESTMENTS ════════════════════════════════════════════════

// ══ FINANCE — PERSONAL FINANCIAL INTELLIGENCE CENTER ═════════════════════

const FIN_CATEGORIES = {
  housing: { icon: "🏠", label: "Housing" },
  transport: { icon: "🚆", label: "Transport" },
  food: { icon: "🛒", label: "Food" },
  personal: { icon: "👤", label: "Personal" },
  family: { icon: "👨‍👩‍👦", label: "Family" },
  financial: { icon: "💰", label: "Financial" },
  health: { icon: "🏥", label: "Health" },
  education: { icon: "📚", label: "Education" },
  tech: { icon: "💻", label: "Technology" },
  other: { icon: "📦", label: "Other" },
};

function fmtEur(n) {
  const v = Number(n) || 0;
  return (
    "€ " +
    Math.abs(v).toLocaleString("nl-NL", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  );
}

function fmtEurCompact(n) {
  const v = Math.abs(Number(n) || 0);
  if (v >= 1000) return "€" + (v / 1000).toFixed(1) + "k";
  return "€" + Math.round(v);
}

function currentMonthYear() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

let finActiveTab = "overview";

async function renderFinance() {
  const wrap = el("finWrap");
  if (!wrap) return;

  const month = currentMonthYear();
  const monthLabel = new Date(month + "-01").toLocaleDateString("en-GB", {
    month: "long",
    year: "numeric",
  });

  wrap.innerHTML = `
  <div class="fin-wrap">
    <div class="fin-topbar">
      <div>
        <div class="fin-title">💶 Finance</div>
        <div class="fin-subtitle">${monthLabel} · Personal Financial Intelligence</div>
      </div>
      <button class="fin-refresh" onclick="renderFinance()">↺</button>
    </div>
    <div class="fin-tabs" id="finTabs">
      <div class="fin-tab active" data-tab="overview">📊 Overview</div>
      <div class="fin-tab" data-tab="budget">📋 Budget</div>
      <div class="fin-tab" data-tab="transactions">💳 Transactions</div>
      <div class="fin-tab" data-tab="goals">🎯 Goals</div>
      <div class="fin-tab" data-tab="portfolio">📈 Portfolio</div>
      <div class="fin-tab" data-tab="market">🌐 Markets</div>
      <div class="fin-tab" data-tab="simulator">🔮 Simulator</div>
      <div class="fin-tab" data-tab="nl">🇳🇱 NL Tax</div>
    </div>
    <div class="fin-content" id="finContent">
      <div class="home-loading"><div class="home-spinner"></div>Loading financial data…</div>
    </div>
  </div>`;

  // Wire tabs
  document.querySelectorAll(".fin-tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      document.querySelectorAll(".fin-tab").forEach((t) => t.classList.remove("active"));
      tab.classList.add("active");
      finActiveTab = tab.dataset.tab;
      renderFinTab(finActiveTab);
    });
  });

  // Set active tab from stored state
  const activeTabEl = document.querySelector(`.fin-tab[data-tab="${finActiveTab}"]`);
  if (activeTabEl) {
    document.querySelectorAll(".fin-tab").forEach((t) => t.classList.remove("active"));
    activeTabEl.classList.add("active");
  }

  // Fetch all data in parallel
  const [summary, transactions, goals, portfolio] = await Promise.allSettled([
    apiFetch(`/api/finance/summary?month=${month}`),
    apiFetch(`/api/finance/transactions?month=${month}`),
    apiFetch("/api/finance/goals"),
    apiFetch("/api/finance/portfolio"),
  ]);

  // Store globally for tab switching
  window._finData = {
    summary: summary.status === "fulfilled" ? summary.value : null,
    transactions: transactions.status === "fulfilled" ? transactions.value : [],
    goals: goals.status === "fulfilled" ? goals.value : [],
    portfolio: portfolio.status === "fulfilled" ? portfolio.value : [],
    month,
  };

  renderFinTab(finActiveTab);
}

function renderFinTab(tab) {
  const content = el("finContent");
  if (!content) return;
  const d = window._finData || {};
  const month = d.month || currentMonthYear();

  if (tab === "overview") renderFinOverview(content, d);
  else if (tab === "budget") renderFinBudget(content, d);
  else if (tab === "transactions") renderFinTransactions(content, d);
  else if (tab === "goals") renderFinGoals(content, d);
  else if (tab === "portfolio") renderFinPortfolio(content, d);
  else if (tab === "market") renderFinMarket(content);
  else if (tab === "simulator") renderFinSimulator(content);
  else if (tab === "nl") renderFinNL(content);
}

function renderFinOverview(el_, d) {
  const s = d.summary;
  const score = s?.healthScore ?? 0;
  const scoreClass = score >= 70 ? "ok" : score >= 40 ? "ok50" : "low";
  const scoreColor = score >= 70 ? "var(--ok)" : score >= 40 ? "var(--acc)" : "var(--wrn)";

  const income = s?.income?.monthly ?? 0;
  const expenses = s?.expenses?.monthly ?? 0;
  const savings = s?.savings?.monthly ?? 0;
  const savingsRate = s?.savings?.rate ?? 0;

  const alerts = [];
  if (s?.budget?.overBudget?.length) {
    s.budget.overBudget.forEach((ob) => {
      alerts.push(
        `<div class="fin-alert warning"><span class="fin-alert-ic">⚠️</span><span>Budget exceeded in <strong>${ob.category}</strong>: ${fmtEur(ob.spent)} spent vs ${fmtEur(ob.budget)} limit</span></div>`,
      );
    });
  }
  if (savingsRate < 10 && income > 0) {
    alerts.push(
      `<div class="fin-alert info"><span class="fin-alert-ic">💡</span><span>Savings rate is ${savingsRate.toFixed(0)}% — target 20%+ for financial resilience.</span></div>`,
    );
  }
  if (!alerts.length && income > 0) {
    alerts.push(
      `<div class="fin-alert success"><span class="fin-alert-ic">✅</span><span>No budget alerts this month. Keep it up!</span></div>`,
    );
  }

  el_.innerHTML = `
  <!-- Metrics -->
  <div class="fin-overview-grid">
    <div class="fin-metric">
      <div class="fin-metric-label">Monthly Income</div>
      <div class="fin-metric-value ok">${income > 0 ? fmtEurCompact(income) : "—"}</div>
      <div class="fin-metric-sub">${s?.income?.sources ?? 0} source${s?.income?.sources !== 1 ? "s" : ""}</div>
    </div>
    <div class="fin-metric">
      <div class="fin-metric-label">Monthly Expenses</div>
      <div class="fin-metric-value ${expenses > income && income > 0 ? "dan" : ""}">${expenses > 0 ? fmtEurCompact(expenses) : "—"}</div>
      <div class="fin-metric-sub">${s?.expenses?.transactions ?? 0} transaction${s?.expenses?.transactions !== 1 ? "s" : ""}</div>
    </div>
    <div class="fin-metric">
      <div class="fin-metric-label">Monthly Savings</div>
      <div class="fin-metric-value ${savings >= 0 ? "ok" : "dan"}">${income > 0 ? fmtEurCompact(savings) : "—"}</div>
      <div class="fin-metric-sub">${income > 0 ? savingsRate.toFixed(0) + "% savings rate" : "Add income to calculate"}</div>
    </div>
    <div class="fin-metric">
      <div class="fin-metric-label">Portfolio</div>
      <div class="fin-metric-value acc">${s?.portfolio?.positions > 0 ? s.portfolio.positions + " positions" : "—"}</div>
      <div class="fin-metric-sub">${s?.portfolio?.positions > 0 ? "Track in Portfolio tab" : "No positions added"}</div>
    </div>
  </div>

  <!-- Health Score -->
  <div class="fin-card">
    <div class="fin-card-head">
      <span class="fin-card-title">Financial Health Score</span>
      <button class="fin-card-action" onclick="showFinTab('budget')">Review Budget →</button>
    </div>
    <div class="fin-health-row">
      <div>
        <div class="fin-health-score ${scoreClass}">${score}</div>
        <div style="font-size:10px;color:var(--txt3);margin-top:3px">/ 100</div>
      </div>
      <div style="flex:1">
        <div class="fin-health-bar" style="margin-bottom:8px">
          <div class="fin-health-fill" style="width:${score}%;background:${scoreColor}"></div>
        </div>
        <div class="fin-health-desc">
          ${
            score >= 70
              ? "Good financial health. Keep tracking and investing consistently."
              : score >= 40
                ? "Moderate health. Focus on savings rate and budget adherence."
                : income === 0
                  ? "Add your income sources and transactions to get a real score."
                  : "Start by setting up your budget and savings goals."
          }
        </div>
      </div>
    </div>
    <div style="padding: 0 18px 14px; font-size:10.5px; color:var(--txt3)">
      Score factors: savings rate · budget adherence · goals progress · portfolio presence · income setup
    </div>
  </div>

  <!-- Alerts -->
  ${alerts.length ? `<div class="fin-card"><div class="fin-card-head"><span class="fin-card-title">Alerts</span></div><div class="fin-card-body">${alerts.join("")}</div></div>` : ""}

  <!-- Goals summary -->
  ${
    d.goals.length > 0
      ? `
  <div class="fin-card">
    <div class="fin-card-head">
      <span class="fin-card-title">Savings Goals</span>
      <button class="fin-card-action" onclick="showFinTab('goals')">All goals →</button>
    </div>
    <div class="fin-card-body">
      ${d.goals
        .slice(0, 3)
        .map((g) => {
          const pct =
            g.target_amount > 0
              ? Math.min(100, (Number(g.current_amount) / Number(g.target_amount)) * 100)
              : 0;
          return `<div style="margin-bottom:12px">
          <div style="display:flex;justify-content:space-between;margin-bottom:4px;font-size:12.5px">
            <span style="font-weight:600;color:var(--txt)">${g.icon} ${esc(g.name)}</span>
            <span style="color:var(--txt3)">${fmtEurCompact(g.current_amount)} / ${fmtEurCompact(g.target_amount)}</span>
          </div>
          <div class="fin-goal-bar"><div class="fin-goal-fill" style="width:${pct}%"></div></div>
        </div>`;
        })
        .join("")}
    </div>
  </div>`
      : ""
  }

  <!-- AI Advisor -->
  ${renderFinAIBar()}`;

  wireFinAI();
}

function renderFinBudget(el_, d) {
  const s = d.summary;
  const month = d.month;
  const monthLabel = new Date(month + "-01").toLocaleDateString("en-GB", {
    month: "long",
    year: "numeric",
  });

  // Build spending by category from transactions
  const catSpend = {};
  (d.transactions || [])
    .filter((t) => t.type === "expense")
    .forEach((t) => {
      catSpend[t.category] = (catSpend[t.category] || 0) + Number(t.amount);
    });

  // Load saved budgets
  el_.innerHTML = `
  <!-- Income setup -->
  <div class="fin-card">
    <div class="fin-card-head">
      <span class="fin-card-title">Income — ${monthLabel}</span>
      <button class="fin-card-action" onclick="showFinAddIncome()">+ Add income</button>
    </div>
    <div class="fin-card-body" id="finIncomeList">
      <div class="home-loading"><div class="home-spinner" style="width:12px;height:12px;border-width:1.5px"></div>Loading…</div>
    </div>
  </div>

  <!-- Budget limits -->
  <div class="fin-card">
    <div class="fin-card-head">
      <span class="fin-card-title">Budget Limits — ${monthLabel}</span>
      <button class="fin-card-action" onclick="showFinAddBudget()">+ Set budget</button>
    </div>
    <div class="fin-card-body" id="finBudgetList">
      <div class="home-loading"><div class="home-spinner" style="width:12px;height:12px;border-width:1.5px"></div>Loading…</div>
    </div>
  </div>

  <!-- Add income form (hidden) -->
  <div class="fin-card" id="finAddIncomeCard" style="display:none">
    <div class="fin-card-head">
      <span class="fin-card-title">Add Income Source</span>
      <button class="fin-card-action" onclick="el('finAddIncomeCard').style.display='none'">✕ Cancel</button>
    </div>
    <div class="fin-card-body">
      <div class="fin-form">
        <div class="fin-form-row">
          <div class="fin-form-group">
            <label class="fin-label">Source</label>
            <input class="fin-input" id="incSource" placeholder="e.g. ZARA Salary">
          </div>
          <div class="fin-form-group" style="max-width:120px">
            <label class="fin-label">Amount (€)</label>
            <input class="fin-input" type="number" id="incAmount" placeholder="1800" min="0" step="0.01">
          </div>
        </div>
        <div class="fin-form-row">
          <div class="fin-form-group">
            <label class="fin-label">Frequency</label>
            <select class="fin-select" id="incFrequency">
              <option value="monthly">Monthly</option>
              <option value="weekly">Weekly</option>
              <option value="yearly">Yearly</option>
              <option value="once">One-time</option>
            </select>
          </div>
          <div class="fin-form-group">
            <label class="fin-label">Category</label>
            <select class="fin-select" id="incCategory">
              <option value="employment">Employment</option>
              <option value="freelance">Freelance</option>
              <option value="investment">Investment</option>
              <option value="business">Business</option>
              <option value="other">Other</option>
            </select>
          </div>
        </div>
        <button class="fin-btn fin-btn-primary" onclick="submitAddIncome()" style="align-self:flex-start">Save Income</button>
      </div>
    </div>
  </div>

  <!-- Add budget form (hidden) -->
  <div class="fin-card" id="finAddBudgetCard" style="display:none">
    <div class="fin-card-head">
      <span class="fin-card-title">Set Budget Limit</span>
      <button class="fin-card-action" onclick="el('finAddBudgetCard').style.display='none'">✕ Cancel</button>
    </div>
    <div class="fin-card-body">
      <div class="fin-form">
        <div class="fin-form-row">
          <div class="fin-form-group">
            <label class="fin-label">Category</label>
            <select class="fin-select" id="budgCat">
              ${Object.entries(FIN_CATEGORIES)
                .map(([k, v]) => `<option value="${k}">${v.icon} ${v.label}</option>`)
                .join("")}
            </select>
          </div>
          <div class="fin-form-group" style="max-width:130px">
            <label class="fin-label">Monthly Limit (€)</label>
            <input class="fin-input" type="number" id="budgAmount" placeholder="500" min="0" step="1">
          </div>
        </div>
        <button class="fin-btn fin-btn-primary" onclick="submitAddBudget('${month}')" style="align-self:flex-start">Save Budget</button>
      </div>
    </div>
  </div>`;

  // Load income list async
  apiFetch("/api/finance/incomes")
    .then((incomes) => {
      const box = el("finIncomeList");
      if (!box) return;
      if (!incomes.length) {
        box.innerHTML = `<div class="fin-empty"><span class="fin-empty-ic">💼</span>No income sources yet.<br>Add your salary and other income to get accurate financial analysis.</div>`;
        return;
      }
      const totalMonthly = incomes.reduce((s, i) => {
        const a = Number(i.amount);
        if (i.frequency === "monthly") return s + a;
        if (i.frequency === "weekly") return s + a * 4.33;
        if (i.frequency === "yearly") return s + a / 12;
        return s + a;
      }, 0);
      box.innerHTML =
        incomes
          .map(
            (inc) => `
      <div class="fin-row">
        <span class="fin-row-label">${esc(inc.source)} <span style="font-size:10px;color:var(--txt3)">(${inc.frequency})</span></span>
        <span class="fin-row-value ok">${fmtEur(inc.amount)}</span>
        <button class="fin-row-action" onclick="deleteIncome('${inc.id}')">✕</button>
      </div>`,
          )
          .join("") +
        `<div class="fin-row" style="border-top:2px solid var(--cb);margin-top:4px">
        <span class="fin-row-label"><strong>Estimated monthly total</strong></span>
        <span class="fin-row-value ok"><strong>${fmtEur(totalMonthly)}</strong></span>
      </div>`;
    })
    .catch(() => {
      const box = el("finIncomeList");
      if (box) box.innerHTML = `<div class="fin-empty">Could not load income data.</div>`;
    });

  // Load budget list async
  apiFetch(`/api/finance/budgets?month=${month}`)
    .then((budgets) => {
      const box = el("finBudgetList");
      if (!box) return;
      if (!budgets.length) {
        box.innerHTML = `<div class="fin-empty"><span class="fin-empty-ic">📋</span>No budget limits set for ${monthLabel}.<br>Set monthly limits by category to track spending.</div>`;
        return;
      }
      box.innerHTML = budgets
        .map((b) => {
          const spent = catSpend[b.category] || 0;
          const pct = Math.min(100, b.amount > 0 ? (spent / Number(b.amount)) * 100 : 0);
          const barColor = pct > 100 ? "var(--dan)" : pct > 80 ? "var(--wrn)" : "var(--ok)";
          const cat = FIN_CATEGORIES[b.category] || FIN_CATEGORIES.other;
          return `<div class="fin-budget-item">
        <div class="fin-budget-row">
          <span class="fin-budget-name">${cat.icon} ${cat.label}</span>
          <span class="fin-budget-amounts">${fmtEur(spent)} / ${fmtEur(b.amount)}</span>
        </div>
        <div class="fin-budget-bar"><div class="fin-budget-fill" style="width:${pct}%;background:${barColor}"></div></div>
      </div>`;
        })
        .join("");
    })
    .catch(() => {});
}

function renderFinTransactions(el_, d) {
  const txs = d.transactions || [];
  const monthLabel = new Date((d.month || currentMonthYear()) + "-01").toLocaleDateString("en-GB", {
    month: "long",
    year: "numeric",
  });

  el_.innerHTML = `
  <!-- Add transaction -->
  <div class="fin-card">
    <div class="fin-card-head">
      <span class="fin-card-title">Add Transaction</span>
    </div>
    <div class="fin-card-body">
      <div class="fin-form">
        <div class="fin-form-row">
          <div class="fin-form-group">
            <label class="fin-label">Description</label>
            <input class="fin-input" id="txDesc" placeholder="e.g. Albert Heijn groceries">
          </div>
          <div class="fin-form-group" style="max-width:120px">
            <label class="fin-label">Amount (€)</label>
            <input class="fin-input" type="number" id="txAmount" placeholder="45.00" min="0" step="0.01">
          </div>
        </div>
        <div class="fin-form-row">
          <div class="fin-form-group">
            <label class="fin-label">Type</label>
            <select class="fin-select" id="txType">
              <option value="expense">Expense</option>
              <option value="income">Income</option>
            </select>
          </div>
          <div class="fin-form-group">
            <label class="fin-label">Category</label>
            <select class="fin-select" id="txCat">
              ${Object.entries(FIN_CATEGORIES)
                .map(([k, v]) => `<option value="${k}">${v.icon} ${v.label}</option>`)
                .join("")}
            </select>
          </div>
          <div class="fin-form-group" style="max-width:150px">
            <label class="fin-label">Date</label>
            <input class="fin-input" type="date" id="txDate" value="${new Date().toISOString().slice(0, 10)}">
          </div>
        </div>
        <button class="fin-btn fin-btn-primary" onclick="submitAddTransaction()" style="align-self:flex-start">Add Transaction</button>
      </div>
    </div>
  </div>

  <!-- Transaction list -->
  <div class="fin-card">
    <div class="fin-card-head">
      <span class="fin-card-title">Transactions — ${monthLabel}</span>
      <span style="font-size:11px;color:var(--txt3)">${txs.length} entries</span>
    </div>
    <div class="fin-card-body">
      ${
        txs.length === 0
          ? `<div class="fin-empty"><span class="fin-empty-ic">💳</span>No transactions this month.<br>Add your first transaction above.</div>`
          : txs
              .map((t) => {
                const cat = FIN_CATEGORIES[t.category] || FIN_CATEGORIES.other;
                return `<div class="fin-tx">
            <div class="fin-tx-ic fin-cat-${t.category}">${cat.icon}</div>
            <div class="fin-tx-body">
              <div class="fin-tx-desc">${esc(t.description)}</div>
              <div class="fin-tx-meta">${esc(t.date)} · ${cat.label}</div>
            </div>
            <div class="fin-tx-amount ${t.type}">${t.type === "income" ? "+" : "−"}${fmtEur(t.amount)}</div>
            <button class="fin-tx-del" onclick="deleteTransaction('${t.id}')">✕</button>
          </div>`;
              })
              .join("")
      }
    </div>
  </div>`;
}

function renderFinGoals(el_, d) {
  const goals = d.goals || [];

  el_.innerHTML = `
  <!-- Add goal -->
  <div class="fin-card">
    <div class="fin-card-head">
      <span class="fin-card-title">Add Savings Goal</span>
    </div>
    <div class="fin-card-body">
      <div class="fin-form">
        <div class="fin-form-row">
          <div class="fin-form-group">
            <label class="fin-label">Goal Name</label>
            <input class="fin-input" id="goalName" placeholder="e.g. Emergency Fund">
          </div>
          <div class="fin-form-group" style="max-width:60px">
            <label class="fin-label">Icon</label>
            <input class="fin-input" id="goalIcon" placeholder="🎯" maxlength="4">
          </div>
        </div>
        <div class="fin-form-row">
          <div class="fin-form-group">
            <label class="fin-label">Target Amount (€)</label>
            <input class="fin-input" type="number" id="goalTarget" placeholder="5000" min="1" step="1">
          </div>
          <div class="fin-form-group">
            <label class="fin-label">Monthly Contribution (€)</label>
            <input class="fin-input" type="number" id="goalContrib" placeholder="150" min="0" step="1">
          </div>
          <div class="fin-form-group">
            <label class="fin-label">Priority</label>
            <select class="fin-select" id="goalPriority">
              <option value="high">High</option>
              <option value="normal" selected>Normal</option>
              <option value="low">Low</option>
            </select>
          </div>
        </div>
        <button class="fin-btn fin-btn-primary" onclick="submitAddGoal()" style="align-self:flex-start">Create Goal</button>
      </div>
    </div>
  </div>

  <!-- Goals list -->
  <div class="fin-card">
    <div class="fin-card-head">
      <span class="fin-card-title">My Goals</span>
    </div>
    <div class="fin-card-body">
      ${
        goals.length === 0
          ? `<div class="fin-empty"><span class="fin-empty-ic">🎯</span>No goals yet.<br>Set your first financial goal to build a plan.</div>`
          : goals
              .map((g) => {
                const pct =
                  g.target_amount > 0
                    ? Math.min(100, (Number(g.current_amount) / Number(g.target_amount)) * 100)
                    : 0;
                const monthsLeft =
                  g.monthly_contribution > 0
                    ? Math.ceil(
                        (Number(g.target_amount) - Number(g.current_amount)) /
                          Number(g.monthly_contribution),
                      )
                    : null;
                return `<div class="fin-goal">
            <div class="fin-goal-row">
              <span class="fin-goal-ic">${g.icon || "🎯"}</span>
              <span class="fin-goal-name">${esc(g.name)}</span>
              <span class="fin-goal-pct">${pct.toFixed(0)}%</span>
            </div>
            <div class="fin-goal-amounts">
              ${fmtEur(g.current_amount)} saved of ${fmtEur(g.target_amount)} target
              ${monthsLeft ? ` · ~${monthsLeft} months at ${fmtEur(g.monthly_contribution)}/mo` : ""}
            </div>
            <div class="fin-goal-bar"><div class="fin-goal-fill${pct >= 100 ? " ok" : ""}" style="width:${pct}%"></div></div>
            <div style="display:flex;gap:8px;margin-top:8px">
              <button class="fin-goal-add-btn" onclick="showFinContribute('${g.id}', '${esc(g.name)}', ${Number(g.current_amount)})">+ Add savings</button>
              <button class="fin-goal-add-btn" style="background:rgba(248,113,113,.1);color:var(--dan)" onclick="deleteGoal('${g.id}')">Remove</button>
            </div>
          </div>`;
              })
              .join("")
      }
    </div>
  </div>

  <!-- Contribute dialog (hidden) -->
  <div class="fin-card" id="finContributeCard" style="display:none">
    <div class="fin-card-head">
      <span class="fin-card-title" id="finContributeTitle">Add Savings</span>
      <button class="fin-card-action" onclick="el('finContributeCard').style.display='none'">✕</button>
    </div>
    <div class="fin-card-body">
      <div class="fin-form">
        <div class="fin-form-group">
          <label class="fin-label">Amount to add (€)</label>
          <input class="fin-input" type="number" id="contributeAmount" placeholder="100" min="0" step="0.01">
        </div>
        <input type="hidden" id="contributeGoalId">
        <input type="hidden" id="contributeCurrentAmount">
        <button class="fin-btn fin-btn-primary" onclick="submitContribute()" style="align-self:flex-start">Add Savings</button>
      </div>
    </div>
  </div>`;
}

function renderFinPortfolio(el_, d) {
  const positions = d.portfolio || [];
  const totalInvested = positions.reduce((s, p) => s + Number(p.quantity) * Number(p.avg_price), 0);
  const totalValue = positions.reduce(
    (s, p) => s + (p.currentValue ?? Number(p.quantity) * Number(p.avg_price)),
    0,
  );
  const totalPnL = totalValue - totalInvested;
  const totalPnLPct = totalInvested > 0 ? (totalPnL / totalInvested) * 100 : 0;

  el_.innerHTML = `
  <!-- Portfolio summary -->
  ${
    positions.length > 0
      ? `
  <div class="fin-overview-grid" style="margin-bottom:14px">
    <div class="fin-metric">
      <div class="fin-metric-label">Total Invested</div>
      <div class="fin-metric-value">${fmtEurCompact(totalInvested)}</div>
      <div class="fin-metric-sub">${positions.length} positions</div>
    </div>
    <div class="fin-metric">
      <div class="fin-metric-label">Current Value</div>
      <div class="fin-metric-value acc">${fmtEurCompact(totalValue)}</div>
      <div class="fin-metric-sub">${positions.some((p) => p.liveData) ? "Partly live" : "At cost price"}</div>
    </div>
    <div class="fin-metric">
      <div class="fin-metric-label">Unrealised P&L</div>
      <div class="fin-metric-value ${totalPnL >= 0 ? "ok" : "dan"}">${totalPnL >= 0 ? "+" : ""}${fmtEurCompact(totalPnL)}</div>
      <div class="fin-metric-sub">${(totalPnL >= 0 ? "+" : "") + totalPnLPct.toFixed(2)}%</div>
    </div>
    <div class="fin-metric">
      <div class="fin-metric-label">Positions</div>
      <div class="fin-metric-value">${positions.length}</div>
      <div class="fin-metric-sub">${positions.filter((p) => p.liveData).length} with live price</div>
    </div>
  </div>`
      : ""
  }

  <!-- Add position -->
  <div class="fin-card">
    <div class="fin-card-head">
      <span class="fin-card-title">Add Position</span>
    </div>
    <div class="fin-card-body">
      <div class="fin-form">
        <div class="fin-form-row">
          <div class="fin-form-group">
            <label class="fin-label">Name</label>
            <input class="fin-input" id="posName" placeholder="e.g. Vanguard FTSE All-World">
          </div>
          <div class="fin-form-group" style="max-width:100px">
            <label class="fin-label">Ticker</label>
            <input class="fin-input" id="posTicker" placeholder="VWRL.AS">
          </div>
        </div>
        <div class="fin-form-row">
          <div class="fin-form-group">
            <label class="fin-label">Quantity</label>
            <input class="fin-input" type="number" id="posQty" placeholder="10" min="0" step="0.000001">
          </div>
          <div class="fin-form-group">
            <label class="fin-label">Avg Price (€)</label>
            <input class="fin-input" type="number" id="posPrice" placeholder="100.00" min="0" step="0.0001">
          </div>
          <div class="fin-form-group">
            <label class="fin-label">Type</label>
            <select class="fin-select" id="posType">
              <option value="etf">ETF</option>
              <option value="stock">Stock</option>
              <option value="bond">Bond</option>
              <option value="crypto">Crypto</option>
              <option value="other">Other</option>
            </select>
          </div>
        </div>
        <div class="fin-form-row">
          <div class="fin-form-group">
            <label class="fin-label">Broker / Platform</label>
            <input class="fin-input" id="posBroker" placeholder="e.g. DEGIRO">
          </div>
          <div class="fin-form-group">
            <label class="fin-label">Purchase Date</label>
            <input class="fin-input" type="date" id="posPurchaseDate" value="${new Date().toISOString().slice(0, 10)}">
          </div>
        </div>
        <button class="fin-btn fin-btn-primary" onclick="submitAddPosition()" style="align-self:flex-start">Add Position</button>
      </div>
    </div>
  </div>

  <!-- Positions -->
  <div class="fin-card">
    <div class="fin-card-head">
      <span class="fin-card-title">My Portfolio</span>
      <span style="font-size:10px;color:var(--txt3)">Live prices from Yahoo Finance</span>
    </div>
    <div class="fin-card-body">
      ${
        positions.length === 0
          ? `<div class="fin-empty"><span class="fin-empty-ic">📈</span>No positions yet.<br>Add your first investment above. DEGIRO and other brokers are not automatically connected — enter positions manually.</div>`
          : positions
              .map((p) => {
                const pnl = p.pnl ?? 0;
                const pnlPct = p.pnlPct ?? 0;
                const invested = Number(p.quantity) * Number(p.avg_price);
                return `<div class="fin-position">
            <div class="fin-pos-name">
              <div class="fin-pos-ticker">${esc(p.ticker || p.asset_type?.toUpperCase() || "—")}</div>
              <div class="fin-pos-full">${esc(p.name)}</div>
              <div class="fin-pos-qty">${p.quantity} shares · ${fmtEur(Number(p.avg_price))} avg · ${esc(p.broker || "—")}</div>
            </div>
            <div class="fin-pos-right">
              <div class="fin-pos-value">${fmtEur(p.currentValue ?? invested)}</div>
              <div class="fin-pos-pnl ${pnl >= 0 ? "ok" : "dan"}">${pnl >= 0 ? "+" : ""}${fmtEur(pnl)} (${pnlPct >= 0 ? "+" : ""}${pnlPct.toFixed(2)}%)</div>
              ${p.liveData ? "" : `<div style="font-size:9px;color:var(--txt3)">At cost (no live price)</div>`}
            </div>
            <button class="fin-tx-del" onclick="deletePosition('${p.id}')">✕</button>
          </div>`;
              })
              .join("")
      }
    </div>
  </div>

  <div class="fin-alert info" style="margin-top:4px">
    <span class="fin-alert-ic">ℹ️</span>
    <span>NEXORA never executes trades. All purchases and sales require your explicit action on your broker platform. Portfolio data is for tracking only.</span>
  </div>`;
}

async function renderFinMarket(el_) {
  el_.innerHTML = `<div class="home-loading"><div class="home-spinner"></div>Fetching market data…</div>`;

  const ETF_LIST = [
    { symbol: "VWRL.AS", name: "Vanguard FTSE All-World (EUR)" },
    { symbol: "IWDA.AS", name: "iShares Core MSCI World (EUR)" },
    { symbol: "EUNL.DE", name: "iShares Core MSCI World (EUR, DE)" },
    { symbol: "IEMA.AS", name: "iShares Core MSCI EM IMI" },
    { symbol: "VAGF.AS", name: "Vanguard EUR Government Bond" },
    { symbol: "AAPL", name: "Apple Inc." },
    { symbol: "MSFT", name: "Microsoft Corp." },
    { symbol: "BTC-USD", name: "Bitcoin (USD)" },
    { symbol: "VTI", name: "Vanguard Total Stock Market ETF" },
    { symbol: "CSPX.AS", name: "iShares Core S&P 500 (EUR)" },
  ];

  try {
    const data = await apiFetch(
      `/api/widgets/finance?symbols=${ETF_LIST.map((e) => e.symbol).join(",")}`,
    );
    const quoteMap = {};
    (data.quotes || []).forEach((q) => {
      quoteMap[q.symbol] = q;
    });

    el_.innerHTML = `
    <div class="fin-card">
      <div class="fin-card-head">
        <span class="fin-card-title">Market Quotes</span>
        <span class="fin-card-action">${data.demo ? "⚠️ Demo data" : "🟢 Live"}</span>
      </div>
      <div class="fin-card-body">
        ${data.demo ? `<div class="fin-alert warning" style="margin-bottom:12px"><span class="fin-alert-ic">⚠️</span><span>Live market data is unavailable. Prices shown are placeholders. Yahoo Finance's unauthenticated endpoint is unreliable — a yfinance proxy or paid data feed would provide reliable quotes.</span></div>` : ""}
        ${ETF_LIST.map((e) => {
          const q = quoteMap[e.symbol] || {};
          const pct = Number(q.changePercent) || 0;
          return `<div class="fin-quote-row">
            <span class="fin-quote-symbol">${esc(e.symbol)}</span>
            <span class="fin-quote-name">${esc(e.name)}</span>
            <span class="fin-quote-price">${q.price != null ? fmtPrice(q.price, q.currency) : "—"}</span>
            <span class="fin-quote-pct ${pct >= 0 ? "pf-up" : "pf-down"}">${q.price != null ? fmtPct(pct) : "—"}</span>
          </div>`;
        }).join("")}
      </div>
    </div>

    <!-- ETF Research Guide -->
    <div class="fin-card">
      <div class="fin-card-head">
        <span class="fin-card-title">ETF Research Guide</span>
      </div>
      <div class="fin-card-body">
        <div class="fin-row">
          <span class="fin-row-label">Accumulating vs Distributing</span>
          <span class="fin-row-value acc" style="font-size:11px">ACC reinvests dividends, DIST pays them out. For long-term growth in NL, ACC is typically more tax-efficient under Box 3 (no dividend event, same fictitious yield applies).</span>
        </div>
        <div class="fin-row">
          <span class="fin-row-label">Total Expense Ratio</span>
          <span class="fin-row-value" style="font-size:11px">Annual cost as % of investment. VWRL: 0.22% · IWDA: 0.20% · EUNL: 0.20%. Lower is better for long-term returns.</span>
        </div>
        <div class="fin-row">
          <span class="fin-row-label">Geographic Exposure</span>
          <span class="fin-row-value" style="font-size:11px">VWRL: Global ~65% US, 20% Europe, 15% EM. IWDA: Developed markets only. IEMA: Emerging markets only.</span>
        </div>
        <div class="fin-row">
          <span class="fin-row-label">Research Sources</span>
          <span class="fin-row-value acc" style="font-size:11px">justetf.com · extraetf.com · AFM.nl (NL regulator) · ETF provider websites (Vanguard, iShares)</span>
        </div>
      </div>
    </div>

    <!-- AI for research -->
    ${renderFinAIBar("🌐 Research an ETF or company for me", "Compare VWRL and IWDA for a long-term investor in the Netherlands", "What is Box 3 and how does it affect ETF investors?")}`;
    wireFinAI();
  } catch (e) {
    el_.innerHTML = `<div class="fin-empty"><span class="fin-empty-ic">⚠️</span>Market data unavailable.<br>${esc(e.message)}</div>`;
  }
}

function renderFinSimulator(el_) {
  el_.innerHTML = `
  <div class="fin-card">
    <div class="fin-card-head">
      <span class="fin-card-title">Compound Interest Simulator</span>
    </div>
    <div class="fin-card-body">
      <div class="fin-form">
        <div class="fin-form-row">
          <div class="fin-form-group">
            <label class="fin-label">Initial Capital (€)</label>
            <input class="fin-input" type="number" id="simInit" value="0" min="0" step="100">
          </div>
          <div class="fin-form-group">
            <label class="fin-label">Monthly Contribution (€)</label>
            <input class="fin-input" type="number" id="simMonthly" value="200" min="0" step="10">
          </div>
        </div>
        <div class="fin-form-row">
          <div class="fin-form-group">
            <label class="fin-label">Investment Period (years)</label>
            <input class="fin-input" type="number" id="simYears" value="10" min="1" max="50">
          </div>
          <div class="fin-form-group">
            <label class="fin-label">Expected Annual Return (%)</label>
            <input class="fin-input" type="number" id="simRate" value="7" min="0" max="30" step="0.5">
          </div>
        </div>
        <button class="fin-btn fin-btn-primary" id="simCalcBtn" onclick="calcFinSim()" style="align-self:flex-start">Calculate Scenarios</button>
      </div>
    </div>
  </div>

  <div id="simResult"></div>

  <div class="fin-alert info" style="margin-top:4px">
    <span class="fin-alert-ic">⚠️</span>
    <span>These are <strong>hypothetical projections only</strong>. Past performance does not guarantee future results. Dutch Box 3 tax (fictitious yield) applies to investments above €57,684. Returns are not guaranteed. Consult a certified financial advisor (CFP/CFP NL) before making investment decisions.</span>
  </div>`;

  calcFinSim();
}

function calcFinSim() {
  const init = Number(el("simInit")?.value) || 0;
  const monthly = Number(el("simMonthly")?.value) || 200;
  const years = Number(el("simYears")?.value) || 10;
  const baseRate = (Number(el("simRate")?.value) || 7) / 100;

  const scenarios = [
    { label: "Conservative", rate: Math.max(0, baseRate - 0.02), color: "var(--acc)" },
    { label: "Base case", rate: baseRate, color: "var(--ok)" },
    { label: "Optimistic", rate: baseRate + 0.02, color: "#a78bfa" },
  ];

  function calcFV(init, monthly, years, rate) {
    const months = years * 12;
    const mr = rate / 12;
    let fv = init;
    for (let i = 0; i < months; i++) fv = (fv + monthly) * (1 + mr);
    return fv;
  }

  const invested = init + monthly * years * 12;
  const results = scenarios.map((s) => ({
    ...s,
    fv: calcFV(init, monthly, years, s.rate),
    gains: calcFV(init, monthly, years, s.rate) - invested,
  }));

  const box = el("simResult");
  if (!box) return;

  box.innerHTML = `
  <div class="fin-card">
    <div class="fin-card-head">
      <span class="fin-card-title">Results — ${years} Year${years !== 1 ? "s" : ""}</span>
    </div>
    <div class="fin-card-body">
      <div class="fin-row" style="margin-bottom:4px">
        <span class="fin-row-label">Total contributions</span>
        <span class="fin-row-value">${fmtEur(invested)}</span>
      </div>
      ${results
        .map(
          (r) => `
      <div class="fin-row">
        <span class="fin-row-label"><span style="color:${r.color};font-weight:800">${r.label}</span> (${(r.rate * 100).toFixed(1)}%/yr)</span>
        <span class="fin-row-value" style="color:${r.color}">${fmtEur(r.fv)}</span>
      </div>
      <div style="font-size:11px;color:var(--txt3);padding:0 0 6px;text-align:right">Investment gains: +${fmtEur(r.gains)} (${invested > 0 ? ((r.gains / invested) * 100).toFixed(0) : 0}% on capital)</div>`,
        )
        .join("")}
    </div>
  </div>

  <div class="fin-sim-scenarios">
    ${results
      .map(
        (r) => `
    <div class="fin-sim-scenario">
      <div class="fin-sim-label">${r.label}</div>
      <div class="fin-sim-value" style="color:${r.color}">${fmtEurCompact(r.fv)}</div>
    </div>`,
      )
      .join("")}
  </div>`;
}

function renderFinNL(el_) {
  el_.innerHTML = `
  <div class="fin-alert info" style="margin-bottom:14px">
    <span class="fin-alert-ic">⚠️</span>
    <span>Tax rules change. The information below is general and educational. Verify with <a href="https://www.belastingdienst.nl" target="_blank" style="color:var(--acc)">Belastingdienst.nl</a> or a certified NL tax advisor. This is not personalized tax advice.</span>
  </div>

  <div class="fin-card">
    <div class="fin-card-head"><span class="fin-card-title">Dutch Tax Boxes — Overview</span></div>
    <div class="fin-card-body">
      <div class="fin-tax-box">
        <div class="fin-tax-box-title">Box 1 — Income from work and home</div>
        <div class="fin-tax-box-desc">Covers employment income, freelance income, and imputed rental value of your own home. Progressive tax rates apply.</div>
        <div class="fin-tax-box-data">2025 rates: up to €75,518 → 36.97% · above → 49.50%</div>
      </div>
      <div class="fin-tax-box">
        <div class="fin-tax-box-title">Box 2 — Substantial interest</div>
        <div class="fin-tax-box-desc">Applies if you own 5% or more of shares in a company. Dividends and capital gains are taxed here.</div>
        <div class="fin-tax-box-data">2025 rate: 24.5% on first €67,000 · 31% above that</div>
      </div>
      <div class="fin-tax-box">
        <div class="fin-tax-box-title">Box 3 — Savings and investments</div>
        <div class="fin-tax-box-desc">Applies to savings, ETFs, stocks, real estate (not primary home). The government assigns a fictitious return regardless of actual gains or losses. Tax is paid on this fictitious return, not on actual capital gains.</div>
        <div class="fin-tax-box-data">2025: Exempt threshold €57,684 (single) · Fictitious return: savings 1.44%, investments 6.04% · Tax rate: 36% on fictitious income</div>
      </div>
    </div>
  </div>

  <div class="fin-card">
    <div class="fin-card-head"><span class="fin-card-title">Box 3 — ETF Investors</span></div>
    <div class="fin-card-body">
      <div class="fin-row">
        <span class="fin-row-label">How it works</span>
        <span class="fin-row-value" style="font-size:11px;text-align:right;max-width:200px">ETFs are classified as investments. You pay tax on 6.04% of portfolio value above €57,684, taxed at 36% — regardless of whether the ETF actually returned 6.04%.</span>
      </div>
      <div class="fin-row">
        <span class="fin-row-label">ACC vs DIST</span>
        <span class="fin-row-value acc" style="font-size:11px;text-align:right">Both are treated the same under Box 3 — no dividend withholding advantage for ACC. ACC avoids Dutch dividend tax events but Box 3 still applies based on value at Jan 1st.</span>
      </div>
      <div class="fin-row">
        <span class="fin-row-label">Annual tax (example)</span>
        <span class="fin-row-value" style="font-size:11px;text-align:right">€100k portfolio above threshold → €100k × 6.04% = €6,040 fictitious income → €6,040 × 36% = €2,174/year tax</span>
      </div>
      <div class="fin-row">
        <span class="fin-row-label">Pension (Pensioen)</span>
        <span class="fin-row-value" style="font-size:11px;text-align:right">Employer pension is Box 1. Lijfrente (annuity savings) can offer Box 1 deductions. Consider maximizing pension contributions before taxable investing.</span>
      </div>
    </div>
  </div>

  <div class="fin-card">
    <div class="fin-card-head"><span class="fin-card-title">Official Sources</span></div>
    <div class="fin-card-body">
      ${[
        {
          name: "Belastingdienst",
          desc: "Official Dutch tax authority — filing, rates, Box 3 calculator",
          url: "https://www.belastingdienst.nl",
        },
        {
          name: "AFM",
          desc: "Financial Markets Authority — investment regulation, investor protection",
          url: "https://www.afm.nl/en",
        },
        {
          name: "DNB",
          desc: "De Nederlandsche Bank — financial stability, pension oversight",
          url: "https://www.dnb.nl/en",
        },
        {
          name: "Rijksoverheid",
          desc: "Government information — housing allowances, benefits, tax credits",
          url: "https://www.rijksoverheid.nl",
        },
      ]
        .map(
          (s) => `<div class="fin-row">
        <div>
          <div class="fin-row-label" style="font-weight:700;color:var(--txt)">${esc(s.name)}</div>
          <div style="font-size:11px;color:var(--txt3)">${esc(s.desc)}</div>
        </div>
        <a href="${s.url}" target="_blank" rel="noopener" class="fin-card-action" style="text-decoration:none">Open ↗</a>
      </div>`,
        )
        .join("")}
    </div>
  </div>

  ${renderFinAIBar("🇳🇱 Explain Box 3 for ETF investors", "How does Box 3 affect my VWRL investment in the Netherlands?", "What is the annual general tax credit (heffingskorting) in NL 2025?")}`;
  wireFinAI();
}

// ── Finance helper: AI bar template ──
function renderFinAIBar(...chips) {
  const defaultChips = chips.length
    ? chips
    : [
        "How much can I save this month?",
        "Where am I spending too much?",
        "Analyze my savings goals",
        "What is my savings rate this month?",
      ];
  return `
  <div class="fin-ai-bar" id="finAiBar" style="margin-top:16px">
    <div class="fin-ai-label">✦ NEXORA Finance AI</div>
    <div class="fin-ai-chips">
      ${defaultChips.map((c) => `<span class="fin-ai-chip" data-prompt="${esc(c)}">${esc(c)}</span>`).join("")}
    </div>
    <div class="fin-ai-row">
      <input class="fin-ai-input" id="finAiInput" placeholder="Ask about your finances…" autocomplete="off">
      <button class="fin-ai-send" id="finAiSend">▶</button>
    </div>
  </div>`;
}

function wireFinAI() {
  const input = el("finAiInput");
  const sendBtn = el("finAiSend");
  if (!input || !sendBtn) return;

  document.querySelectorAll(".fin-ai-chip[data-prompt]").forEach((chip) => {
    chip.addEventListener("click", () => {
      input.value = chip.dataset.prompt;
      input.focus();
    });
  });

  async function sendFinAI() {
    const prompt = input.value.trim();
    if (!prompt) return;
    sendBtn.disabled = true;
    input.value = "";

    // Inject or update response area
    let responseEl = el("finAiResponse");
    if (!responseEl) {
      const bar = el("finAiBar");
      if (bar) {
        const div = document.createElement("div");
        div.className = "fin-ai-response";
        div.id = "finAiResponse";
        bar.appendChild(div);
        responseEl = div;
      }
    }
    if (responseEl)
      responseEl.innerHTML = `<div class="home-loading"><div class="home-spinner" style="width:12px;height:12px;border-width:1.5px"></div>Thinking…</div>`;

    try {
      // Get financial context
      const ctxResp = await apiFetch("/api/finance/ai-context");
      const systemMsg = `You are NEXORA Finance AI — a personal financial education assistant. You help the user understand their financial situation, budget, and investment options. You are NOT a licensed financial advisor. Always explain that the user is responsible for their own financial decisions and that this is educational, not personalized financial advice.

${ctxResp?.context || "No financial data available yet."}`;

      // Stream via existing chat endpoint
      await streamFinAI(
        [
          { role: "system", content: systemMsg },
          { role: "user", content: prompt },
        ],
        responseEl,
      );
    } catch (e) {
      if (responseEl)
        responseEl.innerHTML = `<span style="color:var(--dan)">⚠️ ${esc(e.message)}</span>`;
    } finally {
      sendBtn.disabled = false;
    }
  }

  sendBtn.addEventListener("click", sendFinAI);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendFinAI();
    }
  });
}

async function streamFinAI(messages, outputEl) {
  const res = await fetch("/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messages }),
  });
  if (!res.ok) throw new Error(`API error ${res.status}`);
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let text = "";
  outputEl.innerHTML = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    const chunk = dec.decode(value, { stream: true });
    for (const line of chunk.split("\n")) {
      if (!line.startsWith("data: ")) continue;
      const raw = line.slice(6);
      if (raw === "[DONE]") continue;
      try {
        const delta = JSON.parse(raw)?.choices?.[0]?.delta?.content;
        if (delta) {
          text += delta;
          outputEl.textContent = text;
        }
      } catch {}
    }
  }
  if (!text) outputEl.innerHTML = `<span style="color:var(--dan)">No response received.</span>`;
}

// ── Finance CRUD helpers ──
function showFinTab(tab) {
  finActiveTab = tab;
  document.querySelectorAll(".fin-tab").forEach((t) => {
    t.classList.toggle("active", t.dataset.tab === tab);
  });
  renderFinTab(tab);
}

function showFinAddIncome() {
  const c = el("finAddIncomeCard");
  if (c) {
    c.style.display = "block";
    el("incSource")?.focus();
  }
}

function showFinAddBudget() {
  const c = el("finAddBudgetCard");
  if (c) {
    c.style.display = "block";
    el("budgAmount")?.focus();
  }
}

function showFinContribute(id, name, currentAmount) {
  const c = el("finContributeCard");
  if (c) {
    c.style.display = "block";
    el("finContributeTitle").textContent = `Add Savings → ${name}`;
    el("contributeGoalId").value = id;
    el("contributeCurrentAmount").value = currentAmount;
    el("contributeAmount")?.focus();
  }
}

async function submitAddIncome() {
  const source = el("incSource")?.value.trim();
  const amount = el("incAmount")?.value;
  if (!source || !amount) return alert("Source and amount are required.");
  try {
    await fetch("/api/finance/incomes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        source,
        amount: Number(amount),
        frequency: el("incFrequency")?.value || "monthly",
        category: el("incCategory")?.value || "employment",
      }),
    });
    el("finAddIncomeCard").style.display = "none";
    renderFinance();
  } catch (e) {
    alert("Error: " + e.message);
  }
}

async function submitAddBudget(month) {
  const category = el("budgCat")?.value;
  const amount = el("budgAmount")?.value;
  if (!category || !amount) return alert("Category and amount required.");
  try {
    await fetch("/api/finance/budgets", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ category, amount: Number(amount), month_year: month }),
    });
    el("finAddBudgetCard").style.display = "none";
    renderFinance();
  } catch (e) {
    alert("Error: " + e.message);
  }
}

async function submitAddTransaction() {
  const desc = el("txDesc")?.value.trim();
  const amount = el("txAmount")?.value;
  if (!desc || !amount) return alert("Description and amount required.");
  try {
    await fetch("/api/finance/transactions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        description: desc,
        amount: Number(amount),
        type: el("txType")?.value || "expense",
        category: el("txCat")?.value || "other",
        date: el("txDate")?.value || new Date().toISOString().slice(0, 10),
      }),
    });
    el("txDesc").value = "";
    el("txAmount").value = "";
    // Refresh transaction tab data
    const txData = await apiFetch(
      `/api/finance/transactions?month=${window._finData?.month || currentMonthYear()}`,
    );
    if (window._finData) window._finData.transactions = txData;
    renderFinTab("transactions");
  } catch (e) {
    alert("Error: " + e.message);
  }
}

async function submitAddGoal() {
  const name = el("goalName")?.value.trim();
  const target = el("goalTarget")?.value;
  if (!name || !target) return alert("Name and target amount required.");
  try {
    await fetch("/api/finance/goals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name,
        target_amount: Number(target),
        monthly_contribution: Number(el("goalContrib")?.value || 0),
        priority: el("goalPriority")?.value || "normal",
        icon: el("goalIcon")?.value.trim() || "🎯",
      }),
    });
    const goals = await apiFetch("/api/finance/goals");
    if (window._finData) window._finData.goals = goals;
    renderFinTab("goals");
  } catch (e) {
    alert("Error: " + e.message);
  }
}

async function submitContribute() {
  const id = el("contributeGoalId")?.value;
  const add = Number(el("contributeAmount")?.value) || 0;
  const current = Number(el("contributeCurrentAmount")?.value) || 0;
  if (!id || add <= 0) return alert("Enter a valid amount.");
  try {
    await fetch(`/api/finance/goals?id=${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ current_amount: current + add }),
    });
    el("finContributeCard").style.display = "none";
    const goals = await apiFetch("/api/finance/goals");
    if (window._finData) window._finData.goals = goals;
    renderFinTab("goals");
  } catch (e) {
    alert("Error: " + e.message);
  }
}

async function submitAddPosition() {
  const name = el("posName")?.value.trim();
  const price = el("posPrice")?.value;
  if (!name || !price) return alert("Name and average price required.");
  try {
    await fetch("/api/finance/portfolio", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name,
        ticker: el("posTicker")?.value.trim() || null,
        quantity: Number(el("posQty")?.value || 1),
        avg_price: Number(price),
        asset_type: el("posType")?.value || "etf",
        broker: el("posBroker")?.value.trim() || null,
        purchase_date: el("posPurchaseDate")?.value || null,
      }),
    });
    const portfolio = await apiFetch("/api/finance/portfolio");
    if (window._finData) window._finData.portfolio = portfolio;
    renderFinTab("portfolio");
  } catch (e) {
    alert("Error: " + e.message);
  }
}

async function deleteIncome(id) {
  if (!confirm("Remove this income source?")) return;
  await fetch(`/api/finance/incomes?id=${id}`, { method: "DELETE" });
  renderFinance();
}

async function deleteTransaction(id) {
  if (!confirm("Delete this transaction?")) return;
  await fetch(`/api/finance/transactions?id=${id}`, { method: "DELETE" });
  const txData = await apiFetch(
    `/api/finance/transactions?month=${window._finData?.month || currentMonthYear()}`,
  );
  if (window._finData) window._finData.transactions = txData;
  renderFinTab("transactions");
}

async function deleteGoal(id) {
  if (!confirm("Delete this goal? This cannot be undone.")) return;
  await fetch(`/api/finance/goals?id=${id}`, { method: "DELETE" });
  const goals = await apiFetch("/api/finance/goals");
  if (window._finData) window._finData.goals = goals;
  renderFinTab("goals");
}

async function deletePosition(id) {
  if (!confirm("Remove this portfolio position?")) return;
  await fetch(`/api/finance/portfolio?id=${id}`, { method: "DELETE" });
  const portfolio = await apiFetch("/api/finance/portfolio");
  if (window._finData) window._finData.portfolio = portfolio;
  renderFinTab("portfolio");
}

// ══ WORK & PROJECTS ══════════════════════════════════════════════════════

// ── CSS injected into the ZARA iframe to hide its own nav bars ──────────────
// ZARA HUB has a fixed .nav (top, 56px) and .tab-bar (bottom, 76px).
// When embedded in NEXORA, those duplicate the dock + pills → double command center.
// Same-origin access (/tools/) lets us inject a <style> element directly.
const ZARA_EMBED_CSS = `
  /* NEXORA embed mode ── hide ZARA HUB's internal navigation */
  .nav, .hub-nav { display: none !important; }
  .tab-bar { display: none !important; }
  .main {
    padding-top: 4px !important;
    padding-bottom: calc(env(safe-area-inset-bottom, 0px) + 6px) !important;
  }
  .me-main {
    padding-top: 4px !important;
    padding-bottom: calc(env(safe-area-inset-bottom, 0px) + 6px) !important;
  }
  /* sub-nav bar sometimes appears as a second fixed bar */
  body.hub-sub .main,
  body.hub-sub .me-main {
    padding-bottom: calc(env(safe-area-inset-bottom, 0px) + 46px) !important;
  }
  /* In embed mode the ZARA HUB nav (56px) is hidden — reset dbar sticky offset
     so it sticks right at the top of the iframe viewport instead of 56px down */
  .dbar { top: 0 !important; }
`;

function injectZaraEmbedCSS(iframe) {
  if (!iframe) return;
  try {
    const doc = iframe.contentDocument || iframe.contentWindow?.document;
    if (!doc || !doc.head) return;
    // Inject hide-nav stylesheet once
    if (!doc.getElementById("nexora-embed-css")) {
      const s = doc.createElement("style");
      s.id = "nexora-embed-css";
      s.textContent = ZARA_EMBED_CSS;
      doc.head.appendChild(s);
    }
    // Sync NEXORA theme → ZARA HUB (so both always match)
    const isLight = document.body.classList.contains("light");
    doc.body.classList.toggle("light", isLight);
  } catch (_) {
    // Cross-origin guard — no-op if same-origin access is blocked
  }
}

// ── Fullscreen exit — always safe to call, even if not fullscreen ──
function exitZaraFullscreen() {
  const slot = el("zaraFrameWrap");
  if (!slot?.classList.contains("wf-fullscreen")) return;
  slot.classList.remove("wf-fullscreen");
  document.body.classList.remove("wf-active");
  document.body.style.overflow = "";
  const expandBtn = el("toolExpandBtn");
  if (expandBtn) {
    expandBtn.textContent = "⤢";
    expandBtn.title = "Plein écran";
    expandBtn.setAttribute("aria-label", "Toggle fullscreen");
  }
}

function toggleZaraFullscreen() {
  const slot = el("zaraFrameWrap");
  const btn = el("toolExpandBtn");
  if (!slot || !btn) return;
  const isFs = slot.classList.toggle("wf-fullscreen");
  document.body.classList.toggle("wf-active", isFs);
  document.body.style.overflow = isFs ? "hidden" : "";
  if (isFs) {
    btn.textContent = "✕";
    btn.title = "Quitter plein écran";
    btn.setAttribute("aria-label", "Exit fullscreen");
  } else {
    btn.textContent = "⤢";
    btn.title = "Plein écran";
    btn.setAttribute("aria-label", "Toggle fullscreen");
  }
  // Embed CSS stays ACTIVE in fullscreen — ZARA HUB nav stays hidden.
  // NEXORA provides the ✕ exit button and ESC key as navigation routes.
  // (Removing the old embed-CSS-disable that caused the "double ZARA work" bug)
}

// Single source of truth for all ZARA sections.
// null entries render as visual separators (|) in the pill bar — no navigation level added.
const WORK_MODES = {
  store: [
    { page: "dashboard", space: "store", label: "📊 Dash" },
    { page: "dayplan", space: "store", label: "🗓 Day Plan" },
    { page: "skills", space: "store", label: "🎓 Skills" },
    null, // ── Live / Team
    { page: "team", space: "store", label: "👥 Team" },
    { page: "followup", space: "store", label: "📌 Staff" },
    { page: "sevendays", space: "store", label: "🛡 7 Days" },
    null, // ── Team / Reports
    { page: "feedback", space: "store", label: "📝 Feedback" },
    { page: "dreport", space: "store", label: "📋 Report" },
    { page: "reminder", space: "store", label: "🔔 Alert" },
    { page: "sunday", space: "sunday", label: "☀️ Sunday" },
  ],
  me: [
    { page: "me-dash", space: "me", label: "💶 Salary" },
    { page: "me-shifts", space: "me", label: "🕐 Shifts" },
    { page: "me-audit", space: "me", label: "⚖ Audit" },
    { page: "me-import", space: "me", label: "📥 Data" },
    { page: "me-set", space: "me", label: "⚙ Settings" },
  ],
  // Ops Manager has its own internal navigation — no pills needed
  ops: [],
};

// Flat lookup map — replaces the removed ZARA_SECS (derived, never duplicated)
const SECTION_MAP = Object.values(WORK_MODES)
  .flat()
  .filter(Boolean)
  .reduce((acc, s) => {
    acc[s.page] = s;
    return acc;
  }, {});

function zaraGo(space, pageId) {
  const fInditex = el("toolFrameInditex");
  const fSunday = el("toolFrameSunday");
  if (!fInditex) return;

  // ── Active pill ──
  document.querySelectorAll(".work-pill[data-page]").forEach((b) => {
    b.classList.toggle("active", b.dataset.page === pageId);
  });

  // Hide all, then show the right one
  const fOps = el("opsManagerFrame");
  const hideAll = () => {
    fInditex.style.display = "none";
    if (fSunday) fSunday.style.display = "none";
    if (fOps) fOps.style.display = "none";
  };

  if (space === "sunday") {
    hideAll();
    if (fSunday) {
      fSunday.style.display = "block";
      if (!fSunday.getAttribute("src") && fSunday.dataset.src) {
        fSunday.src = fSunday.dataset.src;
      }
    }
    return;
  }

  if (space === "ops") {
    hideAll();
    if (fOps) {
      fOps.style.display = "block";
      if (!fOps.getAttribute("src") && fOps.dataset.src) {
        fOps.src = fOps.dataset.src;
      }
    }
    return;
  }

  hideAll();
  fInditex.style.display = "block";
  if (fSunday) fSunday.style.display = "none";

  function navigate() {
    try {
      fInditex.contentWindow.hubShow(space, pageId);
    } catch (_) {}
  }
  const isReady = (() => {
    try {
      return typeof fInditex.contentWindow.hubShow === "function";
    } catch (_) {
      return false;
    }
  })();
  if (isReady) {
    navigate();
  } else {
    fInditex.addEventListener("load", function onLoad() {
      fInditex.removeEventListener("load", onLoad);
      injectZaraEmbedCSS(fInditex); // hide ZARA HUB's own nav bars on first load
      navigate();
    });
  }
}

// ══ WORK COMMAND CENTER ══════════════════════════════════════════════════════

// ── Pill order persistence ──────────────────────────────────────────────────

function getPillOrder(mode) {
  try {
    const v = localStorage.getItem(`nxr_porder_${mode}`);
    return v ? JSON.parse(v) : null;
  } catch (_) {
    return null;
  }
}

function savePillOrder(mode) {
  const pillsEl = el("workNavPills");
  if (!pillsEl) return;
  const order = [...pillsEl.querySelectorAll(".work-pill[data-page]")].map((p) => p.dataset.page);
  localStorage.setItem(`nxr_porder_${mode}`, JSON.stringify(order));
}

// ── Drag-to-reorder (desktop HTML5 drag + touch-friendly cursor feedback) ──

function setupPillDrag(pillsEl, mode) {
  let dragEl = null;
  let _isDragging = false;
  let lastTarget = null;

  pillsEl.addEventListener("dragstart", (e) => {
    const pill = e.target.closest(".work-pill[data-page]");
    if (!pill) {
      e.preventDefault();
      return;
    }
    dragEl = pill;
    _isDragging = false;
    lastTarget = null;
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", ""); // Required for Firefox
    requestAnimationFrame(() => {
      if (dragEl) dragEl.classList.add("dragging");
    });
  });

  pillsEl.addEventListener("dragend", () => {
    if (dragEl) dragEl.classList.remove("dragging");
    pillsEl.querySelectorAll(".drag-over").forEach((p) => p.classList.remove("drag-over"));
    dragEl = null;
    lastTarget = null;
    // Keep flag a few ms so click handler doesn't navigate after drag
    setTimeout(() => {
      _isDragging = false;
    }, 60);
  });

  pillsEl.addEventListener("dragover", (e) => {
    const pill = e.target.closest(".work-pill[data-page]");
    if (!pill || !dragEl || pill === dragEl) return;
    e.preventDefault();
    _isDragging = true;

    const rect = pill.getBoundingClientRect();
    const insertBefore = e.clientX < rect.left + rect.width / 2;
    const insertTarget = insertBefore ? pill : pill.nextSibling;

    if (insertTarget === lastTarget) return; // No redundant DOM ops
    lastTarget = insertTarget;

    pillsEl.querySelectorAll(".drag-over").forEach((p) => p.classList.remove("drag-over"));
    pill.classList.add("drag-over");
    pillsEl.insertBefore(dragEl, insertTarget);
  });

  pillsEl.addEventListener("drop", (e) => {
    e.preventDefault();
    pillsEl.querySelectorAll(".drag-over").forEach((p) => p.classList.remove("drag-over"));
    savePillOrder(mode);
  });

  // Expose drag flag on the element so click handlers can gate navigation
  pillsEl._isDragging = () => _isDragging;

  // Add draggable attribute to all current pills
  pillsEl
    .querySelectorAll(".work-pill[data-page]")
    .forEach((p) => p.setAttribute("draggable", "true"));
}

// ── showWorkMode ────────────────────────────────────────────────────────────

function showWorkMode(mode) {
  // Msg is a CTA action, not a navigation mode
  if (mode === "msg") {
    openMsgSheet();
    return;
  }

  const pillsEl = el("workNavPills");
  if (!pillsEl) return;

  // Update dock active state
  document.querySelectorAll(".work-dock-btn[data-mode]").forEach((b) => {
    b.classList.toggle("active", b.dataset.mode === mode);
  });

  // Ops Manager has its own internal nav — show its iframe directly, no pills
  if (mode === "ops") {
    pillsEl.innerHTML = "";
    zaraGo("ops", "ops-mgr");
    return;
  }

  const sections = WORK_MODES[mode];
  if (!sections) return;

  // Apply saved drag order if present (strips null separators to keep order clean)
  const savedOrder = getPillOrder(mode);
  let orderedSections;

  if (savedOrder) {
    const realSections = sections.filter(Boolean);
    // Map saved IDs back to section objects, skip unknowns
    const ordered = savedOrder.map((id) => realSections.find((s) => s.page === id)).filter(Boolean);
    // Append any new sections not yet in the saved order
    realSections.forEach((s) => {
      if (!ordered.includes(s)) ordered.push(s);
    });
    orderedSections = ordered; // No null separators in custom order
  } else {
    orderedSections = sections; // Default order keeps null separators
  }

  // Render pill row
  pillsEl.innerHTML = orderedSections
    .map((s) =>
      s === null
        ? `<span class="work-pill-sep" aria-hidden="true"></span>`
        : `<button class="work-pill" data-page="${s.page}" data-space="${s.space}">${s.label}</button>`,
    )
    .join("");

  // Wire pill clicks (gate on drag flag)
  pillsEl.querySelectorAll(".work-pill").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (pillsEl._isDragging?.()) return;
      zaraGo(btn.dataset.space, btn.dataset.page);
    });
  });

  // Enable drag-to-reorder
  setupPillDrag(pillsEl, mode);

  // Auto-navigate to first real section
  const first = orderedSections.find((s) => s && s !== null);
  if (first) zaraGo(first.space, first.page);
}

function openMsgSheet() {
  el("msgSheet")?.classList.add("open");
  el("msgSheetBackdrop")?.classList.add("open");
  document.body.style.overflow = "hidden";
  // Load today's team context in background (cached after first call)
  if (!staffMsgState.teamData && !staffMsgState.loadingTeam) {
    loadStaffContext();
  }
  // Clear previous result + selection on reopen
  const resultBox = el("staffMsgResult");
  if (resultBox) resultBox.innerHTML = "";
}

// Fix #2 — removed the dead hasActive branch (Msg never gets .active, so hasActive
// was always true and the if-block never ran)
function closeMsgSheet() {
  el("msgSheet")?.classList.remove("open");
  el("msgSheetBackdrop")?.classList.remove("open");
  document.body.style.overflow = "";
}

function wireWork() {
  const pillsEl = el("workNavPills");
  if (pillsEl?.dataset.wired) return;
  if (pillsEl) pillsEl.dataset.wired = "1";

  // ── Dock buttons → mode switch
  document.querySelectorAll(".work-dock-btn").forEach((btn) => {
    btn.addEventListener("click", () => showWorkMode(btn.dataset.mode));
  });

  // ── Absent chip → toggle absence panel
  el("wStatAbs")?.addEventListener("click", () => {
    const panel = el("workAbsPanel");
    if (panel) panel.hidden = !panel.hidden;
  });

  // ── Fullscreen toggle & exit button
  el("toolExpandBtn")?.addEventListener("click", toggleZaraFullscreen);
  el("wfExitBtn")?.addEventListener("click", exitZaraFullscreen);

  // ── Inject embed CSS immediately if iframe already loaded
  injectZaraEmbedCSS(el("toolFrameInditex"));

  // ── Sheet close & backdrop
  el("msgSheetClose")?.addEventListener("click", closeMsgSheet);
  el("msgSheetBackdrop")?.addEventListener("click", closeMsgSheet);

  // ── Language picker
  document.querySelectorAll(".staff-lang-btn[data-lang]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".staff-lang-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      staffMsgState.lang = btn.dataset.lang;
    });
  });

  // ── Message type selector (Team Update / Direct Message)
  document.querySelectorAll(".staff-msg-type").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".staff-msg-type").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      const isDm = btn.dataset.type === "direct-message";
      const dmWrap = el("staffDmWrap");
      const teamWrap = el("teamUpdateWrap");
      if (dmWrap) dmWrap.hidden = !isDm;
      if (teamWrap) teamWrap.hidden = isDm;
    });
  });

  // ── Live assign-match preview on DM textarea input
  el("staffTaskInput")?.addEventListener("input", updateAssignMatches);

  // ── Generate button
  el("staffGenBtn")?.addEventListener("click", generateStaffMessage);

  // ── Init: show Store mode
  showWorkMode("store");
}

// ══ STAFF MESSAGE GENERATOR ══════════════════════════════════════════════

// Language config (5 output languages)
const MSG_LANGS = [
  { code: "en", label: "English" },
  { code: "fr", label: "French" },
  { code: "nl", label: "Dutch" },
  { code: "uk", label: "Ukrainian" },
  { code: "ru", label: "Russian" },
];

// Runtime state for the message sheet
const staffMsgState = {
  lang: "en", // selected output language code
  teamData: null, // cached /api/widgets/team response
  loadingTeam: false,
};

// Extract the first (given) name from "LastName, FirstName" or "FirstName LastName"
function getFirstName(fullName) {
  if (!fullName) return fullName;
  if (fullName.includes(",")) {
    const after = fullName.split(",")[1]?.trim();
    return after ? after.split(/\s+/)[0] : fullName.split(",")[0].trim();
  }
  return fullName.split(/\s+/)[0];
}

// Fuzzy-match a typed name against the team employee list
function findStaffMember(query, employees) {
  if (!query || !employees?.length) return null;
  const q = query.toLowerCase().trim();
  let m = employees.find((e) => e.name.toLowerCase() === q);
  if (m) return m;
  m = employees.find((e) =>
    e.name
      .toLowerCase()
      .split(/[\s,]+/)
      .some((w) => w.startsWith(q)),
  );
  if (m) return m;
  return employees.find((e) => e.name.toLowerCase().includes(q)) || null;
}

// ── Task assignment parsing & live preview ───────────────────────────────────

// Parse "Name: task" or "Name - task" lines from the DM textarea
// Returns [{rawName, employee, firstName, role, task}]
function parseTaskAssignments(text, employees) {
  if (!text?.trim()) return [];
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const colonIdx = line.indexOf(":");
      const dashIdx = line.indexOf(" - ");
      let rawName, task;
      if (colonIdx > 0 && (dashIdx < 0 || colonIdx <= dashIdx)) {
        rawName = line.slice(0, colonIdx).trim();
        task = line.slice(colonIdx + 1).trim();
      } else if (dashIdx > 0) {
        rawName = line.slice(0, dashIdx).trim();
        task = line.slice(dashIdx + 3).trim();
      } else {
        rawName = line;
        task = "";
      }
      const employee = findStaffMember(rawName, employees);
      const firstName = employee ? getFirstName(employee.name) : rawName;
      const role = employee?.role || "associate";
      return { rawName, employee, firstName, role, task };
    })
    .filter((a) => a.rawName);
}

// Live preview: show recognized vs unknown names under the DM textarea
function updateAssignMatches() {
  const inp = el("staffTaskInput");
  const preview = el("staffAssignMatches");
  if (!inp || !preview) return;
  const employees = staffMsgState.teamData?.employees || [];
  if (!inp.value.trim()) {
    preview.innerHTML = "";
    return;
  }
  const assignments = parseTaskAssignments(inp.value, employees);
  if (!assignments.length) {
    preview.innerHTML = "";
    return;
  }
  preview.innerHTML = assignments
    .map((a) => {
      if (a.employee) {
        return `<div class="staff-assign-match-row found">
        <span class="staff-assign-match-icon">✅</span>
        <span class="staff-assign-match-name">${esc(a.firstName)}</span>
        <span class="staff-assign-match-role">${esc(a.employee.name)}${a.role ? " · " + esc(a.role) : ""}</span>
        ${a.task ? `<span class="staff-assign-match-task">${esc(a.task)}</span>` : ""}
      </div>`;
      }
      return `<div class="staff-assign-match-row not-found">
      <span class="staff-assign-match-icon">⚠️</span>
      <span class="staff-assign-match-name">${esc(a.rawName)}</span>
      <span class="staff-assign-match-role" style="color:var(--dan)">not in team list</span>
      ${a.task ? `<span class="staff-assign-match-task">${esc(a.task)}</span>` : ""}
    </div>`;
    })
    .join("");
}

// ── Template message engine (works without AI — instant, context-aware) ──────

const DAY_I18N = {
  Monday: { fr: "lundi", nl: "maandag", uk: "понеділок", ru: "понедельник" },
  Tuesday: { fr: "mardi", nl: "dinsdag", uk: "вівторок", ru: "вторник" },
  Wednesday: { fr: "mercredi", nl: "woensdag", uk: "середу", ru: "среду" },
  Thursday: { fr: "jeudi", nl: "donderdag", uk: "четвер", ru: "четверг" },
  Friday: { fr: "vendredi", nl: "vrijdag", uk: "п'ятницю", ru: "пятницу" },
  Saturday: { fr: "samedi", nl: "zaterdag", uk: "суботу", ru: "субботу" },
  Sunday: { fr: "dimanche", nl: "zondag", uk: "неділю", ru: "воскресенье" },
};

function generateTemplateMsg(type, lang, teamData, staff) {
  const rawDay = teamData?.todayName || new Date().toLocaleDateString("en-GB", { weekday: "long" });
  const teamSz = teamData?.teamSize ?? "?";
  const absences = teamData?.todayAbsences || [];
  const absNames = absences.map((a) => getFirstName(a.name)).join(", ");

  const dayL =
    {
      en: rawDay,
      fr: DAY_I18N[rawDay]?.fr,
      nl: DAY_I18N[rawDay]?.nl,
      uk: DAY_I18N[rawDay]?.uk,
      ru: DAY_I18N[rawDay]?.ru,
    }[lang] || rawDay;

  const teamStr =
    {
      en: `${teamSz} people`,
      fr: `${teamSz} personnes`,
      nl: `${teamSz} medewerkers`,
      uk: `${teamSz} людей`,
      ru: `${teamSz} человек`,
    }[lang] || `${teamSz} people`;

  const absLine = absences.length
    ? {
        en: `\nℹ️ Absent today: ${absNames}.`,
        fr: `\nℹ️ Absent(e)(s) aujourd'hui : ${absNames}.`,
        nl: `\nℹ️ Vandaag afwezig: ${absNames}.`,
        uk: `\nℹ️ Відсутні сьогодні: ${absNames}.`,
        ru: `\nℹ️ Отсутствуют сегодня: ${absNames}.`,
      }[lang] || ""
    : "";

  if (type === "team-update") {
    return (
      {
        en: `Good morning, team! 🏢\n\nIt's ${dayL} and we have ${teamStr} on the floor. Today's focus:\n→ Receiving accuracy — count twice, verify before sign-off\n→ Processing flow — keep the line moving from intake to racks\n→ Communication — flag any issues early so we stay on track${absLine}\n\nLet's make today a great shift! 💪`,
        fr: `Bonjour l'équipe ! 🏢\n\nCe ${dayL}, nous sommes ${teamStr} sur le terrain. Priorités du jour :\n→ Précision à la réception — comptez deux fois, vérifiez avant validation\n→ Fluidité — maintenez le rythme de la réception aux rayons\n→ Communication — signalez tout problème rapidement${absLine}\n\nBonne journée à tous ! 💪`,
        nl: `Goedemorgen team! 🏢\n\nVandaag (${dayL}) zijn we met ${teamStr} op de vloer. Focus van vandaag:\n→ Nauwkeurigheid bij ontvangst — tel twee keer, controleer voor akkoord\n→ Doorstroom — houd het tempo van ontvangst tot rekken\n→ Communicatie — meld problemen direct${absLine}\n\nGoede dienst iedereen! 💪`,
        uk: `Доброго ранку, команда! 🏢\n\nСьогодні ${dayL} і нас ${teamStr} на зміні. Пріоритети:\n→ Точність прийому — рахуйте двічі, перевіряйте перед підписом\n→ Темп обробки — підтримуйте потік від приймання до стелажів\n→ Комунікація — одразу повідомляйте про проблеми${absLine}\n\nГарної та продуктивної зміни! 💪`,
        ru: `Доброе утро, команда! 🏢\n\nСегодня ${dayL} и нас ${teamStr} на смене. Приоритеты:\n→ Точность приёма — считайте дважды, проверяйте перед подписанием\n→ Темп обработки — поддерживайте поток от приёмки до стеллажей\n→ Коммуникация — сразу сообщайте о проблемах${absLine}\n\nХорошей и продуктивной смены! 💪`,
      }[lang] || ""
    );
  }

  // Direct message
  if (!staff) return "";
  const firstName = getFirstName(staff.name);
  const role = staff.role || "associate";

  return (
    {
      en: `Hi ${firstName}! 👋\n\nQuick message before your shift — your work as ${role} is noticed and valued. Keep up the great energy!\n\nToday's focus for you: stay sharp on accuracy and keep the flow going. If anything comes up during the shift, reach out directly.\n\nHave a great shift! 🙌`,
      fr: `Salut ${firstName} ! 👋\n\nUn petit message avant ta prise de poste — ton travail en tant que ${role} est remarqué et apprécié. Continue comme ça !\n\nAujourd'hui : reste concentré(e) sur la précision et maintiens le rythme. N'hésite pas à me contacter si tu as besoin de quoi que ce soit.\n\nBonne journée ! 🙌`,
      nl: `Hoi ${firstName}! 👋\n\nEven een berichtje voor je dienst — je inzet als ${role} wordt opgemerkt en gewaardeerd. Ga zo door!\n\nVandaag: focus op nauwkeurigheid en houd het tempo er in. Als er iets is tijdens de dienst, spreek me gerust aan.\n\nGoede dag! 🙌`,
      uk: `Привіт, ${firstName}! 👋\n\nКороткий меседж перед змінею — твоя робота як ${role} помічена і дуже цінується. Так тримати!\n\nСьогодні зосередься на точності та підтримуй темп. Якщо щось виникне під час зміни — звертайся одразу.\n\nГарного дня! 🙌`,
      ru: `Привет, ${firstName}! 👋\n\nКороткое сообщение перед сменой — твоя работа как ${role} замечена и высоко ценится. Так держать!\n\nСегодня: сосредоточься на точности и поддерживай темп работы. Если что-то возникнет во время смены — обращайся сразу.\n\nХорошего дня! 🙌`,
    }[lang] || ""
  );
}

// Load the team context (called on sheet open)
async function loadStaffContext() {
  if (staffMsgState.loadingTeam) return;
  staffMsgState.loadingTeam = true;
  const ctx = el("staffCtxBar");
  if (ctx) {
    ctx.textContent = "⏳ Loading today's team…";
    ctx.className = "staff-ctx-bar loaded";
  }
  try {
    const data = await apiFetch("/api/widgets/team");
    staffMsgState.teamData = data;
    if (ctx) {
      if (data.demo) {
        ctx.textContent = "ℹ️ Team data unavailable — messages will be generated without context.";
      } else {
        const absNames = (data.todayAbsences || []).map((a) => getFirstName(a.name)).join(", ");
        const absLine = absNames ? ` · Absent: ${absNames}` : " · Full team present";
        ctx.textContent = `📋 ${data.todayName} · ${data.teamSize} members${absLine}`;
      }
    }
  } catch (_) {
    if (ctx) ctx.textContent = "⚠️ Could not load team data.";
  } finally {
    staffMsgState.loadingTeam = false;
  }
}

// Build a team context block for the AI prompt
function buildTeamContext() {
  const data = staffMsgState.teamData;
  if (!data || data.demo) return "";
  const today = data.todayName || new Date().toLocaleDateString("en-GB", { weekday: "long" });
  const dateStr = new Date().toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
  const teamSize = data.teamSize ?? "?";
  const absences = data.todayAbsences || [];
  const absLine = absences.length
    ? `${absences.length} absent today (${absences.map((a) => a.name).join(", ")})`
    : "Full team present";
  const workingNames = (data.employees || [])
    .filter((e) => !absences.find((a) => a.name === e.name))
    .map((e) => e.name)
    .slice(0, 20)
    .join(", ");
  return (
    `\n\n--- TEAM CONTEXT ---\nDate: ${today}, ${dateStr}\n` +
    `Location: ZARA Utrecht, Netherlands (inbound logistics / warehouse)\n` +
    `Team: ${teamSize} members. ${absLine}.\n` +
    (workingNames ? `Working today: ${workingNames}.\n` : "") +
    `---`
  );
}

// Language-specific AI output instructions
const LANG_INSTRUCTIONS = {
  en: "Write entirely in professional English.",
  fr: "Rédige entièrement en français professionnel.",
  nl: "Schrijf volledig in professioneel Nederlands.",
  uk: "Пиши повністю українською мовою у професійному стилі.",
  ru: "Пиши полностью на русском языке в профессиональном стиле.",
};

// ── SSE streaming helper ─────────────────────────────────────────────────────
async function streamChat(systemMsg, userPrompt) {
  const resp = await fetch("/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      messages: [
        { role: "system", content: systemMsg },
        { role: "user", content: userPrompt },
      ],
      tier: "auto",
    }),
  });
  if (!resp.ok || !resp.body) return null;
  const reader = resp.body.getReader();
  const dec = new TextDecoder();
  let buf = "",
    full = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop();
    for (const line of lines) {
      const tr = line.trim();
      if (!tr.startsWith("data:")) continue;
      const pay = tr.slice(5).trim();
      if (pay === "[DONE]") continue;
      try {
        const d = JSON.parse(pay)?.choices?.[0]?.delta?.content;
        if (d) full += d;
      } catch (_) {}
    }
  }
  return full || null;
}

// Template: team update wrapping user's raw context in polished greeting
function generateTeamUpdateWithContext(lang, context, teamData) {
  const rawDay = teamData?.todayName || new Date().toLocaleDateString("en-GB", { weekday: "long" });
  const absences = teamData?.todayAbsences || [];
  const absNames = absences.map((a) => getFirstName(a.name)).join(", ");
  const absLine = absences.length
    ? {
        en: `\nℹ️ Absent today: ${absNames}.`,
        fr: `\nℹ️ Absent(e)(s) aujourd'hui : ${absNames}.`,
        nl: `\nℹ️ Vandaag afwezig: ${absNames}.`,
        uk: `\nℹ️ Відсутні сьогодні: ${absNames}.`,
        ru: `\nℹ️ Отсутствуют сегодня: ${absNames}.`,
      }[lang] || ""
    : "";
  const ctx = context.trim();
  return (
    {
      en: `Good morning, team! 🏢\n\n${ctx}${absLine}\n\nLet's make it a great shift! 💪`,
      fr: `Bonjour l'équipe ! 🏢\n\n${ctx}${absLine}\n\nBonne journée à tous ! 💪`,
      nl: `Goedemorgen team! 🏢\n\n${ctx}${absLine}\n\nGoede dienst iedereen! 💪`,
      uk: `Доброго ранку, команда! 🏢\n\n${ctx}${absLine}\n\nГарної та продуктивної зміни! 💪`,
      ru: `Доброе утро, команда! 🏢\n\n${ctx}${absLine}\n\nХорошей и продуктивной смены! 💪`,
    }[lang] || `Good morning, team! 🏢\n\n${ctx}${absLine}\n\nGreat shift! 💪`
  );
}

// Template: direct message with explicit task injected
function generateTaskTemplateDM(lang, firstName, role, task) {
  const t = task ? task.charAt(0).toUpperCase() + task.slice(1) : null;
  if (!t) {
    return generateTemplateMsg("direct-message", lang, staffMsgState.teamData, {
      name: firstName,
      role,
    });
  }
  return (
    {
      en: `Hi ${firstName}! 👋\n\nFor today's shift:\n→ ${t}\n\nIf you have any questions during the shift, feel free to reach out. Have a great day! 🙌`,
      fr: `Salut ${firstName} ! 👋\n\nPour ta prise de poste aujourd'hui :\n→ ${t}\n\nN'hésite pas à me contacter si tu as des questions en cours de journée. Bonne journée ! 🙌`,
      nl: `Hoi ${firstName}! 👋\n\nVoor je dienst van vandaag:\n→ ${t}\n\nAls je vragen hebt, spreek me gerust aan. Goede dag! 🙌`,
      uk: `Привіт, ${firstName}! 👋\n\nТвоє завдання на сьогоднішню зміну:\n→ ${t}\n\nЯкщо виникнуть питання — звертайся одразу. Гарного дня! 🙌`,
      ru: `Привет, ${firstName}! 👋\n\nТвоя задача на сегодняшнюю смену:\n→ ${t}\n\nЕсли возникнут вопросы — обращайся сразу. Хорошего дня! 🙌`,
    }[lang] || `Hi ${firstName}! 👋\n\nFor today: ${t}\n\nHave a great shift! 🙌`
  );
}

// AI: team update — refines/translates user's raw context into polished message
async function generateTeamUpdateMessage(context, lang, langInstr, ctxString) {
  const teamData = staffMsgState.teamData;
  const hasCtx = context.trim().length > 0;
  const sys = `You are a professional workplace communication assistant for the ZARA Utrecht inbound logistics team. ${langInstr} Output only the message text — no labels, no subject line.`;
  const user = hasCtx
    ? `Rewrite the following raw message context as a polished, professional team update for today's shift. Keep the core content and intent, make it motivating and clear.${ctxString}\n\nRaw context from manager:\n"${context}"\n\nOutput a ready-to-send message (80–130 words, plain text, no "Subject:").`
    : `Write a motivating team update message for today's shift.${ctxString}\n- 2–3 concrete focus areas\n- 80–120 words, plain text\n- Do NOT start with 'Subject:'`;
  try {
    const full = await streamChat(sys, user);
    if (full) return { text: full, source: "ai" };
  } catch (_) {}
  const text = hasCtx
    ? generateTeamUpdateWithContext(lang, context, teamData)
    : generateTemplateMsg("team-update", lang, teamData, null);
  return { text, source: "template" };
}

// AI: batch DM generation — returns [{name, message}] JSON or null
async function generateDMMessages(assignments, lang, langInstr, ctxString) {
  const sys = `You are a professional workplace communication assistant for the ZARA Utrecht inbound logistics team. ${langInstr} Output ONLY a valid JSON array — no markdown, no commentary.`;
  const list = assignments
    .map((a) => `- ${a.firstName} (${a.role}): ${a.task || "general motivational message"}`)
    .join("\n");
  const user = `Generate individual professional direct messages for each staff member below. Each message should address them by first name and include their specific task. Keep each message concise (60–90 words) and motivating.${ctxString}\n\nAssignments:\n${list}\n\nReturn a JSON array: [{"name":"firstName","message":"the message text"}]`;
  try {
    const full = await streamChat(sys, user);
    if (full) {
      const m = full.match(/\[[\s\S]*\]/);
      if (m) {
        const parsed = JSON.parse(m[0]);
        if (Array.isArray(parsed)) return { results: parsed, source: "ai" };
      }
    }
  } catch (_) {}
  return { results: null, source: "template" };
}

// Main orchestrator — textarea-based: Team Update context OR name:task DM assignments
async function generateStaffMessage() {
  const activeBtn = document.querySelector(".staff-msg-type.active");
  const type = activeBtn?.dataset.type || "team-update";
  const lang = staffMsgState.lang || "en";
  const langLabel = MSG_LANGS.find((l) => l.code === lang)?.label || "English";
  const langInstr = LANG_INSTRUCTIONS[lang] || LANG_INSTRUCTIONS.en;
  const ctxString = buildTeamContext();
  const teamData = staffMsgState.teamData;

  const resultBox = el("staffMsgResult");
  if (!resultBox) return;
  const genBtn = el("staffGenBtn");

  // ── Team Update ──────────────────────────────────────────────────────────
  if (type === "team-update") {
    const context = (el("teamContextInput")?.value || "").trim();
    resultBox.innerHTML = `<div class="staff-msg-output"><span class="loading-txt">✦ Generating in ${langLabel}…</span></div>`;
    if (genBtn) genBtn.disabled = true;
    try {
      const { text, source } = await generateTeamUpdateMessage(context, lang, langInstr, ctxString);
      resultBox.innerHTML = "";
      const outputEl = document.createElement("div");
      outputEl.className = "staff-msg-output";
      outputEl.textContent = text;
      resultBox.appendChild(outputEl);
      resultBox.appendChild(makeCopyRegenRow(text));
      appendSourceBadge(resultBox, source);
      addAudit("💬", `Team Update [${lang.toUpperCase()}]`);
      fetchRouterStatus();
    } finally {
      if (genBtn) genBtn.disabled = false;
    }
    return;
  }

  // ── Direct Messages ───────────────────────────────────────────────────────
  const rawText = (el("staffTaskInput")?.value || "").trim();
  if (!rawText) {
    toast("⚠️ Enter task assignments — name: task, one per line");
    el("staffTaskInput")?.focus();
    return;
  }
  const employees = teamData?.employees || [];
  const assignments = parseTaskAssignments(rawText, employees);
  if (!assignments.length) {
    toast("⚠️ No assignments found — use 'Name: task' format");
    return;
  }

  const n = assignments.length;
  resultBox.innerHTML = `<div class="staff-msg-output"><span class="loading-txt">✦ Generating ${n} message${n > 1 ? "s" : ""} in ${langLabel}…</span></div>`;
  if (genBtn) genBtn.disabled = true;

  try {
    const { results, source } = await generateDMMessages(assignments, lang, langInstr, ctxString);
    resultBox.innerHTML = "";
    let anyTemplate = source === "template";

    for (const a of assignments) {
      // Try to match AI result by first name (case-insensitive)
      const aiMsg = results?.find(
        (r) => r.name?.toLowerCase() === a.firstName.toLowerCase(),
      )?.message;
      const text = aiMsg || generateTaskTemplateDM(lang, a.firstName, a.role, a.task);
      if (!aiMsg) anyTemplate = true;

      const section = document.createElement("div");
      section.className = "staff-msg-section";

      const personHdr = document.createElement("div");
      personHdr.className = "staff-msg-person";
      personHdr.textContent = a.employee
        ? `${a.employee.name}${a.role ? " · " + a.role : ""}`
        : `${a.rawName} · unmatched`;

      const outputEl = document.createElement("div");
      outputEl.className = "staff-msg-output";
      outputEl.textContent = text;

      section.append(personHdr, outputEl, makeCopyRegenRow(text, generateStaffMessage));
      resultBox.appendChild(section);
    }

    appendSourceBadge(resultBox, anyTemplate ? "template" : "ai");
    addAudit(
      "💬",
      `DM [${lang.toUpperCase()}] → ${assignments.map((a) => a.firstName).join(", ")}`,
    );
    fetchRouterStatus();
  } finally {
    if (genBtn) genBtn.disabled = false;
  }
}

// Build the copy + regenerate action row
function makeCopyRegenRow(text, onRegen) {
  const row = document.createElement("div");
  row.className = "staff-msg-copy-row";

  const regenBtn = document.createElement("button");
  regenBtn.className = "btn btn-g btn-sm";
  regenBtn.textContent = "↺";
  regenBtn.title = "Regenerate";
  regenBtn.addEventListener("click", onRegen || generateStaffMessage);

  const copyBtn = document.createElement("button");
  copyBtn.className = "btn btn-g btn-sm";
  copyBtn.textContent = "📋 Copy";
  copyBtn.addEventListener("click", () => {
    const fallback = () => {
      const ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
      toast("✅ Copied!");
    };
    navigator.clipboard
      ?.writeText(text)
      .then(() => toast("✅ Copied!"))
      .catch(fallback);
  });

  row.append(regenBtn, copyBtn);
  return row;
}

// Append a subtle source badge to the result container
function appendSourceBadge(container, source) {
  const badge = document.createElement("div");
  badge.className = `staff-ai-badge${source === "ai" ? " ai" : ""}`;
  badge.textContent =
    source === "ai" ? "🤖 AI Generated" : "📝 Template — configure AI for more variety";
  container.appendChild(badge);
}

async function renderWork() {
  wireWork();
  try {
    const data = await apiFetch("/api/widgets/team");
    const absences = data.demo ? [] : data.todayAbsences || [];

    // ── Stat chips ──
    const valTeam = el("wValTeam");
    const valDispo = el("wValDispo");
    const valAbs = el("wValAbs");

    if (data.demo) {
      if (valTeam) valTeam.textContent = "—";
      if (valDispo) valDispo.textContent = "—";
      if (valAbs) valAbs.textContent = "—";
    } else {
      if (valTeam) valTeam.textContent = data.teamSize ?? "—";
      if (valDispo)
        valDispo.textContent =
          data.weeklyAveragePercent != null ? data.weeklyAveragePercent + "%" : "—";
      if (valAbs) valAbs.textContent = absences.length;

      // Orange accent when absences exist
      el("wStatAbs")?.classList.toggle("has-abs", absences.length > 0);
    }

    // ── Absence panel content ──
    const panel = el("workAbsPanel");
    if (panel) {
      if (data.demo) {
        panel.innerHTML = `<div class="work-abs-row"><span class="work-abs-name" style="color:var(--txt3)">Données indisponibles</span></div>`;
      } else if (absences.length === 0) {
        panel.innerHTML = `<div class="work-abs-row"><span class="work-abs-name">Équipe complète</span><span class="work-abs-detail" style="color:var(--ok)">✓ Aucune absence</span></div>`;
      } else {
        panel.innerHTML = absences
          .map(
            (a) => `<div class="work-abs-row">
              <span class="work-abs-name">${esc(a.name)}<span class="work-abs-detail"> (${esc(a.role || "")})</span></span>
              <span class="work-abs-detail">${esc(a.detail)}</span>
            </div>`,
          )
          .join("");
      }
    }
  } catch (_) {
    // Soft-fail: show error state in chips
    ["wValTeam", "wValDispo", "wValAbs"].forEach((id) => {
      const e = el(id);
      if (e) e.textContent = "⚠";
    });
  }
}

// ══ DAILY LIFE ════════════════════════════════════════════════════════════

function loadDailyLifeFrame() {
  const frame = el("dailyLifeFrame");
  if (!frame) return;
  frame.style.display = "block";
  frame.style.width = "100%";
  frame.style.border = "none";
  if (!frame.getAttribute("src") && frame.dataset.src) {
    frame.src = frame.dataset.src;
  }
}

function renderNSTrainList(container, departures) {
  if (!departures.length) {
    container.innerHTML = '<span class="loading-txt">Aucun départ disponible.</span>';
    return;
  }
  container.innerHTML = departures
    .slice(0, 5)
    .map((d) => {
      const time = d.plannedDepartureTime
        ? new Date(d.plannedDepartureTime).toLocaleTimeString("nl-NL", {
            hour: "2-digit",
            minute: "2-digit",
          })
        : d.time || "—";
      const dest = d.direction || d.destination || "Utrecht Centraal";
      const track = d.plannedTrack || d.track || "?";
      const delay =
        d.actualDepartureTime && d.plannedDepartureTime
          ? Math.round((new Date(d.actualDepartureTime) - new Date(d.plannedDepartureTime)) / 60000)
          : d.delayMinutes || 0;
      const cancelled = d.cancelled || d.status === "CANCELLED";
      return `
      <div class="train-row" ${cancelled ? 'style="opacity:.4;text-decoration:line-through"' : ""}>
        <div>
          <div class="train-time">${esc(time)}${delay > 0 ? ` <span class="delay">+${delay}′</span>` : ""}</div>
          <div class="train-dest">${esc(dest)}</div>
        </div>
        <div class="train-track">spoor ${esc(String(track))}</div>
      </div>`;
    })
    .join("");
}

const WMO = {
  0: "Ciel dégagé",
  1: "Principalement dégagé",
  2: "Partiellement nuageux",
  3: "Couvert",
  45: "Brouillard",
  48: "Brouillard givrant",
  51: "Bruine légère",
  53: "Bruine modérée",
  55: "Bruine dense",
  61: "Pluie légère",
  63: "Pluie modérée",
  65: "Pluie forte",
  71: "Neige légère",
  73: "Neige modérée",
  75: "Neige forte",
  80: "Averses légères",
  81: "Averses modérées",
  82: "Averses fortes",
  95: "Orageux",
};
const WMO_ICON = (c) =>
  c === 0
    ? "☀️"
    : c <= 2
      ? "🌤️"
      : c === 3
        ? "☁️"
        : c <= 55
          ? "🌫️"
          : c <= 65
            ? "🌧️"
            : c <= 75
              ? "❄️"
              : c <= 82
                ? "🌦️"
                : "⛈️";

function renderWeather(data) {
  const c = data.current_weather || {};
  const temp = c.temperature != null ? Math.round(c.temperature) + "°C" : "—";
  const wind = c.windspeed != null ? c.windspeed + " km/h" : "—";
  const code = c.weathercode || 0;
  const is_day = c.is_day !== 0;
  el("lifeWeather").innerHTML = `
    <div class="weather-main">
      <div style="font-size:48px;line-height:1">${WMO_ICON(code)}</div>
      <div>
        <div class="weather-temp">${temp}</div>
        <div class="weather-desc">${esc(WMO[code] || `Code ${code}`)}</div>
        <div class="weather-loc">📍 Arnhem, NL · Vent ${esc(wind)} · ${is_day ? "Jour" : "Nuit"}</div>
      </div>
    </div>`;
}

// ══ AUTOMATION ════════════════════════════════════════════════════════════

// ══ OPENCLAW AGENTS ══════════════════════════════════════════════════════════

const agentState = {
  agents: [],
  skills: [],
  selected: null,
  running: false,
  ocVersion: "",
};

const CAT_ORDER_AUTO = ["qa", "release", "security", "dev", "data", "infra", "channels", "other"];
const CAT_META_AUTO = {
  qa: { label: "QA & Tests", icon: "🧪" },
  release: { label: "Release / CI", icon: "🚀" },
  security: { label: "Sécurité", icon: "🔒" },
  dev: { label: "Dev & Review", icon: "💻" },
  data: { label: "Data / Crawl", icon: "📊" },
  infra: { label: "Infrastructure", icon: "⚙️" },
  channels: { label: "Channels", icon: "💬" },
  other: { label: "Autres", icon: "✦" },
};

async function renderAuto() {
  const nsKey = NXR.settings["ns_key"] || NXR.settings.ns;
  el("autoJobs").innerHTML = `
    <div class="card">
      <div class="card-head"><span class="card-title">Tâches de fond</span><span class="badge b-ok">3 actives</span></div>
      <div class="list-row"><span>🔄 Rafraîchissement widgets</span><span class="badge b-ok">60s</span></div>
      <div class="list-row"><span>📊 Statut routeur IA</span><span class="badge b-ok">60s</span></div>
      <div class="list-row"><span>🚉 Trains NS</span><span class="badge ${nsKey ? "b-ok" : "b-off"}">${nsKey ? "60s" : "NS key requis"}</span></div>
    </div>`;
  renderAuditLog();

  if (!agentState.agents.length) {
    el("agentStatBar").innerHTML = '<span class="loading-txt">⏳ Scan OpenClaw…</span>';
    try {
      const data = await apiFetch("/api/agents/list");
      agentState.agents = data.agents || [];
      agentState.skills = data.skills || [];
      agentState.ocVersion = data.ocVersion || "";
    } catch (_) {
      el("agentStatBar").innerHTML = '<span class="loading-txt">⚠️ OpenClaw non disponible</span>';
      return;
    }
  }

  renderAgentStatBar();
  renderAgentGrid(el("agentSearch")?.value || "");
  renderSkillsWrap();

  const searchInp = el("agentSearch");
  if (searchInp && !searchInp.dataset.wired) {
    searchInp.dataset.wired = "1";
    searchInp.addEventListener("input", () => renderAgentGrid(searchInp.value));
  }
  const backBtn = el("agentBackBtn");
  if (backBtn && !backBtn.dataset.wired) {
    backBtn.dataset.wired = "1";
    backBtn.addEventListener("click", closeAgentRun);
  }
  const runBtn = el("agentRunBtn");
  if (runBtn && !runBtn.dataset.wired) {
    runBtn.dataset.wired = "1";
    runBtn.addEventListener("click", executeAgent);
  }
  el("refreshAuto")?.addEventListener &&
    (el("refreshAuto").onclick = () => {
      agentState.agents = [];
      renderAuto();
    });
}

function renderAgentStatBar() {
  const n = agentState.agents.length;
  const s = agentState.skills.length;
  const v = agentState.ocVersion;
  el("agentStatBar").innerHTML = `
    <div class="agent-stat-pill">Agents <span>${n}</span></div>
    <div class="agent-stat-pill">Skills <span>${s}</span></div>
    ${v ? `<div class="agent-stat-pill">v<span>${esc(v)}</span></div>` : ""}
    <div class="agent-stat-pill">LLM <span style="color:var(--ok)">CASCADE</span></div>`;
  if (el("autoSubtitle"))
    el("autoSubtitle").textContent = `OpenClaw v${v || "?"} · ${n} agents · ${s} skills`;
}

function renderAgentGrid(query = "") {
  const grid = el("agentGrid");
  if (!grid) return;
  const q = query.toLowerCase().trim();
  const byCategory = {};
  for (const a of agentState.agents) {
    const cat = a.cat || "other";
    if (!byCategory[cat]) byCategory[cat] = [];
    const match =
      !q ||
      a.name.toLowerCase().includes(q) ||
      a.id.toLowerCase().includes(q) ||
      (a.description || "").toLowerCase().includes(q);
    if (match) byCategory[cat].push(a);
  }
  const totalVisible = Object.values(byCategory).reduce((s, arr) => s + arr.length, 0);
  if (!totalVisible) {
    grid.innerHTML = `<div class="empty-state"><div class="empty-icon">🔍</div><div class="empty-txt">Aucun agent pour "${esc(q)}"</div></div>`;
    return;
  }
  grid.innerHTML = CAT_ORDER_AUTO.filter((cat) => byCategory[cat]?.length)
    .map((cat) => {
      const meta = CAT_META_AUTO[cat];
      return `<div class="agent-cat-section">
      <div class="agent-cat-label">${meta.icon} ${esc(meta.label)} <span style="color:var(--txt3);font-weight:400;font-size:10px">(${byCategory[cat].length})</span></div>
      <div class="agent-cards">
        ${byCategory[cat]
          .map(
            (a) => `
          <div class="agent-card" data-agent-id="${esc(a.id)}">
            <div class="agent-card-name">${esc(a.name)}</div>
            ${a.description ? `<div class="agent-card-desc">${esc(a.description)}</div>` : ""}
          </div>`,
          )
          .join("")}
      </div>
    </div>`;
    })
    .join("");
  grid.querySelectorAll(".agent-card[data-agent-id]").forEach((card) => {
    card.addEventListener("click", () => {
      const a = agentState.agents.find((x) => x.id === card.dataset.agentId);
      if (a) openAgentRun(a);
    });
  });
}

function renderSkillsWrap() {
  const wrap = el("skillsWrap");
  if (!wrap) return;
  if (el("skillsCountBadge")) el("skillsCountBadge").textContent = agentState.skills.length;
  wrap.innerHTML = agentState.skills
    .map((s) => `<span class="skill-chip">${esc(s.name)}</span>`)
    .join("");
}

function openAgentRun(agent) {
  agentState.selected = agent;
  el("agentRunPanel").hidden = false;
  el("agentListPanel").hidden = true;
  el("agentExecMeta").innerHTML = `
    <div class="agent-exec-meta-name">${esc(agent.name)}</div>
    ${agent.description ? `<div class="agent-exec-meta-desc">${esc(agent.description)}</div>` : ""}
    ${agent.defaultPrompt ? `<div class="agent-exec-meta-prompt">Default: ${esc(agent.defaultPrompt)}</div>` : ""}`;
  const log = el("agentExecLog");
  log.hidden = true;
  log.textContent = "";
  el("agentRunInput").value = "";
  el("agentRunInput").focus();
}

function closeAgentRun() {
  el("agentRunPanel").hidden = true;
  el("agentListPanel").hidden = false;
  agentState.selected = null;
}

async function executeAgent() {
  const agent = agentState.selected;
  if (!agent || agentState.running) return;
  const userInput = (el("agentRunInput")?.value || "").trim();
  const runBtn = el("agentRunBtn");
  const log = el("agentExecLog");
  agentState.running = true;
  if (runBtn) {
    runBtn.disabled = true;
    runBtn.textContent = "⏳ Exécution…";
  }
  log.hidden = false;
  log.textContent = "";
  log.classList.add("agent-exec-running");
  try {
    const resp = await fetch("/api/agents/run", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        agentId: agent.id,
        agentName: agent.name,
        defaultPrompt: agent.defaultPrompt,
        userInput,
        lang: "fr",
      }),
    });
    if (!resp.ok || !resp.body) {
      log.textContent = "⚠️ Erreur lors de l'exécution de l'agent.";
      return;
    }
    const reader = resp.body.getReader();
    const dec = new TextDecoder();
    let buf = "",
      full = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const lines = buf.split("\n");
      buf = lines.pop();
      for (const line of lines) {
        const tr = line.trim();
        if (!tr.startsWith("data:")) continue;
        const pay = tr.slice(5).trim();
        if (pay === "[DONE]") continue;
        try {
          const delta = JSON.parse(pay)?.choices?.[0]?.delta?.content;
          if (delta) {
            full += delta;
            log.textContent = full;
            log.scrollTop = log.scrollHeight;
          }
        } catch (_) {}
      }
    }
    addAudit("🤖", `Agent [${agent.id}]${userInput ? ` — ${userInput.slice(0, 50)}` : ""}`);
    fetchRouterStatus();
  } catch (e) {
    log.textContent = `⚠️ ${e.message}`;
  } finally {
    agentState.running = false;
    log.classList.remove("agent-exec-running");
    if (runBtn) {
      runBtn.disabled = false;
      runBtn.textContent = "▶ Exécuter via LLM Cascade";
    }
  }
}

function renderAuditLog() {
  const logs = NXR.auditLog;
  const box = el("auditLogContent");
  if (!box) return;
  if (!logs.length) {
    box.innerHTML = '<span class="loading-txt">Journal vide.</span>';
    return;
  }
  box.innerHTML = logs
    .slice(0, 40)
    .map(
      (l) =>
        `<div class="log-row">
      <span class="log-ts">${esc(l.ts)}</span>
      <span class="log-ic">${l.icon || "📌"}</span>
      <span class="log-msg">${esc(l.msg)}</span>
    </div>`,
    )
    .join("");
}

// ══ SETTINGS ═════════════════════════════════════════════════════════════

function renderSettings() {
  if (NXR.settings["ns_key"] && el("tkNS")) el("tkNS").placeholder = "•••••••• (sauvegardé)";
  if (NXR.settings["telegram_key"] && el("tkTelegram"))
    el("tkTelegram").placeholder = "•••••••• (sauvegardé)";
  if (NXR.settings["litellm_url"] && el("tkLiteLLM"))
    el("tkLiteLLM").value = NXR.settings["litellm_url"];

  const acctMap = {
    tgram1_url: "tkTgram1",
    tgram2_url: "tkTgram2",
    wa1_url: "tkWa1",
    wa2_url: "tkWa2",
    insta1_url: "tkInsta1",
    insta2_url: "tkInsta2",
  };
  Object.entries(acctMap).forEach(([settKey, inputId]) => {
    const inp = el(inputId);
    if (inp && NXR.settings[settKey]) inp.value = NXR.settings[settKey];
  });

  renderProviders();
}

// Generic token-save handler
document.querySelectorAll(".token-save").forEach((btn) => {
  btn.addEventListener("click", () => {
    const keyMap = {
      ns: "tkNS",
      telegram: "tkTelegram",
      litellm_url: "tkLiteLLM",
      tgram1_url: "tkTgram1",
      tgram2_url: "tkTgram2",
      wa1_url: "tkWa1",
      wa2_url: "tkWa2",
      insta1_url: "tkInsta1",
      insta2_url: "tkInsta2",
    };
    const inputEl = el(keyMap[btn.dataset.key]);
    if (!inputEl) return;
    const val = inputEl.value.trim();
    if (!val) return;

    const urlKeys = [
      "litellm_url",
      "tgram1_url",
      "tgram2_url",
      "wa1_url",
      "wa2_url",
      "insta1_url",
      "insta2_url",
    ];
    const storeKey = urlKeys.includes(btn.dataset.key) ? btn.dataset.key : btn.dataset.key + "_key";

    NXR.settings[storeKey] = val;
    localStorage.setItem("nxr_settings", JSON.stringify(NXR.settings));

    if (!urlKeys.includes(btn.dataset.key)) {
      inputEl.value = "";
      inputEl.placeholder = "•••••••• (sauvegardé)";
    }
    toast("✅ Sauvegardé");
    addAudit("🔑", `Paramètre "${btn.dataset.key}" mis à jour`);
  });
});

document.querySelectorAll(".lang-pill[data-lang]").forEach((pill) => {
  pill.addEventListener("click", () => {
    pill.classList.toggle("active");
  });
});

el("clearAuditBtn")?.addEventListener("click", () => {
  NXR.auditLog = [];
  localStorage.removeItem("nxr_audit");
  toast("🗑 Journal effacé");
  renderAuditLog();
});

el("exportMemBtn")?.addEventListener("click", () => {
  const data = {
    settings: { ...NXR.settings },
    auditLog: NXR.auditLog,
    exportedAt: new Date().toISOString(),
  };
  delete data.settings["ns_key"];
  delete data.settings["telegram_key"];
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "nexora-memory-" + new Date().toISOString().slice(0, 10) + ".json";
  a.click();
  URL.revokeObjectURL(url);
  toast("📤 Export téléchargé");
});

// ══ COMMAND PALETTE ══════════════════════════════════════════════════════

const CMD_PAGES = [
  { id: "page-cmd", icon: "⌂", label: "Home", desc: "Dashboard & system overview" },
  { id: "page-chat", icon: "💬", label: "Chat", desc: "AI conversation & LLM cascade" },
  { id: "page-auto", icon: "⚡", label: "Agents", desc: "OpenClaw AI agent execution" },
  { id: "page-work", icon: "👔", label: "Work — ZARA", desc: "ZARA logistics & delivery hub" },
  { id: "page-biz", icon: "📈", label: "Projects & Growth", desc: "Business goals & KPIs" },
  { id: "page-life", icon: "🌿", label: "Daily Life", desc: "Habits, tasks & personal feed" },
  { id: "page-fin", icon: "💶", label: "Finance", desc: "Budget & financial tracking" },
  { id: "page-intel", icon: "🧠", label: "Intelligence", desc: "Research, news & insights" },
  { id: "page-inbox", icon: "📨", label: "Communications", desc: "Inbox, messages & alerts" },
  { id: "page-mem", icon: "⚙️", label: "Memory & Config", desc: "Settings, tokens & audit log" },
];

const CMD_ACTIONS = [
  {
    icon: "☀️",
    label: "Light Mode",
    desc: "Switch to light theme",
    action: () => applyTheme("light"),
  },
  {
    icon: "🌙",
    label: "Dark Mode",
    desc: "Switch to dark theme",
    action: () => applyTheme("dark"),
  },
  {
    icon: "🗑",
    label: "Clear Audit",
    desc: "Wipe the audit log",
    action: () => {
      NXR.auditLog = [];
      localStorage.removeItem("nxr_audit");
      toast("🗑 Journal effacé");
      renderAuditLog();
    },
  },
  {
    icon: "📤",
    label: "Export Memory",
    desc: "Download memory snapshot",
    action: () => el("exportMemBtn")?.click(),
  },
];

let cmdOpen = false;
let cmdSelectedIdx = -1;
let cmdCurrentItems = [];

function openCmdPalette() {
  cmdOpen = true;
  cmdSelectedIdx = -1;
  const backdrop = el("cmdPaletteBackdrop");
  const palette = el("cmdPalette");
  const input = el("cmdPaletteInput");
  if (!backdrop || !palette) return;
  backdrop.classList.add("open");
  palette.classList.add("open");
  if (input) {
    input.value = "";
    input.focus();
  }
  renderCmdPaletteResults("");
}

function closeCmdPalette() {
  cmdOpen = false;
  cmdSelectedIdx = -1;
  el("cmdPaletteBackdrop")?.classList.remove("open");
  el("cmdPalette")?.classList.remove("open");
}

function renderCmdPaletteResults(query) {
  const box = el("cmdPaletteResults");
  if (!box) return;
  const q = query.trim().toLowerCase();

  const matchPages = CMD_PAGES.filter(
    (p) =>
      !q ||
      p.label.toLowerCase().includes(q) ||
      p.desc.toLowerCase().includes(q) ||
      p.id.toLowerCase().includes(q),
  );
  const matchActions = CMD_ACTIONS.filter(
    (a) => !q || a.label.toLowerCase().includes(q) || a.desc.toLowerCase().includes(q),
  );

  cmdCurrentItems = [
    ...matchPages.map((p) => ({ ...p, type: "page" })),
    ...matchActions.map((a) => ({ ...a, type: "action" })),
  ];

  if (!cmdCurrentItems.length) {
    box.innerHTML = `<div class="cmd-palette-empty">No results for "<em>${esc(query)}</em>"</div>`;
    return;
  }

  let html = "";

  if (matchPages.length) {
    html += `<div class="cmd-palette-section">Navigation</div>`;
    matchPages.forEach((p, i) => {
      html += `<div class="cmd-palette-item${cmdSelectedIdx === i ? " selected" : ""}" data-idx="${i}" role="option">
        <span class="cmd-palette-item-icon">${p.icon}</span>
        <div class="cmd-palette-item-text">
          <span class="cmd-palette-item-name">${esc(p.label)}</span>
          <span class="cmd-palette-item-desc">${esc(p.desc)}</span>
        </div>
        <kbd class="cmd-palette-item-shortcut">↵</kbd>
      </div>`;
    });
  }

  if (matchActions.length) {
    html += `<div class="cmd-palette-section">Actions</div>`;
    matchActions.forEach((a, i) => {
      const globalIdx = matchPages.length + i;
      html += `<div class="cmd-palette-item${cmdSelectedIdx === globalIdx ? " selected" : ""}" data-idx="${globalIdx}" role="option">
        <span class="cmd-palette-item-icon">${a.icon}</span>
        <div class="cmd-palette-item-text">
          <span class="cmd-palette-item-name">${esc(a.label)}</span>
          <span class="cmd-palette-item-desc">${esc(a.desc)}</span>
        </div>
        <kbd class="cmd-palette-item-shortcut">↵</kbd>
      </div>`;
    });
  }

  box.innerHTML = html;

  // Click listeners
  box.querySelectorAll(".cmd-palette-item").forEach((item) => {
    item.addEventListener("click", () => {
      executeCmdItem(parseInt(item.dataset.idx, 10));
    });
    item.addEventListener("mouseenter", () => {
      cmdSelectedIdx = parseInt(item.dataset.idx, 10);
      highlightCmdItem();
    });
  });
}

function highlightCmdItem() {
  const box = el("cmdPaletteResults");
  if (!box) return;
  box.querySelectorAll(".cmd-palette-item").forEach((item) => {
    const idx = parseInt(item.dataset.idx, 10);
    item.classList.toggle("selected", idx === cmdSelectedIdx);
    if (idx === cmdSelectedIdx) {
      item.scrollIntoView({ block: "nearest" });
    }
  });
}

function executeCmdItem(idx) {
  const item = cmdCurrentItems[idx];
  if (!item) return;
  closeCmdPalette();
  if (item.type === "page") {
    showPage(item.id);
  } else if (item.type === "action" && typeof item.action === "function") {
    item.action();
  }
}

// Global keyboard handler
document.addEventListener("keydown", (e) => {
  // ── Cmd+K / Ctrl+K → open/close palette ──
  if ((e.metaKey || e.ctrlKey) && e.key === "k") {
    e.preventDefault();
    cmdOpen ? closeCmdPalette() : openCmdPalette();
    return;
  }

  // ── Escape → priority: palette first, then fullscreen ──
  if (e.key === "Escape") {
    if (cmdOpen) {
      e.preventDefault();
      closeCmdPalette();
    } else if (document.getElementById("zaraFrameWrap")?.classList.contains("wf-fullscreen")) {
      e.preventDefault();
      exitZaraFullscreen();
    }
    return;
  }

  // ── Palette-only keys ──
  if (!cmdOpen) return;

  if (e.key === "ArrowDown") {
    e.preventDefault();
    cmdSelectedIdx = Math.min(cmdSelectedIdx + 1, cmdCurrentItems.length - 1);
    highlightCmdItem();
  } else if (e.key === "ArrowUp") {
    e.preventDefault();
    cmdSelectedIdx = Math.max(cmdSelectedIdx - 1, 0);
    highlightCmdItem();
  } else if (e.key === "Enter") {
    e.preventDefault();
    if (cmdSelectedIdx >= 0) executeCmdItem(cmdSelectedIdx);
    else if (cmdCurrentItems.length > 0) executeCmdItem(0);
  }
});

// Input handler
el("cmdPaletteInput")?.addEventListener("input", (e) => {
  cmdSelectedIdx = -1;
  renderCmdPaletteResults(e.target.value);
});

// Backdrop click closes palette
el("cmdPaletteBackdrop")?.addEventListener("click", closeCmdPalette);

// ══ AUTO-REFRESH ══════════════════════════════════════════════════════════

setInterval(() => {
  fetchRouterStatus();
  const activeTab = document.querySelector(".tab.active");
  const activeSidebarItem = document.querySelector(".snav-item.active");
  const pid =
    (activeTab && !activeTab.classList.contains("tab-more") ? activeTab.dataset.page : null) ||
    activeSidebarItem?.dataset.page;
  if (!pid) return;
  if (["page-life", "page-intel", "page-fin", "page-biz"].includes(pid)) {
    onPageEnter(pid);
  } else if (pid === "page-cmd") {
    renderCmd();
  }
}, 60000);

// ══ CLOUD SYNC ════════════════════════════════════════════════════════════

const SYNC_PREF_KEYS = ["nxr_settings", "nxr_budget", "nxr_theme", "nxr_tab", "nxr_audit"];

function setSyncStatus(status, msg) {
  const badge = document.getElementById("sync-status-badge");
  const text = document.getElementById("sync-status-text");
  const time = document.getElementById("sync-last-time");
  if (!badge) return;
  const map = {
    synced: { cls: "sync-ok", icon: "✓", label: "Synced" },
    syncing: { cls: "sync-spin", icon: "↻", label: "Syncing…" },
    offline: { cls: "sync-off", icon: "◌", label: "Offline" },
    error: { cls: "sync-err", icon: "✕", label: "Error" },
  };
  const s = map[status] || map.offline;
  badge.className = "sync-badge " + s.cls;
  badge.textContent = s.icon + " " + (msg || s.label);
  if (text) text.textContent = msg || s.label;
  if (status === "synced" && time) {
    time.textContent = "Last sync: " + new Date().toLocaleTimeString("fr-FR");
    localStorage.setItem("nxr_last_sync", new Date().toISOString());
  }
}

async function pushPrefsToCloud() {
  setSyncStatus("syncing");
  const prefs = SYNC_PREF_KEYS.map((key) => {
    const raw = localStorage.getItem(key);
    let value;
    try {
      value = raw ? JSON.parse(raw) : null;
    } catch {
      value = raw;
    }
    return { key, value };
  }).filter((p) => p.value !== null);

  try {
    const r = await fetch("/api/sync/prefs/bulk", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prefs }),
    });
    if (r.ok) setSyncStatus("synced");
    else setSyncStatus("error", "Save failed");
  } catch (e) {
    setSyncStatus("offline");
  }
}

async function pullPrefsFromCloud() {
  setSyncStatus("syncing");
  try {
    const r = await fetch("/api/sync/prefs");
    if (!r.ok) {
      setSyncStatus("error");
      return;
    }
    const { prefs } = await r.json();
    if (!Array.isArray(prefs) || prefs.length === 0) {
      setSyncStatus("synced");
      return;
    }
    for (const { key, value } of prefs) {
      if (SYNC_PREF_KEYS.includes(key) && value !== null && value !== undefined) {
        const existing = localStorage.getItem(key);
        // Cloud wins if no local value
        if (!existing) localStorage.setItem(key, JSON.stringify(value));
      }
    }
    setSyncStatus("synced");
  } catch (_) {
    setSyncStatus("offline");
  }
}

async function initCloudSync() {
  try {
    const r = await fetch("/api/sync/status");
    if (!r.ok) {
      setSyncStatus("offline");
      return;
    }
    const status = await r.json();
    if (status.supabase) {
      await pullPrefsFromCloud();
      await pushPrefsToCloud();
      // Re-apply theme/settings that might have been pulled from cloud
      const storedTheme = localStorage.getItem("nxr_theme");
      if (storedTheme) applyTheme(storedTheme);
      const storedSettings = localStorage.getItem("nxr_settings");
      if (storedSettings) {
        try {
          NXR.settings = { ...NXR.settings, ...JSON.parse(storedSettings) };
        } catch {}
      }
    } else {
      setSyncStatus("offline", "No cloud");
    }
  } catch (_) {
    setSyncStatus("offline");
  }
}

// Auto-push prefs when settings change
const _origSaveSettings = window._saveSettings;
function cloudSyncAfterSave() {
  setTimeout(pushPrefsToCloud, 500);
}

// ══ INIT ══════════════════════════════════════════════════════════════════

(function init() {
  const lastTab = localStorage.getItem("nxr_tab") || "page-cmd";
  showPage(lastTab);
  fetchRouterStatus();
  renderSettings();
  addAudit("🚀", "NEXORA v2 démarré");

  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () =>
      navigator.serviceWorker.register("/sw.js").catch(() => {}),
    );
  }

  // Start cloud sync after a short delay (non-blocking)
  setTimeout(initCloudSync, 1500);
})();
