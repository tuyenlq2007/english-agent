// Netlify version of the /api/transcribe endpoint in server.js: holds the OpenAI key and
// forwards one recording at a time. Set OPENAI_API_KEY (and optionally OPENAI_TRANSCRIBE_MODEL)
// in the site's environment variables.
const OPENAI_URL = "https://api.openai.com/v1/audio/transcriptions";
const DEFAULT_MODEL = "gpt-transcribe";
// 40 seconds of 16 kHz, 16-bit mono WAV is about 1.3 MB.
const MAX_AUDIO_BYTES = 2_000_000;
const TIMEOUT_MS = 25_000;

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }
  });
}

function isSameOrigin(request) {
  // Set by the browser itself, and still right when a proxy changes the host name.
  if (request.headers.get("sec-fetch-site") === "same-origin") return true;
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try {
    return new URL(origin).host === new URL(request.url).host;
  } catch {
    return false;
  }
}

// GET reports whether a key is configured; POST transcribes a WAV body.
export default async (request) => {
  const apiKey = (process.env.OPENAI_API_KEY || "").trim();
  if (request.method === "GET") return json(200, { configured: Boolean(apiKey) });
  if (request.method !== "POST") return json(405, { error: "method-not-allowed" });
  if (!isSameOrigin(request)) return json(403, { error: "forbidden" });
  if (!apiKey) return json(503, { error: "not-configured" });
  if (Number(request.headers.get("content-length") || 0) > MAX_AUDIO_BYTES) return json(413, { error: "too-large" });

  const audio = await request.arrayBuffer();
  if (!audio.byteLength) return json(400, { error: "empty-audio" });
  if (audio.byteLength > MAX_AUDIO_BYTES) return json(413, { error: "too-large" });

  const model = (process.env.OPENAI_TRANSCRIBE_MODEL || "").trim() || DEFAULT_MODEL;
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
      // Codes only: OpenAI's error message can contain part of the key.
      console.error(`OpenAI transcription failed: ${response.status} ${failure?.error?.code || failure?.error?.type || ""}`);
      const code = response.status === 401 ? "invalid-key"
        : failure?.error?.code === "insufficient_quota" ? "quota" : "transcription-failed";
      return json(502, { error: code });
    }
    const payload = await response.json();
    return json(200, { text: payload.text || "" });
  } catch (error) {
    console.error(`OpenAI transcription failed: ${error?.name || "unknown error"}`);
    return json(502, { error: "transcription-failed" });
  }
};

export const config = {
  path: "/api/transcribe",
  // The site is public, so limit how fast one visitor can spend OpenAI credit.
  rateLimit: { windowLimit: 30, windowSize: 60, aggregateBy: ["ip", "domain"] }
};
