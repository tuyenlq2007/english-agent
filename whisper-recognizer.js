// Records one utterance from the microphone and transcribes it with OpenAI through our own
// /api/transcribe endpoint (see server.js). The API key stays on the server.
// Exposes a global `whisper` object. `whisper.supported` is false in browsers without the needed APIs.
const whisper = (() => {
  const endpoint = "/api/transcribe";
  const sampleRate = 16000;
  const speechThreshold = 0.012;
  // Auto end-of-speech: wait ~1.2s of silence, longer (up to 3s) for speakers who pause mid-sentence.
  const minSilenceMs = 1200;
  const maxSilenceMs = 3000;
  const pauseFactor = 1.5;
  // Until the learner has spoken for long enough to cover most of the target, a pause is
  // treated as hesitation, not as the end of the answer, and we wait up to this long.
  const hesitationSilenceMs = 3500;
  // Rough voiced time a learner needs per word; the answer counts as "mostly said" at 60% of it.
  const voicedMsPerWord = 300;
  const mostlySaidRatio = 0.6;
  const noSpeechMs = 8000;
  const maxMs = 40000;

  const supported =
    typeof AudioContext !== "undefined" &&
    Boolean(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);

  let token = 0;
  let cancelRecording = null;
  let request = null;

  class WhisperError extends Error {
    constructor(code) {
      super(code);
      this.code = code;
    }
  }

  // Whether the server has an OpenAI key. Rejects when the endpoint cannot be reached.
  async function isConfigured() {
    const response = await fetch(endpoint);
    if (!response.ok) throw new WhisperError("unavailable");
    const body = await response.json();
    return Boolean(body.configured);
  }

  function rms(samples) {
    let sum = 0;
    for (let index = 0; index < samples.length; index += 1) sum += samples[index] * samples[index];
    return Math.sqrt(sum / samples.length);
  }

  // Encode mono samples (-1 to 1) as a 16-bit PCM WAV file.
  function encodeWav(samples) {
    const buffer = new ArrayBuffer(44 + samples.length * 2);
    const view = new DataView(buffer);
    const writeText = (offset, text) => {
      for (let index = 0; index < text.length; index += 1) view.setUint8(offset + index, text.charCodeAt(index));
    };
    writeText(0, "RIFF");
    view.setUint32(4, 36 + samples.length * 2, true);
    writeText(8, "WAVEfmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true); // PCM
    view.setUint16(22, 1, true); // mono
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeText(36, "data");
    view.setUint32(40, samples.length * 2, true);
    samples.forEach((sample, index) => {
      const clamped = Math.max(-1, Math.min(1, sample));
      view.setInt16(44 + index * 2, Math.round(clamped * 32767), true);
    });
    return buffer;
  }

  function countWords(text) {
    return String(text || "").trim().split(/\s+/).filter(Boolean).length;
  }

  async function record(currentToken, expectedWords) {
    const expectedVoicedMs = expectedWords * voicedMsPerWord * mostlySaidRatio;
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true }
      });
    } catch (error) {
      const denied = error && (error.name === "NotAllowedError" || error.name === "SecurityError");
      throw new WhisperError(denied ? "permission-denied" : "microphone");
    }

    let context;
    let source;
    try {
      context = new AudioContext({ sampleRate });
      source = context.createMediaStreamSource(stream);
    } catch {
      stream.getTracks().forEach((track) => track.stop());
      throw new WhisperError("microphone");
    }
    const processor = context.createScriptProcessor(4096, 1, 1);
    const chunks = [];
    let elapsedMs = 0;
    let silentMs = 0;
    let longestPauseMs = 0;
    let voicedMs = 0;
    let speechStarted = false;

    return new Promise((resolve, reject) => {
      let finished = false;
      const finish = (outcome) => {
        if (finished) return;
        finished = true;
        processor.onaudioprocess = null;
        source.disconnect();
        processor.disconnect();
        stream.getTracks().forEach((track) => track.stop());
        context.close();
        cancelRecording = null;
        if (outcome !== "finish") {
          reject(new WhisperError(outcome));
          return;
        }
        const audio = new Float32Array(chunks.reduce((total, chunk) => total + chunk.length, 0));
        let offset = 0;
        chunks.forEach((chunk) => {
          audio.set(chunk, offset);
          offset += chunk.length;
        });
        resolve(audio);
      };
      cancelRecording = () => finish("aborted");
      processor.onaudioprocess = (event) => {
        if (currentToken !== token) {
          finish("aborted");
          return;
        }
        const samples = new Float32Array(event.inputBuffer.getChannelData(0));
        chunks.push(samples);
        const chunkMs = (samples.length / context.sampleRate) * 1000;
        elapsedMs += chunkMs;
        if (rms(samples) >= speechThreshold) {
          if (speechStarted) longestPauseMs = Math.max(longestPauseMs, silentMs);
          speechStarted = true;
          silentMs = 0;
          voicedMs += chunkMs;
        } else {
          silentMs += chunkMs;
        }
        const hesitating = voicedMs < expectedVoicedMs;
        const allowedSilenceMs = hesitating
          ? hesitationSilenceMs
          : Math.min(maxSilenceMs, Math.max(minSilenceMs, longestPauseMs * pauseFactor));
        if (speechStarted && silentMs >= allowedSilenceMs) finish("finish");
        else if (!speechStarted && elapsedMs >= noSpeechMs) finish("no-speech");
        else if (elapsedMs >= maxMs) finish(speechStarted ? "finish" : "no-speech");
      };
      source.connect(processor);
      processor.connect(context.destination);
    });
  }

  // Turn a failed response into the most specific cause we can show the learner.
  async function responseError(response) {
    const body = await response.json().catch(() => null);
    const code = body && body.error;
    if (code === "not-configured" || code === "invalid-key" || code === "quota") return new WhisperError(code);
    return new WhisperError("unavailable");
  }

  async function transcribe(audio) {
    const controller = new AbortController();
    request = controller;
    let response;
    try {
      response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "audio/wav" },
        body: encodeWav(audio),
        signal: controller.signal
      });
    } catch {
      throw new WhisperError(controller.signal.aborted ? "aborted" : "network");
    } finally {
      if (request === controller) request = null;
    }
    if (!response.ok) throw await responseError(response);
    const body = await response.json();
    return body.text || "";
  }

  // Whisper-family models emit tags such as [BLANK_AUDIO] or (silence) for non-speech audio.
  function cleanText(text) {
    return text.replace(/\[[^\]]*\]|\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();
  }

  function stop() {
    token += 1;
    if (cancelRecording) cancelRecording();
    if (request) request.abort();
    request = null;
  }

  // `target` is the expected answer; its length decides how long a pause may be.
  async function listen(onStatus, target) {
    if (!supported) throw new WhisperError("unavailable");
    stop();
    const currentToken = token;
    const audio = await record(currentToken, countWords(target));
    if (currentToken !== token) throw new WhisperError("aborted");
    if (onStatus) onStatus("processing");
    let text;
    try {
      text = cleanText(await transcribe(audio));
    } catch (error) {
      throw error instanceof WhisperError ? error : new WhisperError("unavailable");
    }
    if (currentToken !== token) throw new WhisperError("aborted");
    if (!text) throw new WhisperError("no-speech");
    return text;
  }

  return { supported, isConfigured, listen, stop };
})();
