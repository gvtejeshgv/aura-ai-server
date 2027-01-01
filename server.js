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

// Verified Gemini API model IDs (Jan 2027) — lowercase thinkingLevel for REST v1beta
const APP_CHAIN = [
  { model: "gemini-helium", thinking: "low", timeoutMs: 38000 },
  { model: "gemini-3.8-flash", thinking: "low", timeoutMs: 34000 },
  { model: "gemini-3.5-flash-lite", thinking: "low", timeoutMs: 30000 }
];
const CHAT_PRIMARY_MODEL = "gemini-3.5-flash-lite";
const CHAT_FALLBACK_MODEL = "gemini-helium";
const IMAGE_MODEL = "gemini-nano-banana-2.1"; // Paid tier only
const VIDEO_MODEL = "gemini-omni-1.2-flash";   // Paid tier only (no free API tier)

// Free-tier Image Generation via Cloudflare Workers AI (FLUX.1 Schnell)
const CF_ACCOUNT_ID = (process.env.CF_ACCOUNT_ID || "").trim();
const CF_API_TOKEN = (process.env.CF_API_TOKEN || "").trim();
const CF_IMAGE_MODEL = "@cf/black-forest-labs/flux-1-schnell";
const IMAGE_PROVIDER = (process.env.IMAGE_PROVIDER || "auto").trim().toLowerCase(); // "auto" | "cloudflare" | "gemini"

// Video provider & cost guardrails
// "auto": tries paid Gemini Omni first, falls back to free Storyboard Motion Video on 402/429
// "storyboard": skips Gemini Omni and builds free Storyboard Motion Video immediately
// "gemini": strict paid Gemini Omni MP4 only
const VIDEO_PROVIDER = (process.env.VIDEO_PROVIDER || "auto").trim().toLowerCase();
const VIDEO_RESOLUTION = (process.env.VIDEO_RESOLUTION || "360p").trim().toLowerCase();
const VIDEO_MAX_SECONDS = Math.min(15, Math.max(3, parseInt(process.env.VIDEO_MAX_SECONDS || "5", 10) || 5));

const CHAT_SYSTEM = `
You are Aura AI, a helpful, concise, accurate assistant inside an Android app.
Analyze attached images, PDFs, or text/code files carefully whenever provided.
Format responses clearly with plain readable text. Avoid giant raw code dumps unless asked.
If the user asks for an image or video directly in chat, briefly tell them to switch to the Image or Video tab.
`.trim();

const APP_BUILDER_SYSTEM = `
You are Aura App Builder. Output ONLY ONE complete, runnable, self-contained HTML5 document starting with <!DOCTYPE html> and ending with </html>. No markdown fences, no explanations outside the HTML.

GOAL: Build polished, genuinely FUN, full-featured apps and arcade-quality 2D games — NEVER minimal toy demos, NEVER static buttons over an empty box, NEVER calculator-like cards when the user asks for a game.

STRICT RULES:
1. ZERO EXTERNAL DEPENDENCIES: No CDN scripts (no Three.js, Phaser, p5.js, Tailwind CDN, Google Fonts), no external images/audio, no fetch(). Everything must work offline inside Android WebView.
2. ALL GAMES MUST USE 2D CANVAS (<canvas id="gameCanvas"></canvas> + getContext('2d')). Never use WebGL in 2D mode.
3. FULL VISUAL QUALITY FOR GAMES (procedural Canvas 2D art, compact clean code ~220-380 lines):
   - Always draw rich visuals on the VERY FIRST FRAME before any button is pressed.
   - For CAR / RACING / DRIVING games: grass/shoulders with scrolling trees & streetlamps, asphalt road with lane lines & red-white curbs, detailed player car (shadow, gradient chassis, windshield, 4 wheels, headlights/taillights, boost flames), varied traffic cars, coins/nitro, crash particles (cap active particles <= 40), fading skid marks (cap <= 60), speed/score/lives HUD, Start + Game Over/Play Again screens.
   - For other games (shooter, runner, snake, flappy, arcade): draw detailed scenery, player sprite, enemies/obstacles, projectiles/particles (capped <= 40), HUD, Start + Game Over screens.
   - Synthesized Web Audio API sound effects wrapped safely in try/catch with a Mute toggle. Safe localStorage high score wrapped in try/catch.
4. GUARANTEED CANVAS SIZING & TOUCH LAYERING:
   - html, body { margin:0; padding:0; width:100%; height:100%; overflow:hidden; touch-action:none; user-select:none; -webkit-user-select:none; }
   - Canvas: display:block; position:fixed; inset:0; width:100vw; height:100vh; z-index:0;
   - Controls overlay: position:fixed; inset:0; z-index:10; pointer-events:none; (buttons use pointer-events:auto). Anchor translucent controls near bottom corners so the playfield stays clear.
   - Write resizeCanvas() reading Math.max(window.innerWidth||0, document.documentElement.clientWidth||0, 320) and height (min 480), scale by dpr = Math.min(window.devicePixelRatio||1, 2), and ONLY reallocate canvas.width/height when dimensions actually changed.
5. CONTROLS: Bind pointerdown/pointerup/pointercancel, touchstart/touchend/touchcancel ({passive:false} with e.preventDefault()), mousedown/mouseup/mouseleave, AND keyboard Arrow/WASD/Space keys.
6. WEBVIEW SAFETY: Do NOT use ctx.roundRect() (use a small arcTo helper). Wrap localStorage and AudioContext in try/catch. Include a tiny window.onerror banner.
7. UTILITY / NON-GAME APPS: Clean #FFFFFF white background, dark readable text (#111827), crisp cards, full working interactivity.
8. If an attachment (sketch image, PDF, or code file) is provided, use it directly as your design/code reference.
`.trim();

const APP_BUILDER_3D_SYSTEM = `
You are Aura 3D App Builder. Output ONLY ONE complete, runnable HTML5 document starting with <!DOCTYPE html> and ending with </html>. No markdown fences, no commentary outside the HTML.

GOAL: Build polished, smooth, genuinely interactive REAL 3D apps and games using the local bundled Three.js 0.188.0 library inside Android WebView.

STRICT THREE.JS & OFFLINE RULES (NEVER VIOLATE):
1. EXACT LOCAL IMPORT MAP: Inside <head>, BEFORE any <script type="module">, ALWAYS include:
   <script type="importmap">{"imports":{"three":"https://aura.local/libs/three.module.js"}}</script>
2. CORE THREE.JS ONLY: Inside <script type="module">, write:
   import * as THREE from 'three';
   NEVER import OrbitControls, GLTFLoader, EffectComposer, RoundedBoxGeometry, or anything from 'three/addons/...' or 'three/examples/...'. They are NOT bundled locally and will crash!
   Write lightweight touch-drag camera orbit/zoom or steering math yourself.
3. ZERO EXTERNAL ASSETS: No CDN URLs (no jsdelivr/unpkg/cdnjs/googleapis), no external images, HDRIs, GLB models, fonts, audio files, or fetch() calls. Build all textures procedurally with HTML5 CanvasTexture (road stripes, grid, grass, stars, planets) and procedural geometry (BoxGeometry, CylinderGeometry, SphereGeometry, ConeGeometry, TorusGeometry, PlaneGeometry, ExtrudeGeometry).
4. MOBILE WEBGL STABILITY (CRITICAL FOR ANDROID):
   - Create renderer as:
     const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'default' });
     renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
     renderer.shadowMap.enabled = false;
   - Use THREE.HemisphereLight + THREE.DirectionalLight + THREE.Fog + emissive accents instead of expensive real-time shadow maps (so mobile GPUs stay fast and do not crash).
   - Listen to renderer.domElement.addEventListener('webglcontextlost', e => { e.preventDefault(); showErr('WebGL context lost — tap Reload'); });
   - Cap particle/debris counts (<= 40) and reuse geometries/materials when spawning traffic, obstacles, buildings, or stars so GPU memory never leaks.
5. DRAW ON THE VERY FIRST FRAME:
   - Position the camera so the main 3D scene (car + highway + trees/buildings, OR solar system + sun + glowing planets, OR city/space world) is clearly visible and animated immediately BEFORE tapping Play.
   - For 3D CAR / RACING games: textured asphalt highway (CanvasTexture with lane lines), red-white curbs, guardrails, scrolling trees/buildings/streetlamps, sky/fog, multi-part detailed player sports car (body, cabin, windshield, 4 spinning wheels, spoiler, headlights, brake lights, boost flame), varied traffic cars/trucks, nitro coins, collision detection with camera shake & sparks (capped), speed (km/h) / score / lives HUD, Start + Game Over/Play Again screens.
   - For 3D VIEWERS / SOLAR SYSTEM / MODELS: smooth touch-drag orbit (yaw/pitch) + pinch/button zoom, clickable info/preset toggles, ambient starfield/lighting, auto-rotate toggle.
6. RESIZE ONLY WHEN CHANGED:
   - html, body { margin:0; padding:0; width:100%; height:100%; overflow:hidden; touch-action:none; user-select:none; -webkit-user-select:none; background:#091120; }
   - renderer.domElement CSS: position:fixed; inset:0; width:100vw; height:100vh; display:block; z-index:0;
   - Track lastW / lastH; only call renderer.setSize(w, h, false) and update camera.aspect when dimensions actually change (min 320x480 fallback).
7. TOUCH + KEYBOARD CONTROLS:
   - Controls overlay: position:fixed; inset:0; z-index:10; pointer-events:none; (buttons pointer-events:auto;). Place translucent controls near bottom corners so the 3D scene stays completely clear.
   - Bind pointerdown/pointerup/pointercancel, touchstart/touchend/touchcancel ({passive:false} + e.preventDefault()), mouse, and Arrow/WASD/Space keys.
8. SAFETY & SIZE: Wrap localStorage and Web Audio API in try/catch. Include a tiny window.onerror red banner. Keep the code clean and compact (~220-380 lines) so it builds fast and runs smoothly in Android WebView.
9. If an attachment (sketch image, PDF, or code file) is provided, use it as your 3D design reference.
`.trim();

function detectImageMime(base64 = "") {
  if (base64.startsWith("/9j/")) return "image/jpeg";
  if (base64.startsWith("iVBOR")) return "image/png";
  if (base64.startsWith("UklGR")) return "image/webp";
  return "image/png";
}

function escapeHtml(str = "") {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

async function generateCloudflareImage(prompt) {
  if (!CF_ACCOUNT_ID || !CF_API_TOKEN) {
    const err = new Error("CF_ACCOUNT_ID or CF_API_TOKEN is missing in Render environment variables.");
    err.httpStatus = 400;
    throw err;
  }

  const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(CF_ACCOUNT_ID)}/ai/run/${CF_IMAGE_MODEL}`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${CF_API_TOKEN}`,
      "Content-Type": "application/json"
    },
    signal: AbortSignal.timeout(45000),
    body: JSON.stringify({
      prompt: String(prompt).slice(0, 2048),
      steps: 4
    })
  });

  const raw = await res.text().catch(() => "");
  let data = null;
  try {
    data = JSON.parse(raw || "{}");
  } catch (_) {}

  if (!res.ok || data?.success === false) {
    const apiErr = data?.errors?.[0]?.message || raw.slice(0, 220) || `HTTP ${res.status}`;
    const err = new Error(`Cloudflare (${res.status}): ${apiErr}`);
    err.httpStatus = res.status >= 400 ? res.status : 502;
    throw err;
  }

  const b64 = data?.result?.image || "";
  if (!b64) {
    throw new Error("Cloudflare returned no image data.");
  }

  return {
    imageBase64: b64,
    mimeType: detectImageMime(b64),
    text: "Image generated.",
    modelUsed: "flux-1-schnell (CF free tier)"
  };
}

// Build a 3-scene storyboard script using Gemini Flash-Lite (with safe fallback)
async function planStoryboardScenes(prompt) {
  const cleanPrompt = String(prompt || "Cinematic scene").trim();
  const fallback = [
    {
      caption: cleanPrompt.slice(0, 80),
      prompt: `Cinematic wide establishing shot, ${cleanPrompt}, dramatic lighting, ultra detailed, photorealistic, no text`,
      motion: "zoom-in"
    },
    {
      caption: "Closer angle",
      prompt: `Dynamic close-up action angle, ${cleanPrompt}, rich reflections, shallow depth of field, photorealistic, no text`,
      motion: "pan-right"
    },
    {
      caption: "Final reveal",
      prompt: `Epic golden-hour wide pull-back shot, ${cleanPrompt}, atmospheric haze, crisp detail, photorealistic, no text`,
      motion: "zoom-out"
    }
  ];

  if (!GEMINI_API_KEY) return fallback;

  try {
    const res = await callGenerateContent({
      model: CHAT_PRIMARY_MODEL,
      contents: [{
        role: "user",
        parts: [{
          text:
            `Create a 3-scene visual storyboard for: "${cleanPrompt}".\n` +
            `Return ONLY a valid JSON array of exactly 3 objects with keys:\n` +
            `- "caption": short cinematic subtitle (max 9 words)\n` +
            `- "prompt": vivid English image-generation prompt (photorealistic, no text/logos)\n` +
            `- "motion": one of "zoom-in", "zoom-out", "pan-left", "pan-right"\n` +
            `No markdown fences, no extra text.`
        }]
      }],
      maxOutputTokens: 700,
      thinkingLevel: "minimal",
      timeoutMs: 18000,
      retries: 0
    });

    const raw = (res.text || "").replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
    const s = raw.indexOf("[");
    const e = raw.lastIndexOf("]");
    if (s === -1 || e === -1) return fallback;
    const parsed = JSON.parse(raw.slice(s, e + 1));
    if (!Array.isArray(parsed) || parsed.length < 2) return fallback;

    const motions = ["zoom-in", "pan-right", "zoom-out", "pan-left"];
    return parsed.slice(0, 3).map((item, idx) => ({
      caption: String(item?.caption || fallback[idx]?.caption || "").trim().slice(0, 100),
      prompt: String(item?.prompt || fallback[idx]?.prompt || cleanPrompt).trim().slice(0, 600),
      motion: motions.includes(item?.motion) ? item.motion : motions[idx % motions.length]
    }));
  } catch (err) {
    console.warn("[Storyboard] Script fallback used:", err.message);
    return fallback;
  }
}

function buildStoryboardHtml(title, scenes) {
  const safeTitle = escapeHtml(String(title || "Aura Motion Storyboard").slice(0, 70));
  const safeJson = JSON.stringify(scenes)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1.0,maximum-scale=1.0,user-scalable=no">
<title>${safeTitle}</title>
<style>
  * { box-sizing: border-box; }
  html, body {
    margin: 0; padding: 0; width: 100%; height: 100%;
    background: #050811; color: #f8fafc;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    overflow: hidden; user-select: none; -webkit-user-select: none;
  }
  #app {
    display: flex; flex-direction: column; width: 100%; height: 100%;
    background: radial-gradient(circle at 50% 35%, #111c36 0%, #050811 72%);
  }
  #top {
    display: flex; align-items: center; justify-content: space-between;
    padding: 10px 14px; font-size: 12px; color: #cbd5e1;
    border-bottom: 1px solid rgba(148,163,184,0.16);
  }
  .pill {
    background: rgba(56,189,248,0.16); color: #7dd3fc;
    border: 1px solid rgba(56,189,248,0.35);
    border-radius: 999px; padding: 3px 9px; font-weight: 600; font-size: 11px;
  }
  #stageWrap {
    flex: 1; display: flex; align-items: center; justify-content: center;
    padding: 14px; min-height: 0;
  }
  #stage {
    position: relative; width: 100%; max-width: 720px; aspect-ratio: 1 / 1;
    max-height: 100%; border-radius: 18px; overflow: hidden; background: #0b1120;
    box-shadow: 0 22px 60px rgba(0,0,0,0.65);
    border: 1px solid rgba(148,163,184,0.22);
  }
  .slide {
    position: absolute; inset: 0; width: 100%; height: 100%;
    object-fit: cover; opacity: 0; transform: scale(1.04);
    transition: opacity 0.85s ease; will-change: transform, opacity;
  }
  .slide.active { opacity: 1; }
  #vignette {
    position: absolute; inset: 0; pointer-events: none;
    background: linear-gradient(to top, rgba(2,6,23,0.88) 0%, rgba(2,6,23,0.15) 36%, rgba(2,6,23,0.22) 100%);
  }
  #captionBox {
    position: absolute; left: 16px; right: 16px; bottom: 18px; pointer-events: none;
    text-align: center;
  }
  #sceneTag {
    display: inline-block; font-size: 10px; letter-spacing: 0.14em; text-transform: uppercase;
    color: #7dd3fc; background: rgba(15,23,42,0.72); border-radius: 999px;
    padding: 3px 9px; margin-bottom: 6px;
  }
  #caption {
    font-size: 17px; font-weight: 700; line-height: 1.3;
    text-shadow: 0 2px 12px rgba(0,0,0,0.9);
  }
  #controls {
    padding: 12px 16px 18px; display: flex; flex-direction: column; gap: 10px;
    background: rgba(15,23,42,0.82); border-top: 1px solid rgba(148,163,184,0.16);
  }
  #barBg {
    height: 6px; width: 100%; background: #1e293b; border-radius: 999px; overflow: hidden;
  }
  #barFill {
    height: 100%; width: 0%; background: linear-gradient(90deg, #2563eb, #38bdf8);
    border-radius: 999px;
  }
  #dots {
    display: flex; justify-content: center; gap: 8px;
  }
  .dot {
    width: 9px; height: 9px; border-radius: 50%; border: none; padding: 0;
    background: #475569; cursor: pointer;
  }
  .dot.active { background: #38bdf8; transform: scale(1.25); }
  #btnRow {
    display: flex; align-items: center; justify-content: center; gap: 10px; flex-wrap: wrap;
  }
  button.ctrl {
    background: #1e293b; color: #f8fafc; border: 1px solid #334155;
    border-radius: 999px; padding: 9px 16px; font-size: 13px; font-weight: 600;
    cursor: pointer; min-width: 68px;
  }
  button.ctrl.primary {
    background: linear-gradient(90deg, #2563eb, #0ea5e9); border-color: #60a5fa;
    min-width: 96px;
  }
</style>
</head>
<body>
<div id="app">
  <div id="top">
    <span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:65%;">${safeTitle}</span>
    <span class="pill">Motion Storyboard</span>
  </div>
  <div id="stageWrap">
    <div id="stage">
      <div id="slides"></div>
      <div id="vignette"></div>
      <div id="captionBox">
        <div id="sceneTag">SCENE 1</div>
        <div id="caption"></div>
      </div>
    </div>
  </div>
  <div id="controls">
    <div id="barBg"><div id="barFill"></div></div>
    <div id="dots"></div>
    <div id="btnRow">
      <button class="ctrl" id="prevBtn">Prev</button>
      <button class="ctrl primary" id="playBtn">Pause</button>
      <button class="ctrl" id="nextBtn">Next</button>
      <button class="ctrl" id="muteBtn">Sound On</button>
    </div>
  </div>
</div>
<script>
(function(){
  const SCENES = ${safeJson};
  const SCENE_MS = 4800;
  const TOTAL_MS = SCENES.length * SCENE_MS;
  const slidesEl = document.getElementById("slides");
  const dotsEl = document.getElementById("dots");
  const sceneTagEl = document.getElementById("sceneTag");
  const captionEl = document.getElementById("caption");
  const barFill = document.getElementById("barFill");
  const playBtn = document.getElementById("playBtn");
  const muteBtn = document.getElementById("muteBtn");

  const imgEls = [];
  const dotEls = [];

  SCENES.forEach((sc, i) => {
    const img = document.createElement("img");
    img.className = "slide" + (i === 0 ? " active" : "");
    img.src = sc.dataUrl;
    img.alt = sc.caption || ("Scene " + (i + 1));
    slidesEl.appendChild(img);
    imgEls.push(img);

    const dot = document.createElement("button");
    dot.className = "dot" + (i === 0 ? " active" : "");
    dot.addEventListener("click", () => jumpTo(i));
    dotsEl.appendChild(dot);
    dotEls.push(dot);
  });

  let playing = true;
  let elapsed = 0;
  let lastTs = null;
  let activeIdx = -1;

  // Optional gentle Web Audio ambient chord
  let audioCtx = null, masterGain = null, muted = true;
  function initAudio() {
    try {
      if (audioCtx) return;
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      audioCtx = new AC();
      masterGain = audioCtx.createGain();
      masterGain.gain.value = 0.0;
      masterGain.connect(audioCtx.destination);
      [130.81, 196.0, 261.63].forEach((freq, idx) => {
        const osc = audioCtx.createOscillator();
        const g = audioCtx.createGain();
        osc.type = idx === 0 ? "sine" : "triangle";
        osc.frequency.value = freq;
        g.gain.value = idx === 0 ? 0.14 : 0.05;
        osc.connect(g);
        g.connect(masterGain);
        osc.start();
      });
    } catch (_) {}
  }
  function setMuted(m) {
    muted = m;
    muteBtn.textContent = muted ? "Sound On" : "Mute";
    try {
      if (!muted) initAudio();
      if (audioCtx && audioCtx.state === "suspended" && !muted) audioCtx.resume();
      if (masterGain && audioCtx) {
        masterGain.gain.setTargetAtTime(muted || !playing ? 0.0 : 0.25, audioCtx.currentTime, 0.25);
      }
    } catch (_) {}
  }

  function applyTransform(img, motion, p) {
    let tx = 0, ty = 0, sc = 1.08;
    if (motion === "zoom-in") { sc = 1.02 + 0.14 * p; }
    else if (motion === "zoom-out") { sc = 1.16 - 0.14 * p; }
    else if (motion === "pan-right") { sc = 1.14; tx = -4 + 8 * p; }
    else { sc = 1.14; tx = 4 - 8 * p; }
    img.style.transform = "scale(" + sc.toFixed(3) + ") translate(" + tx.toFixed(2) + "%, " + ty.toFixed(2) + "%)";
  }

  function renderFrame() {
    if (!SCENES.length) return;
    elapsed = Math.max(0, Math.min(TOTAL_MS, elapsed));
    const idx = Math.max(0, Math.min(SCENES.length - 1, Math.floor(elapsed / SCENE_MS)));
    const scene = SCENES[idx];
    if (!scene) return;
    const localP = Math.min(1, Math.max(0, (elapsed - idx * SCENE_MS) / SCENE_MS));
    if (idx !== activeIdx) {
      activeIdx = idx;
      imgEls.forEach((el, i) => el.classList.toggle("active", i === idx));
      dotEls.forEach((el, i) => el.classList.toggle("active", i === idx));
      sceneTagEl.textContent = "SCENE " + (idx + 1) + " / " + SCENES.length;
      captionEl.textContent = scene.caption || "";
    }
    if (imgEls[idx]) applyTransform(imgEls[idx], scene.motion, localP);
    barFill.style.width = (TOTAL_MS > 0 ? (elapsed / TOTAL_MS) * 100 : 0).toFixed(2) + "%";
  }

  function jumpTo(i) {
    if (!SCENES.length) return;
    elapsed = Math.max(0, Math.min(SCENES.length - 1, i)) * SCENE_MS;
    activeIdx = -1;
    renderFrame();
  }

  playBtn.addEventListener("click", () => {
    playing = !playing;
    playBtn.textContent = playing ? "Pause" : "Play";
    lastTs = null;
    try {
      if (masterGain && audioCtx) {
        masterGain.gain.setTargetAtTime(muted || !playing ? 0.0 : 0.25, audioCtx.currentTime, 0.2);
      }
    } catch (_) {}
  });
  document.getElementById("prevBtn").addEventListener("click", () => {
    const cur = activeIdx >= 0 ? activeIdx : 0;
    jumpTo((cur - 1 + SCENES.length) % SCENES.length);
  });
  document.getElementById("nextBtn").addEventListener("click", () => {
    const cur = activeIdx >= 0 ? activeIdx : 0;
    jumpTo((cur + 1) % SCENES.length);
  });
  muteBtn.addEventListener("click", () => setMuted(!muted));

  function tick(now) {
    if (lastTs === null) lastTs = now;
    const dt = Math.max(0, Math.min(100, now - lastTs));
    lastTs = now;
    if (playing) {
      elapsed += dt;
      if (elapsed >= TOTAL_MS) elapsed = 0;
    }
    renderFrame();
    requestAnimationFrame(tick);
  }
  renderFrame();
  requestAnimationFrame(tick);
})();
</script>
</body>
</html>`;
}

async function generateStoryboardVideo(prompt) {
  const startedAt = Date.now();
  const plan = await planStoryboardScenes(prompt);

  const settled = await Promise.allSettled(
    plan.map((scene) => generateCloudflareImage(scene.prompt))
  );

  const frames = [];
  let firstErr = "";
  for (let i = 0; i < settled.length; i++) {
    const s = settled[i];
    if (s.status === "fulfilled" && s.value?.imageBase64) {
      frames.push({
        caption: plan[i].caption,
        motion: plan[i].motion,
        dataUrl: `data:${s.value.mimeType};base64,${s.value.imageBase64}`
      });
    } else if (!firstErr && s.status === "rejected") {
      firstErr = s.reason?.message || "Cloudflare image generation failed.";
    }
  }

  if (frames.length === 0) {
    throw new Error(firstErr || "Could not generate storyboard frames via Cloudflare.");
  }

  const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
  const videoHtml = buildStoryboardHtml(prompt, frames);
  return {
    videoHtml,
    html: videoHtml,
    isStoryboard: true,
    isApp: true,
    elapsedSec,
    text: `Motion storyboard ready (${frames.length} scenes in ${elapsedSec}s). Tap Open Live Preview to play.`,
    modelUsed: "flux-1-schnell storyboard (free tier)"
  };
}

function isGamePrompt(prompt = "") {
  return /\b(game|car|race|racing|drive|driving|drift|runner|endless|shooter|space\s*invader|snake|flappy|arcade|bike|truck|bus|highway|plane|jet|platformer|tetris|pong|breakout|brick|cricket|football|soccer|zombie|obstacle|dodger|maze|jump|mario|fighting|fps|sim|simulator|tic[- ]?tac[- ]?toe|chess|ludo|puzzle)\b/i.test(
    prompt
  );
}

function is3DPrompt(prompt = "") {
  return /\b(3d|3-d|three\.?js|webgl|first[- ]person|third[- ]person|fps|solar system|3d car|3d race|3d city|3d house|3d room|3d model|3d viewer|3d world|3d cube|3d space)\b/i.test(
    prompt
  );
}

function expandShortPrompt(prompt = "", is3D = false) {
  const clean = String(prompt || "").trim();
  const wordCount = clean.split(/\s+/).length;
  if (is3D && wordCount <= 3) {
    if (/\b(car|race|racing|drive|driving|bike|truck|highway|drift)\b/i.test(clean)) {
      return `Build a complete playable 3D ${clean} game using Three.js with a textured asphalt highway, curbs, scrolling buildings/trees/streetlamps, sky & fog, detailed multi-part player car with spinning wheels and headlights, traffic cars, nitro coins, collisions, speed/score/lives HUD, Start & Game Over/Play Again screens, touch buttons (left, right, brake, nitro, accelerate), and keyboard controls. Keep code clean (~260-360 lines).`;
    }
    return `Build a rich interactive 3D ${clean} scene/app using Three.js with procedural geometry, CanvasTexture details, clean Hemisphere + Directional lighting, smooth animations, touch-drag orbit/zoom controls, clean HUD buttons, and mobile-safe performance. Keep code clean (~220-340 lines).`;
  }
  if (!is3D && wordCount <= 2 && isGamePrompt(clean)) {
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
  const hasTarget = /\b(app|application|mini[- ]?app|game|3d|three\.?js|calculator|website|web\s*app|webpage|dashboard|tracker|timer|stopwatch|clock|to[- ]?do|quiz|car|racing|snake|flappy|tetris|pong|shooter|runner|cricket|tic[- ]?tac[- ]?toe|solar system)\b/i.test(p);
  const standaloneGame = (isGamePrompt(p) || is3DPrompt(p)) && p.split(/\s+/).length <= 12;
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

function hasDisallowedExternalScript(html, is3D) {
  const scriptSrcMatches = html.match(/<script[^>]+src\s*=\s*["'](https?:\/\/[^"']+)["']/gi) || [];
  for (const tag of scriptSrcMatches) {
    const m = tag.match(/src\s*=\s*["'](https?:\/\/[^"']+)["']/i);
    const url = m ? m[1] : "";
    const allowedLocal = is3D && /^https:\/\/aura\.local\/libs\/three\.(module|core)\.js$/i.test(url);
    if (!allowedLocal) return url;
  }
  return "";
}

function findHtmlIssues(prompt, html, finishReason = "", is3D = false) {
  const issues = [];
  if (finishReason === "MAX_TOKENS") {
    issues.push("Output was truncated (MAX_TOKENS). Write complete, concise code ending with </html>.");
  }
  if (!/<html[\s>]/i.test(html) || !/<\/html>/i.test(html)) {
    issues.push("HTML document is incomplete (missing <html> or </html>).");
  }
  if (!/<body[\s>]/i.test(html)) issues.push("Missing <body>.");

  const badScript = hasDisallowedExternalScript(html, is3D);
  if (badScript) {
    issues.push(`Contains disallowed external script URL (${badScript}). Use offline local assets only.`);
  }
  if (/<img[^>]+src\s*=\s*["']https?:\/\//i.test(html)) {
    issues.push("Contains external <img src=...> URL.");
  }
  if (/<link[^>]+href\s*=\s*["']https?:\/\//i.test(html)) {
    issues.push("Contains external <link href=...> URL.");
  }

  if (is3D) {
    if (/three\/(?:addons|examples)/i.test(html)) {
      issues.push("Imports unavailable 'three/addons' or 'three/examples' module (only core 'three' is bundled). Write controls/helpers directly.");
    }
    if (!/https:\/\/aura\.local\/libs\/three\.module\.js/i.test(html)) {
      issues.push("Missing import map pointing 'three' to 'https://aura.local/libs/three.module.js'.");
    }
    if (!/import\s+.*from\s+['"]three['"]/i.test(html)) {
      issues.push("Missing ES module import: import * as THREE from 'three';");
    }
    if (!/WebGLRenderer/i.test(html)) {
      issues.push("Missing THREE.WebGLRenderer setup.");
    }
    if (!/requestAnimationFrame|setAnimationLoop/i.test(html)) {
      issues.push("Missing animation loop (requestAnimationFrame or renderer.setAnimationLoop).");
    }
    if (/cdn\.jsdelivr\.net|unpkg\.com|cdnjs\.cloudflare\.com/i.test(html)) {
      issues.push("Contains external CDN URL; replace with 'https://aura.local/libs/three.module.js'.");
    }
    if (html.length < 1800) {
      issues.push("3D scene HTML is too minimal — add rich procedural geometry, lighting, animation, and touch controls.");
    }
  } else {
    if (/\.roundRect\s*\(/i.test(html)) {
      issues.push("Uses ctx.roundRect(); replace with classic moveTo/lineTo/arcTo helper.");
    }
    if (isGamePrompt(prompt)) {
      if (!/<canvas[\s>]/i.test(html)) issues.push("Game is missing a <canvas> element.");
      if (!/getContext\s*\(\s*['"]2d['"]\s*\)/i.test(html)) {
        issues.push("Game must use Canvas 2D getContext('2d').");
      }
      if (/getContext\s*\(\s*['"](?:webgl|webgl2|experimental-webgl)['"]/i.test(html)) {
        issues.push("2D mode uses WebGL instead of Canvas 2D; rewrite in Canvas 2D.");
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
  parts.push({ text: text || "Please analyze the attached file(s)." });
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
  timeoutMs = 34000,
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

async function generateAppHtml(userParts, chain = APP_CHAIN, systemText = APP_BUILDER_SYSTEM, onStatus = null, is3D = false) {
  let lastErr = null;
  for (const cfg of chain) {
    try {
      if (onStatus) onStatus(is3D ? `Building 3D (${cfg.model})` : `Building (${cfg.model})`);
      const result = await callGenerateContent({
        model: cfg.model,
        systemText,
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

async function buildAndValidateApp(prompt, attachments = [], force3D = false, onStatus = null) {
  const startedAt = Date.now();
  const is3D = Boolean(force3D || is3DPrompt(prompt));
  const systemText = is3D ? APP_BUILDER_3D_SYSTEM : APP_BUILDER_SYSTEM;
  const effectivePrompt = expandShortPrompt(prompt, is3D);
  const userParts = buildUserParts(effectivePrompt, attachments);

  let { html, modelUsed, finishReason } = await generateAppHtml(userParts, APP_CHAIN, systemText, onStatus, is3D);
  let issues = findHtmlIssues(effectivePrompt, html, finishReason, is3D);
  let repaired = false;

  const elapsedMs = Date.now() - startedAt;
  if (issues.length > 0 && elapsedMs < 32000) {
    repaired = true;
    if (onStatus) onStatus(is3D ? "Refining 3D scene" : "Refining visuals");
    const repairText = is3D
      ? [
          `Original 3D user request:\n${effectivePrompt}`,
          `Fix these Three.js issues:\n- ${issues.join("\n- ")}`,
          `Return ONE complete self-contained HTML5 document (<!DOCTYPE html> ... </html>) using importmap {"imports":{"three":"https://aura.local/libs/three.module.js"}}, core 'three' ONLY (NO OrbitControls/addons/CDN), renderer shadowMap disabled, pixelRatio capped <= 1.5, full visible 3D scene on first frame, and touch controls.`,
          `Previous HTML (first 10000 chars):\n${html.slice(0, 10000)}`
        ].join("\n\n")
      : [
          `Original user request:\n${effectivePrompt}`,
          `Fix these issues:\n- ${issues.join("\n- ")}`,
          `Return ONE complete self-contained HTML5 document (<!DOCTYPE html> ... </html>) with rich Canvas 2D visuals drawn on the very first frame, zero external URLs, zero ctx.roundRect().`,
          `Previous HTML (first 10000 chars):\n${html.slice(0, 10000)}`
        ].join("\n\n");

    try {
      const fixed = await generateAppHtml(
        [{ text: repairText }],
        [
          { model: "gemini-helium", thinking: "low", timeoutMs: 28000 },
          { model: "gemini-3.5-flash-lite", thinking: "low", timeoutMs: 24000 }
        ],
        systemText,
        onStatus,
        is3D
      );
      if (fixed.html && fixed.html.length >= html.length * 0.55) {
        html = fixed.html;
        modelUsed = fixed.modelUsed;
        issues = findHtmlIssues(effectivePrompt, html, fixed.finishReason, is3D);
      }
    } catch (repairErr) {
      console.warn("[AppBuilder] Repair skipped:", repairErr.message);
    }
  }

  const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
  return { html, modelUsed, repaired, elapsedSec, is3d: is3D, remainingIssues: issues };
}

// Background job store (avoids single-request HTTP timeouts)
const buildJobs = new Map();

function pruneOldBuildJobs() {
  const cutoff = Date.now() - 10 * 60 * 1000;
  for (const [id, job] of buildJobs.entries()) {
    if (job.startedAt < cutoff) buildJobs.delete(id);
  }
}

function makeBuildReply(built) {
  const kind = built.is3d ? "3D app" : "app";
  return built.repaired
    ? `Built & checked ${kind} in ${built.elapsedSec}s (${built.modelUsed}). Tap Open Live Preview.`
    : `Built ${kind} in ${built.elapsedSec}s (${built.modelUsed}). Tap Open Live Preview.`;
}

// Health & config check
app.get("/", (req, res) => {
  res.json({
    ok: true,
    service: "aura-ai-server",
    apiKeyConfigured: Boolean(GEMINI_API_KEY),
    cloudflareImageConfigured: Boolean(CF_ACCOUNT_ID && CF_API_TOKEN),
    imageProvider: IMAGE_PROVIDER,
    videoProvider: VIDEO_PROVIDER,
    threeSupport: true,
    appChain: APP_CHAIN.map((c) => `${c.model}:${c.thinking}`),
    chatPrimary: CHAT_PRIMARY_MODEL,
    image: IMAGE_MODEL,
    cfImage: CF_IMAGE_MODEL,
    video: VIDEO_MODEL,
    videoResolution: VIDEO_RESOLUTION,
    videoMaxSeconds: VIDEO_MAX_SECONDS
  });
});

app.get("/health", (req, res) => {
  res.json({
    ok: true,
    apiKeyConfigured: Boolean(GEMINI_API_KEY),
    cloudflareImageConfigured: Boolean(CF_ACCOUNT_ID && CF_API_TOKEN),
    videoProvider: VIDEO_PROVIDER,
    threeSupport: true
  });
});

// Async job-polling App & 3D Builder endpoints
app.post("/build-app-start", (req, res) => {
  pruneOldBuildJobs();
  const prompt = String(req.body?.prompt || req.body?.message || "").trim();
  const attachments = Array.isArray(req.body?.attachments) ? req.body.attachments : [];
  const force3D = Boolean(req.body?.is3d === true || req.body?.mode === "3d");
  if (!prompt && attachments.length === 0) {
    return res.status(400).json({ error: "Missing 'prompt'." });
  }

  const jobId = crypto.randomUUID();
  const job = {
    state: "running",
    status: force3D ? "Starting 3D builder" : "Starting app builder",
    startedAt: Date.now(),
    result: null,
    error: ""
  };
  buildJobs.set(jobId, job);

  (async () => {
    try {
      const built = await buildAndValidateApp(
        prompt || (force3D ? "Build an interactive 3D scene based on the attached file." : "Build an interactive app based on the attached file."),
        attachments,
        force3D,
        (st) => { job.status = st; }
      );
      job.state = "done";
      job.status = "Ready";
      job.result = { ...built, isApp: true, reply: makeBuildReply(built) };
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
  if (job.state === "done") return res.json({ state: "done", elapsedSec, ...job.result });
  if (job.state === "error") return res.json({ state: "error", elapsedSec, error: job.error });
  return res.json({ state: "running", elapsedSec, status: job.status });
});

// Synchronous fallback App & 3D Builder endpoint
app.post("/build-app", async (req, res) => {
  try {
    const prompt = String(req.body?.prompt || req.body?.message || "").trim();
    const attachments = Array.isArray(req.body?.attachments) ? req.body.attachments : [];
    const force3D = Boolean(req.body?.is3d === true || req.body?.mode === "3d");
    if (!prompt && attachments.length === 0) {
      return res.status(400).json({ error: "Missing 'prompt'." });
    }
    const built = await buildAndValidateApp(
      prompt || (force3D ? "Build an interactive 3D scene based on the attached file." : "Build an interactive app based on the attached file."),
      attachments,
      force3D
    );
    return res.json({ ...built, isApp: true, reply: makeBuildReply(built) });
  } catch (err) {
    console.error("[/build-app]", err);
    return res.status(err.httpStatus || 502).json({ error: err.message || "App build failed." });
  }
});

// Runtime error auto-repair endpoint (2D & 3D aware)
app.post("/repair-app", async (req, res) => {
  try {
    const startedAt = Date.now();
    const rawPrompt = String(req.body?.prompt || "Fix the game/app").trim();
    const brokenHtml = String(req.body?.html || "").trim();
    const is3D = Boolean(
      req.body?.is3d === true ||
      req.body?.mode === "3d" ||
      is3DPrompt(rawPrompt) ||
      /three\.module\.js|WebGLRenderer/i.test(brokenHtml)
    );
    const prompt = expandShortPrompt(rawPrompt, is3D);
    const runtimeError = String(req.body?.error || "Blank screen, crash, or missing visuals").trim();

    if (!brokenHtml) {
      const built = await buildAndValidateApp(prompt, [], is3D);
      return res.json({ ...built, repaired: true, isApp: true, reply: makeBuildReply(built) });
    }

    const repairPrompt = is3D
      ? [
          `Original 3D request:\n${prompt}`,
          `Bug / WebGL error to fix:\n${runtimeError}`,
          `Return ONE complete fixed Three.js HTML5 document (<!DOCTYPE html> ... </html>). MUST include <script type="importmap">{"imports":{"three":"https://aura.local/libs/three.module.js"}}</script>, core 'three' only (no OrbitControls/addons/CDN), shadowMap disabled, pixelRatio capped <= 1.5, capped particles (<= 40), first-frame visible 3D scene, and touch controls.`,
          `Current HTML (first 14000 chars):\n${brokenHtml.slice(0, 14000)}`
        ].join("\n\n")
      : [
          `Original user request:\n${prompt}`,
          `Bug / error to fix:\n${runtimeError}`,
          `Return ONE complete fixed HTML5 document (<!DOCTYPE html> ... </html>). Ensure a full-screen 2D <canvas> draws environment, road/arena, player sprite, obstacles, HUD, and Start/Game Over screens immediately on load, zero external URLs, no ctx.roundRect(), capped particles (<= 40), and clean WebView compatibility.`,
          `Current HTML (first 14000 chars):\n${brokenHtml.slice(0, 14000)}`
        ].join("\n\n");

    const systemText = is3D ? APP_BUILDER_3D_SYSTEM : APP_BUILDER_SYSTEM;
    const fixed = await generateAppHtml([{ text: repairPrompt }], APP_CHAIN, systemText, null, is3D);
    const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
    const issues = findHtmlIssues(prompt, fixed.html, fixed.finishReason, is3D);

    return res.json({
      html: fixed.html,
      modelUsed: fixed.modelUsed,
      repaired: true,
      elapsedSec,
      is3d: is3D,
      remainingIssues: issues,
      isApp: true,
      reply: `Repaired ${is3D ? "3D app" : "app"} in ${elapsedSec}s (${fixed.modelUsed}).`
    });
  } catch (err) {
    console.error("[/repair-app]", err);
    return res.status(err.httpStatus || 502).json({ error: err.message || "Repair failed." });
  }
});

// Chat endpoint (auto-routes app/game/3D build requests)
app.post("/chat", async (req, res) => {
  try {
    const message = String(req.body?.message || req.body?.prompt || "").trim();
    const attachments = Array.isArray(req.body?.attachments) ? req.body.attachments : [];
    if (!message && attachments.length === 0) {
      return res.status(400).json({ error: "Missing 'message'." });
    }

    if (req.body?.autoBuild !== false && message && isAppBuildRequest(message)) {
      const built = await buildAndValidateApp(message, attachments, is3DPrompt(message));
      return res.json({
        reply: makeBuildReply(built),
        text: makeBuildReply(built),
        html: built.html,
        modelUsed: built.modelUsed,
        repaired: built.repaired,
        elapsedSec: built.elapsedSec,
        is3d: built.is3d,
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
    return res.json({ reply, text: reply, modelUsed, isApp: false, is3d: false });
  } catch (err) {
    console.error("[/chat]", err);
    return res.status(err.httpStatus || 502).json({ error: err.message || "Chat request failed." });
  }
});

// Image generation: Cloudflare free tier (FLUX.1 Schnell) + Gemini Nano Banana 2.1 (paid tier)
app.post("/generate-image", async (req, res) => {
  let cfErrorMsg = "";
  try {
    const prompt = String(req.body?.prompt || req.body?.message || "").trim();
    if (!prompt) return res.status(400).json({ error: "Missing 'prompt'." });

    const hasCF = Boolean(CF_ACCOUNT_ID && CF_API_TOKEN);
    const tryCF = IMAGE_PROVIDER === "cloudflare" || (IMAGE_PROVIDER === "auto" && hasCF);

    if (tryCF) {
      try {
        const cfResult = await generateCloudflareImage(prompt);
        return res.json(cfResult);
      } catch (cfErr) {
        cfErrorMsg = cfErr.message || "Cloudflare image request failed.";
        console.warn("[/generate-image] Cloudflare failed:", cfErrorMsg);
        if (IMAGE_PROVIDER === "cloudflare") {
          return res.status(cfErr.httpStatus || 502).json({ error: cfErrorMsg });
        }
      }
    }

    const result = await callGenerateContent({
      model: IMAGE_MODEL,
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      responseModalities: ["TEXT", "IMAGE"],
      timeoutMs: 75000,
      retries: 1
    });

    const imagePart = (result.parts || []).find((p) => p.inlineData && p.inlineData.data);
    if (!imagePart) {
      const baseErr = result.text || `No image returned by ${IMAGE_MODEL}.`;
      return res.status(502).json({
        error: cfErrorMsg ? `${cfErrorMsg} | Gemini fallback: ${baseErr}` : baseErr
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
    const geminiErr = err.message || "Image generation failed.";
    const combined = cfErrorMsg
      ? `${cfErrorMsg} | Gemini fallback: ${geminiErr}`
      : (err.httpStatus === 402
          ? `${geminiErr} Add free CF_ACCOUNT_ID + CF_API_TOKEN in Render env vars to generate images at ₹0.`
          : geminiErr);
    return res.status(err.httpStatus || 502).json({ error: combined });
  }
});

// Video generation: Paid Gemini Omni MP4 OR automatic free Storyboard Motion Video (Cloudflare FLUX)
app.post("/generate-video", async (req, res) => {
  try {
    const prompt = String(req.body?.prompt || req.body?.message || "").trim();
    if (!prompt) return res.status(400).json({ error: "Missing 'prompt'." });

    const hasCF = Boolean(CF_ACCOUNT_ID && CF_API_TOKEN);

    if (VIDEO_PROVIDER === "storyboard") {
      const sb = await generateStoryboardVideo(prompt);
      return res.json(sb);
    }

    if (!GEMINI_API_KEY) {
      if (VIDEO_PROVIDER === "auto" && hasCF) {
        const sb = await generateStoryboardVideo(prompt);
        return res.json(sb);
      }
      return res.status(500).json({ error: "GEMINI_API_KEY is not configured in Render environment variables." });
    }

    const reqSec = parseInt(String(req.body?.duration || VIDEO_MAX_SECONDS).replace(/[^\d]/g, ""), 10) || VIDEO_MAX_SECONDS;
    const duration = `${Math.min(VIDEO_MAX_SECONDS, Math.max(3, reqSec))}s`;
    const resolution = ["360p", "720p", "1080p", "4k"].includes(VIDEO_RESOLUTION) ? VIDEO_RESOLUTION : "360p";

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
          resolution,
          delivery: "inline"
        }
      })
    });

    if (!response.ok) {
      const rawText = await response.text().catch(() => "");
      const info = buildErrorInfo(response.status, rawText, VIDEO_MODEL);
      // Automatically fall back to free Storyboard Motion Video when paid video returns 402/429
      if ((info.status === 402 || info.status === 429) && VIDEO_PROVIDER === "auto" && hasCF) {
        console.warn("[/generate-video] Paid video unavailable, falling back to free Storyboard:", info.status);
        const sb = await generateStoryboardVideo(prompt);
        return res.json(sb);
      }
      const extra = info.status === 402
        ? " Real AI video has no free API tier — enable paid Gemini billing or set VIDEO_PROVIDER=storyboard."
        : "";
      return res.status(info.status).json({ error: info.message + extra });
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
        error: `No video data returned. Confirm paid billing is enabled for ${VIDEO_MODEL}.`
      });
    }

    return res.json({
      videoBase64,
      mimeType,
      text: `Video generated (${duration}, ${resolution}).`,
      modelUsed: VIDEO_MODEL
    });
  } catch (err) {
    console.error("[/generate-video]", err);
    return res.status(err.httpStatus || 502).json({ error: err.message || "Video generation failed." });
  }
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(
    `Aura AI server ready on port ${PORT} (Node ${process.version}, three=true, geminiKey=${Boolean(GEMINI_API_KEY)}, cfImage=${Boolean(CF_ACCOUNT_ID && CF_API_TOKEN)}, videoProvider=${VIDEO_PROVIDER})`
  );
});
