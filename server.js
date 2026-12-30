const express = require("express");
const cors = require("cors");
const crypto = require("crypto");

const app = express();
app.use(cors());
app.use(express.json({ limit: "15mb" }));

const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
const GEMINI_URL = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`;

const buildJobs = new Map();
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

async function callGemini(parts) {
  if (!GEMINI_API_KEY) {
    throw new Error("GEMINI_API_KEY is not set on Render.");
  }

  const response = await fetch(`${GEMINI_URL}?key=${GEMINI_API_KEY}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts }],
    }),
  });

  const rawText = await response.text();
  let data = {};
  try {
    data = JSON.parse(rawText);
  } catch {
    throw new Error(`Invalid response from Gemini (HTTP ${response.status}).`);
  }

  if (!response.ok || data?.error) {
    throw new Error(data?.error?.message || `Gemini API error (HTTP ${response.status}).`);
  }

  const candidateParts = data?.candidates?.[0]?.content?.parts || [];
  const textParts = candidateParts
    .filter((p) => typeof p.text === "string" && !p.thought)
    .map((p) => p.text);
  const text = (textParts.length > 0
    ? textParts.join("\n")
    : candidateParts.map((p) => p.text || "").join("")
  ).trim();

  if (!text) {
    const reason =
      data?.promptFeedback?.blockReason ||
      data?.candidates?.[0]?.finishReason ||
      "empty response";
    throw new Error(`Gemini returned no text (${reason}).`);
  }

  return text;
}

async function runBuildJob(jobId, userPrompt) {
  const job = buildJobs.get(jobId);
  if (!job) return;

  try {
    // 1. Plan app structure
    job.step = "planning";
    job.updatedAt = Date.now();
    const plan = stripFences(
      await callGemini([
        {
          text:
            "Return ONLY valid JSON with keys title, screens, coreFeatures, and stateKeys for this mobile web app. No explanation.\nRequest: " +
            userPrompt,
        },
      ])
    );

    // 2. Generate complete single-file HTML/CSS/JS
    job.step = "generating";
    job.updatedAt = Date.now();
    let html = extractHtml(
      await callGemini([
        {
          text:
            "Build a complete, working, self-contained single-file index.html mobile app.\n" +
            "Rules:\n" +
            "- Inline ALL CSS in <style> and ALL JavaScript in <script>.\n" +
            "- Include <meta name=\"viewport\" content=\"width=device-width, initial-scale=1.0\">.\n" +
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
      ])
    );

    // 3. Verify structure and auto-repair if incomplete
    job.step = "verifying";
    job.updatedAt = Date.now();
    if (isHtmlBroken(html)) {
      html = extractHtml(
        await callGemini([
          {
            text:
              "Fix this incomplete or broken single-file HTML app so all tags close cleanly, CSS is inline, and all JavaScript buttons/state work with zero errors. Return ONLY raw HTML starting with <!DOCTYPE html> and ending with </html>:\n\n" +
              html,
          },
        ])
      );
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

    const reply = await callGemini(parts);
    res.json({ reply });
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

    const fixed = extractHtml(
      await callGemini([
        {
          text:
            "Fix these runtime errors inside the single-file HTML app without removing features. Keep all CSS and JS inline with no external CDNs. Return ONLY raw HTML starting with <!DOCTYPE html> and ending with </html>.\n\nErrors:\n" +
            errors +
            "\n\nHTML:\n" +
            html,
        },
      ])
    );

    if (!fixed) {
      throw new Error("Repair returned empty HTML.");
    }

    return res.json({ html: fixed });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Repair failed" });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`AURA AI server running on port ${PORT}`);
});
