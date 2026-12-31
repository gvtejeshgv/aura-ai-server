const express = require("express");

const app = express();
app.use(express.json({ limit: "12mb" }));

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

// Verified Gemini API models (Dec 2026)
const APP_PRIMARY_MODEL = "gemini-helium";
const APP_FALLBACK_MODEL = "gemini-3.5-flash-lite";
const CHAT_PRIMARY_MODEL = "gemini-3.5-flash-lite";
const CHAT_FALLBACK_MODEL = "gemini-helium";
const IMAGE_MODEL = "gemini-3.1-flash-image";     // Paid tier only
const VIDEO_MODEL = "gemini-omni-1.2-flash";      // Paid tier only (replaces shut-down Veo 3.1 Preview)

const CHAT_SYSTEM = `
You are Aura AI, a helpful, concise, accurate assistant inside an Android app built by GV Tejesh.
Format responses clearly with plain readable text (avoid broken markdown tables or giant raw code dumps unless asked).
If the user asks for an image or video directly in chat, briefly tell them to switch to the Image or Video tab at the top.
`.trim();

const APP_BUILDER_SYSTEM = `
You are Aura App Builder. Output ONLY ONE complete, runnable, self-contained HTML5 document starting with <!DOCTYPE html> and ending with </html>. No markdown fences, no commentary before or after the HTML.

CRITICAL RENDERING RULES (NEVER VIOLATE):
1. ZERO EXTERNAL DEPENDENCIES: No CDN scripts (NO Three.js, Phaser, p5.js, Tailwind CDN, React CDN, Google Fonts), no external images (<img src="http...">), no external audio, and no fetch() calls. Everything must work 100% offline inside Android WebView.
2. GAMES & VISUAL APPS MUST USE 2D CANVAS: Use <canvas id="gameCanvas"></canvas> with getContext('2d'). Do NOT use WebGL unless the user explicitly asks for WebGL, and even then avoid external libraries.
3. DRAW EVERYTHING PROCEDURALLY: Draw detailed visuals with Canvas 2D shapes, gradients, shadows, and patterns. Never build a game that shows only buttons!
   - For ANY car/racing/driving game, you MUST visibly draw:
     a) Environment: green grass/terrain shoulders, parallax trees, bushes, buildings/light poles, or sky/horizon.
     b) Road/track: scrolling asphalt surface, lane dividers, red-white curbs/shoulders, and road edges.
     c) Player car: drop shadow, metallic chassis/body gradient, roof/windshield, 4 visible wheels, headlights, taillights, and subtle steering tilt.
     d) Traffic/obstacles/collectibles: oncoming/slower cars in varied colors, cones/barriers, or coins/boosters with real collision detection and restart flow.
     e) HUD: speed (km/h), score/distance, lives/health, and crisp game-over + restart button.
   - For any other game (runner, shooter, snake, flappy, cricket, etc.), visibly draw the background, player sprite, enemies/targets, effects, and score HUD on the canvas.
4. GUARANTEED CANVAS SIZE & LAYERING:
   - html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; touch-action: none; user-select: none; -webkit-user-select: none; }
   - Canvas CSS: display: block; position: fixed; inset: 0; width: 100vw; height: 100vh; z-index: 0;
   - Controls overlay CSS: position: fixed; inset: 0; z-index: 10; pointer-events: none; (individual buttons MUST have pointer-events: auto;). Never cover the center of the road/screen with opaque panels!
   - Write a resizeCanvas() helper reading:
       var w = Math.max(window.innerWidth || 0, document.documentElement.clientWidth || 0, 320);
       var h = Math.max(window.innerHeight || 0, document.documentElement.clientHeight || 0, 480);
     Set dpr = Math.min(window.devicePixelRatio || 1, 2); set canvas.width = Math.floor(w * dpr); canvas.height = Math.floor(h * dpr); set canvas.style.width = w + 'px'; set canvas.style.height = h + 'px'; and ctx.setTransform(dpr, 0, 0, dpr, 0, 0).
   - Call resizeCanvas() on load, DOMContentLoaded, window resize, AND inside the animation loop if canvas.width === 0 || canvas.height === 0.
5. DRAW ON THE VERY FIRST FRAME: Immediately render the full road, scenery, player car, and initial obstacles as soon as the page loads BEFORE the user taps any button or Start control. Never leave an empty canvas behind buttons.
6. MOBILE + DESKTOP CONTROLS:
   - Bind pointerdown/pointerup/pointercancel, touchstart/touchend/touchcancel ({ passive: false } with e.preventDefault()), mousedown/mouseup/mouseleave, AND keyboard Arrow keys / WASD on every control button.
   - Keep touch buttons translucent, rounded, and anchored near the bottom left (steer left/right) and bottom right (brake/accelerate) so the track stays clear.
7. ANDROID WEBVIEW COMPATIBILITY:
   - Do NOT use ctx.roundRect() (it fails on older WebViews); write a small drawRoundRect(ctx, x, y, w, h, r) helper using moveTo/lineTo/arcTo.
   - Avoid experimental browser APIs. Wrap any localStorage usage in try/catch.
8. VISIBLE ERROR TRAP:
   - Include a lightweight window.onerror and unhandledrejection handler that renders a small fixed red banner at the top showing the JS error message and line number if anything fails at runtime.
9. NON-GAME UTILITY APPS (calculators, trackers, notes, forms, etc.):
   - Use a clean white background (#FFFFFF), dark readable text (#111827), crisp borders/cards, responsive mobile-first layout, and real working interactivity.
`.trim();

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isGamePrompt(prompt = "") {
  return /\b(game|car|race|racing|drive|driving|drift|runner|shooter|snake|flappy|arcade|bike|truck|bus|highway|plane|space|platformer|tetris|pong|cricket|football|soccer|obstacle|dodger|sim|simulator)\b/i.test(
    prompt
  );
}

function isAppBuildRequest(prompt = "") {
  const hasAction = /\b(build|create|make|generate|develop|code|design)\b/i.test(prompt);
  const hasTarget = /\b(app|application|mini[- ]?app|game|calculator|website|web\s*app|webpage|dashboard|tracker|timer|stopwatch|clock|to[- ]?do|quiz|car game|racing game|snake|flappy|tetris|pong|tic[- ]?tac[- ]?toe)\b/i.test(
    prompt
  );
  return hasAction && hasTarget;
}

function extractHtmlDocument(raw = "") {
  let s = String(raw || "").trim();
  // Remove leading/trailing markdown code fences if present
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
    issues.push("Output was truncated (hit MAX_TOKENS). Produce tighter, complete code ending with </html>.");
  }
  if (!/<html[\s>]/i.test(html) || !/<\/html>/i.test(html)) {
    issues.push("HTML document is incomplete or missing <html> / </html> tags.");
  }
  if (!/<body[\s>]/i.test(html)) {
    issues.push("Missing <body> element.");
  }
  if (/<script[^>]+src\s*=\s*["']https?:\/\//i.test(html)) {
    issues.push("Contains external <script src=...> CDN URL which is blocked in Android WebView.");
  }
  if (/<img[^>]+src\s*=\s*["']https?:\/\//i.test(html)) {
    issues.push("Contains external <img src=...> URL which fails offline in WebView.");
  }
  if (/<link[^>]+href\s*=\s*["']https?:\/\//i.test(html)) {
    issues.push("Contains external <link href=...> stylesheet/font URL which fails offline.");
  }
  if (/\.roundRect\s*\(/i.test(html)) {
    issues.push("Uses ctx.roundRect() which can crash older Android WebViews; replace with custom arcTo helper.");
  }

  if (isGamePrompt(prompt)) {
    if (!/<canvas[\s>]/i.test(html)) {
      issues.push("Game is missing a <canvas> element.");
    }
    if (!/getContext\s*\(\s*['"]2d['"]\s*\)/i.test(html)) {
      issues.push("Game must use Canvas 2D via getContext('2d').");
    }
    if (/getContext\s*\(\s*['"](?:webgl|webgl2|experimental-webgl)['"]/i.test(html)) {
      issues.push("Game uses WebGL instead of Canvas 2D (WebGL can render blank on Android emulators). Rewrite using Canvas 2D.");
    }
    if (!/requestAnimationFrame/i.test(html)) {
      issues.push("Game is missing a requestAnimationFrame animation loop.");
    }
    const drawMatches = html.match(
      /\b(fillRect|strokeRect|arc|ellipse|lineTo|quadraticCurveTo|bezierCurveTo|createLinearGradient|createRadialGradient|fillText)\s*\(/g
    );
    if (!drawMatches || drawMatches.length < 4) {
      issues.push(
        "Insufficient Canvas 2D drawing commands—must visibly draw the scenery, track/road, player vehicle/sprite, obstacles, and HUD."
      );
    }
  }
  return issues;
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
      message: `Model ${model} requires a paid Gemini API key with billing enabled in Google AI Studio. (${message.slice(0, 200)})`
    };
  }
  if (status === 429) {
    return { status: 429, message: `Rate limit hit on ${model}. Wait a few seconds and retry.` };
  }
  return { status: status || 502, message: `Gemini ${model} error (${status}): ${message.slice(0, 260)}` };
}

async function callGenerateContent({ model, systemText, contents, maxOutputTokens, thinkingLevel, responseModalities, timeoutMs = 95000 }) {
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
  if (systemText) {
    body.systemInstruction = { parts: [{ text: systemText }] };
  }

  const url = `${API_BASE}/models/${encodeURIComponent(model)}:generateContent`;
  let lastError = null;

  // Retry once on transient 429/500/503 demand errors
  for (let attempt = 0; attempt < 2; attempt++) {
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
        if ((res.status === 429 || res.status === 500 || res.status === 503) && attempt === 0) {
          lastError = err;
          await sleep(1800);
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

      return {
        text,
        parts,
        finishReason: candidate?.finishReason || ""
      };
    } catch (e) {
      lastError = e;
      if (attempt === 0 && !e.httpStatus) {
        await sleep(1200);
        continue;
      }
      throw e;
    }
  }
  throw lastError || new Error(`Gemini ${model} failed.`);
}

async function generateAppHtml(userPrompt, preferredThinking = "MEDIUM") {
  const attempts = [
    { model: APP_PRIMARY_MODEL, thinking: preferredThinking },
    { model: APP_FALLBACK_MODEL, thinking: "HIGH" }
  ];

  let lastErr = null;
  for (const cfg of attempts) {
    try {
      const result = await callGenerateContent({
        model: cfg.model,
        systemText: APP_BUILDER_SYSTEM,
        contents: [{ role: "user", parts: [{ text: userPrompt }] }],
        maxOutputTokens: 16384,
        thinkingLevel: cfg.thinking,
        timeoutMs: 100000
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

async function buildAndValidateApp(prompt) {
  let { html, modelUsed, finishReason } = await generateAppHtml(prompt, "MEDIUM");
  let issues = findHtmlIssues(prompt, html, finishReason);
  let repaired = false;

  // Automatic single self-repair pass if canvas, draw commands, or offline rules failed
  if (issues.length > 0) {
    repaired = true;
    const repairPrompt = [
      `Original user request:\n${prompt}`,
      `The previous HTML failed these checks:\n- ${issues.join("\n- ")}`,
      `Rewrite ONE complete, self-contained HTML5 document (<!DOCTYPE html> ... </html>) that fixes every issue above. Ensure every game element (environment, road/track, player car/character, traffic/obstacles, HUD) is visibly drawn procedurally on a full-screen 2D <canvas> on the VERY FIRST FRAME before any user input, with zero external dependencies and zero runtime errors.`,
      `Previous broken HTML (first 12000 chars):\n${html.slice(0, 12000)}`
    ].join("\n\n");

    const fixed = await generateAppHtml(repairPrompt, "HIGH");
    html = fixed.html;
    modelUsed = fixed.modelUsed;
    issues = findHtmlIssues(prompt, html, fixed.finishReason);
  }

  return {
    html,
    modelUsed,
    repaired,
    remainingIssues: issues
  };
}

// Health check
app.get("/", (req, res) => {
  res.json({
    ok: true,
    service: "aura-ai-server",
    apiKeyConfigured: Boolean(GEMINI_API_KEY),
    models: {
      appPrimary: APP_PRIMARY_MODEL,
      appFallback: APP_FALLBACK_MODEL,
      chatPrimary: CHAT_PRIMARY_MODEL,
      image: IMAGE_MODEL,
      video: VIDEO_MODEL
    }
  });
});

app.get("/health", (req, res) => {
  res.json({ ok: true, apiKeyConfigured: Boolean(GEMINI_API_KEY) });
});

// Dedicated App Builder endpoint
app.post("/build-app", async (req, res) => {
  try {
    const prompt = String(req.body?.prompt || req.body?.message || "").trim();
    if (!prompt) return res.status(400).json({ error: "Missing 'prompt'." });

    const built = await buildAndValidateApp(prompt);
    return res.json({
      ...built,
      isApp: true,
      reply: built.repaired
        ? `Built and auto-repaired with ${built.modelUsed}. Tap Open Live Preview to play.`
        : `Built with ${built.modelUsed}. Tap Open Live Preview to run it.`
    });
  } catch (err) {
    console.error("[/build-app]", err);
    return res.status(err.httpStatus || 502).json({ error: err.message || "App build failed." });
  }
});

// Runtime error auto-repair endpoint (called by WebView Auto-Fix)
app.post("/repair-app", async (req, res) => {
  try {
    const prompt = String(req.body?.prompt || "Fix the app/game").trim();
    const brokenHtml = String(req.body?.html || "").trim();
    const runtimeError = String(req.body?.error || "Blank canvas or missing game visuals (only controls visible)").trim();

    if (!brokenHtml) {
      const built = await buildAndValidateApp(prompt);
      return res.json({ ...built, repaired: true, isApp: true });
    }

    const repairPrompt = [
      `Original user request:\n${prompt}`,
      `Reported bug / runtime error:\n${runtimeError}`,
      `Return ONE complete fixed single-file HTML5 document (<!DOCTYPE html> ... </html>). Make sure the 2D <canvas> fills the viewport, draws the full environment/track/car/sprites immediately on load before clicking anything, uses zero external dependencies, avoids ctx.roundRect(), and runs cleanly in Android WebView.`,
      `Current HTML (first 16000 chars):\n${brokenHtml.slice(0, 16000)}`
    ].join("\n\n");

    const fixed = await generateAppHtml(repairPrompt, "HIGH");
    const issues = findHtmlIssues(prompt, fixed.html, fixed.finishReason);

    return res.json({
      html: fixed.html,
      modelUsed: fixed.modelUsed,
      repaired: true,
      remainingIssues: issues,
      isApp: true,
      reply: `Repaired with ${fixed.modelUsed}.`
    });
  } catch (err) {
    console.error("[/repair-app]", err);
    return res.status(err.httpStatus || 502).json({ error: err.message || "Repair failed." });
  }
});

// Chat endpoint (also auto-routes explicit app/game build prompts for backward compatibility)
app.post("/chat", async (req, res) => {
  try {
    const message = String(req.body?.message || req.body?.prompt || "").trim();
    if (!message) return res.status(400).json({ error: "Missing 'message'." });

    if (req.body?.autoBuild !== false && isAppBuildRequest(message)) {
      const built = await buildAndValidateApp(message);
      const summary = built.repaired
        ? `Built and auto-checked your app with ${built.modelUsed}. Tap Open Live Preview to test it.`
        : `Your app is ready (${built.modelUsed}). Tap Open Live Preview to run it.`;
      return res.json({
        reply: summary,
        text: summary,
        html: built.html,
        modelUsed: built.modelUsed,
        repaired: built.repaired,
        remainingIssues: built.remainingIssues,
        isApp: true
      });
    }

    const rawHistory = Array.isArray(req.body?.history) ? req.body.history.slice(-10) : [];
    const contents = [];
    for (const item of rawHistory) {
      const role = item?.role === "assistant" || item?.role === "model" ? "model" : "user";
      const txt = String(item?.text || item?.content || "").trim();
      if (txt) {
        contents.push({ role, parts: [{ text: txt.slice(0, 4000) }] });
      }
    }
    contents.push({ role: "user", parts: [{ text: message }] });

    let result;
    let modelUsed = CHAT_PRIMARY_MODEL;
    try {
      result = await callGenerateContent({
        model: CHAT_PRIMARY_MODEL,
        systemText: CHAT_SYSTEM,
        contents,
        maxOutputTokens: 4096,
        thinkingLevel: "LOW",
        timeoutMs: 60000
      });
    } catch (primaryErr) {
      console.warn("[/chat] Primary failed, falling back:", primaryErr.message);
      modelUsed = CHAT_FALLBACK_MODEL;
      result = await callGenerateContent({
        model: CHAT_FALLBACK_MODEL,
        systemText: CHAT_SYSTEM,
        contents,
        maxOutputTokens: 4096,
        thinkingLevel: "LOW",
        timeoutMs: 60000
      });
    }

    const reply = result.text || "I received an empty response. Please try again.";
    return res.json({ reply, text: reply, modelUsed, isApp: false });
  } catch (err) {
    console.error("[/chat]", err);
    return res.status(err.httpStatus || 502).json({ error: err.message || "Chat request failed." });
  }
});

// Image generation endpoint (requires paid-tier Gemini API billing)
app.post("/generate-image", async (req, res) => {
  try {
    const prompt = String(req.body?.prompt || req.body?.message || "").trim();
    if (!prompt) return res.status(400).json({ error: "Missing 'prompt'." });

    const result = await callGenerateContent({
      model: IMAGE_MODEL,
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      responseModalities: ["TEXT", "IMAGE"],
      timeoutMs: 90000
    });

    const imagePart = (result.parts || []).find((p) => p.inlineData && p.inlineData.data);
    if (!imagePart) {
      return res.status(502).json({
        error: result.text || "No image data returned by Gemini. Verify billing is enabled for gemini-3.1-flash-image."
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

// Video generation endpoint via Interactions API (requires paid-tier Gemini API billing)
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

    // If API returned a protected download URI, fetch bytes server-side so Android needs no API key
    if (!videoBase64 && videoUri) {
      const dl = await fetch(videoUri, {
        headers: { "x-goog-api-key": GEMINI_API_KEY },
        signal: AbortSignal.timeout(90000)
      });
      if (dl.ok) {
        const buf = Buffer.from(await dl.arrayBuffer());
        videoBase64 = buf.toString("base64");
      }
    }

    if (!videoBase64) {
      return res.status(502).json({
        error: "No video data returned. Confirm paid billing is enabled for gemini-omni-1.2-flash in Google AI Studio."
      });
    }

    return res.json({
      videoBase64,
      mimeType,
      text: "Video generated.",
      modelUsed: VIDEO_MODEL
    });
  } catch (err) {
    console.error("[/generate-video]", err);
    return res.status(err.httpStatus || 502).json({ error: err.message || "Video generation failed." });
  }
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Aura AI server listening on port ${PORT} (Node ${process.version}, key=${Boolean(GEMINI_API_KEY)})`);
});
