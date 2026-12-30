const express = require("express");
const cors = require("cors");
const crypto = require("crypto");

const app = express();
app.use(cors());
app.use(express.json({ limit: "15mb" }));

const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || "";
const MODEL_CHAIN = [
  ...new Set(
    [
      process.env.GEMINI_MODEL,
      "gemini-3.5-flash-lite",
      "gemini-3.1-flash-lite",
      "gemini-3.8-flash",
      "gemini-3.6-flash",
      "gemini-helium",
    ].filter(Boolean)
  ),
];

const benchedUntil = new Map();
const buildJobs = new Map();
const reportLogs = [];
const MAX_REPORTS = 200;
const JOB_TTL_MS = 15 * 60 * 1000;

setInterval(() => {
  const now = Date.now();
  for (const [id, job] of buildJobs.entries()) {
    if (now - job.updatedAt > JOB_TTL_MS) {
      buildJobs.delete(id);
    }
  }
}, 60 * 1000).unref();

function stripFences(raw) {
  if (!raw) return "";
  const match = raw.match(/```(?:html|json)?\s*([\s\S]*?)```/i);
  return (match ? match[1] : raw).trim();
}

function extractHtml(raw) {
  if (!raw) return "";
  const text = raw.trim();
  const low = text.toLowerCase();

  const fencedHtml = low.indexOf("```html");
  if (fencedHtml >= 0) {
    let start = text.indexOf("\n", fencedHtml);
    start = start < 0 ? fencedHtml + 7 : start + 1;
    const end = text.indexOf("```", start);
    if (end > start) {
      return text.slice(start, end).trim();
    }
  }

  let docStart = low.indexOf("<!doctype html");
  if (docStart < 0) docStart = low.indexOf("<html");
  const docEnd = low.lastIndexOf("</html>");
  if (docStart >= 0 && docEnd > docStart) {
    return text.slice(docStart, docEnd + 7).trim();
  }

  return stripFences(text);
}

function isHtmlBroken(html) {
  if (!html) return true;
  const low = html.toLowerCase();
  return (
    !low.includes("<!doctype html") ||
    !low.includes("</html>") ||
    !low.includes("<script") ||
    !low.includes("</script>")
  );
}

function getOrderedModels() {
  const now = Date.now();
  const healthy = MODEL_CHAIN.filter((m) => (benchedUntil.get(m) || 0) <= now);
  if (healthy.length > 0) return healthy;
  return [...MODEL_CHAIN].sort(
    (a, b) => (benchedUntil.get(a) || 0) - (benchedUntil.get(b) || 0)
  );
}

function benchModel(model, ms) {
  benchedUntil.set(model, Date.now() + ms);
}

function isFatalAuthError(status, message) {
  return (
    status === 401 ||
    status === 403 ||
    /api key not valid|api_key_invalid|permission denied/i.test(message || "")
  );
}

function isTemporaryModelError(status, message) {
  return (
    [429, 500, 502, 503, 504].includes(status) ||
    /high demand|overloaded|unavailable|resource_exhausted|quota|try again|timed out/i.test(
      message || ""
    )
  );
}

function clip(value, maxLen) {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  return trimmed.length > maxLen ? trimmed.slice(0, maxLen) + "..." : trimmed;
}

async function callSingleModel(model, parts, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${GEMINI_API_KEY}`;

  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ contents: [{ parts }] }),
      signal: controller.signal,
    });

    const rawText = await response.text();
    let data = {};
    try {
      data = JSON.parse(rawText);
    } catch {
      const err = new Error(`Invalid JSON from ${model} (HTTP ${response.status}).`);
      err.status = response.status;
      throw err;
    }

    if (!response.ok || data?.error) {
      const err = new Error(
        data?.error?.message || `Gemini API error on ${model} (HTTP ${response.status}).`
      );
      err.status = response.status;
      throw err;
    }

    const candidateParts = data?.candidates?.[0]?.content?.parts || [];
    const textParts = candidateParts
      .filter((p) => typeof p.text === "string" && !p.thought)
      .map((p) => p.text);
    const text = (
      textParts.length > 0
        ? textParts.join("\n")
        : candidateParts.map((p) => p.text || "").join("")
    ).trim();

    if (!text) {
      const reason =
        data?.promptFeedback?.blockReason ||
        data?.candidates?.[0]?.finishReason ||
        "empty response";
      const err = new Error(`${model} returned no text (${reason}).`);
      err.status = 502;
      throw err;
    }

    return text;
  } catch (err) {
    if (err.name === "AbortError") {
      const timeoutErr = new Error(`Timed out waiting for ${model}.`);
      timeoutErr.status = 504;
      throw timeoutErr;
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function callGemini(parts, timeoutMs = 28000) {
  if (!GEMINI_API_KEY) {
    throw new Error("GEMINI_API_KEY is not set on Render.");
  }

  const models = getOrderedModels();
  let lastError = null;

  for (const model of models) {
    try {
      const text = await callSingleModel(model, parts, timeoutMs);
      console.log(`[Gemini] OK using ${model}`);
      return { text, model };
    } catch (err) {
      lastError = err;
      console.warn(`[Gemini] ${model} failed (${err.status || "err"}): ${err.message}`);

      if (isFatalAuthError(err.status, err.message)) {
        throw err;
      }

      if (err.status === 404) {
        benchModel(model, 10 * 60 * 1000);
        continue;
      }

      if (isTemporaryModelError(err.status, err.message)) {
        const cooldownMs = err.status === 429 ? 60 * 1000 : 2 * 60 * 1000;
        benchModel(model, cooldownMs);
        continue;
      }

      continue;
    }
  }

  const details = lastError?.message || "All models unavailable.";
  if (isTemporaryModelError(lastError?.status, details)) {
    throw new Error(`All Gemini models are temporarily busy. Please try again in a minute. (${details})`);
  }
  throw new Error(details);
}

async function runBuildJob(jobId, userPrompt) {
  const job = buildJobs.get(jobId);
  if (!job) return;

  try {
    // 1. Plan app structure
    job.step = "planning";
    job.updatedAt = Date.now();
    const planRes = await callGemini(
      [
        {
          text:
            "Return ONLY valid JSON with keys title, screens, coreFeatures, and stateKeys for this mobile web app. No explanation.\nRequest: " +
            userPrompt,
        },
      ],
      20000
    );
    const plan = stripFences(planRes.text);

    // 2. Generate complete single-file HTML/CSS/JS
    job.step = "generating";
    job.updatedAt = Date.now();
    const genRes = await callGemini(
      [
        {
          text:
            "Build a complete, working, self-contained single-file index.html mobile app.\n" +
            "Rules:\n" +
            "- Inline ALL CSS in <style> and ALL JavaScript in <script>.\n" +
            '- Include <meta name="viewport" content="width=device-width, initial-scale=1.0">.\n' +
            "- Do NOT use external CDNs, fonts, or scripts so it works offline in Android WebView.\n" +
            "- Wrap any localStorage calls in try/catch.\n" +
            "- Clean, modern, touch-friendly mobile UI.\n" +
            "- Zero placeholder TODOs or broken buttons.\n" +
            "- Return ONLY raw HTML starting with <!DOCTYPE html> and ending with </html>.\n\n" +
            "Plan:\n" +
            plan +
            "\n\nUser request:\n" +
            userPrompt,
        },
      ],
      30000
    );
    let html = extractHtml(genRes.text);
    job.model = genRes.model;

    // 3. Verify structure and auto-repair if incomplete
    job.step = "verifying";
    job.updatedAt = Date.now();
    if (isHtmlBroken(html)) {
      const fixRes = await callGemini(
        [
          {
            text:
              "Fix this incomplete or broken single-file HTML app so all tags close cleanly, CSS is inline, and all JavaScript buttons/state work with zero errors. Return ONLY raw HTML starting with <!DOCTYPE html> and ending with </html>:\n\n" +
              html,
          },
        ],
        30000
      );
      html = extractHtml(fixRes.text);
      job.model = fixRes.model;
    }

    if (!html) {
      throw new Error("Generated HTML was empty.");
    }

    job.status = "done";
    job.step = "done";
    job.html = html;
  } catch (err) {
    job.status = "error";
    job.error = err.message || "Build failed";
  }

  job.updatedAt = Date.now();
}

app.get("/", (req, res) => {
  res.send("AURA AI Server by GV Tejesh is online!");
});

app.get("/health", (req, res) => {
  res.json({ ok: true, models: MODEL_CHAIN, activeOrder: getOrderedModels() });
});

app.post("/chat", async (req, res) => {
  try {
    const { message, prompt, image } = req.body || {};
    const parts = [];

    if (image) {
      parts.push({
        inlineData: {
          mimeType: "image/jpeg",
          data: image,
        },
      });
    }

    const userText =
      (typeof message === "string" && message.trim()) ||
      (typeof prompt === "string" && prompt.trim()) ||
      "Describe and analyze this image in detail.";

    parts.push({ text: userText });

    const result = await callGemini(parts, 28000);
    res.json({ reply: result.text, model: result.model });
  } catch (err) {
    res.status(500).json({ reply: "Server error: " + err.message });
  }
});

app.post("/build-app", (req, res) => {
  const prompt = String(req.body?.prompt || req.body?.message || "").trim();
  if (!prompt) {
    return res.status(400).json({ error: "Missing prompt" });
  }
  if (!GEMINI_API_KEY) {
    return res.status(500).json({ error: "GEMINI_API_KEY is not set on Render." });
  }

  const jobId = crypto.randomUUID();
  buildJobs.set(jobId, {
    status: "running",
    step: "queued",
    html: null,
    error: null,
    model: null,
    updatedAt: Date.now(),
  });

  runBuildJob(jobId, prompt);
  return res.status(202).json({ jobId });
});

app.get("/build-status/:jobId", (req, res) => {
  const job = buildJobs.get(req.params.jobId);
  if (!job) {
    return res.status(404).json({ error: "Job expired or not found" });
  }
  return res.json({
    status: job.status,
    step: job.step,
    html: job.html,
    error: job.error,
    model: job.model,
  });
});

app.post("/repair-app", async (req, res) => {
  try {
    const html = typeof req.body?.html === "string" ? req.body.html : "";
    const errors = Array.isArray(req.body?.errors)
      ? req.body.errors.join("\n")
      : String(req.body?.errors || "");

    if (!html.trim()) {
      return res.status(400).json({ error: "Missing html" });
    }

    const fixRes = await callGemini(
      [
        {
          text:
            "Fix these runtime errors inside the single-file HTML app without removing features. Keep all CSS and JS inline with no external CDNs. Return ONLY raw HTML starting with <!DOCTYPE html> and ending with </html>.\n\nErrors:\n" +
            errors +
            "\n\nHTML:\n" +
            html,
        },
      ],
      30000
    );

    const fixed = extractHtml(fixRes.text);
    if (!fixed) {
      throw new Error("Repair returned empty HTML.");
    }

    return res.json({ html: fixed, model: fixRes.model });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Repair failed" });
  }
});

app.post("/report-ai", (req, res) => {
  const reason = clip(req.body?.reason, 120);
  if (!reason) {
    return res.status(400).json({ error: "Missing report reason" });
  }

  const entry = {
    id: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    source: clip(req.body?.source || "chat", 40),
    reason,
    note: clip(req.body?.note || "", 500),
    prompt: clip(req.body?.prompt || "", 1000),
    content: clip(req.body?.content || "", 2000),
  };

  reportLogs.unshift(entry);
  if (reportLogs.length > MAX_REPORTS) {
    reportLogs.length = MAX_REPORTS;
  }

  console.log("[AI REPORT]", JSON.stringify(entry));
  return res.status(201).json({ ok: true, reportId: entry.id });
});

app.get("/reports", (req, res) => {
  if (!ADMIN_TOKEN) {
    return res.status(403).json({ error: "Set ADMIN_TOKEN on Render to view reports." });
  }
  const provided = String(req.headers["x-admin-token"] || "");
  if (provided !== ADMIN_TOKEN) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  return res.json({ count: reportLogs.length, reports: reportLogs });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`AURA AI server running on port ${PORT} with models: ${MODEL_CHAIN.join(", ")}`);
});
