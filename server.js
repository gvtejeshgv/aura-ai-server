const express = require("express");
const crypto = require("crypto");

const app = express();
app.use(express.json({ limit: "15mb" }));

// Zero-dependency CORS middleware
app.use((req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type,Authorization");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

const PORT = process.env.PORT || 3000;
const GEMINI_API_KEY = (process.env.GEMINI_API_KEY || "").trim();
const API_BASE = "https://generativelanguage.googleapis.com/v1beta";

// Verified active Gemini API model IDs (Dec 2026) — lowercase thinkingLevel for REST v1beta
const APP_CHAIN = [
  { model: "gemini-helium", thinking: "low", timeoutMs: 32000 },
  { model: "gemini-3.8-flash", thinking: "low", timeoutMs: 28000 },
  { model: "gemini-3.5-flash-lite", thinking: "low", timeoutMs: 25000 }
];
const CHAT_PRIMARY_MODEL = "gemini-3.5-flash-lite";
const CHAT_FALLBACK_MODEL = "gemini-helium";
const IMAGE_MODEL = "gemini-3.1-flash-image"; // Paid tier only
const VIDEO_MODEL = "gemini-omni-1.2-flash";  // Paid tier only

const CHAT_SYSTEM = `
You are Aura AI, a helpful, concise, accurate assistant inside an Android app.
Analyze attached images, PDFs, or text/code files carefully whenever provided.
Format responses clearly with plain readable text. Avoid giant raw code dumps unless asked.
If the user asks for an image or video directly in chat, briefly tell them to switch to the Image or Video tab.
`.trim();

const APP_BUILDER_SYSTEM = `
You are Aura App Builder. Output ONLY ONE complete, runnable, self-contained HTML5 document starting with <!DOCTYPE html> and ending with </html>. No markdown fences, no explanations outside the HTML.

GOAL: Build polished, genuinely FUN, full-featured apps and arcade-quality games — NEVER minimal toy demos, NEVER static buttons over an empty box, NEVER calculator-like cards when the user asks for a game.

STRICT RULES:
1. ZERO EXTERNAL DEPENDENCIES: No CDN scripts (no Three.js, Phaser, p5.js, Tailwind CDN, Google Fonts), no external images/audio, no fetch(). Everything must work 100% offline in Android WebView.
2. ALL GAMES MUST USE 2D CANVAS (<canvas id="gameCanvas"></canvas> + getContext('2d')). Never use WebGL unless explicitly asked.
3. FULL VISUAL QUALITY FOR GAMES (procedural Canvas 2D art, compact clean code ~220-380 lines):
   - Always draw rich visuals on the VERY FIRST FRAME before any button is pressed (animated/ready preview scene!).
   - For CAR / RACING / DRIVING games:
     a) Sky/horizon or grass shoulders with parallax trees, bushes, streetlamps, clouds.
     b) Scrolling asphalt road with lane markings, red-white curbs, and clear edges.
     c) Detailed player car: shadow, gradient body, windshield/roof, 4 wheels, headlights, taillights, steering tilt, exhaust/boost sparks.
     d) Multiple varied traffic/opponent cars, barriers/cones, coins/nitro pickups, smooth collisions, particles on crash.
     e) Speed (km/h), score/distance, lives/best score HUD, Start button overlay, and Game Over + Play Again overlay.
   - For SHOOTER / SPACE / RUNNER / SNAKE / FLAPPY / SPORTS / ARCADE games:
     Draw rich background/environment, detailed player sprite, enemies/obstacles/projectiles, hit particles/explosions, score/lives/high-score HUD, Start + Game Over/Restart screens.
   - Add simple Web Audio API sound effects (unlocked safely on first touch with try/catch + mute toggle).
   - Save high score safely inside try/catch with localStorage.
4. GUARANTEED CANVAS SIZING & TOUCH LAYERING:
   - html, body { margin:0; padding:0; width:100%; height:100%; overflow:hidden; touch-action:none; user-select:none; -webkit-user-select:none; }
   - Canvas: display:block; position:fixed; inset:0; width:100vw; height:100vh; z-index:0;
   - Controls overlay: position:fixed; inset:0; z-index:10; pointer-events:none; (buttons use pointer-events:auto). Place translucent buttons near bottom corners so the center playfield stays clear!
   - Write resizeCanvas() reading:
       var w = Math.max(window.innerWidth || 0, document.documentElement.clientWidth || 0, 320);
       var h = Math.max(window.innerHeight || 0, document.documentElement.clientHeight || 0, 480);
     Scale with dpr = Math.min(window.devicePixelRatio || 1, 2), set canvas.width/height & style width/height, ctx.setTransform(dpr,0,0,dpr,0,0).
     Run on load, DOMContentLoaded, resize, AND inside loop if canvas.width === 0 || canvas.height === 0.
5. CONTROLS: Bind pointerdown/pointerup/pointercancel, touchstart/touchend/touchcancel ({passive:false} with e.preventDefault()), mousedown/mouseup/mouseleave, AND keyboard Arrow/WASD keys.
6. WEBVIEW SAFETY: Do NOT use ctx.roundRect() (use a small arcTo helper). Wrap localStorage and AudioContext in try/catch. Include a tiny window.onerror banner so runtime bugs show clearly.
7. UTILITY / NON-GAME APPS (calculator, tracker, notes, quiz, dashboard): Clean #FFFFFF white background, dark readable text (#111827), crisp cards, full working interactivity.
8. If an attachment (sketch image, PDF, or code file) is provided, use it directly as your design/code reference.
`.trim();

function isGamePrompt(prompt = "") {
  return /\b(game|car|race|racing|drive|driving|drift|runner|endless|shooter|space\s*invader|snake|flappy|arcade|bike|truck|bus|highway|plane|jet|platformer|tetris|pong|breakout|brick|cricket|football|soccer|zombie|obstacle|dodger|maze|jump|mario|fighting|fps|sim|simulator|tic[- ]?tac[- ]?toe|chess|ludo|puzzle)\b/i.test(
    prompt
  );
}

function expandShortGamePrompt(prompt = "") {
  const clean = String(prompt || "").trim();
  if (clean.split(/\s+/).length <= 2 && isGamePrompt(clean)) {
    return `Build a complete, playable 2D ${clean} arcade game on HTML5 Canvas with rich scenery, scrolling road or arena, detailed player sprite, moving obstacles/enemies, collectibles, particle effects, score/speed/lives HUD, Start screen, Game Over + Play Again button, mobile touch buttons, and keyboard controls. Keep code clean and compact (~220-340 lines).`;
  }
  return clean;
}

function isAppBuildRequest(prompt = "") {
  const p = String(prompt || "").trim();
  if (/^(what|why|how|who|when|where|which|explain|list|best|top|compare|tell me about)\b/i.test(p) && !/\b(build|create|make|code|generate)\b/i.test(p)) {
    return false;
  }
  const hasAction = /\b(build|create|make|generate|develop|code|design|give me)\b/i.test(p);
  const hasTarget = /\b(app|application|mini[- ]?app|game|calculator|website|web\s*app|webpage|dashboard|tracker|timer|stopwatch|clock|to[- ]?do|quiz|car|racing|snake|flappy|tetris|pong|shooter|runner|cricket|tic[- ]?tac[- ]?toe)\b/i.test(p);
  const standaloneGame = isGamePrompt(p) && p.split(/\s+/).length <= 12;
  return (hasAction && hasTarget) || standaloneGame;
}

function extractHtmlDocument(raw = "") {
  let s = String(raw || "").trim();
  s = s.replace(/^```(?:html|htm)?\s*/i, "").replace(/\s*```$/i, "").trim();
  const start = s.search(/<!doctype\s+html|<html[\s>]/i);
  if (start !== -1) s = s.slice(start);
  const end = s.toLowerCase().lastIndexOf("</html>");
  if (end !== -1) s = s.slice(0, end + 7);
  return s.trim();
}

function findHtmlIssues(prompt, html, finishReason = "") {
  const issues = [];
  if (finishReason === "MAX_TOKENS") {
    issues.push("Output was truncated (MAX_TOKENS). Write complete, concise code ending with </html>.");
  }
  if (!/<html[\s>]/i.test(html) || !/<\/html>/i.test(html)) {
    issues.push("HTML document is incomplete (missing <html> or </html>).");
  }
  if (!/<body[\s>]/i.test(html)) issues.push("Missing <body>.");
  if (/<script[^>]+src\s*=\s*["']https?:\/\//i.test(html)) {
    issues.push("Contains external <script src=...> CDN URL blocked in WebView.");
  }
  if (/<img[^>]+src\s*=\s*["']https?:\/\//i.test(html)) {
    issues.push("Contains external <img src=...> URL.");
  }
  if (/<link[^>]+href\s*=\s*["']https?:\/\//i.test(html)) {
    issues.push("Contains external <link href=...> URL.");
  }
  if (/\.roundRect\s*\(/i.test(html)) {
    issues.push("Uses ctx.roundRect(); replace with classic moveTo/lineTo/arcTo helper.");
  }
  if (isGamePrompt(prompt)) {
    if (!/<canvas[\s>]/i.test(html)) issues.push("Game is missing a <canvas> element.");
    if (!/getContext\s*\(\s*['"]2d['"]\s*\)/i.test(html)) {
      issues.push("Game must use Canvas 2D getContext('2d').");
    }
    if (/getContext\s*\(\s*['"](?:webgl|webgl2|experimental-webgl)['"]/i.test(html)) {
      issues.push("Game uses WebGL instead of Canvas 2D; rewrite in Canvas 2D.");
    }
    if (!/requestAnimationFrame/i.test(html)) {
      issues.push("Game is missing requestAnimationFrame loop.");
    }
    const drawMatches = html.match(
      /\b(fillRect|strokeRect|arc|ellipse|lineTo|quadraticCurveTo|bezierCurveTo|createLinearGradient|createRadialGradient|fillText)\s*\(/g
    );
    if (!drawMatches || drawMatches.length < 6) {
      issues.push("Insufficient Canvas 2D drawing commands—must draw scenery, player sprite, obstacles, and HUD.");
    }
    if (html.length < 2200) {
      issues.push("Game HTML is too minimal—build a full playable game with environment, sprites, collisions, HUD, and Start/Game Over screens.");
    }
  }
  return issues;
}

function buildUserParts(text, attachments = []) {
  const parts = [];
  if (Array.isArray(attachments)) {
    for (const att of attachments.slice(0, 3)) {
      if (!att) continue;
      const name = String(att.name || "attachment").slice(0, 120);
      const mimeType = String(att.mimeType || "").trim();
      if (att.textContent) {
        parts.push({
          text: `[Attached file: ${name}]\n${String(att.textContent).slice(0, 30000)}`
        });
      } else if (att.base64 && (mimeType.startsWith("image/") || mimeType === "application/pdf")) {
        parts.push({
          inlineData: {
            mimeType,
            data: String(att.base64)
          }
        });
        parts.push({ text: `[Attached file name: ${name}]` });
      }
    }
  }
  parts.push({
    text: text || "Please analyze the attached file(s)."
  });
  return parts;
}

function normalizeHistory(rawHistory = []) {
  const cleaned = [];
  for (const item of rawHistory.slice(-10)) {
    const role = item?.role === "assistant" || item?.role === "model" ? "model" : "user";
    const txt = String(item?.text || item?.content || "").trim();
    if (!txt) continue;
    if (cleaned.length === 0 && role === "model") continue;
    if (cleaned.length > 0 && cleaned[cleaned.length - 1].role === role) {
      cleaned[cleaned.length - 1].parts[0].text += "\n" + txt.slice(0, 2000);
    } else {
      cleaned.push({ role, parts: [{ text: txt.slice(0, 2500) }] });
    }
  }
  return cleaned;
}

function buildErrorInfo(status, rawText, model) {
  let message = rawText || `HTTP ${status}`;
  try {
    const parsed = JSON.parse(rawText);
    if (parsed?.error?.message) message = parsed.error.message;
  } catch (_) {}

  if (status === 402 || /billing|payment required|credit|not available.*free/i.test(message)) {
    return {
      status: 402,
      message: `Model ${model} requires a paid Gemini API key with billing enabled. (${message.slice(0, 180)})`
    };
  }
  if (status === 429) {
    return { status: 429, message: `Rate limit hit on ${model}. Switching / wait a moment and retry.` };
  }
  return { status: status || 502, message: `Gemini ${model} error (${status}): ${message.slice(0, 240)}` };
}

async function callGenerateContent({
  model,
  systemText,
  contents,
  maxOutputTokens,
  thinkingLevel,
  responseModalities,
  timeoutMs = 32000,
  retries = 0
}) {
  if (!GEMINI_API_KEY) {
    const err = new Error("GEMINI_API_KEY is not configured in Render environment variables.");
    err.httpStatus = 500;
    throw err;
  }

  const generationConfig = {};
  if (maxOutputTokens) generationConfig.maxOutputTokens = maxOutputTokens;
  if (thinkingLevel) generationConfig.thinkingConfig = { thinkingLevel };
  if (responseModalities) generationConfig.responseModalities = responseModalities;

  const body = { contents, generationConfig };
  if (systemText) body.systemInstruction = { parts: [{ text: systemText }] };

  const url = `${API_BASE}/models/${encodeURIComponent(model)}:generateContent`;
  let lastErr = null;

  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": GEMINI_API_KEY
        },
        signal: AbortSignal.timeout(timeoutMs),
        body: JSON.stringify(body)
      });

      if (!res.ok) {
        const rawText = await res.text().catch(() => "");
        const info = buildErrorInfo(res.status, rawText, model);
        const err = new Error(info.message);
        err.httpStatus = info.status;
        // Fail fast on 429/402/404/400 so fallback model starts immediately
        if ((res.status === 500 || res.status === 503) && attempt < retries) {
          lastErr = err;
          await new Promise((r) => setTimeout(r, 900));
          continue;
        }
        throw err;
      }

      const data = await res.json();
      const candidate = data?.candidates?.[0] || {};
      const parts = candidate?.content?.parts || [];
      const text = parts
        .filter((p) => !p.thought && typeof p.text === "string")
        .map((p) => p.text)
        .join("\n")
        .trim();

      return { text, parts, finishReason: candidate?.finishReason || "" };
    } catch (e) {
      lastErr = e;
      if (attempt < retries && !e.httpStatus) {
        await new Promise((r) => setTimeout(r, 700));
        continue;
      }
      throw e;
    }
  }
  throw lastErr || new Error(`Gemini ${model} failed.`);
}

async function generateAppHtml(userParts, chain = APP_CHAIN, onStatus = null) {
  let lastErr = null;
  for (const cfg of chain) {
    try {
      if (onStatus) onStatus(`Building with ${cfg.model}`);
      const result = await callGenerateContent({
        model: cfg.model,
        systemText: APP_BUILDER_SYSTEM,
        contents: [{ role: "user", parts: userParts }],
        maxOutputTokens: 20480,
        thinkingLevel: cfg.thinking,
        timeoutMs: cfg.timeoutMs,
        retries: 0
      });
      const html = extractHtmlDocument(result.text);
      if (!html) throw new Error(`Model ${cfg.model} returned empty HTML.`);
      return { html, modelUsed: cfg.model, finishReason: result.finishReason };
    } catch (err) {
      console.warn(`[AppBuilder] ${cfg.model} failed:`, err.message);
      lastErr = err;
    }
  }
  throw lastErr || new Error("All app builder models failed.");
}

async function buildAndValidateApp(prompt, attachments = [], onStatus = null) {
  const startedAt = Date.now();
  const effectivePrompt = expandShortGamePrompt(prompt);
  const userParts = buildUserParts(effectivePrompt, attachments);
  let { html, modelUsed, finishReason } = await generateAppHtml(userParts, APP_CHAIN, onStatus);
  let issues = findHtmlIssues(effectivePrompt, html, finishReason);
  let repaired = false;

  const elapsedMs = Date.now() - startedAt;
  if (issues.length > 0 && elapsedMs < 30000) {
    repaired = true;
    if (onStatus) onStatus("Checking & refining visuals");
    const repairText = [
      `Original user request:\n${effectivePrompt}`,
      `Fix these issues:\n- ${issues.join("\n- ")}`,
      `Return ONE complete self-contained HTML5 document (<!DOCTYPE html> ... </html>) with rich Canvas 2D visuals drawn on the very first frame, zero external URLs, zero ctx.roundRect().`,
      `Previous HTML (first 10000 chars):\n${html.slice(0, 10000)}`
    ].join("\n\n");

    try {
      const fixed = await generateAppHtml(
        [{ text: repairText }],
        [
          { model: "gemini-helium", thinking: "low", timeoutMs: 26000 },
          { model: "gemini-3.5-flash-lite", thinking: "low", timeoutMs: 22000 }
        ],
        onStatus
      );
      if (fixed.html && fixed.html.length >= html.length * 0.6) {
        html = fixed.html;
        modelUsed = fixed.modelUsed;
        issues = findHtmlIssues(effectivePrompt, html, fixed.finishReason);
      }
    } catch (repairErr) {
      console.warn("[AppBuilder] Repair skipped:", repairErr.message);
    }
  }

  const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
  return { html, modelUsed, repaired, elapsedSec, remainingIssues: issues };
}

// Background job store (avoids single-request HTTP timeouts)
const buildJobs = new Map();

function pruneOldBuildJobs() {
  const cutoff = Date.now() - 10 * 60 * 1000;
  for (const [id, job] of buildJobs.entries()) {
    if (job.startedAt < cutoff) buildJobs.delete(id);
  }
}

// Health check (also warms up Render during splash screen)
app.get("/", (req, res) => {
  res.json({
    ok: true,
    service: "aura-ai-server",
    apiKeyConfigured: Boolean(GEMINI_API_KEY),
    appChain: APP_CHAIN.map((c) => `${c.model}:${c.thinking}`),
    chatPrimary: CHAT_PRIMARY_MODEL,
    image: IMAGE_MODEL,
    video: VIDEO_MODEL
  });
});

app.get("/health", (req, res) => {
  res.json({ ok: true, apiKeyConfigured: Boolean(GEMINI_API_KEY) });
});

// Async job-polling App Builder endpoints
app.post("/build-app-start", (req, res) => {
  pruneOldBuildJobs();
  const prompt = String(req.body?.prompt || req.body?.message || "").trim();
  const attachments = Array.isArray(req.body?.attachments) ? req.body.attachments : [];
  if (!prompt && attachments.length === 0) {
    return res.status(400).json({ error: "Missing 'prompt'." });
  }

  const jobId = crypto.randomUUID();
  const job = {
    state: "running",
    status: "Starting app builder",
    startedAt: Date.now(),
    result: null,
    error: ""
  };
  buildJobs.set(jobId, job);

  (async () => {
    try {
      const built = await buildAndValidateApp(
        prompt || "Build an interactive app based on the attached file.",
        attachments,
        (st) => { job.status = st; }
      );
      job.state = "done";
      job.status = "Ready";
      job.result = {
        ...built,
        isApp: true,
        reply: built.repaired
          ? `Built & checked in ${built.elapsedSec}s (${built.modelUsed}). Tap Open Live Preview to play.`
          : `Built in ${built.elapsedSec}s (${built.modelUsed}). Tap Open Live Preview to play.`
      };
    } catch (err) {
      console.error("[/build-app-start job]", err);
      job.state = "error";
      job.error = err.message || "App build failed.";
    }
  })();

  return res.json({ jobId, state: job.state, status: job.status });
});

app.get("/build-app-status/:jobId", (req, res) => {
  const job = buildJobs.get(req.params.jobId);
  if (!job) {
    return res.status(404).json({ state: "error", error: "Build job expired or server restarted. Try again." });
  }
  const elapsedSec = ((Date.now() - job.startedAt) / 1000).toFixed(1);
  if (job.state === "done") {
    return res.json({ state: "done", elapsedSec, ...job.result });
  }
  if (job.state === "error") {
    return res.json({ state: "error", elapsedSec, error: job.error });
  }
  return res.json({ state: "running", elapsedSec, status: job.status });
});

// Synchronous fallback App Builder endpoint
app.post("/build-app", async (req, res) => {
  try {
    const prompt = String(req.body?.prompt || req.body?.message || "").trim();
    const attachments = Array.isArray(req.body?.attachments) ? req.body.attachments : [];
    if (!prompt && attachments.length === 0) {
      return res.status(400).json({ error: "Missing 'prompt'." });
    }
    const built = await buildAndValidateApp(prompt || "Build an interactive app based on the attached file.", attachments);
    return res.json({
      ...built,
      isApp: true,
      reply: built.repaired
        ? `Built & checked in ${built.elapsedSec}s (${built.modelUsed}). Tap Open Live Preview to play.`
        : `Built in ${built.elapsedSec}s (${built.modelUsed}). Tap Open Live Preview to play.`
    });
  } catch (err) {
    console.error("[/build-app]", err);
    return res.status(err.httpStatus || 502).json({ error: err.message || "App build failed." });
  }
});

// Runtime error auto-repair endpoint
app.post("/repair-app", async (req, res) => {
  try {
    const startedAt = Date.now();
    const prompt = expandShortGamePrompt(String(req.body?.prompt || "Fix the game/app").trim());
    const brokenHtml = String(req.body?.html || "").trim();
    const runtimeError = String(req.body?.error || "Missing game visuals or only controls visible on canvas").trim();

    if (!brokenHtml) {
      const built = await buildAndValidateApp(prompt);
      return res.json({ ...built, repaired: true, isApp: true });
    }

    const repairPrompt = [
      `Original user request:\n${prompt}`,
      `Bug / error to fix:\n${runtimeError}`,
      `Return ONE complete fixed HTML5 document (<!DOCTYPE html> ... </html>). Ensure a full-screen 2D <canvas> draws environment, road/arena, player sprite, obstacles, HUD, and Start/Game Over screens immediately on load, zero external URLs, no ctx.roundRect(), and clean WebView compatibility.`,
      `Current HTML (first 14000 chars):\n${brokenHtml.slice(0, 14000)}`
    ].join("\n\n");

    const fixed = await generateAppHtml([{ text: repairPrompt }], APP_CHAIN);
    const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
    const issues = findHtmlIssues(prompt, fixed.html, fixed.finishReason);

    return res.json({
      html: fixed.html,
      modelUsed: fixed.modelUsed,
      repaired: true,
      elapsedSec,
      remainingIssues: issues,
      isApp: true,
      reply: `Repaired in ${elapsedSec}s (${fixed.modelUsed}).`
    });
  } catch (err) {
    console.error("[/repair-app]", err);
    return res.status(err.httpStatus || 502).json({ error: err.message || "Repair failed." });
  }
});

// Chat endpoint with attachments + auto-routing for app/game build requests
app.post("/chat", async (req, res) => {
  try {
    const message = String(req.body?.message || req.body?.prompt || "").trim();
    const attachments = Array.isArray(req.body?.attachments) ? req.body.attachments : [];
    if (!message && attachments.length === 0) {
      return res.status(400).json({ error: "Missing 'message'." });
    }

    if (req.body?.autoBuild !== false && message && isAppBuildRequest(message)) {
      const built = await buildAndValidateApp(message, attachments);
      const summary = built.repaired
        ? `Built & checked in ${built.elapsedSec}s (${built.modelUsed}). Tap Open Live Preview to play.`
        : `Built in ${built.elapsedSec}s (${built.modelUsed}). Tap Open Live Preview to play.`;
      return res.json({
        reply: summary,
        text: summary,
        html: built.html,
        modelUsed: built.modelUsed,
        repaired: built.repaired,
        elapsedSec: built.elapsedSec,
        isApp: true
      });
    }

    const contents = normalizeHistory(Array.isArray(req.body?.history) ? req.body.history : []);
    contents.push({ role: "user", parts: buildUserParts(message, attachments) });

    let result;
    let modelUsed = CHAT_PRIMARY_MODEL;
    try {
      result = await callGenerateContent({
        model: CHAT_PRIMARY_MODEL,
        systemText: CHAT_SYSTEM,
        contents,
        maxOutputTokens: 4096,
        thinkingLevel: attachments.length > 0 ? "low" : "minimal",
        timeoutMs: 30000,
        retries: 0
      });
    } catch (primaryErr) {
      console.warn("[/chat] Primary failed, falling back:", primaryErr.message);
      modelUsed = CHAT_FALLBACK_MODEL;
      result = await callGenerateContent({
        model: CHAT_FALLBACK_MODEL,
        systemText: CHAT_SYSTEM,
        contents,
        maxOutputTokens: 4096,
        thinkingLevel: "low",
        timeoutMs: 35000,
        retries: 0
      });
    }

    const reply = result.text || "I received an empty response. Please try again.";
    return res.json({ reply, text: reply, modelUsed, isApp: false });
  } catch (err) {
    console.error("[/chat]", err);
    return res.status(err.httpStatus || 502).json({ error: err.message || "Chat request failed." });
  }
});

// Image generation endpoint (requires paid-tier billing)
app.post("/generate-image", async (req, res) => {
  try {
    const prompt = String(req.body?.prompt || req.body?.message || "").trim();
    if (!prompt) return res.status(400).json({ error: "Missing 'prompt'." });

    const result = await callGenerateContent({
      model: IMAGE_MODEL,
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      responseModalities: ["TEXT", "IMAGE"],
      timeoutMs: 75000,
      retries: 1
    });

    const imagePart = (result.parts || []).find((p) => p.inlineData && p.inlineData.data);
    if (!imagePart) {
      return res.status(502).json({
        error: result.text || "No image data returned. Verify paid billing is enabled for gemini-3.1-flash-image."
      });
    }

    return res.json({
      imageBase64: imagePart.inlineData.data,
      mimeType: imagePart.inlineData.mimeType || "image/png",
      text: result.text || "Image generated.",
      modelUsed: IMAGE_MODEL
    });
  } catch (err) {
    console.error("[/generate-image]", err);
    return res.status(err.httpStatus || 502).json({ error: err.message || "Image generation failed." });
  }
});

// Video generation endpoint via Interactions API (requires paid-tier billing)
app.post("/generate-video", async (req, res) => {
  try {
    if (!GEMINI_API_KEY) {
      return res.status(500).json({ error: "GEMINI_API_KEY is not configured in Render environment variables." });
    }
    const prompt = String(req.body?.prompt || req.body?.message || "").trim();
    if (!prompt) return res.status(400).json({ error: "Missing 'prompt'." });

    const duration = String(req.body?.duration || "8s");
    const response = await fetch(`${API_BASE}/interactions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": GEMINI_API_KEY
      },
      signal: AbortSignal.timeout(120000),
      body: JSON.stringify({
        model: VIDEO_MODEL,
        input: prompt,
        response_format: {
          type: "video",
          duration,
          delivery: "inline"
        }
      })
    });

    if (!response.ok) {
      const rawText = await response.text().catch(() => "");
      const info = buildErrorInfo(response.status, rawText, VIDEO_MODEL);
      return res.status(info.status).json({ error: info.message });
    }

    const data = await response.json();
    let videoBase64 = "";
    let mimeType = "video/mp4";
    let videoUri = "";

    const steps = Array.isArray(data?.steps) ? data.steps : [];
    for (const step of steps) {
      if (step?.type !== "model_output" || !Array.isArray(step.content)) continue;
      for (const c of step.content) {
        if (c?.type === "video") {
          if (c.data) {
            videoBase64 = c.data;
            mimeType = c.mime_type || "video/mp4";
          } else if (c.uri) {
            videoUri = c.uri;
            mimeType = c.mime_type || "video/mp4";
          }
        }
      }
    }

    if (!videoBase64 && videoUri) {
      const dl = await fetch(videoUri, {
        headers: { "x-goog-api-key": GEMINI_API_KEY },
        signal: AbortSignal.timeout(90000)
      });
      if (dl.ok) {
        videoBase64 = Buffer.from(await dl.arrayBuffer()).toString("base64");
      }
    }

    if (!videoBase64) {
      return res.status(502).json({
        error: "No video data returned. Confirm paid billing is enabled for gemini-omni-1.2-flash."
      });
    }

    return res.json({ videoBase64, mimeType, text: "Video generated.", modelUsed: VIDEO_MODEL });
  } catch (err) {
    console.error("[/generate-video]", err);
    return res.status(err.httpStatus || 502).json({ error: err.message || "Video generation failed." });
  }
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Aura AI server ready on port ${PORT} (Node ${process.version}, key=${Boolean(GEMINI_API_KEY)})`);
});
