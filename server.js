const http = require("http");
const fs = require("fs");
const path = require("path");
const { parseEnv } = require("util");

const host = "127.0.0.1";
const port = Number(process.env.PORT || 5173);
const root = __dirname;

const OPENAI_URL = "https://api.openai.com/v1/audio/transcriptions";
const DEFAULT_MODEL = "gpt-transcribe";
// 40 seconds of 16 kHz, 16-bit mono WAV is about 1.3 MB.
const MAX_AUDIO_BYTES = 2_000_000;
const TIMEOUT_MS = 25_000;

const contentTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8"
};

// Only .env.local is used, so another OPENAI_API_KEY set in Windows is never charged by surprise.
// It is read on every request, so a key added while the server runs works without a restart.
function readEnv() {
  const file = path.join(root, ".env.local");
  try {
    return parseEnv(fs.readFileSync(file, "utf8"));
  } catch {
    return {};
  }
}

function sendJson(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

function isSameOrigin(req) {
  if (req.headers["sec-fetch-site"] === "same-origin") return true;
  const origin = req.headers.origin;
  if (!origin) return false;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      // Keep draining, but stop storing: anything above the limit is rejected.
      if (size <= MAX_AUDIO_BYTES) chunks.push(chunk);
    });
    req.on("end", () => resolve({ audio: Buffer.concat(chunks), size }));
    req.on("error", reject);
  });
}

// GET reports whether a key is configured; POST forwards one WAV recording to OpenAI.
async function handleTranscribe(req, res) {
  const env = readEnv();
  const apiKey = (env.OPENAI_API_KEY || "").trim();
  if (req.method === "GET") return sendJson(res, 200, { configured: Boolean(apiKey) });
  if (req.method !== "POST") return sendJson(res, 405, { error: "method-not-allowed" });
  if (!isSameOrigin(req)) return sendJson(res, 403, { error: "forbidden" });
  if (!apiKey) return sendJson(res, 503, { error: "not-configured" });
  if (Number(req.headers["content-length"] || 0) > MAX_AUDIO_BYTES) return sendJson(res, 413, { error: "too-large" });

  const { audio, size } = await readBody(req);
  if (!size) return sendJson(res, 400, { error: "empty-audio" });
  if (size > MAX_AUDIO_BYTES) return sendJson(res, 413, { error: "too-large" });

  const model = (env.OPENAI_TRANSCRIBE_MODEL || "").trim() || DEFAULT_MODEL;
  const form = new FormData();
  form.append("file", new Blob([audio], { type: "audio/wav" }), "answer.wav");
  form.append("model", model);
  form.append("response_format", "json");
  // gpt-transcribe replaced the single language field with a list and rejects both together.
  form.append(model.startsWith("gpt-transcribe") ? "languages[]" : "language", "en");

  try {
    const response = await fetch(OPENAI_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}` },
      body: form,
      signal: AbortSignal.timeout(TIMEOUT_MS)
    });
    if (!response.ok) {
      const failure = await response.json().catch(() => null);
      const errorCode = failure?.error?.code || failure?.error?.type || "";
      // Codes only: OpenAI's error message can contain part of the key.
      console.error(`OpenAI transcription failed: ${response.status} ${errorCode}`);
      const code = response.status === 401 ? "invalid-key"
        : failure?.error?.code === "insufficient_quota" ? "quota" : "transcription-failed";
      return sendJson(res, 502, { error: code });
    }
    const payload = await response.json();
    return sendJson(res, 200, { text: payload.text || "" });
  } catch (error) {
    console.error(`OpenAI transcription failed: ${error?.name || "unknown error"}`);
    return sendJson(res, 502, { error: "transcription-failed" });
  }
}

function resolveRequestPath(url) {
  const requestPath = decodeURIComponent(url.split("?")[0]);
  const relativePath = requestPath === "/" ? "index.html" : requestPath.replace(/^\/+/, "");
  const filePath = path.resolve(root, relativePath);

  if (filePath !== root && !filePath.startsWith(root + path.sep)) {
    return null;
  }
  // Never serve dotfiles such as .env.local (the API key) or .git.
  if (path.relative(root, filePath).split(path.sep).some((part) => part.startsWith("."))) {
    return null;
  }

  return filePath;
}

const server = http.createServer((req, res) => {
  if (req.url.split("?")[0] === "/api/transcribe") {
    handleTranscribe(req, res).catch(() => sendJson(res, 500, { error: "transcription-failed" }));
    return;
  }

  let filePath;
  try {
    filePath = resolveRequestPath(req.url);
  } catch {
    filePath = null;
  }

  if (!filePath) {
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Forbidden");
    return;
  }

  fs.readFile(filePath, (error, data) => {
    if (error) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not found");
      return;
    }

    const contentType = contentTypes[path.extname(filePath)] || "application/octet-stream";
    res.writeHead(200, { "Content-Type": contentType });
    res.end(data);
  });
});

server.listen(port, host, () => {
  console.log(`English Agent running at http://${host}:${port}`);
  const configured = Boolean((readEnv().OPENAI_API_KEY || "").trim());
  console.log(configured
    ? "OpenAI speech to text: ready."
    : "OpenAI speech to text: no OPENAI_API_KEY in .env.local, using the browser's built-in recognition.");
  console.log("Press Ctrl+C to stop.");
});
