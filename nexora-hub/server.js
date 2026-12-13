// NEXORA Hub — single-page chat + control-center dashboard server.
//
// Zero external dependencies on purpose: this runs inside a small Docker
// image and must build fast and reliably with no network access beyond
// pulling the base Node image. Uses Node's built-in http + global fetch
// (Node >= 18).
//
// Responsibilities:
//   1. Serve the static frontend (./public).
//   2. Route chat requests to the best available AI provider:
//        a) Direct call to a free provider — cascade order:
//             Groq → Gemini → OpenRouter → NVIDIA NIM → Cohere
//           Activated when the matching env var is set in .env.
//        b) Fallback to the LiteLLM proxy (nexora-free / nexora-pro alias).
//      Smart cascading: if a free provider fails, the next one is tried
//      automatically. Pro (Claude) is used for complex tasks or explicit request.
//   3. Expose lightweight read-only widget endpoints backed by free public
//      APIs where one exists (GitHub, Reddit), with a clearly-labeled demo
//      fallback (`demo: true`) when a live fetch fails or no free API
//      applies (social accounts requiring OAuth).
//   4. Mirror the Utrecht team-availability Google Sheet (owned/automated by
//      Apps Script v6.8 — that script remains the sole source of truth for
//      scheduling, locking and emails) into a read-only JSON cache at
//      public/data/team-availability.json, served by handleTeamWidget below.

import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { fileURLToPath } from "node:url";

// fetch polyfill for Node.js < 18 (Vercel uses 18+, local may differ)
if (typeof fetch === "undefined") {
  global.fetch = function (url, options = {}) {
    return new Promise((resolve, reject) => {
      const u = new URL(url);
      const mod = u.protocol === "https:" ? https : http;
      const req = mod.request(
        {
          hostname: u.hostname,
          port: u.port || (u.protocol === "https:" ? 443 : 80),
          path: u.pathname + u.search,
          method: options.method || "GET",
          headers: options.headers || {},
        },
        (res) => {
          const chunks = [];
          res.on("data", (c) => chunks.push(c));
          res.on("end", () => {
            const body = Buffer.concat(chunks).toString();
            resolve({
              ok: res.statusCode >= 200 && res.statusCode < 300,
              status: res.statusCode,
              headers: { get: (h) => res.headers[h.toLowerCase()] },
              text: () => Promise.resolve(body),
              json: () => Promise.resolve(JSON.parse(body)),
            });
          });
        },
      );
      req.on("error", reject);
      if (options.signal)
        options.signal.addEventListener("abort", () => req.destroy(new Error("aborted")));
      if (options.body) req.write(options.body);
      req.end();
    });
  };
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, "public");
const IS_VERCEL = !!process.env.VERCEL;

// ── Ensure data directory and seed files exist (production / first boot) ──────
const DATA_DIR = path.join(PUBLIC_DIR, "data");
try {
  fs.mkdirSync(DATA_DIR, { recursive: true });

  const DEFAULT_EMPLOYEES = {
    _meta: {
      description: "Sunday eligibility — Zara Utrecht",
      version: "1.0",
      updatedAt: new Date().toISOString(),
    },
    employees: [],
  };
  const DEFAULT_TRACKING = {
    _meta: { description: "Sunday tracking", version: "1.0" },
    records: [],
  };

  const empPath = path.join(DATA_DIR, "zara-sunday-employees.json");
  if (!fs.existsSync(empPath))
    fs.writeFileSync(empPath, JSON.stringify(DEFAULT_EMPLOYEES, null, 2));

  const trkPath = path.join(DATA_DIR, "zara-sunday-tracking.json");
  if (!fs.existsSync(trkPath)) fs.writeFileSync(trkPath, JSON.stringify(DEFAULT_TRACKING, null, 2));
} catch (_) {
  /* non-fatal */
}

// ── Zero-dependency .env loader (runs before anything reads process.env) ──────
// Reads ./nexora-hub/.env relative to server.js so env vars are available
// whether the server is started directly or via start.sh / Docker.
try {
  const envPath = path.join(__dirname, ".env");
  const lines = fs.readFileSync(envPath, "utf8").split("\n");
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx < 1) continue;
    const key = line.slice(0, eqIdx).trim();
    // Strip optional surrounding quotes from value
    let val = line.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    // Don't override variables already set in the real environment
    if (process.env[key] === undefined) process.env[key] = val;
  }
} catch (_) {
  /* .env optional — real env vars still work */
}

const PORT = Number(process.env.PORT || 3001);
const LITELLM_BASE_URL = process.env.LITELLM_BASE_URL || "http://localhost:31140";
const LITELLM_MASTER_KEY = process.env.LITELLM_MASTER_KEY || "sk-nexora-local-1234";

// ZARA data file paths
const ZARA_STAFF_PATH = path.join(PUBLIC_DIR, "data", "zara-staff.json");
const ZARA_WEEKLY_PATH = path.join(PUBLIC_DIR, "data", "zara-weekly.json");
const ZARA_SCHED_PATH = path.join(PUBLIC_DIR, "data", "zara-schedules.json");
const ZARA_SUN_EMP_PATH = path.join(PUBLIC_DIR, "data", "zara-sunday-employees.json");
const ZARA_SUN_TRACK_PATH = path.join(PUBLIC_DIR, "data", "zara-sunday-tracking.json");

// ---------------------------------------------------------------------------
// In-memory router state (reset on restart — this is a status indicator for
// the "AI Router Status" widget, not a billing ledger).
// ---------------------------------------------------------------------------
const state = {
  lastModel: null,
  lastTier: null,
  lastProviderLabel: null,
  requestsFree: 0,
  requestsPro: 0,
  estimatedCostUSD: 0,
  lastError: null,
  startedAt: new Date().toISOString(),
};

const PROVIDER_LABELS = {
  "nexora-free": "Groq / Gemini Flash / Ollama (free tier)",
  "nexora-pro": "Claude (Anthropic, pro fallback)",
};

// Rough, clearly-labeled cost estimate for Claude usage only — the Hub never
// bills anyone, this just gives the widget a number to show. ~$3/M input +
// $15/M output tokens, approximated as a single blended rate since we don't
// split input/output here.
const PRO_BLENDED_RATE_PER_1K_TOKENS = 0.006;

function estimateTokens(messages) {
  const chars = messages.reduce(
    (sum, m) => sum + (typeof m.content === "string" ? m.content.length : 0),
    0,
  );
  return Math.max(1, Math.ceil(chars / 4));
}

// Simple, transparent complexity heuristic. The brief asks for Claude to be
// triggered "only when the task requires complex analysis, heavy code, or a
// strategic decision" — this is a first pass; tune the keyword list / length
// threshold freely, nothing downstream depends on the exact cutoff.
const PRO_KEYWORDS = [
  "```",
  "analyse approfondie",
  "analyse stratégique",
  "stratégie",
  "strategic",
  "architecture",
  "refactor",
  "audit",
  "debug",
  "complexe",
  "complex",
  "algorithme",
  "algorithm",
  "optimis",
  "sécurité",
  "security",
  "production",
  "déploiement",
  "deploy",
  "pipeline",
];
const PRO_LENGTH_THRESHOLD = 800;

// ---------------------------------------------------------------------------
// Authorized free provider pool — cascade order:
//   1. Groq       (ultra-fast, simple tasks)                   enabled: true
//   2. Gemini     (complex / analytical / long context)        enabled: true
//   3. OpenRouter (100+ models, shared free pool)              enabled: true
//   4. NVIDIA NIM (Nemotron 70B, NIM account required)         enabled: false ← STANDBY
//   5. Cohere     (RAG / enterprise, 20 req/min free)          enabled: true
//
// All five expose an OpenAI-compatible /v1/chat/completions endpoint.
// Rules:
//   - Set the matching env var (see .env) to supply the API key.
//   - Set enabled: false to put a provider in STANDBY — the router skips it
//     but the /api/router/providers endpoint still surfaces it with its badge.
//   - Override with env var NEXORA_ENABLE_NVIDIA=true to force NVIDIA on.
// ---------------------------------------------------------------------------
const FREE_PROVIDERS = [
  {
    id: "groq",
    // Model: qwen/qwen3.8-27b (confirmed active on Groq free tier).
    // llama-3.3-70b-versatile and llama3-70b-8192 are decommissioned.
    name: "Groq — Qwen 3.8 27B",
    envKey: "GROQ_API_KEY",
    baseUrl: "https://api.groq.com/openai/v1",
    model: process.env.GROQ_MODEL || "qwen/qwen3.8-27b",
    tier: "free",
    enabled: true,
    specialty: "⚡ Ultra-rapide · conversations · FR/EN/AR/Darija",
    freeLimit: "14 400 req/jour · 6 000 tokens/min",
    getKey: "https://console.groq.com/keys",
    authHeader: (key) => ({ Authorization: `Bearer ${key}` }),
  },
  {
    id: "gemini",
    // Model: gemini-3.5-flash-lite (confirmed working for new API accounts).
    //   - gemini-2.0-flash / gemini-2.5-flash → "not available to new users"
    //   - gemini-3.8-flash → does not exist (causes 15s timeout)
    //   - gemini-3.5-flash-lite → ✅ confirmed working, fast, free quota
    // Auth: Gemini OpenAI-compat endpoint MUST use Authorization: Bearer,
    //       NOT x-goog-api-key (that header is rejected on the /v1beta/openai path).
    name: "Gemini 3.5 Flash Lite",
    envKey: "GEMINI_API_KEY",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    model: process.env.GEMINI_MODEL || "gemini-3.5-flash-lite",
    tier: "free",
    enabled: true,
    specialty: "🧠 Multimodal · analyse · contexte long · FR/EN",
    freeLimit: "1 500 req/jour · 1 M tokens/min (quota Google AI Studio)",
    getKey: "https://aistudio.google.com/app/apikey",
    authHeader: (key) => ({ Authorization: `Bearer ${key}` }),
  },
  {
    id: "openrouter",
    // Free tier note: OpenRouter free models as of Nov 2026 are mostly reasoning-only
    // (delta.content = null, delta.reasoning = "..."). The SSE transformer in handleChat
    // remaps delta.reasoning / delta.reasoning_content → delta.content automatically.
    // Google models on the shared pool are frequently rate-limited (429).
    // nvidia/nemotron-3-ultra-550b-a55b:free is confirmed available and fast.
    name: "OpenRouter (Nemotron 550B free)",
    envKey: "OPENROUTER_API_KEY",
    baseUrl: "https://openrouter.ai/api/v1",
    model: process.env.OPENROUTER_MODEL || "nvidia/nemotron-3-ultra-550b-a55b:free",
    tier: "free",
    enabled: true,
    specialty: "🔀 Accès +100 modèles · fallback intelligent",
    freeLimit: "20 req/min sur modèles gratuits",
    getKey: "https://openrouter.ai/keys",
    authHeader: (key) => ({
      Authorization: `Bearer ${key}`,
      "HTTP-Referer": "https://nexora.local",
      "X-Title": "NEXORA Hub",
    }),
  },
  {
    id: "nvidia",
    // STANDBY — enabled: false by default.
    // NVIDIA NIM requires each model to be manually activated at
    // build.nvidia.com before the API will route it successfully.
    // Until activation the API returns 404 "Function not found for account",
    // which would stall the cascade. Enable via NEXORA_ENABLE_NVIDIA=true or
    // by setting enabled: true below after activating models in the console.
    name: "NVIDIA NIM — Nemotron 70B",
    envKey: "NVIDIA_API_KEY",
    baseUrl: "https://integrate.api.nvidia.com/v1",
    model: process.env.NVIDIA_MODEL || "nvidia/llama-3.1-nemotron-70b-instruct",
    tier: "free",
    enabled: process.env.NEXORA_ENABLE_NVIDIA === "true",
    status: "STANDBY",
    specialty: "🟢 GPU accéléré · NVIDIA Inference Microservice",
    freeLimit: "1 000 req d'essai (crédit NIM gratuit)",
    getKey: "https://build.nvidia.com/explore/discover",
    authHeader: (key) => ({ Authorization: `Bearer ${key}` }),
  },
  {
    id: "cohere",
    name: "Cohere Command R+",
    envKey: "COHERE_API_KEY",
    baseUrl: "https://api.cohere.com/compatibility/v1",
    model: process.env.COHERE_MODEL || "command-r-plus-08-2024",
    tier: "free",
    enabled: true,
    specialty: "🔍 RAG · recherche · entreprise",
    freeLimit: "20 req/min (clé d'essai)",
    getKey: "https://dashboard.cohere.com/api-keys",
    authHeader: (key) => ({ Authorization: `Bearer ${key}` }),
  },
];

// Returns providers that are both configured (env key present) and enabled.
// STANDBY providers (enabled: false) are excluded from routing but are still
// surfaced by /api/router/providers with a "STANDBY" badge.
function getConfiguredFreeProviders() {
  return FREE_PROVIDERS.filter((p) => p.enabled !== false && !!process.env[p.envKey]);
}

// pickModel kept as internal LiteLLM-only helper
function pickModel(messages, tierHint) {
  if (tierHint === "pro") return { model: "nexora-pro", tier: "pro" };
  if (tierHint === "free") return { model: "nexora-free", tier: "free" };
  const lastUser = [...messages].reverse().find((m) => m.role === "user");
  const text = (
    lastUser && typeof lastUser.content === "string" ? lastUser.content : ""
  ).toLowerCase();
  const totalLength = messages.reduce(
    (sum, m) => sum + (typeof m.content === "string" ? m.content.length : 0),
    0,
  );
  const hitsKeyword = PRO_KEYWORDS.some((kw) => text.includes(kw));
  const isLong = totalLength > PRO_LENGTH_THRESHOLD;
  if (hitsKeyword || isLong) return { model: "nexora-pro", tier: "pro" };
  return { model: "nexora-free", tier: "free" };
}

// Smart provider selection — cascades through configured free providers;
// falls back to LiteLLM. For complex tasks prefers Gemini > OpenRouter;
// for simple/fast tasks prefers Groq > Gemini.
function pickProvider(messages, tierHint) {
  const configured = getConfiguredFreeProviders();

  // Explicit "pro" → LiteLLM / Claude always
  if (tierHint === "pro") return { type: "litellm", model: "nexora-pro", tier: "pro" };

  const lastUser = [...messages].reverse().find((m) => m.role === "user");
  const text = (
    lastUser && typeof lastUser.content === "string" ? lastUser.content : ""
  ).toLowerCase();
  const totalLength = messages.reduce(
    (sum, m) => sum + (typeof m.content === "string" ? m.content.length : 0),
    0,
  );
  const isComplex =
    PRO_KEYWORDS.some((kw) => text.includes(kw)) || totalLength > PRO_LENGTH_THRESHOLD;

  // No free keys configured → old LiteLLM heuristic
  if (configured.length === 0) return { type: "litellm", ...pickModel(messages, tierHint) };

  // Explicit "free" → first configured free provider
  if (tierHint === "free") return { type: "direct", provider: configured[0], tier: "free" };

  // Auto: prefer Gemini/OpenRouter for complex, Groq for fast/simple
  // Authorized pool: Groq · Gemini · OpenRouter · NVIDIA NIM · Cohere
  const pref = isComplex
    ? ["gemini", "openrouter", "nvidia", "groq", "cohere"]
    : ["groq", "gemini", "openrouter", "nvidia", "cohere"];
  for (const id of pref) {
    const p = configured.find((c) => c.id === id);
    if (p) return { type: "direct", provider: p, tier: "free" };
  }

  return { type: "litellm", ...pickModel(messages, tierHint) };
}

// ---------------------------------------------------------------------------
// Static file serving
// ---------------------------------------------------------------------------
const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

function serveStatic(req, res) {
  const urlPath = decodeURIComponent(req.url.split("?")[0]);
  const relative = urlPath === "/" ? "/index.html" : urlPath;
  const resolved = path.normalize(path.join(PUBLIC_DIR, relative));

  if (!resolved.startsWith(PUBLIC_DIR)) {
    res.writeHead(403).end("Forbidden");
    return;
  }

  fs.readFile(resolved, (err, data) => {
    if (err) {
      res.writeHead(404, { "Content-Type": "text/plain" }).end("Not found");
      return;
    }
    const ext = path.extname(resolved);
    res.writeHead(200, { "Content-Type": MIME_TYPES[ext] || "application/octet-stream" });
    res.end(data);
  });
}

// ---------------------------------------------------------------------------
// JSON helpers
// ---------------------------------------------------------------------------
function sendJSON(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function readBody(req) {
  // Allow pre-parsed bodies (used by internal callers like handleSundayChat)
  if (req._body !== undefined) return Promise.resolve(req._body);
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (chunk) => (data += chunk));
    req.on("end", () => resolve(data));
    req.on("error", reject);
  });
}

// ---------------------------------------------------------------------------
// Chat — cascade through direct free providers, then fall back to LiteLLM.
// ---------------------------------------------------------------------------
async function handleChat(req, res) {
  let parsed;
  try {
    const raw = await readBody(req);
    parsed = JSON.parse(raw || "{}");
  } catch {
    return sendJSON(res, 400, { error: "Invalid JSON body" });
  }

  const messages = Array.isArray(parsed.messages) ? parsed.messages : [];
  if (messages.length === 0) {
    return sendJSON(res, 400, { error: "`messages` array is required" });
  }

  const choice = pickProvider(messages, parsed.tier);

  // Build ordered attempts: direct provider first, LiteLLM as safety net
  const attempts = [];
  if (choice.type === "direct") {
    const { provider } = choice;
    const key = process.env[provider.envKey];
    attempts.push({
      name: provider.name,
      tier: "free",
      endpoint: `${provider.baseUrl}/chat/completions`,
      headers: { "Content-Type": "application/json", ...provider.authHeader(key) },
      model: provider.model,
      label: `${provider.name} (direct)`,
    });
  }
  // LiteLLM fallback — always appended
  const llmFallback = choice.type === "litellm" ? choice : { model: "nexora-free", tier: "free" };
  attempts.push({
    name: "LiteLLM",
    tier: llmFallback.tier,
    endpoint: `${LITELLM_BASE_URL}/v1/chat/completions`,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${LITELLM_MASTER_KEY}` },
    model: llmFallback.model,
    label: PROVIDER_LABELS[llmFallback.model] || llmFallback.model,
  });

  let upstream = null;
  let used = null;
  let lastErr = "";
  for (const attempt of attempts) {
    try {
      const r = await fetch(attempt.endpoint, {
        method: "POST",
        headers: attempt.headers,
        body: JSON.stringify({ model: attempt.model, messages, stream: true }),
      });
      if (r.ok && r.body) {
        upstream = r;
        used = attempt;
        break;
      }
      lastErr = `${attempt.name}: HTTP ${r.status}`;
    } catch (err) {
      lastErr = `${attempt.name} unreachable: ${err.message}`;
    }
  }

  if (!upstream || !used) {
    state.lastError = lastErr || "All providers unavailable";
    return sendJSON(res, 502, {
      error:
        "No AI provider could be reached. Configure a free API key in Settings or start the LiteLLM proxy.",
      detail: lastErr,
    });
  }

  // Update in-memory state
  state.lastModel = used.model;
  state.lastTier = used.tier;
  state.lastProviderLabel = used.label;
  state.lastError = null;
  if (used.tier === "free") {
    state.requestsFree += 1;
  } else {
    state.requestsPro += 1;
    state.estimatedCostUSD += (estimateTokens(messages) / 1000) * PRO_BLENDED_RATE_PER_1K_TOKENS;
  }

  // HTTP header values must be ASCII printable — strip any non-ASCII chars
  // (e.g. em-dashes in display names) before setting the header.
  const safeProviderName = used.name.replace(/[^\x20-\x7E]/g, "-").trim();
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
    "X-Nexora-Model": used.model,
    "X-Nexora-Tier": used.tier,
    "X-Nexora-Provider": safeProviderName,
  });

  // Stream through, transforming SSE events on the fly.
  // Some providers (OpenRouter reasoning models, NVIDIA Nemotron) return
  // delta.content = null with the actual text in delta.reasoning.
  // We remap reasoning → content so the frontend receives a normal stream.
  const reader = upstream.body.getReader();
  const decoder = new TextDecoder();
  let sseBuffer = "";
  try {
    // eslint-disable-next-line no-constant-condition
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      sseBuffer += decoder.decode(value, { stream: true });
      const lines = sseBuffer.split("\n");
      sseBuffer = lines.pop() ?? ""; // keep the incomplete last fragment
      let out = "";
      for (const line of lines) {
        if (!line.startsWith("data: ")) {
          out += line + "\n";
          continue;
        }
        const payload = line.slice(6).trim();
        if (payload === "[DONE]") {
          out += line + "\n";
          continue;
        }
        try {
          const evt = JSON.parse(payload);
          const delta = evt?.choices?.[0]?.delta;
          // Promote reasoning → content for think-only / reasoning models.
          // Handles both naming conventions:
          //   - delta.reasoning        (OpenRouter, NVIDIA Nemotron)
          //   - delta.reasoning_content (some Cohere variants, DeepSeek)
          const reasoningText = delta?.reasoning || delta?.reasoning_content;
          if (delta && delta.content === null && reasoningText) {
            delta.content = reasoningText;
            delete delta.reasoning;
            delete delta.reasoning_content;
            delete delta.reasoning_details;
            out += `data: ${JSON.stringify(evt)}\n`;
          } else {
            out += line + "\n";
          }
        } catch {
          out += line + "\n";
        }
      }
      if (out) res.write(out);
    }
  } catch (err) {
    state.lastError = `Stream interrupted: ${err.message}`;
  } finally {
    res.end();
  }
}

// ---------------------------------------------------------------------------
// Widget endpoints — free public data where available, demo fallback always.
// ---------------------------------------------------------------------------
async function fetchJSON(url, init, timeoutMs = 6000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function handleGithubWidget(req, res, query) {
  const user = query.get("user") || "openclaw";
  try {
    const repos = await fetchJSON(
      `https://api.github.com/users/${encodeURIComponent(user)}/repos?sort=updated&per_page=6`,
      {
        headers: { "User-Agent": "nexora-hub", Accept: "application/vnd.github+json" },
      },
    );
    sendJSON(res, 200, {
      demo: false,
      user,
      repos: repos.map((r) => ({
        name: r.name,
        stars: r.stargazers_count,
        url: r.html_url,
        updatedAt: r.updated_at,
      })),
    });
  } catch (err) {
    sendJSON(res, 200, {
      demo: true,
      user,
      note: `Live GitHub fetch failed (${err.message}); showing placeholder data.`,
      repos: [
        { name: "nexora-hub", stars: 0, url: "#", updatedAt: new Date().toISOString() },
        { name: "openclaw", stars: 0, url: "#", updatedAt: new Date().toISOString() },
      ],
    });
  }
}

async function handleRedditWidget(req, res, query) {
  const sub = query.get("sub") || "technology";
  try {
    const json = await fetchJSON(
      `https://www.reddit.com/r/${encodeURIComponent(sub)}/hot.json?limit=5`,
      {
        headers: { "User-Agent": "nexora-hub/0.1 (dashboard widget)" },
      },
    );
    const posts = (json?.data?.children || []).map((c) => ({
      title: c.data.title,
      url: `https://reddit.com${c.data.permalink}`,
      score: c.data.score,
    }));
    sendJSON(res, 200, { demo: false, sub, posts });
  } catch (err) {
    sendJSON(res, 200, {
      demo: true,
      sub,
      note: `Live Reddit fetch failed (${err.message}); showing placeholder data.`,
      posts: [{ title: "(placeholder) r/" + sub + " is quiet right now", url: "#", score: 0 }],
    });
  }
}

async function handleFinanceWidget(req, res, query) {
  const symbolsParam = query.get("symbols") || "AAPL,BTC-USD";
  const symbols = symbolsParam
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 10);
  try {
    const json = await fetchJSON(
      `https://query1.finance.yahoo.com/v7/finance/quote?symbols=${encodeURIComponent(symbols.join(","))}`,
      { headers: { "User-Agent": "Mozilla/5.0 (nexora-hub widget)" } },
    );
    const quotes = (json?.quoteResponse?.result || []).map((q) => ({
      symbol: q.symbol || "—",
      // Yahoo's unauthenticated endpoint can return 200 OK with individual
      // fields missing (e.g. regularMarketPrice absent for a bad symbol).
      // Coerce to null/0 here so the frontend never has to interpolate a
      // raw `undefined` into the DOM.
      price: typeof q.regularMarketPrice === "number" ? q.regularMarketPrice : null,
      changePercent:
        typeof q.regularMarketChangePercent === "number" ? q.regularMarketChangePercent : 0,
      currency: q.currency || "USD",
    }));
    if (quotes.length === 0) throw new Error("empty result");
    sendJSON(res, 200, { demo: false, quotes });
  } catch (err) {
    sendJSON(res, 200, {
      demo: true,
      note: `Live quote fetch failed (${err.message}); showing placeholder data. Swap in the repo's extensions/yfinance plugin for real signals.`,
      quotes: symbols.map((symbol) => ({ symbol, price: 0, changePercent: 0, currency: "USD" })),
    });
  }
}

function handleSocialWidget(req, res) {
  // Telegram / WhatsApp / Instagram / LinkedIn require OAuth or bot tokens
  // that this Hub does not hold yet — ship as explicit "not connected"
  // placeholders rather than faking activity.
  sendJSON(res, 200, {
    demo: true,
    platforms: [
      { platform: "Telegram", connected: false, note: "Connect TELEGRAM_BOT_TOKEN to enable." },
      {
        platform: "WhatsApp",
        connected: false,
        note: "Requires WhatsApp Business API credentials.",
      },
      { platform: "Instagram", connected: false, note: "Requires Meta Graph API token." },
      { platform: "LinkedIn", connected: false, note: "Requires LinkedIn OAuth token." },
    ],
  });
}

const TEAM_CACHE_PATH = path.join(PUBLIC_DIR, "data", "team-availability.json");
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function parseISODate(value) {
  const [y, m, d] = value.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

// Finds the vacation window that contains today, or the next upcoming one.
function computeVacationStatus(approvedWindows, today) {
  let next = null;
  let active = null;
  for (const w of approvedWindows || []) {
    const from = parseISODate(w.from);
    const to = parseISODate(w.to);
    if (today >= from && today <= to) {
      active = w;
    } else if (from > today && (!next || from < parseISODate(next.from))) {
      next = w;
    }
  }
  if (active) {
    return {
      status: "active",
      window: active,
      daysRemaining: Math.ceil((parseISODate(active.to) - today) / 86400000),
    };
  }
  if (next) {
    return {
      status: "upcoming",
      window: next,
      daysUntil: Math.ceil((parseISODate(next.from) - today) / 86400000),
    };
  }
  return { status: "none", window: null };
}

async function handleTeamWidget(req, res) {
  try {
    const raw = await fs.promises.readFile(TEAM_CACHE_PATH, "utf8");
    const cache = JSON.parse(raw);

    const today = new Date();
    const todayName = DAY_NAMES[today.getUTCDay()];

    const employees = cache.employees || [];
    const roster = employees.filter((e) => !e.notInWeeklySheet);

    const todayAbsences = roster
      .filter((e) => e.unavailability && e.unavailability[todayName])
      .map((e) => ({ name: e.name, role: e.role, detail: e.unavailability[todayName] }));

    const withPercent = roster.filter((e) => typeof e.availabilityPercent === "number");
    const weeklyAveragePercent = withPercent.length
      ? Math.round(
          withPercent.reduce((sum, e) => sum + e.availabilityPercent, 0) / withPercent.length,
        )
      : null;

    const vacationStatus = computeVacationStatus(cache.vacationPlan?.approvedWindows, today);

    sendJSON(res, 200, {
      demo: false,
      generatedAt: cache.generatedAt,
      sheetUrl: cache.source?.sheetUrl,
      week: cache.week,
      managers: cache.managers,
      teamSize: roster.length,
      weeklyAveragePercent,
      todayName,
      todayAbsences,
      vacationStatus,
      vacationRequests: cache.vacationPlan?.requests || [],
      vacationLegend: cache.vacationPlan?.legend || {},
      employees: roster.map((e) => ({
        id: e.id,
        name: e.name,
        role: e.role,
        availabilityPercent: e.availabilityPercent,
        unavailability: e.unavailability,
      })),
      note: "Mirror of the Utrecht team-availability sheet. Apps Script v6.8 remains authoritative for locking/emails inside Google Sheets.",
    });
  } catch (err) {
    sendJSON(res, 200, {
      demo: true,
      note: `Team availability cache unavailable (${err.message}). Run the sync job to regenerate public/data/team-availability.json.`,
      employees: [],
    });
  }
}

// ---------------------------------------------------------------------------
// NS train departures widget (station ARN → Utrecht Centraal)
// ---------------------------------------------------------------------------
function generateDemoTrains() {
  const now = new Date();
  return [5, 25, 50, 75, 95].map((offsetMin) => {
    const t = new Date(now.getTime() + offsetMin * 60000);
    return {
      plannedDepartureTime: t.toISOString(),
      direction: "Utrecht Centraal",
      plannedTrack: String(Math.floor(Math.random() * 8) + 1),
      delayMinutes: 0,
    };
  });
}

async function handleNSWidget(req, res) {
  const NS_KEY = process.env.NS_API_KEY;
  if (!NS_KEY) {
    return sendJSON(res, 200, {
      demo: true,
      note: "NS API key not configured. Set NS_API_KEY env variable.",
      departures: generateDemoTrains(),
      disruptions: [],
    });
  }
  try {
    const [depResp, disResp] = await Promise.all([
      fetchJSON(
        "https://gateway.apiportal.ns.nl/reisinformatie-api/api/v3/departures?station=ARN&maxJourneys=10",
        { headers: { "Ocp-Apim-Subscription-Key": NS_KEY } },
      ),
      fetchJSON(
        "https://gateway.apiportal.ns.nl/reisinformatie-api/api/v3/disruptions/station/ARN",
        { headers: { "Ocp-Apim-Subscription-Key": NS_KEY } },
      ).catch(() => ({ payload: [] })),
    ]);
    const all = depResp?.payload || [];
    const utrechtBound = all.filter(
      (d) =>
        (d.direction || "").toLowerCase().includes("utrecht") ||
        (d.routeStations || []).some((s) => (s.mediumName || "").toLowerCase().includes("utrecht")),
    );
    sendJSON(res, 200, {
      demo: false,
      station: "ARN",
      departures: (utrechtBound.length ? utrechtBound : all).slice(0, 10),
      disruptions: (disResp?.payload || []).slice(0, 5),
    });
  } catch (err) {
    sendJSON(res, 200, {
      demo: true,
      note: `NS API fetch failed (${err.message}). Check your NS_API_KEY.`,
      departures: generateDemoTrains(),
      disruptions: [],
    });
  }
}

// ---------------------------------------------------------------------------
// Open-Meteo weather widget (Arnhem)
// ---------------------------------------------------------------------------
async function handleWeatherWidget(req, res) {
  try {
    const data = await fetchJSON(
      "https://api.open-meteo.com/v1/forecast?latitude=51.9851&longitude=5.8987&current_weather=true&hourly=temperature_2m,precipitation_probability&timezone=Europe%2FAmsterdam&forecast_days=1",
    );
    sendJSON(res, 200, { demo: false, ...data });
  } catch (err) {
    sendJSON(res, 200, {
      demo: true,
      note: `Weather fetch failed (${err.message})`,
      current_weather: { temperature: null, windspeed: null, weathercode: 0 },
    });
  }
}

// ---------------------------------------------------------------------------
// DAILY LIFE API — Weather, Transport, News, Disruptions, Tasks, Routes
// ---------------------------------------------------------------------------

async function fetchText(url, opts = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const r = await fetch(url, { signal: controller.signal, ...opts });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.text();
  } finally {
    clearTimeout(timer);
  }
}

function parseRSS(xml) {
  const items = [];
  const itemRegex = /<item>([\s\S]*?)<\/item>/gi;
  let m;
  while ((m = itemRegex.exec(xml)) !== null) {
    const raw = m[1];
    const get = (tag) => {
      const r = new RegExp(
        `<${tag}[^>]*><!\\[CDATA\\[([\\s\\S]*?)\\]\\]><\/${tag}>|<${tag}[^>]*>([\\s\\S]*?)<\/${tag}>`,
        "i",
      );
      const found = r.exec(raw);
      return found ? (found[1] || found[2] || "").trim() : "";
    };
    items.push({
      title: get("title")
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&#039;/g, "'")
        .replace(/&quot;/g, '"'),
      description: get("description")
        .replace(/<[^>]+>/g, "")
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .trim(),
      link: get("link"),
      pubDate: get("pubDate"),
      guid: get("guid"),
    });
  }
  return items;
}

function classifyDisruption(title = "") {
  const t = title.toLowerCase();
  if (t.includes("staking") || t.includes("strike") || t.includes("cao") || t.includes("actie"))
    return "STRIKE";
  if (t.includes("werkzaamheden") || t.includes("onderhoud") || t.includes("engineering work"))
    return "ENGINEERING";
  if (
    t.includes("storing") ||
    t.includes("uitval") ||
    t.includes("disruption") ||
    t.includes("cancelled")
  )
    return "DISRUPTION";
  if (t.includes("vertraging") || t.includes("delay")) return "DELAY";
  return "NOTICE";
}

// Enhanced weather with configurable location
async function handleLifeWeather(req, res, sp) {
  const lat = parseFloat(sp.get("lat") || "51.9851").toFixed(4);
  const lon = parseFloat(sp.get("lon") || "5.8987").toFixed(4);
  const loc = sp.get("loc") || "Arnhem";
  try {
    const url =
      `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
      `&current_weather=true` +
      `&hourly=temperature_2m,precipitation_probability,windspeed_10m,relativehumidity_2m,apparent_temperature,uv_index` +
      `&daily=temperature_2m_max,temperature_2m_min,precipitation_sum,weathercode,sunrise,sunset,precipitation_probability_max` +
      `&timezone=Europe%2FAmsterdam&forecast_days=7`;
    const data = await fetchJSON(url, {}, 10000);
    sendJSON(res, 200, {
      demo: false,
      location: loc,
      lat: parseFloat(lat),
      lon: parseFloat(lon),
      fetchedAt: new Date().toISOString(),
      ...data,
    });
  } catch (err) {
    sendJSON(res, 200, {
      demo: true,
      note: `Weather fetch failed: ${err.message}`,
      location: loc,
      fetchedAt: new Date().toISOString(),
    });
  }
}

// Dutch public transport departures via OVapi → NS API → scheduled demo
async function handleLifeDepartures(req, res, sp) {
  const fromCode = (sp.get("from") || "ARN").toUpperCase();
  const toCode = (sp.get("to") || "UT").toUpperCase();
  const limit = Math.min(parseInt(sp.get("limit") || "8", 10), 20);

  // 1. Try OVapi (free, no key required)
  try {
    const ovUrl = `https://v0.ovapi.nl/stopareacode/${fromCode}/departures`;
    const ovData = await fetchJSON(
      ovUrl,
      { headers: { Accept: "application/json", "User-Agent": "nexora-hub/1.0" } },
      7000,
    );
    const passes = [];
    for (const tp of Object.values(ovData || {})) {
      if (tp.Passes) {
        for (const pass of Object.values(tp.Passes)) {
          if (!pass.DataOwnerCode) continue;
          passes.push(pass);
        }
      }
    }
    const trains = passes
      .filter(
        (p) => p.TransportType === "TRAIN" || (p.OperatorCode && p.OperatorCode.startsWith("NS")),
      )
      .sort((a, b) =>
        (a.ExpectedDepartureTime || a.TargetDepartureTime || "").localeCompare(
          b.ExpectedDepartureTime || b.TargetDepartureTime || "",
        ),
      )
      .slice(0, limit)
      .map((p) => {
        const planned = p.TargetDepartureTime;
        const expected = p.ExpectedDepartureTime || planned;
        const delaySec =
          planned && expected
            ? Math.max(0, Math.round((new Date(expected) - new Date(planned)) / 1000))
            : 0;
        return {
          source: "LIVE",
          trainNumber: p.JourneyNumber || "",
          direction: p.DestinationName50 || p.LinePublicNumber || "—",
          plannedDeparture: planned,
          expectedDeparture: expected,
          platform: p.PlatformCode || "?",
          delaySeconds: delaySec,
          cancelled: p.OperationDate === "CANCELLED" || p.ReasonType === "CANCELLED",
          operator: p.DataOwnerCode || "NS",
          line: p.LinePlanningNumber || "",
        };
      });
    if (trains.length > 0) {
      return sendJSON(res, 200, {
        source: "LIVE",
        provider: "OVapi",
        fromCode,
        toCode,
        departures: trains,
        fetchedAt: new Date().toISOString(),
      });
    }
  } catch (_) {}

  // 2. Try NS API if key configured
  const NS_KEY = process.env.NS_API_KEY;
  if (NS_KEY) {
    try {
      const nsData = await fetchJSON(
        `https://gateway.apiportal.ns.nl/reisinformatie-api/api/v3/departures?station=${fromCode}&maxJourneys=${limit}`,
        { headers: { "Ocp-Apim-Subscription-Key": NS_KEY } },
      );
      const all = nsData?.payload || [];
      const departures = all.slice(0, limit).map((d) => ({
        source: "LIVE",
        trainNumber: d.product?.number || "",
        direction: d.direction || "",
        plannedDeparture: d.plannedDepartureTime,
        expectedDeparture: d.actualDepartureTime || d.plannedDepartureTime,
        platform: d.plannedTrack || "?",
        delaySeconds:
          d.actualDepartureTime && d.plannedDepartureTime
            ? Math.max(
                0,
                Math.round(
                  (new Date(d.actualDepartureTime) - new Date(d.plannedDepartureTime)) / 1000,
                ),
              )
            : 0,
        cancelled: d.cancelled || false,
        operator: "NS",
        line: d.product?.longCategoryName || "",
      }));
      return sendJSON(res, 200, {
        source: "LIVE",
        provider: "NS",
        fromCode,
        toCode,
        departures,
        fetchedAt: new Date().toISOString(),
      });
    } catch (_) {}
  }

  // 3. Fallback: scheduled demo data
  const now = new Date();
  const departures = [5, 35, 65, 95, 125, 155, 185, 215].slice(0, limit).map((offset, i) => {
    const t = new Date(now.getTime() + offset * 60000);
    return {
      source: "SCHEDULED",
      trainNumber: `IC${1900 + i * 2}`,
      direction: fromCode === "ARN" ? "Utrecht Centraal" : "Arnhem Centraal",
      plannedDeparture: t.toISOString(),
      expectedDeparture: t.toISOString(),
      platform: String((i % 6) + 1),
      delaySeconds: 0,
      cancelled: false,
      operator: "NS",
      line: "Intercity",
    };
  });
  sendJSON(res, 200, {
    source: "SCHEDULED",
    provider: "demo",
    note: "Live data unavailable — OVapi may be temporarily down. Showing estimated schedule only.",
    fromCode,
    toCode,
    departures,
    fetchedAt: new Date().toISOString(),
  });
}

// Transport disruptions via NS RSS
async function handleLifeDisruptions(req, res) {
  const disruptions = [];
  const NS_DISRUPTIONS_RSS =
    "https://www.ns.nl/binaries/content/assets/ns-nl/alles-over-wissels/storingen/actuele-storingen-en-werkzaamheden.xml";
  try {
    const xml = await fetchText(NS_DISRUPTIONS_RSS, {
      headers: { "User-Agent": "nexora-hub/1.0" },
    });
    const items = parseRSS(xml);
    for (const item of items.slice(0, 15)) {
      disruptions.push({
        type: classifyDisruption(item.title),
        title: item.title,
        description: item.description?.slice(0, 300) || "",
        source: "NS",
        pubDate: item.pubDate || null,
        link: item.link || "",
      });
    }
  } catch (_) {}

  // Strike intel from FNV transport RSS if available
  try {
    const fnvXml = await fetchText("https://www.fnv.nl/rss/sectoren/verkeer-vervoer", {
      headers: { "User-Agent": "nexora-hub/1.0" },
    });
    const items = parseRSS(fnvXml);
    for (const item of items.slice(0, 5)) {
      const type = classifyDisruption(item.title + " " + item.description);
      if (type === "STRIKE" || item.title.toLowerCase().includes("staking")) {
        disruptions.push({
          type: "STRIKE",
          title: item.title,
          description: item.description?.slice(0, 300) || "",
          source: "FNV",
          pubDate: item.pubDate || null,
          link: item.link || "",
        });
      }
    }
  } catch (_) {}

  const hasStrike = disruptions.some((d) => d.type === "STRIKE");
  sendJSON(res, 200, {
    disruptions,
    strikeSummary: hasStrike ? "STRIKE_DETECTED" : "NO_VERIFIED_STRIKE",
    fetchedAt: new Date().toISOString(),
  });
}

// News via RSS — English-only sources
const LIFE_NEWS_FEEDS = {
  nl: { url: "https://www.dutchnews.nl/feed/", source: "DutchNews.nl" },
  world: { url: "https://feeds.bbci.co.uk/news/world/rss.xml", source: "BBC World" },
  work: { url: "https://www.retailgazette.co.uk/feed/", source: "Retail Gazette" },
  tech: { url: "https://feeds.bbci.co.uk/news/technology/rss.xml", source: "BBC Technology" },
  biz: { url: "https://feeds.bbci.co.uk/news/business/rss.xml", source: "BBC Business" },
};

// Major NS stations — codes + coordinates for nearest-station lookup
const NS_STATIONS = [
  { code: "ARN", name: "Arnhem Centraal", lat: 51.9851, lon: 5.8987 },
  { code: "UT", name: "Utrecht Centraal", lat: 52.0892, lon: 5.1101 },
  { code: "ASD", name: "Amsterdam Centraal", lat: 52.3791, lon: 4.9003 },
  { code: "RTD", name: "Rotterdam Centraal", lat: 51.9253, lon: 4.4686 },
  { code: "EHV", name: "Eindhoven Centraal", lat: 51.4428, lon: 5.4792 },
  { code: "HT", name: "Den Haag Centraal", lat: 52.0806, lon: 4.324 },
  { code: "GN", name: "Groningen", lat: 53.2113, lon: 6.5664 },
  { code: "LW", name: "Leeuwarden", lat: 53.1991, lon: 5.7948 },
  { code: "ZL", name: "Zwolle", lat: 52.5074, lon: 6.0924 },
  { code: "AMF", name: "Amersfoort", lat: 52.1538, lon: 5.3769 },
  { code: "NM", name: "Nijmegen", lat: 51.8456, lon: 5.8558 },
  { code: "DV", name: "Deventer", lat: 52.2563, lon: 6.1611 },
  { code: "EM", name: "Enschede", lat: 52.2207, lon: 6.8946 },
  { code: "TL", name: "Tilburg", lat: 51.5591, lon: 5.0786 },
  { code: "BD", name: "Breda", lat: 51.5942, lon: 4.7781 },
  { code: "GD", name: "Gouda", lat: 52.0178, lon: 4.7064 },
  { code: "HL", name: "Haarlem", lat: 52.3878, lon: 4.6364 },
  { code: "HLM", name: "Hilversum", lat: 52.2222, lon: 5.18 },
  { code: "DP", name: "Dordrecht", lat: 51.8084, lon: 4.6694 },
  { code: "HS", name: "Den Haag HS", lat: 52.0697, lon: 4.3261 },
  { code: "ASDZ", name: "Amsterdam Zuid", lat: 52.34, lon: 4.8716 },
  { code: "ASA", name: "Amsterdam Amstel", lat: 52.3453, lon: 4.9134 },
  { code: "UTG", name: "Utrecht Galgenwaard", lat: 52.0774, lon: 5.1308 },
  { code: "UTL", name: "Utrecht Lunetten", lat: 52.0666, lon: 5.1323 },
];

function findNearestStation(lat, lon) {
  if (!lat || !lon) return null;
  let nearest = null,
    minDist = Infinity;
  for (const st of NS_STATIONS) {
    const d = Math.sqrt((st.lat - lat) ** 2 + (st.lon - lon) ** 2);
    if (d < minDist) {
      minDist = d;
      nearest = st;
    }
  }
  return nearest;
}

// Known direct travel times (minutes) between station pairs
const TRAVEL_TIMES = {
  ARN_UT: 35,
  UT_ARN: 35,
  ARN_ASD: 65,
  ASD_ARN: 65,
  ARN_RTD: 80,
  RTD_ARN: 80,
  ARN_EHV: 50,
  EHV_ARN: 50,
  ARN_NM: 20,
  NM_ARN: 20,
  ARN_ZL: 60,
  ZL_ARN: 60,
  ARN_DV: 40,
  DV_ARN: 40,
  UT_ASD: 28,
  ASD_UT: 28,
  UT_RTD: 40,
  RTD_UT: 40,
  UT_HT: 45,
  HT_UT: 45,
  UT_AMF: 15,
  AMF_UT: 15,
  UT_GD: 25,
  GD_UT: 25,
  ASD_RTD: 60,
  RTD_ASD: 60,
};

function travelMinutes(from, to) {
  return TRAVEL_TIMES[`${from}_${to}`] || TRAVEL_TIMES[`${to}_${from}`] || 45;
}

// PDOK geocoding (official Dutch, free, no key required)
async function handleLifeGeocode(req, res, sp) {
  const q = sp.get("q") || "";
  if (!q.trim()) return sendJSON(res, 200, { results: [] });
  try {
    const url =
      `https://api.pdok.nl/bzk/locatieserver/search/v3_1/suggest` +
      `?q=${encodeURIComponent(q)}&fl=id,weergavenaam,type,centroide_ll&rows=6&bq=type:gemeente^2+type:woonplaats^1.5+type:adres^1`;
    const data = await fetchJSON(url, { headers: { "User-Agent": "nexora-hub/1.0" } }, 8000);
    const results = (data.response?.docs || []).map((doc) => {
      const m = (doc.centroide_ll || "").match(/POINT\(([^ ]+) ([^)]+)\)/);
      const lon = m ? parseFloat(m[1]) : null;
      const lat = m ? parseFloat(m[2]) : null;
      const nearest = findNearestStation(lat, lon);
      return {
        id: doc.id,
        name: doc.weergavenaam,
        type: doc.type,
        lat,
        lon,
        nearestStation: nearest,
      };
    });
    sendJSON(res, 200, { query: q, results, fetchedAt: new Date().toISOString() });
  } catch (err) {
    sendJSON(res, 200, { query: q, results: [], error: err.message });
  }
}

// Smart journey planner: NS API (with key) → OVapi fallback → scheduled demo
async function handleLifeJourney(req, res, sp) {
  const fromCode = (sp.get("from") || "ARN").toUpperCase();
  const toCode = (sp.get("to") || "UT").toUpperCase();
  const arrivalStr = sp.get("arrivalTime") || "09:00";
  const dateStr = sp.get("date") || new Date().toISOString().slice(0, 10);
  const walkHome = parseInt(sp.get("walk_home") || "17", 10);
  const walkDest = parseInt(sp.get("walk_dest") || "5", 10);
  const bufferMins = parseInt(sp.get("buffer") || "10", 10);

  // Build Amsterdam-timezone ISO string for the requested arrival
  const [ah, am] = arrivalStr.split(":").map(Number);
  const arrDate = new Date(
    `${dateStr}T${String(ah).padStart(2, "0")}:${String(am).padStart(2, "0")}:00`,
  );
  // Keep local wall-clock time (Vercel runs in UTC, but we store as ISO without zone)
  const isoArrival = arrDate.toISOString();

  // 1. NS API trips (most accurate — real routes, platforms, delays)
  const NS_KEY = process.env.NS_API_KEY;
  if (NS_KEY) {
    try {
      const nsUrl =
        `https://gateway.apiportal.ns.nl/reisinformatie-api/api/v3/trips` +
        `?fromStation=${encodeURIComponent(fromCode)}&toStation=${encodeURIComponent(toCode)}` +
        `&dateTime=${encodeURIComponent(isoArrival)}&searchForArrival=true&lang=en&maxJourneys=4`;
      const nsData = await fetchJSON(
        nsUrl,
        { headers: { "Ocp-Apim-Subscription-Key": NS_KEY } },
        10000,
      );
      const journeys = (nsData.trips || []).map((trip) => {
        const first = trip.legs[0];
        const last = trip.legs[trip.legs.length - 1];
        const depActual = new Date(first.origin.actualDateTime || first.origin.plannedDateTime);
        const arrActual = new Date(
          last.destination.actualDateTime || last.destination.plannedDateTime,
        );
        const leaveHome = new Date(depActual.getTime() - walkHome * 60000);
        const arrAtDest = new Date(arrActual.getTime() + walkDest * 60000);
        const buffer = Math.round((arrDate - arrAtDest) / 60000);
        return {
          source: trip.status === "NORMAL" ? "LIVE" : "DISRUPTED",
          leaveHome: leaveHome.toISOString(),
          departure: depActual.toISOString(),
          plannedDeparture: first.origin.plannedDateTime,
          platform: first.origin.actualTrack || first.origin.plannedTrack || "?",
          arrival: arrActual.toISOString(),
          arrivalAtDest: arrAtDest.toISOString(),
          bufferMinutes: buffer,
          durationMinutes: trip.actualDurationInMinutes || trip.plannedDurationInMinutes || 0,
          transfers: trip.legs.length - 1,
          cancelled: trip.status === "CANCELLED",
          disrupted: trip.status === "DISRUPTED",
          legs: trip.legs.map((leg) => ({
            type: leg.product?.shortCategoryName || "Train",
            number: leg.product?.number || "",
            from: leg.origin.name,
            to: leg.destination.name,
            dep: leg.origin.actualDateTime || leg.origin.plannedDateTime,
            arr: leg.destination.actualDateTime || leg.destination.plannedDateTime,
            platform: leg.origin.actualTrack || leg.origin.plannedTrack || "?",
            cancelled: leg.cancelled || false,
          })),
        };
      });
      return sendJSON(res, 200, {
        source: "LIVE",
        provider: "NS API",
        from: fromCode,
        to: toCode,
        requestedArrival: isoArrival,
        walkHomeMinutes: walkHome,
        walkDestMinutes: walkDest,
        bufferMinutes: bufferMins,
        journeys,
        fetchedAt: new Date().toISOString(),
      });
    } catch (_) {
      /* fall through */
    }
  }

  // 2. OVapi departure board + calculated travel time
  try {
    const ovUrl = `https://v0.ovapi.nl/stopareacode/${fromCode}/departures`;
    const ovData = await fetchJSON(
      ovUrl,
      { headers: { Accept: "application/json", "User-Agent": "nexora-hub/1.0" } },
      8000,
    );
    const passes = [];
    for (const tp of Object.values(ovData || {})) {
      if (tp.Passes) for (const p of Object.values(tp.Passes)) if (p.DataOwnerCode) passes.push(p);
    }
    const travelMin = travelMinutes(fromCode, toCode);
    const trains = passes
      .filter((p) => p.TransportType === "TRAIN" || p.OperatorCode?.startsWith("NS"))
      .sort((a, b) =>
        (a.ExpectedDepartureTime || a.TargetDepartureTime || "").localeCompare(
          b.ExpectedDepartureTime || b.TargetDepartureTime || "",
        ),
      );

    const journeys = trains
      .map((p) => {
        const dep = new Date(p.ExpectedDepartureTime || p.TargetDepartureTime);
        const arr = new Date(dep.getTime() + travelMin * 60000);
        const arrDest = new Date(arr.getTime() + walkDest * 60000);
        const leave = new Date(dep.getTime() - walkHome * 60000);
        const buffer = Math.round((arrDate - arrDest) / 60000);
        return {
          source: "LIVE",
          leaveHome: leave.toISOString(),
          departure: dep.toISOString(),
          plannedDeparture: p.TargetDepartureTime,
          platform: p.PlatformCode || "?",
          arrival: arr.toISOString(),
          arrivalAtDest: arrDest.toISOString(),
          bufferMinutes: buffer,
          durationMinutes: travelMin,
          transfers: 0,
          cancelled: p.OperationDate === "CANCELLED",
          disrupted: false,
          legs: [
            {
              type: "IC",
              number: p.JourneyNumber || "",
              from: fromCode,
              to: toCode,
              dep: dep.toISOString(),
              arr: arr.toISOString(),
              platform: p.PlatformCode || "?",
              cancelled: false,
            },
          ],
        };
      })
      .filter((j) => j.bufferMinutes >= -bufferMins) // include trains that arrive up to bufferMins late
      .slice(0, 4);

    return sendJSON(res, 200, {
      source: "LIVE",
      provider: "OVapi",
      from: fromCode,
      to: toCode,
      requestedArrival: isoArrival,
      walkHomeMinutes: walkHome,
      walkDestMinutes: walkDest,
      bufferMinutes: bufferMins,
      journeys,
      fetchedAt: new Date().toISOString(),
    });
  } catch (_) {
    /* fall through */
  }

  // 3. Scheduled demo fallback
  const travelMin = travelMinutes(fromCode, toCode);
  const demo = [-40, -10, 20, 50]
    .map((offset) => {
      const dep = new Date(arrDate.getTime() - (travelMin + walkDest) * 60000 + offset * 60000);
      const arr = new Date(dep.getTime() + travelMin * 60000);
      const arrDest = new Date(arr.getTime() + walkDest * 60000);
      const leave = new Date(dep.getTime() - walkHome * 60000);
      const buffer = Math.round((arrDate - arrDest) / 60000);
      return {
        source: "SCHEDULED",
        leaveHome: leave.toISOString(),
        departure: dep.toISOString(),
        plannedDeparture: dep.toISOString(),
        platform: String((Math.abs(offset) % 6) + 1),
        arrival: arr.toISOString(),
        arrivalAtDest: arrDest.toISOString(),
        bufferMinutes: buffer,
        durationMinutes: travelMin,
        transfers: 0,
        cancelled: false,
        disrupted: false,
        legs: [
          {
            type: "IC",
            number: `IC${1900 + Math.abs(offset)}`,
            from: fromCode,
            to: toCode,
            dep: dep.toISOString(),
            arr: arr.toISOString(),
            platform: String((Math.abs(offset) % 6) + 1),
            cancelled: false,
          },
        ],
      };
    })
    .filter((j) => j.bufferMinutes >= -bufferMins);

  sendJSON(res, 200, {
    source: "SCHEDULED",
    provider: "demo",
    note: "Live data unavailable — showing estimated schedule based on timetable. Set NS_API_KEY for real-time data.",
    from: fromCode,
    to: toCode,
    requestedArrival: isoArrival,
    walkHomeMinutes: walkHome,
    walkDestMinutes: walkDest,
    bufferMinutes: bufferMins,
    journeys: demo,
    fetchedAt: new Date().toISOString(),
  });
}

async function handleLifeNews(req, res, sp) {
  const cat = sp.get("cat") || "nl";
  const feed = LIFE_NEWS_FEEDS[cat] || LIFE_NEWS_FEEDS.nl;
  try {
    const xml = await fetchText(feed.url, {
      headers: { "User-Agent": "nexora-hub/1.0 (news aggregator)" },
    });
    const items = parseRSS(xml)
      .slice(0, 20)
      .map((i) => ({
        title: i.title,
        summary: i.description?.slice(0, 250) || "",
        link: i.link,
        pubDate: i.pubDate,
        source: feed.source,
        category: cat,
      }));
    sendJSON(res, 200, {
      cat,
      articles: items,
      source: feed.source,
      fetchedAt: new Date().toISOString(),
    });
  } catch (err) {
    sendJSON(res, 200, {
      cat,
      articles: [],
      error: `RSS fetch failed: ${err.message}`,
      fetchedAt: new Date().toISOString(),
    });
  }
}

// Life routes CRUD
async function handleLifeRoutes(req, res, url) {
  const method = req.method;
  const idMatch = url.pathname.match(/\/api\/life\/routes\/(.+)/);
  const id = idMatch?.[1];

  if (method === "GET") {
    const rows = await sbQuery("life_routes", {});
    return sendJSON(
      res,
      200,
      rows.sort((a, b) => (a.created_at || "").localeCompare(b.created_at || "")),
    );
  }
  if (method === "POST") {
    let body;
    try {
      body = JSON.parse(await readBody(req));
    } catch {
      body = {};
    }
    const {
      name,
      from_station,
      from_code,
      to_station,
      to_code,
      preferred_arrival,
      walk_minutes,
      buffer_minutes,
    } = body;
    if (!from_code || !to_code)
      return sendJSON(res, 400, { error: "from_code and to_code required" });
    const row = await sbInsert("life_routes", {
      id: `route_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: name || `${from_station || from_code} → ${to_station || to_code}`,
      from_station: from_station || from_code,
      from_code,
      to_station: to_station || to_code,
      to_code,
      preferred_arrival: preferred_arrival || null,
      walk_minutes: parseInt(walk_minutes) || 10,
      buffer_minutes: parseInt(buffer_minutes) || 5,
      is_default: false,
    });
    return sendJSON(res, 201, row);
  }
  if (method === "DELETE" && id) {
    await sbDelete("life_routes", "id", id);
    return sendJSON(res, 200, { ok: true });
  }
  sendJSON(res, 405, { error: "Method not allowed" });
}

// Life tasks CRUD
async function handleLifeTasks(req, res, url) {
  const method = req.method;
  const idMatch = url.pathname.match(/\/api\/life\/tasks\/(.+)/);
  const id = idMatch?.[1];

  if (method === "GET") {
    const rows = await sbQuery("life_tasks", {});
    return sendJSON(res, 200, rows);
  }
  if (method === "POST") {
    let body;
    try {
      body = JSON.parse(await readBody(req));
    } catch {
      body = {};
    }
    if (!body.title) return sendJSON(res, 400, { error: "title required" });
    const row = await sbInsert("life_tasks", {
      id: `task_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      title: body.title,
      done: false,
      priority: body.priority || "normal",
      due_date: body.due_date || null,
      category: body.category || "personal",
      notes: body.notes || "",
    });
    return sendJSON(res, 201, row);
  }
  if (method === "PATCH" && id) {
    let body;
    try {
      body = JSON.parse(await readBody(req));
    } catch {
      body = {};
    }
    const row = await sbPatch("life_tasks", "id", id, body);
    return sendJSON(res, 200, row);
  }
  if (method === "DELETE" && id) {
    await sbDelete("life_tasks", "id", id);
    return sendJSON(res, 200, { ok: true });
  }
  sendJSON(res, 405, { error: "Method not allowed" });
}

// Life prefs (key/value store in life_prefs table)
async function handleLifePrefs(req, res) {
  if (req.method === "GET") {
    const rows = await sbQuery("life_prefs", {});
    const prefs = {};
    for (const r of rows) prefs[r.key] = r.value;
    return sendJSON(res, 200, prefs);
  }
  if (req.method === "PATCH") {
    let body;
    try {
      body = JSON.parse(await readBody(req));
    } catch {
      body = {};
    }
    await Promise.all(
      Object.entries(body).map(([key, value]) =>
        fetch(`${SB_URL}/rest/v1/life_prefs`, {
          method: "POST",
          headers: { ...SB_HEADERS, Prefer: "resolution=merge-duplicates,return=minimal" },
          body: JSON.stringify({ key, value, updated_at: new Date().toISOString() }),
        }),
      ),
    );
    return sendJSON(res, 200, { ok: true });
  }
  sendJSON(res, 405, { error: "Method not allowed" });
}

// Morning briefing — composite endpoint
async function handleLifeBriefing(req, res) {
  const [weatherRes, depsRes, disRes, tasksRes] = await Promise.allSettled([
    fetchJSON(
      "https://api.open-meteo.com/v1/forecast?latitude=51.9851&longitude=5.8987&current_weather=true&hourly=precipitation_probability&timezone=Europe%2FAmsterdam&forecast_days=1",
      {},
      10000,
    ),
    fetchJSON(
      "https://v0.ovapi.nl/stopareacode/ARN/departures",
      { headers: { Accept: "application/json" } },
      7000,
    ),
    (async () => {
      try {
        const xml = await fetchText(
          "https://www.ns.nl/binaries/content/assets/ns-nl/alles-over-wissels/storingen/actuele-storingen-en-werkzaamheden.xml",
        );
        return parseRSS(xml).slice(0, 5);
      } catch {
        return [];
      }
    })(),
    sbQuery("life_tasks", { done: false }),
  ]);

  const weather = weatherRes.status === "fulfilled" ? weatherRes.value : null;
  const disruptions = disRes.status === "fulfilled" ? disRes.value : [];
  const tasks = tasksRes.status === "fulfilled" ? tasksRes.value : [];

  const wc = weather?.current_weather;
  const temp = wc?.temperature != null ? `${Math.round(wc.temperature)}°C` : null;
  const precip = weather?.hourly?.precipitation_probability?.[new Date().getHours()];

  const lines = [];
  const now = new Date();
  const hour = now.getHours();
  const greeting = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  lines.push(`${greeting}.`);

  if (temp)
    lines.push(
      `Current weather in Arnhem: ${temp}${precip > 50 ? `, rain likely (${precip}%)` : ""}.`,
    );
  if (disruptions.length > 0)
    lines.push(
      `${disruptions.length} transport notice${disruptions.length > 1 ? "s" : ""} active on your route.`,
    );
  else lines.push("No major transport disruptions reported.");

  const openTasks = tasks.filter((t) => !t.done);
  if (openTasks.length > 0) {
    const high = openTasks.filter((t) => t.priority === "high");
    if (high.length > 0)
      lines.push(
        `${high.length} high-priority task${high.length > 1 ? "s" : ""} pending: ${high
          .slice(0, 2)
          .map((t) => t.title)
          .join(", ")}.`,
      );
    else lines.push(`${openTasks.length} open task${openTasks.length > 1 ? "s" : ""} today.`);
  }

  sendJSON(res, 200, {
    briefing: lines.join(" "),
    weather: wc
      ? { temp: wc.temperature, code: wc.weathercode, windspeed: wc.windspeed, precipPct: precip }
      : null,
    disruptions: disruptions.slice(0, 3),
    openTasks: openTasks.slice(0, 5),
    generatedAt: new Date().toISOString(),
  });
}

// ---------------------------------------------------------------------------
// Free AI providers status widget
// ---------------------------------------------------------------------------
function handleProvidersWidget(req, res) {
  sendJSON(res, 200, {
    providers: FREE_PROVIDERS.map((p) => {
      const hasKey = !!process.env[p.envKey];
      const isEnabled = p.enabled !== false;
      // Status badge logic:
      //   STANDBY  — provider disabled in config (key may or may not be set)
      //   ACTIVE   — key present + enabled → participates in routing
      //   NOT_CONFIGURED — enabled but no key set
      const routerStatus = !isEnabled ? "STANDBY" : hasKey ? "ACTIVE" : "NOT_CONFIGURED";
      return {
        id: p.id,
        name: p.name,
        configured: hasKey,
        enabled: isEnabled,
        routerStatus,
        envKey: p.envKey,
        tier: p.tier,
        specialty: p.specialty,
        freeLimit: p.freeLimit,
        getKey: p.getKey,
      };
    }),
    litellm: {
      id: "litellm",
      name: "Claude Sonnet (via LiteLLM)",
      configured: true,
      envKey: "LITELLM_MASTER_KEY",
      tier: "pro",
      specialty: "🧩 Raisonnement complexe · code · stratégie",
      freeLimit: "Selon abonnement Anthropic — console.anthropic.com",
      getKey: "https://console.anthropic.com/settings/keys",
    },
  });
}

// ---------------------------------------------------------------------------
// OpenClaw Agents Integration
// ---------------------------------------------------------------------------
// OpenClaw lives one level up from nexora-hub (sibling of this file's parent)
const OPENCLAW_DIR = path.join(__dirname, "..");
const OC_AGENTS_DIR = path.join(OPENCLAW_DIR, ".agents", "skills");
const OC_SKILLS_DIR = path.join(OPENCLAW_DIR, "skills");

// Minimal YAML scalar extractor (zero deps)
function yamlStr(text, key) {
  const m = text.match(new RegExp(`(?:^|\\n)\\s*${key}:\\s*["']?([^"'\\n\\r]+)["']?`));
  return m ? m[1].trim() : "";
}

// Agent category heuristics
const AGENT_CATS = {
  qa: [
    "auto-qa",
    "control-ui-e2e",
    "openclaw-testing",
    "openclaw-qa-testing",
    "openclaw-test-performance",
    "openclaw-test-heap-leaks",
    "verify-release",
  ],
  release: [
    "release-openclaw-maintainer",
    "release-openclaw-ci",
    "release-openclaw-mac",
    "release-openclaw-announcement",
    "openclaw-changelog-update",
    "openclaw-live-updater",
  ],
  security: [
    "openclaw-secret-scanning-maintainer",
    "openclaw-ghsa-maintainer",
    "security-triage",
    "autoreview",
  ],
  data: [
    "gitcrawl",
    "discrawl",
    "slacrawl",
    "graincrawl",
    "notcrawl",
    "deslop",
    "tag-duplicate-prs-issues",
  ],
  infra: [
    "crabbox",
    "clawdtributor",
    "clawsweeper",
    "openclaw-ci-limits",
    "openclaw-parallels-smoke",
    "update-team-server",
  ],
  dev: [
    "openclaw-pr-maintainer",
    "openclaw-debugging",
    "openclaw-repair-sweep",
    "technical-documentation",
    "channel-message-flows",
    "proof-video",
  ],
  channels: [
    "discord-clawd",
    "discord-e2e",
    "discord-user-post",
    "slack-e2e",
    "telegram-e2e-userbot",
    "parallels-discord-roundtrip",
  ],
};

function agentCategory(id) {
  for (const [cat, ids] of Object.entries(AGENT_CATS)) {
    if (ids.includes(id)) return cat;
  }
  return "other";
}

const CAT_META = {
  qa: { label: "QA & Tests", icon: "🧪" },
  release: { label: "Release / CI", icon: "🚀" },
  security: { label: "Sécurité", icon: "🔒" },
  data: { label: "Data / Crawl", icon: "📊" },
  infra: { label: "Infrastructure", icon: "⚙️" },
  dev: { label: "Dev / Review", icon: "💻" },
  channels: { label: "Channels", icon: "💬" },
  other: { label: "Autres", icon: "✦" },
};

// Scan .agents/skills/*/agents/openai.yaml
async function scanOcAgents() {
  const agents = [];
  try {
    const dirs = fs
      .readdirSync(OC_AGENTS_DIR, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
    for (const dir of dirs) {
      let name = dir.replace(/-/g, " ");
      let description = "";
      let defaultPrompt = "";
      try {
        const yaml = fs.readFileSync(
          path.join(OC_AGENTS_DIR, dir, "agents", "openai.yaml"),
          "utf8",
        );
        name = yamlStr(yaml, "display_name") || name;
        description = yamlStr(yaml, "short_description");
        defaultPrompt = yamlStr(yaml, "default_prompt");
      } catch (_) {}
      const cat = agentCategory(dir);
      agents.push({ id: dir, name, description, defaultPrompt, cat, catMeta: CAT_META[cat] });
    }
  } catch (_) {}
  return agents.sort((a, b) => a.name.localeCompare(b.name));
}

// Scan skills/ directory
function scanOcSkills() {
  try {
    return fs
      .readdirSync(OC_SKILLS_DIR, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => ({ id: d.name, name: d.name.replace(/-/g, " ") }))
      .sort((a, b) => a.name.localeCompare(b.name));
  } catch (_) {
    return [];
  }
}

async function handleAgentsList(req, res) {
  const [agents, skills] = await Promise.all([scanOcAgents(), Promise.resolve(scanOcSkills())]);
  sendJSON(res, 200, {
    agents,
    skills,
    agentsCount: agents.length,
    skillsCount: skills.length,
    ocVersion: (() => {
      try {
        return JSON.parse(fs.readFileSync(path.join(OPENCLAW_DIR, "package.json"), "utf8")).version;
      } catch (_) {
        return "unknown";
      }
    })(),
  });
}

async function handleAgentsRun(req, res) {
  let body = "";
  for await (const chunk of req) body += chunk;
  const { agentId, agentName, defaultPrompt, userInput, lang } = JSON.parse(body);

  const system = [
    `You are ${agentName || agentId}, an autonomous OpenClaw agent running inside the NEXORA Command Center.`,
    defaultPrompt ? `Your default task: ${defaultPrompt}` : "",
    "Execute the requested task professionally. Report your analysis, actions, and results clearly.",
    lang === "fr" ? "Réponds en français." : "",
  ]
    .filter(Boolean)
    .join(" ");

  const userMsg =
    userInput?.trim() || defaultPrompt || `Execute your default task as ${agentName || agentId}.`;

  // Proxy through Nexora's existing /api/chat SSE pipeline
  // We reconstruct a fake IncomingMessage-compatible body
  const fakeReq = Object.assign(Object.create(req), {
    method: "POST",
    _body: JSON.stringify({
      messages: [
        { role: "system", content: system },
        { role: "user", content: userMsg },
      ],
      tier: "auto",
    }),
    [Symbol.asyncIterator]() {
      let sent = false;
      return {
        next: async () => {
          if (sent) return { done: true };
          sent = true;
          return { value: Buffer.from(this._body), done: false };
        },
      };
    },
  });

  return handleChat(fakeReq, res);
}

// ---------------------------------------------------------------------------
// SUPABASE CLOUD SYNC — Universal cross-device persistence
// ---------------------------------------------------------------------------

const SB_URL = process.env.SUPABASE_URL || "https://xetxxauohhipckeoghkn.supabase.co";
const SB_KEY =
  process.env.SUPABASE_KEY ||
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InhldHh4YXVvaGhpcGNrZW9naGtuIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTQ2ODI3ODAsImV4cCI6MjExMDI1ODc4MH0.OcCMusqs5bfYRGf3w8PyqwTPdbfd7b1IcryR382toTQ";
const SB_HEADERS = {
  "Content-Type": "application/json",
  apikey: SB_KEY,
  Authorization: `Bearer ${SB_KEY}`,
};

/** Read a value from nexora_config in Supabase */
async function sbRead(key) {
  try {
    const url = `${SB_URL}/rest/v1/nexora_config?key=eq.${encodeURIComponent(key)}&select=data`;
    const r = await fetch(url, { headers: SB_HEADERS });
    if (!r.ok) return null;
    const rows = await r.json();
    return rows.length > 0 ? rows[0].data : null;
  } catch (_) {
    return null;
  }
}

/** Write (upsert) a value to nexora_config in Supabase */
async function sbWrite(key, data) {
  try {
    const r = await fetch(`${SB_URL}/rest/v1/nexora_config`, {
      method: "POST",
      headers: { ...SB_HEADERS, Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify({ key, data, updated_at: new Date().toISOString() }),
    });
    return r.ok;
  } catch (_) {
    return false;
  }
}

/** Read a user pref from nexora_user_prefs */
async function sbReadPref(key) {
  try {
    const url = `${SB_URL}/rest/v1/nexora_user_prefs?key=eq.${encodeURIComponent(key)}&select=value`;
    const r = await fetch(url, { headers: SB_HEADERS });
    if (!r.ok) return null;
    const rows = await r.json();
    return rows.length > 0 ? rows[0].value : null;
  } catch (_) {
    return null;
  }
}

/** Write a user pref to nexora_user_prefs */
async function sbWritePref(key, value) {
  try {
    const r = await fetch(`${SB_URL}/rest/v1/nexora_user_prefs`, {
      method: "POST",
      headers: { ...SB_HEADERS, Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify({ key, value, updated_at: new Date().toISOString() }),
    });
    return r.ok;
  } catch (_) {
    return false;
  }
}

/** Read all user prefs */
async function sbReadAllPrefs() {
  try {
    const r = await fetch(`${SB_URL}/rest/v1/nexora_user_prefs?select=key,value,updated_at`, {
      headers: SB_HEADERS,
    });
    if (!r.ok) return [];
    return r.json();
  } catch (_) {
    return [];
  }
}

// ---------------------------------------------------------------------------
// ZARA Utrecht — Staff / Schedule / Weekly-plan CRUD handlers
// ---------------------------------------------------------------------------

/** Read JSON — Supabase first, then local file fallback */
async function readJSON(filePath) {
  const key = path.basename(filePath);
  const sbData = await sbRead(key);
  if (sbData !== null) return sbData;

  // Local fallback (dev without Supabase, or first boot)
  if (IS_VERCEL) {
    const tmp = path.join("/tmp/nexora-data", key);
    try {
      return JSON.parse(await fs.promises.readFile(tmp, "utf8"));
    } catch (_) {}
  }
  try {
    return JSON.parse(await fs.promises.readFile(filePath, "utf8"));
  } catch (_) {
    return null;
  }
}

/** Write JSON — Supabase primary, local file as fallback */
async function writeJSON(filePath, data) {
  const key = path.basename(filePath);
  const ok = await sbWrite(key, data);
  if (ok) return;

  // Fallback to file (local dev or Supabase unavailable)
  if (IS_VERCEL) {
    await fs.promises.mkdir("/tmp/nexora-data", { recursive: true });
    await fs.promises.writeFile(
      path.join("/tmp/nexora-data", key),
      JSON.stringify(data, null, 2),
      "utf8",
    );
    return;
  }
  await fs.promises.writeFile(filePath, JSON.stringify(data, null, 2), "utf8");
}

/** GET /api/zara/staff  — full staff DB */
async function handleZaraStaff(req, res) {
  const data = await readJSON(ZARA_STAFF_PATH);
  if (!data) return sendJSON(res, 500, { error: "staff file missing" });
  sendJSON(res, 200, data);
}

/** PATCH /api/zara/staff  — update one or more staff fields by id.
    Body: { id: number, ...fields } or { staff: [...] } for bulk. */
async function handleZaraStaffPatch(req, res) {
  let body = "";
  for await (const chunk of req) body += chunk;
  let payload;
  try {
    payload = JSON.parse(body);
  } catch (_) {
    return sendJSON(res, 400, { error: "invalid JSON" });
  }
  const data = await readJSON(ZARA_STAFF_PATH);
  if (!data) return sendJSON(res, 500, { error: "staff file missing" });

  const updates = Array.isArray(payload.staff) ? payload.staff : [payload];
  for (const upd of updates) {
    const idx = data.staff.findIndex((s) => s.id === upd.id);
    if (idx === -1) continue;
    data.staff[idx] = { ...data.staff[idx], ...upd };
  }
  data.updatedAt = new Date().toISOString();
  await writeJSON(ZARA_STAFF_PATH, data);
  sendJSON(res, 200, { ok: true, updatedAt: data.updatedAt });
}

/** GET /api/zara/schedule?week=YYYY-MM-DD  — get all versions for a week */
async function handleZaraScheduleGet(req, res, params) {
  const week = params.get("week");
  if (!week) return sendJSON(res, 400, { error: "?week= required" });
  const data = await readJSON(ZARA_SCHED_PATH);
  if (!data) return sendJSON(res, 500, { error: "schedule file missing" });
  sendJSON(res, 200, { week, versions: data.weeks[week] || [] });
}

/** POST /api/zara/schedule  — save a new schedule version for a week.
    Body: { week: "YYYY-MM-DD", label: "Draft v1", schedule: {...} }  */
async function handleZaraSchedulePost(req, res) {
  let body = "";
  for await (const chunk of req) body += chunk;
  let payload;
  try {
    payload = JSON.parse(body);
  } catch (_) {
    return sendJSON(res, 400, { error: "invalid JSON" });
  }
  const { week, label, schedule } = payload;
  if (!week || !schedule) return sendJSON(res, 400, { error: "week + schedule required" });

  const data = (await readJSON(ZARA_SCHED_PATH)) || { version: 1, weeks: {} };
  if (!data.weeks[week]) data.weeks[week] = [];
  const versions = data.weeks[week];
  // Max 10 versions — drop oldest if needed
  if (versions.length >= 10) versions.shift();
  versions.push({
    id: `v${Date.now()}`,
    label: label || `Version ${versions.length + 1}`,
    savedAt: new Date().toISOString(),
    schedule,
  });
  await writeJSON(ZARA_SCHED_PATH, data);
  sendJSON(res, 200, { ok: true, week, version: versions[versions.length - 1] });
}

/** GET /api/zara/weekly-plan?week=YYYY-MM-DD */
async function handleZaraWeeklyPlanGet(req, res, params) {
  const week = params.get("week");
  if (!week) return sendJSON(res, 400, { error: "?week= required" });
  const data = await readJSON(ZARA_WEEKLY_PATH);
  if (!data) return sendJSON(res, 500, { error: "weekly file missing" });
  sendJSON(res, 200, { week, plan: data.weeks[week] || null });
}

/** POST /api/zara/weekly-plan  — save PEP / DC1 targets for a week.
    Body: { week: "YYYY-MM-DD", plan: { pep: {...}, dc1: {...} } } */
async function handleZaraWeeklyPlanPost(req, res) {
  let body = "";
  for await (const chunk of req) body += chunk;
  let payload;
  try {
    payload = JSON.parse(body);
  } catch (_) {
    return sendJSON(res, 400, { error: "invalid JSON" });
  }
  const { week, plan } = payload;
  if (!week || !plan) return sendJSON(res, 400, { error: "week + plan required" });

  const data = (await readJSON(ZARA_WEEKLY_PATH)) || { version: 1, weeks: {} };
  data.weeks[week] = { ...plan, savedAt: new Date().toISOString() };
  await writeJSON(ZARA_WEEKLY_PATH, data);
  sendJSON(res, 200, { ok: true, week });
}

/** POST /api/zara/chat  — ZARA scheduling assistant via existing chat pipeline. */
async function handleZaraChat(req, res) {
  let body = "";
  for await (const chunk of req) body += chunk;
  let payload;
  try {
    payload = JSON.parse(body);
  } catch (_) {
    return sendJSON(res, 400, { error: "invalid JSON" });
  }

  const staffData = await readJSON(ZARA_STAFF_PATH);
  const staffSummary = staffData
    ? `Staff: ${staffData.staff.length} employees, departments: ${Object.keys(staffData.departments).join(", ")}.`
    : "";

  const system = [
    "You are ZARA Assistant, an intelligent workforce scheduling assistant for ZARA Utrecht.",
    "You help plan weekly schedules, manage staff availability, suggest replacements, and answer scheduling questions.",
    staffSummary,
    "Respond concisely and professionally. Use French if the user writes in French.",
  ]
    .filter(Boolean)
    .join(" ");

  const messages = [
    { role: "system", content: system },
    ...(payload.messages || [{ role: "user", content: payload.message || "" }]),
  ];

  const fakeReq = Object.assign(Object.create(req), {
    method: "POST",
    _body: JSON.stringify({ messages, tier: "auto" }),
    [Symbol.asyncIterator]() {
      let sent = false;
      return {
        next: async () => {
          if (sent) return { done: true };
          sent = true;
          return { value: Buffer.from(this._body), done: false };
        },
      };
    },
  });

  return handleChat(fakeReq, res);
}

// ---------------------------------------------------------------------------
// SUNDAY MANAGEMENT SYSTEM — handlers
// ---------------------------------------------------------------------------

/** GET /api/zara/sunday/auto-import?date=YYYY-MM-DD */
async function handleSundayAutoImport(req, res, params) {
  const date = params.get("date");
  if (!date) return sendJSON(res, 400, { error: "?date= required" });

  // Find Monday of the week containing this date
  const d = new Date(date + "T12:00:00Z");
  const dow = d.getUTCDay(); // 0=Sun
  const offset = dow === 0 ? -6 : 1 - dow;
  const monday = new Date(d);
  monday.setUTCDate(d.getUTCDate() + offset);
  const weekStart = monday.toISOString().split("T")[0];

  // Read schedule + employee data
  const schedData = await readJSON(ZARA_SCHED_PATH);
  const empData = await readJSON(ZARA_SUN_EMP_PATH);
  const staffRaw = await readJSON(ZARA_STAFF_PATH);
  const allStaff = Array.isArray(staffRaw) ? staffRaw : staffRaw.staff || staffRaw.employees || [];

  // Try to get the schedule for this week
  // The schedules file keyed by week: { weeks: { "YYYY-MM-DD": { versions: [...] } } }
  // OR it may be flat: { "YYYY-MM-DD": { versions: [...] } }
  const weeksMap = schedData.weeks || schedData;
  const weekEntry = weeksMap[weekStart];
  if (!weekEntry) {
    return sendJSON(res, 200, {
      date,
      weekStart,
      found: [],
      message: "No schedule found for week " + weekStart,
    });
  }

  const versions = Array.isArray(weekEntry) ? weekEntry : weekEntry.versions || [weekEntry];
  const latest = versions[versions.length - 1];
  const schedule = (Array.isArray(latest) ? latest[latest.length - 1] : latest)?.schedule || {};

  const found = [];
  for (const [empIdStr, days] of Object.entries(schedule)) {
    const dayData = days[date];
    if (
      !dayData ||
      !dayData.shift ||
      dayData.shift === "FREE" ||
      dayData.shift === "OFF" ||
      dayData.hours === 0
    )
      continue;
    const empIdNum = Number(empIdStr);
    const poolEmp = empData.employees.find((e) => e.id === empIdNum);
    const staffEmp = allStaff.find((s) => s.id === empIdNum);
    found.push({
      employeeId: empIdNum,
      employeeName: poolEmp?.name || staffEmp?.name || `#${empIdStr}`,
      shift: dayData.shift,
      hours: dayData.hours || 0,
      inPool: !!poolEmp,
      sundayEligible: poolEmp?.sundayEligible || staffEmp?.eligible_for_sunday || false,
    });
  }

  return sendJSON(res, 200, { date, weekStart, found });
}

/** POST /api/zara/sunday/set-plan */
async function handleSundaySetPlan(req, res) {
  let body;
  try {
    body = JSON.parse((await readBody(req)) || "{}");
  } catch {
    body = {};
  }
  const { date, employeeIds } = body;
  if (!date || !Array.isArray(employeeIds))
    return sendJSON(res, 400, { error: "date and employeeIds[] required" });

  const data = await readJSON(ZARA_SUN_TRACK_PATH);
  const empData = await readJSON(ZARA_SUN_EMP_PATH);
  const staffRaw = await readJSON(ZARA_STAFF_PATH);
  const allStaff = Array.isArray(staffRaw) ? staffRaw : staffRaw.staff || staffRaw.employees || [];

  // Remove old scheduled records for this date (keep confirmed/cancelled)
  data.records = data.records.filter((r) => !(r.date === date && r.status === "scheduled"));

  let created = 0;
  for (const rawId of employeeIds) {
    const empIdNum = Number(rawId);
    const poolEmp = empData.employees.find((e) => e.id === empIdNum);
    const staffEmp = allStaff.find((s) => s.id === empIdNum);
    const empName = poolEmp?.name || staffEmp?.name || `#${rawId}`;
    data.records.push({
      id: `sun-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      employeeId: empIdNum,
      employeeName: empName,
      date,
      status: "scheduled",
      source: "planner",
      uploadId: null,
      notes: "",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    created++;
  }

  data._meta.updatedAt = new Date().toISOString();
  await writeJSON(ZARA_SUN_TRACK_PATH, data);
  return sendJSON(res, 200, { ok: true, date, created });
}

/** GET /api/zara/sunday/employees */
async function handleSundayEmployeesGet(req, res) {
  const data = await readJSON(ZARA_SUN_EMP_PATH);
  return sendJSON(res, 200, data);
}

/** PATCH /api/zara/sunday/employees — update one or many employees */
async function handleSundayEmployeesPatch(req, res) {
  let body;
  try {
    body = JSON.parse((await readBody(req)) || "{}");
  } catch {
    body = {};
  }
  const data = await readJSON(ZARA_SUN_EMP_PATH);
  const updates = Array.isArray(body) ? body : [body];
  updates.forEach((upd) => {
    const idx = data.employees.findIndex((e) => e.id === upd.id);
    if (idx !== -1) Object.assign(data.employees[idx], upd);
    else data.employees.push(upd);
  });
  data._meta.updatedAt = new Date().toISOString();
  await writeJSON(ZARA_SUN_EMP_PATH, data);
  return sendJSON(res, 200, { ok: true, employees: data.employees });
}

/** GET /api/zara/sunday/tracking?month=YYYY-MM */
async function handleSundayTrackingGet(req, res, params) {
  const data = await readJSON(ZARA_SUN_TRACK_PATH);
  const month = params.get("month"); // e.g. "2026-12"
  if (!month) return sendJSON(res, 200, data);
  const filtered = {
    ...data,
    records: data.records.filter((r) => r.date && r.date.startsWith(month)),
    uploads: data.uploads.filter(
      (u) => u.weekStart && u.weekStart.startsWith(month.substring(0, 7)),
    ),
  };
  return sendJSON(res, 200, filtered);
}

/** POST /api/zara/sunday/tracking — add or update a tracking record */
async function handleSundayTrackingPost(req, res) {
  let body;
  try {
    body = JSON.parse((await readBody(req)) || "{}");
  } catch {
    body = {};
  }
  const data = await readJSON(ZARA_SUN_TRACK_PATH);
  const empData = await readJSON(ZARA_SUN_EMP_PATH);
  const { employeeId, date, status, source, notes, uploadId } = body;
  if (!employeeId || !date) return sendJSON(res, 400, { error: "employeeId and date required" });
  // Resolve employee name for display
  const empObj = empData.employees.find((e) => e.id === employeeId || e.id === Number(employeeId));
  const employeeName = empObj ? empObj.name : String(employeeId);
  // Prevent duplicates
  const existing = data.records.find((r) => r.employeeId === employeeId && r.date === date);
  if (existing) {
    Object.assign(existing, {
      status: status || existing.status,
      notes: notes || existing.notes,
      employeeName,
      updatedAt: new Date().toISOString(),
    });
  } else {
    data.records.push({
      id: `sun-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      employeeId,
      employeeName,
      date,
      status: status || "scheduled",
      source: source || "manual",
      uploadId: uploadId || null,
      notes: notes || "",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
  }
  data._meta.updatedAt = new Date().toISOString();
  await writeJSON(ZARA_SUN_TRACK_PATH, data);
  return sendJSON(res, 200, { ok: true });
}

/** POST /api/zara/sunday/confirm — confirm or cancel attendance */
async function handleSundayConfirm(req, res) {
  let body;
  try {
    body = JSON.parse((await readBody(req)) || "{}");
  } catch {
    body = {};
  }
  const data = await readJSON(ZARA_SUN_TRACK_PATH);
  const { employeeId, date, status, notes } = body; // status: "confirmed" | "cancelled" | "scheduled"
  if (!employeeId || !date || !status)
    return sendJSON(res, 400, { error: "employeeId, date, status required" });
  const rec = data.records.find((r) => r.employeeId === employeeId && r.date === date);
  if (!rec) return sendJSON(res, 404, { error: "Record not found — create it first" });
  rec.status = status;
  rec.notes = notes !== undefined ? notes : rec.notes;
  rec.confirmedAt = new Date().toISOString();
  rec.updatedAt = new Date().toISOString();
  data._meta.updatedAt = new Date().toISOString();
  await writeJSON(ZARA_SUN_TRACK_PATH, data);
  return sendJSON(res, 200, { ok: true, record: rec });
}

/** GET /api/zara/sunday/dashboard — current month overview */
async function handleSundayDashboard(req, res) {
  const empData = await readJSON(ZARA_SUN_EMP_PATH);
  const trackData = await readJSON(ZARA_SUN_TRACK_PATH);
  const now = new Date();
  const monthKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;

  // All Sundays in current month
  const sundays = getSundaysInMonth(now.getFullYear(), now.getMonth());

  // Records for current month
  const monthRecords = trackData.records.filter((r) => r.date && r.date.startsWith(monthKey));

  const eligible = empData.employees.filter((e) => e.active && e.sundayEligible);
  const summary = eligible.map((emp) => {
    const empRecs = monthRecords.filter((r) => r.employeeId === emp.id);
    const confirmed = empRecs.filter((r) => r.status === "confirmed").length;
    const scheduled = empRecs.filter((r) => r.status === "scheduled").length;
    const cancelled = empRecs.filter((r) => r.status === "cancelled").length;
    const total = confirmed;
    let colorStatus = "none"; // 0 Sundays
    if (total >= 3) colorStatus = "over";
    else if (total === 2) colorStatus = "limit";
    else if (total === 1) colorStatus = "half";
    return {
      id: emp.id,
      name: emp.name,
      badge: emp.badge,
      monthlyLimit: emp.monthlyLimit,
      confirmed,
      scheduled,
      cancelled,
      totalWorked: total,
      colorStatus,
      records: empRecs,
    };
  });

  // Next Sunday
  const nextSunday = getNextSunday();

  return sendJSON(res, 200, {
    month: monthKey,
    sundays: sundays.map((d) => d.toISOString().split("T")[0]),
    nextSunday: nextSunday.toISOString().split("T")[0],
    eligible: summary,
    totalEligible: eligible.length,
    totalConfirmedThisMonth: summary.reduce((s, e) => s + e.confirmed, 0),
    atLimit: summary.filter((e) => e.totalWorked >= e.monthlyLimit).length,
    needsAssignment: summary.filter((e) => e.totalWorked === 0).length,
  });
}

/** GET /api/zara/sunday/reports?month=YYYY-MM&range=1|3|12 */
async function handleSundayReports(req, res, params) {
  const empData = await readJSON(ZARA_SUN_EMP_PATH);
  const trackData = await readJSON(ZARA_SUN_TRACK_PATH);
  const month =
    params.get("month") ||
    (() => {
      const n = new Date();
      return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, "0")}`;
    })();
  const range = parseInt(params.get("range") || "1", 10); // months back
  const eligible = empData.employees.filter((e) => e.active && e.sundayEligible);

  const months = [];
  const [yr, mo] = month.split("-").map(Number);
  for (let i = 0; i < range; i++) {
    let m = mo - i;
    let y = yr;
    while (m < 1) {
      m += 12;
      y--;
    }
    months.push(`${y}-${String(m).padStart(2, "0")}`);
  }

  const report = months.map((mKey) => {
    const sundays = getSundaysInMonth(
      ...mKey
        .split("-")
        .map(Number)
        .map((v, i) => (i === 1 ? v - 1 : v)),
    );
    const monthRecs = trackData.records.filter((r) => r.date && r.date.startsWith(mKey));
    const rows = eligible.map((emp) => {
      const byDay = {};
      sundays.forEach((sd) => {
        const dateStr = sd.toISOString().split("T")[0];
        const rec = monthRecs.find((r) => r.employeeId === emp.id && r.date === dateStr);
        byDay[dateStr] = rec ? rec.status : null;
      });
      const worked = Object.values(byDay).filter((s) => s === "confirmed").length;
      return { id: emp.id, name: emp.name, byDay, worked, monthlyLimit: emp.monthlyLimit };
    });
    return { month: mKey, sundays: sundays.map((d) => d.toISOString().split("T")[0]), rows };
  });

  return sendJSON(res, 200, { report, eligible: eligible.length });
}

/** POST /api/zara/sunday/upload-parse — receive parsed data from client Excel parsing */
async function handleSundayUploadParse(req, res) {
  let body;
  try {
    body = JSON.parse((await readBody(req)) || "{}");
  } catch {
    body = {};
  }
  const { filename, weekStart, sundayDate, detectedEmployees, unmatchedNames } = body;
  if (!weekStart || !sundayDate)
    return sendJSON(res, 400, { error: "weekStart and sundayDate required" });

  const empData = await readJSON(ZARA_SUN_EMP_PATH);
  const trackData = await readJSON(ZARA_SUN_TRACK_PATH);

  const uploadId = `upload-${Date.now()}`;
  const matched = [];
  const unmatched = unmatchedNames || [];

  (detectedEmployees || []).forEach((name) => {
    const emp = fuzzyMatchEmployee(name, empData.employees);
    if (emp) matched.push({ employeeId: emp.id, employeeName: emp.name, originalName: name });
    else unmatched.push(name);
  });

  // Auto-create scheduled records for matched employees
  matched.forEach((m) => {
    const existing = trackData.records.find(
      (r) => r.employeeId === m.employeeId && r.date === sundayDate,
    );
    if (!existing) {
      trackData.records.push({
        id: `sun-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        employeeId: m.employeeId,
        employeeName: m.employeeName,
        date: sundayDate,
        weekStart,
        status: "scheduled",
        source: "excel_upload",
        uploadId,
        notes: "",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
    }
  });

  trackData.uploads.push({
    id: uploadId,
    filename: filename || "schedule.xlsx",
    uploadedAt: new Date().toISOString(),
    weekStart,
    sundayDate,
    detectedCount: (detectedEmployees || []).length,
    matchedCount: matched.length,
    unmatchedCount: unmatched.length,
    matched,
    unmatched,
  });

  trackData._meta.updatedAt = new Date().toISOString();
  await writeJSON(ZARA_SUN_TRACK_PATH, trackData);
  return sendJSON(res, 200, { ok: true, uploadId, matched, unmatched });
}

/** POST /api/zara/sunday/chat */
async function handleSundayChat(req, res) {
  let body;
  try {
    body = JSON.parse((await readBody(req)) || "{}");
  } catch {
    body = {};
  }
  const empData = await readJSON(ZARA_SUN_EMP_PATH);
  const trackData = await readJSON(ZARA_SUN_TRACK_PATH);
  const now = new Date();
  const monthKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const monthRecs = trackData.records.filter((r) => r.date && r.date.startsWith(monthKey));
  const eligible = empData.employees.filter((e) => e.active && e.sundayEligible);

  const summaryLines = eligible
    .map((emp) => {
      const confirmed = monthRecs.filter(
        (r) => r.employeeId === emp.id && r.status === "confirmed",
      ).length;
      const scheduled = monthRecs.filter(
        (r) => r.employeeId === emp.id && r.status === "scheduled",
      ).length;
      return `${emp.name}: ${confirmed} confirmed, ${scheduled} scheduled (limit: ${emp.monthlyLimit}/month)`;
    })
    .join("\n");

  const systemPrompt = `You are NEXORA's Sunday Workforce Assistant for Zara Utrecht.
You help the manager track, plan and optimize Sunday shifts.
Sunday shifts pay 150% — only eligible employees rotate through them fairly.
Today: ${now.toISOString().split("T")[0]}. Current month: ${monthKey}.

CURRENT SUNDAY DATA (${monthKey}):
${summaryLines}

TOTAL ELIGIBLE EMPLOYEES: ${eligible.length}
RECORDS THIS MONTH: ${monthRecs.length}

Rules:
- Each eligible employee has a monthly limit (default: 2 Sundays/month)
- Status: "scheduled" = planned, "confirmed" = actually worked, "cancelled" = did not work
- Always base answers on the real data above. Never invent attendance records.
- If asked for recommendations, suggest fair distribution respecting limits.
- Be concise, professional, and data-driven.`;

  const chatPayload = JSON.stringify({
    messages: [
      { role: "system", content: systemPrompt },
      ...(body.messages || [{ role: "user", content: body.message }]),
    ],
    tier: "auto",
  });
  const fakeReq = {
    method: "POST",
    headers: { "content-type": "application/json" },
    _body: chatPayload,
  };
  return handleChat(fakeReq, res);
}

// Sunday helpers
function getSundaysInMonth(year, month) {
  // month: 0-based
  const sundays = [];
  const d = new Date(year, month, 1);
  while (d.getMonth() === month) {
    if (d.getDay() === 0) sundays.push(new Date(d));
    d.setDate(d.getDate() + 1);
  }
  return sundays;
}
function getNextSunday() {
  const d = new Date();
  d.setDate(d.getDate() + ((7 - d.getDay()) % 7 || 7));
  return d;
}
function fuzzyMatchEmployee(name, employees) {
  const norm = (s) => s.toLowerCase().replace(/[^a-z]/g, "");
  const target = norm(name);
  // Exact match first
  let found = employees.find((e) => norm(e.name) === target);
  if (found) return found;
  // Partial match (all words of target appear in employee name or vice versa)
  found = employees.find((e) => {
    const en = norm(e.name);
    return (
      en.includes(target) ||
      target.includes(en) ||
      target.split("").every((c, i, a) => en.includes(a.slice(Math.max(0, i - 1), i + 2)))
    );
  });
  if (found) return found;
  // Last name match
  const parts = name.trim().split(/\s+/);
  for (const part of parts) {
    if (part.length < 3) continue;
    found = employees.find((e) => norm(e.name).includes(norm(part)));
    if (found) return found;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// OPERATIONS MANAGER API — Supabase-backed multi-store management
// ---------------------------------------------------------------------------

async function sbQuery(table, filters = {}, select = "*") {
  let qs = `select=${encodeURIComponent(select)}`;
  for (const [k, v] of Object.entries(filters)) {
    qs += `&${encodeURIComponent(k)}=eq.${encodeURIComponent(v)}`;
  }
  const r = await fetch(`${SB_URL}/rest/v1/${table}?${qs}&order=created_at.desc`, {
    headers: SB_HEADERS,
  });
  if (!r.ok) return [];
  return r.json();
}

async function sbInsert(table, row) {
  const r = await fetch(`${SB_URL}/rest/v1/${table}`, {
    method: "POST",
    headers: { ...SB_HEADERS, Prefer: "return=representation" },
    body: JSON.stringify(row),
  });
  if (!r.ok) {
    const e = await r.text();
    throw new Error(e);
  }
  const rows = await r.json();
  return Array.isArray(rows) ? rows[0] : rows;
}

async function sbPatch(table, matchCol, matchVal, patch) {
  const r = await fetch(
    `${SB_URL}/rest/v1/${table}?${encodeURIComponent(matchCol)}=eq.${encodeURIComponent(matchVal)}`,
    {
      method: "PATCH",
      headers: { ...SB_HEADERS, Prefer: "return=representation" },
      body: JSON.stringify({ ...patch, updated_at: new Date().toISOString() }),
    },
  );
  if (!r.ok) {
    const e = await r.text();
    throw new Error(e);
  }
  const rows = await r.json();
  return Array.isArray(rows) ? rows[0] : rows;
}

async function sbDelete(table, matchCol, matchVal) {
  const r = await fetch(
    `${SB_URL}/rest/v1/${table}?${encodeURIComponent(matchCol)}=eq.${encodeURIComponent(matchVal)}`,
    {
      method: "DELETE",
      headers: SB_HEADERS,
    },
  );
  return r.ok;
}

function calcDelivery({
  total_units,
  processing_start,
  store_opening,
  productivity_per_hour = 80,
  employees_available = 0,
}) {
  const toMin = (t) => {
    const [h, m] = (t || "00:00").split(":").map(Number);
    return h * 60 + m;
  };
  const start = toMin(processing_start);
  const open = toMin(store_opening);
  const windowHours = Math.max(0, open - start) / 60;
  const requiredHours = total_units > 0 ? total_units / productivity_per_hour : 0;
  const recommendedEmployees = windowHours > 0 ? Math.ceil(requiredHours / windowHours) : 0;
  const allocatedHours = employees_available * windowHours;
  const shortageSurplus = allocatedHours - requiredHours;
  let riskLevel = "LOW";
  if (shortageSurplus < -10) riskLevel = "CRITICAL";
  else if (shortageSurplus < -4) riskLevel = "HIGH";
  else if (shortageSurplus < 0) riskLevel = "MEDIUM";
  return {
    processing_window_hours: parseFloat(windowHours.toFixed(2)),
    required_hours: parseFloat(requiredHours.toFixed(2)),
    recommended_employees: recommendedEmployees,
    shortage_surplus: parseFloat(shortageSurplus.toFixed(2)),
    risk_level: riskLevel,
  };
}

async function handleOpsAPI(req, res, url) {
  const seg = url.pathname.replace("/api/ops/", "").split("/");
  const resource = seg[0];
  const id = seg[1];
  const method = req.method;

  let body = {};
  if (["POST", "PATCH", "PUT"].includes(method)) {
    try {
      body = JSON.parse(await readBody(req));
    } catch (_) {}
  }

  // Dashboard summary
  if (resource === "dashboard" && method === "GET") {
    const [stores, problems, actions, deliveries, visits] = await Promise.all([
      sbQuery("ops_stores", { archived: "false" }),
      sbQuery("ops_problems"),
      sbQuery("ops_actions"),
      sbQuery("ops_deliveries"),
      sbQuery("ops_visits"),
    ]);
    const today = new Date().toISOString().slice(0, 10);
    const in7 = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
    return sendJSON(res, 200, {
      stores: {
        total: stores.length,
        normal: stores.filter((s) => s.status === "NORMAL").length,
        attention: stores.filter((s) => s.status === "ATTENTION" || s.status === "WARNING").length,
        intervention: stores.filter((s) => s.status === "CRITICAL" || s.status === "INTERVENTION")
          .length,
      },
      problems: {
        open: problems.filter((p) => !["RESOLVED", "CLOSED"].includes(p.status)).length,
        critical: problems.filter(
          (p) => p.priority === "CRITICAL" && !["RESOLVED", "CLOSED"].includes(p.status),
        ).length,
      },
      actions: {
        open: actions.filter((a) => a.status === "OPEN" || a.status === "IN_PROGRESS").length,
        overdue: actions.filter((a) => a.status !== "DONE" && a.due_date && a.due_date < today)
          .length,
      },
      deliveries: {
        upcoming: deliveries.filter((d) => d.delivery_date >= today && d.delivery_date <= in7)
          .length,
      },
      visits: {
        upcoming: visits.filter((v) => v.visit_date >= today && v.status === "PLANNED").length,
      },
      storeList: stores,
      recentProblems: problems
        .filter((p) => !["RESOLVED", "CLOSED"].includes(p.status))
        .slice(0, 5),
      upcomingDeliveries: deliveries
        .filter((d) => d.delivery_date >= today)
        .sort((a, b) => a.delivery_date.localeCompare(b.delivery_date))
        .slice(0, 5),
      overdueActions: actions
        .filter((a) => a.status !== "DONE" && a.due_date && a.due_date < today)
        .slice(0, 5),
      upcomingVisits: visits
        .filter((v) => v.visit_date >= today && v.status === "PLANNED")
        .sort((a, b) => a.visit_date.localeCompare(b.visit_date))
        .slice(0, 3),
    });
  }

  // Stores
  if (resource === "stores") {
    if (method === "GET") {
      const stores = await sbQuery("ops_stores", id ? { code: id } : {});
      return sendJSON(res, 200, id ? stores[0] || null : stores.filter((s) => !s.archived));
    }
    if (method === "POST") {
      const {
        code,
        name,
        is_main,
        address,
        city,
        store_manager,
        main_tl,
        deputy_tl,
        employee_count,
        delivery_start,
        store_opening,
        productivity_per_hour,
        characteristics,
      } = body;
      if (!code || !name) return sendJSON(res, 400, { error: "code and name required" });
      const row = await sbInsert("ops_stores", {
        id: `store_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        code,
        name,
        is_main: !!is_main,
        address: address || "",
        city: city || "",
        store_manager: store_manager || "",
        main_tl: main_tl || "",
        deputy_tl: deputy_tl || "",
        employee_count: employee_count || 0,
        delivery_start: delivery_start || "07:00",
        store_opening: store_opening || "10:00",
        productivity_per_hour: productivity_per_hour || 80,
        characteristics: characteristics || "",
        status: "NORMAL",
      });
      return sendJSON(res, 201, { ok: true, store: row });
    }
    if (method === "PATCH" && id) {
      const allowed = [
        "name",
        "address",
        "city",
        "store_manager",
        "main_tl",
        "deputy_tl",
        "employee_count",
        "delivery_start",
        "store_opening",
        "productivity_per_hour",
        "status",
        "status_reason",
        "characteristics",
        "performance_targets",
        "opening_hours",
        "archived",
        "is_main",
      ];
      const patch = Object.fromEntries(Object.entries(body).filter(([k]) => allowed.includes(k)));
      const row = await sbPatch("ops_stores", "code", id, patch);
      return sendJSON(res, 200, { ok: true, store: row });
    }
  }

  // Problems
  if (resource === "problems") {
    if (method === "GET") {
      const filters = {};
      if (url.searchParams.get("store")) filters.store_code = url.searchParams.get("store");
      if (url.searchParams.get("status")) filters.status = url.searchParams.get("status");
      const rows = await sbQuery("ops_problems", filters);
      return sendJSON(res, 200, rows);
    }
    if (method === "POST") {
      const { store_code, title, description, priority, responsible, deadline } = body;
      if (!store_code || !title)
        return sendJSON(res, 400, { error: "store_code and title required" });
      const row = await sbInsert("ops_problems", {
        id: `prob_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        store_code,
        title,
        description: description || "",
        priority: priority || "MEDIUM",
        responsible: responsible || "",
        deadline: deadline || null,
        status: "OPEN",
      });
      return sendJSON(res, 201, { ok: true, problem: row });
    }
    if (method === "PATCH" && id) {
      const allowed = [
        "title",
        "description",
        "priority",
        "status",
        "responsible",
        "root_cause",
        "proposed_solution",
        "deadline",
        "resolution_notes",
      ];
      const patch = Object.fromEntries(Object.entries(body).filter(([k]) => allowed.includes(k)));
      const row = await sbPatch("ops_problems", "id", id, patch);
      return sendJSON(res, 200, { ok: true, problem: row });
    }
  }

  // Team Leaders
  if (resource === "team-leaders") {
    if (method === "GET") {
      const filters = {};
      if (url.searchParams.get("store")) filters.store_code = url.searchParams.get("store");
      const rows = await sbQuery("ops_team_leaders", filters);
      return sendJSON(res, 200, rows);
    }
    if (method === "POST") {
      const { name, store_code, position, responsibilities, performance_notes } = body;
      if (!name) return sendJSON(res, 400, { error: "name required" });
      const row = await sbInsert("ops_team_leaders", {
        id: `tl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        name,
        store_code: store_code || null,
        position: position || "Team Leader",
        responsibilities: responsibilities || "",
        performance_notes: performance_notes || "",
      });
      return sendJSON(res, 201, { ok: true, tl: row });
    }
    if (method === "PATCH" && id) {
      const allowed = [
        "name",
        "store_code",
        "position",
        "responsibilities",
        "performance_notes",
        "training_history",
      ];
      const patch = Object.fromEntries(Object.entries(body).filter(([k]) => allowed.includes(k)));
      const row = await sbPatch("ops_team_leaders", "id", id, patch);
      return sendJSON(res, 200, { ok: true, tl: row });
    }
  }

  // Actions
  if (resource === "actions") {
    if (method === "GET") {
      const filters = {};
      if (url.searchParams.get("store")) filters.store_code = url.searchParams.get("store");
      if (url.searchParams.get("status")) filters.status = url.searchParams.get("status");
      const rows = await sbQuery("ops_actions", filters);
      return sendJSON(res, 200, rows);
    }
    if (method === "POST") {
      const { store_code, tl_id, problem_id, description, due_date, follow_up_date } = body;
      if (!description) return sendJSON(res, 400, { error: "description required" });
      const row = await sbInsert("ops_actions", {
        id: `act_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        store_code: store_code || null,
        tl_id: tl_id || null,
        problem_id: problem_id || null,
        description,
        due_date: due_date || null,
        follow_up_date: follow_up_date || null,
        status: "OPEN",
      });
      return sendJSON(res, 201, { ok: true, action: row });
    }
    if (method === "PATCH" && id) {
      const allowed = [
        "status",
        "resolution_notes",
        "due_date",
        "follow_up_date",
        "description",
        "resolved_at",
      ];
      const patch = Object.fromEntries(Object.entries(body).filter(([k]) => allowed.includes(k)));
      if (body.status === "DONE" && !patch.resolved_at)
        patch.resolved_at = new Date().toISOString();
      const row = await sbPatch("ops_actions", "id", id, patch);
      return sendJSON(res, 200, { ok: true, action: row });
    }
  }

  // Deliveries
  if (resource === "deliveries") {
    if (method === "GET") {
      const filters = {};
      if (url.searchParams.get("store")) filters.store_code = url.searchParams.get("store");
      const rows = await sbQuery("ops_deliveries", filters);
      return sendJSON(res, 200, rows);
    }
    if (method === "POST") {
      const {
        store_code,
        delivery_date,
        total_units,
        arrival_time,
        processing_start,
        store_opening,
        employees_available,
        productivity_per_hour,
        notes,
      } = body;
      if (!store_code || !delivery_date || !total_units)
        return sendJSON(res, 400, { error: "store_code, delivery_date, total_units required" });
      const calc = calcDelivery({
        total_units,
        processing_start,
        store_opening,
        productivity_per_hour,
        employees_available,
      });
      const row = await sbInsert("ops_deliveries", {
        id: `del_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        store_code,
        delivery_date,
        total_units,
        arrival_time: arrival_time || "05:00",
        processing_start: processing_start || "07:00",
        store_opening: store_opening || "10:00",
        employees_available: employees_available || 0,
        productivity_per_hour: productivity_per_hour || 80,
        notes: notes || "",
        ...calc,
      });
      return sendJSON(res, 201, { ok: true, delivery: row, calc });
    }
    if (method === "PATCH" && id) {
      const allowed = ["status", "notes", "employees_available", "allocated_hours"];
      const patch = Object.fromEntries(Object.entries(body).filter(([k]) => allowed.includes(k)));
      const row = await sbPatch("ops_deliveries", "id", id, patch);
      return sendJSON(res, 200, { ok: true, delivery: row });
    }
  }

  // Delivery calculator (stateless)
  if (resource === "delivery-calc" && method === "POST") {
    const calc = calcDelivery(body);
    return sendJSON(res, 200, calc);
  }

  // Visits
  if (resource === "visits") {
    if (method === "GET") {
      const filters = {};
      if (url.searchParams.get("store")) filters.store_code = url.searchParams.get("store");
      const rows = await sbQuery("ops_visits", filters);
      return sendJSON(res, 200, rows);
    }
    if (method === "POST") {
      const { store_code, visit_date, visit_type, reason } = body;
      if (!store_code || !visit_date)
        return sendJSON(res, 400, { error: "store_code and visit_date required" });
      const row = await sbInsert("ops_visits", {
        id: `vis_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        store_code,
        visit_date,
        visit_type: visit_type || "PLANNED",
        reason: reason || "",
        status: "PLANNED",
      });
      return sendJSON(res, 201, { ok: true, visit: row });
    }
    if (method === "PATCH" && id) {
      const allowed = [
        "status",
        "reason",
        "observations",
        "problems_found",
        "actions_requested",
        "training_provided",
        "recommendations",
        "follow_up_date",
        "visit_type",
        "report_generated",
      ];
      const patch = Object.fromEntries(Object.entries(body).filter(([k]) => allowed.includes(k)));
      const row = await sbPatch("ops_visits", "id", id, patch);
      return sendJSON(res, 200, { ok: true, visit: row });
    }
  }

  // Daily plan
  if (resource === "daily-plan") {
    const date = url.searchParams.get("date") || new Date().toISOString().slice(0, 10);
    if (method === "GET") {
      const rows = await sbQuery("ops_daily_plans", { plan_date: date });
      return sendJSON(
        res,
        200,
        rows[0] || { plan_date: date, items: [], priorities: [], notes: "" },
      );
    }
    if (method === "POST") {
      const { items, priorities, notes } = body;
      const existing = await sbQuery("ops_daily_plans", { plan_date: date });
      let row;
      if (existing.length > 0) {
        row = await sbPatch("ops_daily_plans", "plan_date", date, {
          items: items || [],
          priorities: priorities || [],
          notes: notes || "",
        });
      } else {
        row = await sbInsert("ops_daily_plans", {
          id: `plan_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          plan_date: date,
          items: items || [],
          priorities: priorities || [],
          notes: notes || "",
        });
      }
      return sendJSON(res, 200, { ok: true, plan: row });
    }
  }

  return sendJSON(res, 404, { error: "ops endpoint not found" });
}

// ---------------------------------------------------------------------------
async function requestHandler(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);

  try {
    if (url.pathname === "/healthz") {
      return sendJSON(res, 200, { status: "ok", uptimeSeconds: process.uptime() });
    }
    if (url.pathname === "/api/router/status") {
      return sendJSON(res, 200, state);
    }
    if (url.pathname === "/api/router/providers") {
      return handleProvidersWidget(req, res);
    }
    if (url.pathname === "/api/chat" && req.method === "POST") {
      return await handleChat(req, res);
    }
    if (url.pathname === "/api/widgets/github") {
      return await handleGithubWidget(req, res, url.searchParams);
    }
    if (url.pathname === "/api/widgets/reddit") {
      return await handleRedditWidget(req, res, url.searchParams);
    }
    if (url.pathname === "/api/widgets/finance") {
      return await handleFinanceWidget(req, res, url.searchParams);
    }
    if (url.pathname === "/api/widgets/social") {
      return handleSocialWidget(req, res);
    }
    if (url.pathname === "/api/widgets/team") {
      return await handleTeamWidget(req, res);
    }
    if (url.pathname === "/api/widgets/ns") {
      return await handleNSWidget(req, res);
    }
    if (url.pathname === "/api/widgets/weather") {
      return await handleWeatherWidget(req, res);
    }

    // ── OpenClaw Agents API ─────────────────────────────────────────────────
    if (url.pathname === "/api/agents/list") {
      return await handleAgentsList(req, res);
    }
    if (url.pathname === "/api/agents/run" && req.method === "POST") {
      return await handleAgentsRun(req, res);
    }

    // ── ZARA Utrecht Scheduling API ─────────────────────────────────────────
    if (url.pathname === "/api/zara/staff") {
      if (req.method === "GET") return await handleZaraStaff(req, res);
      if (req.method === "PATCH") return await handleZaraStaffPatch(req, res);
    }
    if (url.pathname === "/api/zara/schedule") {
      if (req.method === "GET") return await handleZaraScheduleGet(req, res, url.searchParams);
      if (req.method === "POST") return await handleZaraSchedulePost(req, res);
    }
    if (url.pathname === "/api/zara/weekly-plan") {
      if (req.method === "GET") return await handleZaraWeeklyPlanGet(req, res, url.searchParams);
      if (req.method === "POST") return await handleZaraWeeklyPlanPost(req, res);
    }
    if (url.pathname === "/api/zara/chat" && req.method === "POST") {
      return await handleZaraChat(req, res);
    }

    // ── Sunday Management System ────────────────────────────────────────────
    if (url.pathname === "/api/zara/sunday/auto-import" && req.method === "GET") {
      return await handleSundayAutoImport(req, res, url.searchParams);
    }
    if (url.pathname === "/api/zara/sunday/set-plan" && req.method === "POST") {
      return await handleSundaySetPlan(req, res);
    }
    if (url.pathname === "/api/zara/sunday/employees") {
      if (req.method === "GET") return await handleSundayEmployeesGet(req, res);
      if (req.method === "PATCH") return await handleSundayEmployeesPatch(req, res);
    }
    if (url.pathname === "/api/zara/sunday/tracking") {
      if (req.method === "GET") return await handleSundayTrackingGet(req, res, url.searchParams);
      if (req.method === "POST") return await handleSundayTrackingPost(req, res);
    }
    if (url.pathname === "/api/zara/sunday/confirm" && req.method === "POST") {
      return await handleSundayConfirm(req, res);
    }
    if (url.pathname === "/api/zara/sunday/dashboard") {
      return await handleSundayDashboard(req, res);
    }
    if (url.pathname === "/api/zara/sunday/reports") {
      return await handleSundayReports(req, res, url.searchParams);
    }
    if (url.pathname === "/api/zara/sunday/upload-parse" && req.method === "POST") {
      return await handleSundayUploadParse(req, res);
    }
    if (url.pathname === "/api/zara/sunday/chat" && req.method === "POST") {
      return await handleSundayChat(req, res);
    }

    // ── Operations Manager API ────────────────────────────────────────────
    if (url.pathname.startsWith("/api/ops/")) {
      return await handleOpsAPI(req, res, url);
    }

    // ── Daily Life API ─────────────────────────────────────────────────────
    if (url.pathname === "/api/life/weather")
      return await handleLifeWeather(req, res, url.searchParams);
    if (url.pathname === "/api/life/departures")
      return await handleLifeDepartures(req, res, url.searchParams);
    if (url.pathname === "/api/life/disruptions") return await handleLifeDisruptions(req, res);
    if (url.pathname === "/api/life/news") return await handleLifeNews(req, res, url.searchParams);
    if (url.pathname === "/api/life/briefing") return await handleLifeBriefing(req, res);
    if (url.pathname === "/api/life/prefs") return await handleLifePrefs(req, res);
    if (url.pathname === "/api/life/journey")
      return await handleLifeJourney(req, res, url.searchParams);
    if (url.pathname === "/api/life/geocode")
      return await handleLifeGeocode(req, res, url.searchParams);
    if (url.pathname.startsWith("/api/life/routes")) return await handleLifeRoutes(req, res, url);
    if (url.pathname.startsWith("/api/life/tasks")) return await handleLifeTasks(req, res, url);

    // ── Cloud Sync endpoints ──────────────────────────────────────────────
    if (url.pathname === "/api/sync/status") {
      return sendJSON(res, 200, {
        supabase: !!(SB_URL && SB_KEY),
        supabaseUrl: SB_URL,
        serverTime: new Date().toISOString(),
        version: "1.0",
      });
    }
    if (url.pathname === "/api/sync/prefs") {
      if (req.method === "GET") {
        const prefs = await sbReadAllPrefs();
        return sendJSON(res, 200, { prefs });
      }
      if (req.method === "POST") {
        let body;
        try {
          body = JSON.parse(await readBody(req));
        } catch {
          body = {};
        }
        const { key, value } = body;
        if (!key) return sendJSON(res, 400, { error: "key required" });
        const ok = await sbWritePref(key, value);
        return sendJSON(res, ok ? 200 : 500, { ok });
      }
    }
    if (url.pathname === "/api/sync/prefs/bulk" && req.method === "POST") {
      let body;
      try {
        body = JSON.parse(await readBody(req));
      } catch {
        body = {};
      }
      const { prefs } = body; // array of {key, value}
      if (!Array.isArray(prefs)) return sendJSON(res, 400, { error: "prefs[] required" });
      const results = await Promise.all(prefs.map(({ key, value }) => sbWritePref(key, value)));
      return sendJSON(res, 200, { ok: true, saved: results.filter(Boolean).length });
    }

    // ── Finance API ─────────────────────────────────────────────────────────
    if (url.pathname.startsWith("/api/finance/")) {
      return await handleFinanceAPI(req, res, url);
    }

    // ── Intelligence API ─────────────────────────────────────────────────────
    if (url.pathname.startsWith("/api/intel/")) {
      return await handleIntelAPI(req, res, url);
    }

    return serveStatic(req, res);
  } catch (err) {
    sendJSON(res, 500, { error: "Internal error", detail: err.message });
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// FINANCE API — Personal Financial Intelligence Center
// ══════════════════════════════════════════════════════════════════════════════

async function handleFinanceAPI(req, res, url) {
  const sub = url.pathname.replace("/api/finance/", "");

  // ── Summary / Command Center ─────────────────────────────────────────────
  if (sub === "summary" && req.method === "GET") {
    const monthYear = url.searchParams.get("month") || currentMonthYear();
    const [incomes, txAll, budgets, goals, portfolio, profile] = await Promise.all([
      sbQuery("fin_incomes", {}),
      sbQuery("fin_transactions", {}),
      sbQuery("fin_budgets", { month_year: monthYear }),
      sbQuery("fin_goals", {}),
      sbQuery("fin_portfolio", {}),
      sbQuery("fin_profile", {}),
    ]);

    const monthTx = txAll.filter((t) => (t.date || "").startsWith(monthYear));
    const monthExpenses = monthTx
      .filter((t) => t.type === "expense")
      .reduce((s, t) => s + Number(t.amount), 0);
    const monthIncomeRaw = monthTx
      .filter((t) => t.type === "income")
      .reduce((s, t) => s + Number(t.amount), 0);

    const recurringIncome = incomes
      .filter((i) => i.recurring)
      .reduce((s, i) => {
        const a = Number(i.amount);
        if (i.frequency === "monthly") return s + a;
        if (i.frequency === "weekly") return s + a * 4.33;
        if (i.frequency === "yearly") return s + a / 12;
        return s + a;
      }, 0);

    const totalMonthlyIncome = Math.max(recurringIncome, monthIncomeRaw);
    const savings = totalMonthlyIncome - monthExpenses;
    const savingsRate = totalMonthlyIncome > 0 ? (savings / totalMonthlyIncome) * 100 : 0;

    const totalGoalTarget = goals.reduce((s, g) => s + Number(g.target_amount), 0);
    const totalGoalCurrent = goals.reduce((s, g) => s + Number(g.current_amount), 0);

    // Budget health: compare actual vs budget limits
    const budgetByCategory = {};
    budgets.forEach((b) => {
      budgetByCategory[b.category] = Number(b.amount);
    });
    const expByCategory = {};
    monthTx
      .filter((t) => t.type === "expense")
      .forEach((t) => {
        expByCategory[t.category] = (expByCategory[t.category] || 0) + Number(t.amount);
      });
    const overBudget = Object.entries(expByCategory)
      .filter(([cat, amt]) => budgetByCategory[cat] && amt > budgetByCategory[cat])
      .map(([cat, amt]) => ({ category: cat, spent: amt, budget: budgetByCategory[cat] }));

    // Financial health score (0-100)
    let score = 50;
    if (savingsRate >= 20) score += 20;
    else if (savingsRate >= 10) score += 10;
    if (goals.length > 0 && totalGoalCurrent / Math.max(totalGoalTarget, 1) > 0.1) score += 10;
    if (overBudget.length === 0) score += 10;
    else score -= overBudget.length * 5;
    if (portfolio.length > 0) score += 10;
    if (totalMonthlyIncome > 0) score += 10;
    score = Math.max(0, Math.min(100, score));

    return sendJSON(res, 200, {
      month: monthYear,
      income: { monthly: totalMonthlyIncome, sources: incomes.length },
      expenses: {
        monthly: monthExpenses,
        transactions: monthTx.filter((t) => t.type === "expense").length,
      },
      savings: { monthly: savings, rate: savingsRate },
      goals: { total: goals.length, totalTarget: totalGoalTarget, totalCurrent: totalGoalCurrent },
      portfolio: { positions: portfolio.length },
      budget: { overBudget, categories: Object.keys(budgetByCategory).length },
      healthScore: Math.round(score),
      profile: Object.fromEntries(profile.map((p) => [p.key, p.value])),
    });
  }

  // ── Incomes ──────────────────────────────────────────────────────────────
  if (sub === "incomes") {
    if (req.method === "GET") {
      const rows = await sbQuery("fin_incomes", {});
      return sendJSON(res, 200, rows);
    }
    if (req.method === "POST") {
      const body = JSON.parse((await readBody(req)) || "{}");
      if (!body.source || !body.amount)
        return sendJSON(res, 400, { error: "source and amount required" });
      const row = await sbInsert("fin_incomes", {
        source: String(body.source).slice(0, 100),
        amount: Number(body.amount),
        currency: String(body.currency || "EUR"),
        frequency: String(body.frequency || "monthly"),
        category: String(body.category || "employment"),
        date: body.date || new Date().toISOString().slice(0, 10),
        notes: body.notes ? String(body.notes).slice(0, 500) : null,
        recurring: body.recurring !== false,
      });
      return sendJSON(res, 201, row);
    }
    if (req.method === "DELETE") {
      const id = url.searchParams.get("id");
      if (!id) return sendJSON(res, 400, { error: "id required" });
      await sbDelete("fin_incomes", "id", id);
      return sendJSON(res, 200, { ok: true });
    }
  }

  // ── Transactions ─────────────────────────────────────────────────────────
  if (sub === "transactions") {
    if (req.method === "GET") {
      const month = url.searchParams.get("month");
      const rows = await sbQuery("fin_transactions", {});
      const filtered = month ? rows.filter((t) => (t.date || "").startsWith(month)) : rows;
      return sendJSON(res, 200, filtered);
    }
    if (req.method === "POST") {
      const body = JSON.parse((await readBody(req)) || "{}");
      if (!body.description || !body.amount)
        return sendJSON(res, 400, { error: "description and amount required" });
      const row = await sbInsert("fin_transactions", {
        description: String(body.description).slice(0, 150),
        amount: Math.abs(Number(body.amount)),
        type: body.type === "income" ? "income" : "expense",
        currency: String(body.currency || "EUR"),
        category: String(body.category || "other"),
        date: body.date || new Date().toISOString().slice(0, 10),
        notes: body.notes ? String(body.notes).slice(0, 500) : null,
        recurring: body.recurring === true,
      });
      return sendJSON(res, 201, row);
    }
    if (req.method === "DELETE") {
      const id = url.searchParams.get("id");
      if (!id) return sendJSON(res, 400, { error: "id required" });
      await sbDelete("fin_transactions", "id", id);
      return sendJSON(res, 200, { ok: true });
    }
  }

  // ── Budgets ───────────────────────────────────────────────────────────────
  if (sub === "budgets") {
    if (req.method === "GET") {
      const month = url.searchParams.get("month") || currentMonthYear();
      const rows = await sbQuery("fin_budgets", { month_year: month });
      return sendJSON(res, 200, rows);
    }
    if (req.method === "POST") {
      const body = JSON.parse((await readBody(req)) || "{}");
      if (!body.category || !body.amount)
        return sendJSON(res, 400, { error: "category and amount required" });
      const month = body.month_year || currentMonthYear();
      // Upsert: try patch first, then insert
      try {
        const existing = await sbQuery("fin_budgets", {
          category: body.category,
          month_year: month,
        });
        if (existing.length > 0) {
          const updated = await sbPatch("fin_budgets", "id", existing[0].id, {
            amount: Number(body.amount),
          });
          return sendJSON(res, 200, updated);
        }
        const row = await sbInsert("fin_budgets", {
          category: String(body.category),
          amount: Number(body.amount),
          month_year: month,
        });
        return sendJSON(res, 201, row);
      } catch (e) {
        return sendJSON(res, 500, { error: e.message });
      }
    }
    if (req.method === "DELETE") {
      const id = url.searchParams.get("id");
      if (!id) return sendJSON(res, 400, { error: "id required" });
      await sbDelete("fin_budgets", "id", id);
      return sendJSON(res, 200, { ok: true });
    }
  }

  // ── Goals ─────────────────────────────────────────────────────────────────
  if (sub === "goals") {
    if (req.method === "GET") {
      const rows = await sbQuery("fin_goals", {});
      return sendJSON(res, 200, rows);
    }
    if (req.method === "POST") {
      const body = JSON.parse((await readBody(req)) || "{}");
      if (!body.name || !body.target_amount)
        return sendJSON(res, 400, { error: "name and target_amount required" });
      const row = await sbInsert("fin_goals", {
        name: String(body.name).slice(0, 100),
        target_amount: Number(body.target_amount),
        current_amount: Number(body.current_amount || 0),
        target_date: body.target_date || null,
        monthly_contribution: Number(body.monthly_contribution || 0),
        priority: String(body.priority || "normal"),
        icon: String(body.icon || "🎯"),
        notes: body.notes ? String(body.notes).slice(0, 300) : null,
      });
      return sendJSON(res, 201, row);
    }
    if (req.method === "PATCH") {
      const id = url.searchParams.get("id");
      if (!id) return sendJSON(res, 400, { error: "id required" });
      const body = JSON.parse((await readBody(req)) || "{}");
      const patch = {};
      if (body.current_amount !== undefined) patch.current_amount = Number(body.current_amount);
      if (body.name !== undefined) patch.name = String(body.name).slice(0, 100);
      if (body.target_amount !== undefined) patch.target_amount = Number(body.target_amount);
      if (body.monthly_contribution !== undefined)
        patch.monthly_contribution = Number(body.monthly_contribution);
      if (body.priority !== undefined) patch.priority = String(body.priority);
      const updated = await sbPatch("fin_goals", "id", id, patch);
      return sendJSON(res, 200, updated);
    }
    if (req.method === "DELETE") {
      const id = url.searchParams.get("id");
      if (!id) return sendJSON(res, 400, { error: "id required" });
      await sbDelete("fin_goals", "id", id);
      return sendJSON(res, 200, { ok: true });
    }
  }

  // ── Portfolio ─────────────────────────────────────────────────────────────
  if (sub === "portfolio") {
    if (req.method === "GET") {
      const rows = await sbQuery("fin_portfolio", {});
      // Enrich with live prices from Yahoo Finance where ticker is available
      const tickers = rows.filter((r) => r.ticker).map((r) => r.ticker);
      let priceMap = {};
      if (tickers.length > 0) {
        try {
          const yf = await fetchJSON(
            `https://query1.finance.yahoo.com/v7/finance/quote?symbols=${encodeURIComponent(tickers.join(","))}`,
            { headers: { "User-Agent": "Mozilla/5.0 (nexora-hub)" } },
          );
          (yf?.quoteResponse?.result || []).forEach((q) => {
            priceMap[q.symbol] = {
              price: q.regularMarketPrice || null,
              pct: q.regularMarketChangePercent || 0,
              currency: q.currency || "EUR",
            };
          });
        } catch (_) {}
      }
      const enriched = rows.map((r) => {
        const live = r.ticker ? priceMap[r.ticker] : null;
        const currentPrice = live?.price ?? r.avg_price;
        const invested = Number(r.quantity) * Number(r.avg_price);
        const currentValue = Number(r.quantity) * currentPrice;
        const pnl = currentValue - invested;
        const pnlPct = invested > 0 ? (pnl / invested) * 100 : 0;
        return {
          ...r,
          livePrice: live?.price,
          dayPct: live?.pct,
          currentValue,
          pnl,
          pnlPct,
          liveData: !!live?.price,
        };
      });
      return sendJSON(res, 200, enriched);
    }
    if (req.method === "POST") {
      const body = JSON.parse((await readBody(req)) || "{}");
      if (!body.name || !body.avg_price)
        return sendJSON(res, 400, { error: "name and avg_price required" });
      const row = await sbInsert("fin_portfolio", {
        name: String(body.name).slice(0, 100),
        ticker: body.ticker ? String(body.ticker).toUpperCase().slice(0, 20) : null,
        isin: body.isin ? String(body.isin).slice(0, 20) : null,
        quantity: Number(body.quantity || 1),
        avg_price: Number(body.avg_price),
        purchase_date: body.purchase_date || null,
        currency: String(body.currency || "EUR"),
        broker: body.broker ? String(body.broker).slice(0, 50) : null,
        asset_type: String(body.asset_type || "etf"),
        notes: body.notes ? String(body.notes).slice(0, 300) : null,
      });
      return sendJSON(res, 201, row);
    }
    if (req.method === "DELETE") {
      const id = url.searchParams.get("id");
      if (!id) return sendJSON(res, 400, { error: "id required" });
      await sbDelete("fin_portfolio", "id", id);
      return sendJSON(res, 200, { ok: true });
    }
  }

  // ── Profile ───────────────────────────────────────────────────────────────
  if (sub === "profile") {
    if (req.method === "GET") {
      const rows = await sbQuery("fin_profile", {});
      return sendJSON(res, 200, Object.fromEntries(rows.map((r) => [r.key, r.value])));
    }
    if (req.method === "POST") {
      const body = JSON.parse((await readBody(req)) || "{}");
      const results = await Promise.all(
        Object.entries(body).map(([key, value]) =>
          fetch(`${SB_URL}/rest/v1/fin_profile?key=eq.${encodeURIComponent(key)}`, {
            method: "PATCH",
            headers: { ...SB_HEADERS, Prefer: "return=representation" },
            body: JSON.stringify({
              value: String(value ?? ""),
              updated_at: new Date().toISOString(),
            }),
          }).then((r) => r.ok),
        ),
      );
      return sendJSON(res, 200, { ok: true, updated: results.filter(Boolean).length });
    }
  }

  // ── AI context for Finance ────────────────────────────────────────────────
  if (sub === "ai-context" && req.method === "GET") {
    const monthYear = currentMonthYear();
    const [incomes, txAll, goals, portfolio, profile] = await Promise.all([
      sbQuery("fin_incomes", {}),
      sbQuery("fin_transactions", {}),
      sbQuery("fin_goals", {}),
      sbQuery("fin_portfolio", {}),
      sbQuery("fin_profile", {}),
    ]);
    const monthTx = txAll.filter((t) => (t.date || "").startsWith(monthYear));
    const profileMap = Object.fromEntries(profile.map((p) => [p.key, p.value]));
    const recurringIncome = incomes
      .filter((i) => i.recurring)
      .reduce((s, i) => {
        const a = Number(i.amount);
        if (i.frequency === "monthly") return s + a;
        if (i.frequency === "weekly") return s + a * 4.33;
        if (i.frequency === "yearly") return s + a / 12;
        return s + a;
      }, 0);
    const monthExpenses = monthTx
      .filter((t) => t.type === "expense")
      .reduce((s, t) => s + Number(t.amount), 0);
    const context = [
      `Financial context for ${monthYear}:`,
      `Monthly income (recurring): €${recurringIncome.toFixed(2)}`,
      `Month expenses so far: €${monthExpenses.toFixed(2)}`,
      `Net savings estimate: €${(recurringIncome - monthExpenses).toFixed(2)}`,
      incomes.length > 0
        ? `Income sources: ${incomes.map((i) => `${i.source} €${i.amount}/${i.frequency}`).join(", ")}`
        : "No income sources registered.",
      goals.length > 0
        ? `Goals: ${goals.map((g) => `${g.name} (€${g.current_amount}/€${g.target_amount})`).join(", ")}`
        : "No savings goals.",
      portfolio.length > 0
        ? `Portfolio positions: ${portfolio.map((p) => `${p.name} (${p.ticker || "—"}) qty:${p.quantity} @ €${p.avg_price}`).join(", ")}`
        : "No portfolio positions.",
      `Investment horizon: ${profileMap.investment_horizon || "not set"}`,
      `Risk tolerance: ${profileMap.risk_tolerance || "not set"}`,
      monthTx.length > 0
        ? `Recent transactions (${monthYear}): ${monthTx
            .slice(0, 10)
            .map((t) => `${t.type} €${t.amount} ${t.category} — ${t.description}`)
            .join(" | ")}`
        : "No transactions this month.",
      "IMPORTANT: You are a financial education assistant, not a licensed financial advisor. Always explain that the user is responsible for their own financial decisions.",
    ].join("\n");
    return sendJSON(res, 200, { context, month: monthYear });
  }

  return sendJSON(res, 404, { error: "Finance endpoint not found" });
}

function currentMonthYear() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

// ══════════════════════════════════════════════════════════════════════════════
// INTELLIGENCE API — Personal Global Intelligence Center
// ══════════════════════════════════════════════════════════════════════════════

// ── Intelligence RSS feed catalog ────────────────────────────────────────────
const INTEL_FEEDS = {
  world: [
    { url: "https://feeds.bbci.co.uk/news/world/rss.xml", source: "BBC World", lang: "en" },
    { url: "https://rss.dw.com/rdf/rss-en-all", source: "Deutsche Welle", lang: "en" },
    { url: "https://www.france24.com/en/rss", source: "France 24", lang: "en" },
  ],
  europe: [
    { url: "https://feeds.bbci.co.uk/news/world/europe/rss.xml", source: "BBC Europe", lang: "en" },
    { url: "https://www.france24.com/en/europe/rss", source: "France 24 Europe", lang: "en" },
  ],
  algeria: [
    { url: "https://www.aps.dz/en/feed/", source: "APS Algeria (Official)", lang: "en" },
    { url: "https://feeds.bbci.co.uk/news/world/africa/rss.xml", source: "BBC Africa", lang: "en" },
    { url: "https://rss.dw.com/rdf/rss-en-africa", source: "Deutsche Welle Africa", lang: "en" },
  ],
  ukraine: [
    {
      url: "https://www.ukrinform.net/rss/block-lastnews",
      source: "Ukrinform (Official)",
      lang: "en",
    },
    { url: "https://feeds.bbci.co.uk/news/world/europe/rss.xml", source: "BBC Europe", lang: "en" },
  ],
  nl: [
    { url: "https://www.dutchnews.nl/feed/", source: "DutchNews.nl", lang: "en" },
    { url: "https://feeds.bbci.co.uk/news/world/europe/rss.xml", source: "BBC Europe", lang: "en" },
  ],
  tech: [
    { url: "https://hnrss.org/frontpage", source: "Hacker News", lang: "en" },
    {
      url: "https://feeds.bbci.co.uk/news/technology/rss.xml",
      source: "BBC Technology",
      lang: "en",
    },
    { url: "https://techcrunch.com/feed/", source: "TechCrunch", lang: "en" },
    { url: "https://feeds.feedburner.com/venturebeat/SZYF", source: "VentureBeat AI", lang: "en" },
  ],
  business: [
    { url: "https://feeds.bbci.co.uk/news/business/rss.xml", source: "BBC Business", lang: "en" },
    { url: "https://feeds.bbci.co.uk/news/world/rss.xml", source: "BBC World", lang: "en" },
  ],
};

// ── Simple in-memory cache for Intel feeds ────────────────────────────────────
const INTEL_CACHE = {};
const INTEL_TTL = 15 * 60 * 1000; // 15 minutes

async function fetchIntelFeed(feedDef) {
  const cacheKey = feedDef.url;
  const cached = INTEL_CACHE[cacheKey];
  if (cached && Date.now() - cached.at < INTEL_TTL) return cached.items;
  try {
    const xml = await fetchText(feedDef.url, {
      headers: { "User-Agent": "nexora-intel/1.0 (intelligence aggregator)" },
    });
    const items = parseRSS(xml)
      .slice(0, 15)
      .map((i) => ({
        title: i.title,
        summary: (i.description || "").slice(0, 300),
        link: i.link,
        pubDate: i.pubDate,
        source: feedDef.source,
        lang: feedDef.lang,
      }));
    INTEL_CACHE[cacheKey] = { at: Date.now(), items };
    return items;
  } catch (_) {
    return [];
  }
}

async function fetchIntelCategory(cat) {
  const feeds = INTEL_FEEDS[cat] || [];
  const results = await Promise.allSettled(feeds.map(fetchIntelFeed));
  const all = results.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
  // Deduplicate by title similarity and sort by pubDate desc
  const seen = new Set();
  return all
    .filter((a) => {
      const key = a.title.slice(0, 60).toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => {
      const da = a.pubDate ? new Date(a.pubDate).getTime() : 0;
      const db = b.pubDate ? new Date(b.pubDate).getTime() : 0;
      return db - da;
    });
}

// ── Market data with multiple fallbacks ──────────────────────────────────────
const MARKET_CACHE = { data: null, at: 0 };
const MARKET_TTL = 10 * 60 * 1000; // 10 minutes

async function fetchMarketData() {
  if (MARKET_CACHE.data && Date.now() - MARKET_CACHE.at < MARKET_TTL) {
    return MARKET_CACHE.data;
  }

  const result = {
    fetchedAt: new Date().toISOString(),
    crypto: [],
    fx: [],
    indices: [],
    etfs: [],
    sources: [],
  };

  // CoinGecko — crypto (free, no auth)
  try {
    const cg = await fetchJSON(
      "https://api.coingecko.com/api/v3/simple/price?ids=bitcoin,ethereum&vs_currencies=usd,eur&include_24hr_change=true&include_last_updated_at=true",
      { headers: { "User-Agent": "nexora-intel/1.0" } },
    );
    if (cg?.bitcoin) {
      result.crypto.push({
        symbol: "BTC",
        name: "Bitcoin",
        priceUsd: cg.bitcoin.usd,
        priceEur: cg.bitcoin.eur,
        change24h: cg.bitcoin.usd_24h_change,
        source: "CoinGecko",
        status: "live",
      });
    }
    if (cg?.ethereum) {
      result.crypto.push({
        symbol: "ETH",
        name: "Ethereum",
        priceUsd: cg.ethereum.usd,
        priceEur: cg.ethereum.eur,
        change24h: cg.ethereum.usd_24h_change,
        source: "CoinGecko",
        status: "live",
      });
    }
    result.sources.push("CoinGecko");
  } catch (_) {}

  // ExchangeRate-API — FX rates (free, no auth)
  try {
    const fx = await fetchJSON("https://open.er-api.com/v6/latest/EUR", {
      headers: { "User-Agent": "nexora-intel/1.0" },
    });
    if (fx?.rates) {
      const pairs = [
        { pair: "EUR/USD", base: "EUR", quote: "USD", rate: fx.rates.USD },
        { pair: "EUR/GBP", base: "EUR", quote: "GBP", rate: fx.rates.GBP },
        { pair: "EUR/CHF", base: "EUR", quote: "CHF", rate: fx.rates.CHF },
        { pair: "EUR/JPY", base: "EUR", quote: "JPY", rate: fx.rates.JPY },
      ];
      result.fx = pairs.filter((p) => p.rate != null);
      result.sources.push("ExchangeRate-API");
    }
  } catch (_) {}

  // Stooq — stock indices via CSV (free, no auth) — SPY, QQQ as S&P500/Nasdaq proxy
  const STOOQ_INDICES = [
    { symbol: "^SPX", name: "S&P 500" },
    { symbol: "^NDX", name: "Nasdaq 100" },
    { symbol: "^DJI", name: "Dow Jones" },
    { symbol: "^SX5E", name: "STOXX Europe 600" },
    { symbol: "^DAX", name: "DAX" },
    { symbol: "^AEX", name: "AEX" },
    { symbol: "^FTSE", name: "FTSE 100" },
    { symbol: "^CAC", name: "CAC 40" },
  ];
  const stooqResults = await Promise.allSettled(
    STOOQ_INDICES.map(async ({ symbol, name }) => {
      const encoded = encodeURIComponent(symbol.toLowerCase());
      const csv = await fetchText(`https://stooq.com/q/d/l/?s=${encoded}&i=d`, {
        headers: { "User-Agent": "nexora-intel/1.0" },
      });
      const lines = csv.trim().split("\n");
      if (lines.length < 2) throw new Error("no data");
      const last = lines[lines.length - 1].split(",");
      const prev = lines.length >= 3 ? lines[lines.length - 2].split(",") : null;
      const close = parseFloat(last[4]); // Date,Open,High,Low,Close
      const prevClose = prev ? parseFloat(prev[4]) : null;
      const change = prevClose ? ((close - prevClose) / prevClose) * 100 : null;
      return {
        symbol: symbol.replace("^", ""),
        name,
        close,
        change,
        date: last[0],
        source: "Stooq",
        status: "delayed",
      };
    }),
  );
  const goodIndices = stooqResults
    .filter((r) => r.status === "fulfilled" && !isNaN(r.value.close))
    .map((r) => r.value);
  if (goodIndices.length > 0) {
    result.indices = goodIndices;
    result.sources.push("Stooq");
  }

  // Yahoo Finance v8 — ETF watchlist (try alternative endpoint)
  const ETF_SYMBOLS = ["VWRL.AS", "IWDA.AS", "EUNL.DE", "VTI", "CSPX.AS"];
  try {
    const yahooJson = await fetchJSON(
      `https://query2.finance.yahoo.com/v8/finance/spark?symbols=${ETF_SYMBOLS.join(",")}&range=1d&interval=1d`,
      {
        headers: {
          "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
        },
      },
    );
    const sparkResult = yahooJson?.spark?.result || [];
    const etfs = sparkResult
      .filter((r) => r?.response?.[0])
      .map((r) => {
        const resp = r.response[0];
        const meta = resp.meta || {};
        return {
          symbol: meta.symbol || r.symbol,
          currency: meta.currency || "EUR",
          close: meta.regularMarketPrice || meta.previousClose || null,
          prevClose: meta.chartPreviousClose || meta.previousClose || null,
          change:
            meta.regularMarketPrice && meta.chartPreviousClose
              ? ((meta.regularMarketPrice - meta.chartPreviousClose) / meta.chartPreviousClose) *
                100
              : null,
          status: meta.regularMarketPrice ? "live" : "delayed",
          source: "Yahoo Finance",
        };
      });
    if (etfs.length > 0) {
      result.etfs = etfs;
      result.sources.push("Yahoo Finance");
    }
  } catch (_) {
    // ETF data unavailable — show placeholder with clear status
    result.etfs = ETF_SYMBOLS.map((s) => ({
      symbol: s,
      close: null,
      change: null,
      status: "unavailable",
      source: "Yahoo Finance (unavailable)",
      currency: "EUR",
    }));
  }

  MARKET_CACHE.data = result;
  MARKET_CACHE.at = Date.now();
  return result;
}

// ── Main Intelligence API handler ─────────────────────────────────────────────
async function handleIntelAPI(req, res, url) {
  const sub = url.pathname.replace("/api/intel/", "");

  // GET /api/intel/feeds?cat=world|algeria|ukraine|nl|tech|europe|business
  if (sub === "feeds" && req.method === "GET") {
    const cat = url.searchParams.get("cat") || "world";
    const limit = parseInt(url.searchParams.get("limit") || "20", 10);
    try {
      const articles = await fetchIntelCategory(cat);
      const feeds = INTEL_FEEDS[cat] || [];
      return sendJSON(res, 200, {
        cat,
        articles: articles.slice(0, limit),
        total: articles.length,
        sources: feeds.map((f) => f.source),
        fetchedAt: new Date().toISOString(),
      });
    } catch (err) {
      return sendJSON(res, 200, {
        cat,
        articles: [],
        total: 0,
        sources: [],
        error: err.message,
        fetchedAt: new Date().toISOString(),
      });
    }
  }

  // GET /api/intel/markets — comprehensive market data
  if (sub === "markets" && req.method === "GET") {
    try {
      const data = await fetchMarketData();
      return sendJSON(res, 200, data);
    } catch (err) {
      return sendJSON(res, 200, {
        crypto: [],
        fx: [],
        indices: [],
        etfs: [],
        error: err.message,
        fetchedAt: new Date().toISOString(),
      });
    }
  }

  // GET /api/intel/overview — top stories from all categories for dashboard
  if (sub === "overview" && req.method === "GET") {
    try {
      const [world, tech, nl, markets] = await Promise.allSettled([
        fetchIntelCategory("world"),
        fetchIntelCategory("tech"),
        fetchIntelCategory("nl"),
        fetchMarketData(),
      ]);
      const worldArticles = world.status === "fulfilled" ? world.value.slice(0, 3) : [];
      const techArticles = tech.status === "fulfilled" ? tech.value.slice(0, 2) : [];
      const nlArticles = nl.status === "fulfilled" ? nl.value.slice(0, 2) : [];
      return sendJSON(res, 200, {
        briefing: [...worldArticles, ...nlArticles, ...techArticles],
        markets: markets.status === "fulfilled" ? markets.value : null,
        fetchedAt: new Date().toISOString(),
      });
    } catch (err) {
      return sendJSON(res, 200, { briefing: [], markets: null, error: err.message });
    }
  }

  // GET /api/intel/immigration — official immigration updates
  if (sub === "immigration" && req.method === "GET") {
    try {
      // Filter DutchNews for immigration-related articles
      const articles = await fetchIntelCategory("nl");
      const keywords = [
        "immigrat",
        "asylum",
        "ind ",
        "temporar",
        "protect",
        "visa",
        "residence",
        "permit",
        "refugee",
        "ukraine",
        "status",
        "verblijf",
      ];
      const filtered = articles.filter((a) => {
        const text = (a.title + " " + a.summary).toLowerCase();
        return keywords.some((kw) => text.includes(kw));
      });
      return sendJSON(res, 200, {
        articles: filtered.slice(0, 10),
        official_sources: [
          { name: "IND - Immigration and Naturalisation Service", url: "https://ind.nl/en" },
          {
            name: "Rijksoverheid.nl - Immigration",
            url: "https://www.rijksoverheid.nl/onderwerpen/immigratie",
          },
          {
            name: "EU Temporary Protection (European Commission)",
            url: "https://home-affairs.ec.europa.eu/policies/migration-and-asylum/common-european-asylum-system/temporary-protection_en",
          },
          {
            name: "EUR-Lex - Council Decision 2022/382",
            url: "https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:32022D0382",
          },
        ],
        fetchedAt: new Date().toISOString(),
      });
    } catch (err) {
      return sendJSON(res, 200, { articles: [], official_sources: [], error: err.message });
    }
  }

  // GET /api/intel/saved — list saved articles (Supabase)
  if (sub === "saved" && req.method === "GET") {
    try {
      const rows = await sbQuery("intel_saved", {});
      return sendJSON(res, 200, rows);
    } catch (_) {
      return sendJSON(res, 200, []);
    }
  }

  // POST /api/intel/saved — save article
  if (sub === "saved" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}");
    try {
      const row = await sbInsert("intel_saved", {
        title: body.title || "",
        url: body.url || "",
        source: body.source || "",
        summary: body.summary || "",
        category: body.category || "world",
        saved_at: new Date().toISOString(),
      });
      return sendJSON(res, 200, row);
    } catch (err) {
      return sendJSON(res, 500, { error: err.message });
    }
  }

  // DELETE /api/intel/saved?id=
  if (sub === "saved" && req.method === "DELETE") {
    const id = url.searchParams.get("id");
    try {
      if (id) await sbDelete("intel_saved", "id", id);
      return sendJSON(res, 200, { ok: true });
    } catch (err) {
      return sendJSON(res, 500, { error: err.message });
    }
  }

  // GET /api/intel/watchlists — list watchlists
  if (sub === "watchlists" && req.method === "GET") {
    try {
      const rows = await sbQuery("intel_watchlists", {});
      return sendJSON(res, 200, rows);
    } catch (_) {
      return sendJSON(res, 200, []);
    }
  }

  // POST /api/intel/watchlists — create watchlist
  if (sub === "watchlists" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}");
    try {
      const row = await sbInsert("intel_watchlists", {
        name: body.name || "My Watchlist",
        keywords: body.keywords || "",
        category: body.category || "world",
        icon: body.icon || "📡",
        active: true,
      });
      return sendJSON(res, 200, row);
    } catch (err) {
      return sendJSON(res, 500, { error: err.message });
    }
  }

  // DELETE /api/intel/watchlists?id=
  if (sub === "watchlists" && req.method === "DELETE") {
    const id = url.searchParams.get("id");
    try {
      if (id) await sbDelete("intel_watchlists", "id", id);
      return sendJSON(res, 200, { ok: true });
    } catch (err) {
      return sendJSON(res, 500, { error: err.message });
    }
  }

  return sendJSON(res, 404, { error: "Intel route not found" });
}

const server = http.createServer(requestHandler);

export default requestHandler;

if (!IS_VERCEL) {
  server.listen(PORT, "0.0.0.0", () => {
    console.log(`[nexora-hub] listening on 0.0.0.0:${PORT}`);
  });
}
