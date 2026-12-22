const messages = {
  start: "Bắt đầu luyện nói.",
  listenRepeat: "Hãy nghe và lặp lại.",
  correct: "Tốt lắm. Chuyển sang mục tiếp theo.",
  incorrect: "Chưa đúng. Từ đúng là:",
  tryAgain: "Hãy thử lại.",
  retryLater: "Mình sẽ lưu mục này để bạn ôn lại lần sau.",
  finished: "Bạn đã hoàn thành buổi luyện tập.",
  unsupported: "Trình duyệt này chưa hỗ trợ nhận diện giọng nói. Hãy dùng Chrome hoặc Edge.",
  recognitionFailed: "Không nghe rõ. Hãy thử lại.",
  noSpeech: "Mình chưa nghe thấy bạn. Hãy nói gần micrô hơn và thử lại.",
  permissionDenied: "Chưa thể dùng micrô. Hãy cho phép trang này truy cập micrô rồi thử lại.",
  microphone: "Không mở được micrô. Hãy kiểm tra micrô đã được cắm và không bị ứng dụng khác dùng.",
  network: "Không gửi được bản ghi tới máy chủ. Hãy kiểm tra server.js vẫn đang chạy rồi thử lại.",
  notConfigured: "Chưa có OPENAI_API_KEY trong .env.local. Đang dùng nhận diện giọng nói sẵn có của trình duyệt.",
  invalidKey: "OPENAI_API_KEY trong .env.local không hợp lệ. Hãy kiểm tra lại khóa.",
  quota: "Tài khoản OpenAI đã hết hạn mức. Hãy kiểm tra thanh toán trên platform.openai.com.",
  recognitionUnavailable: "Chưa thể nhận diện giọng nói. Hãy kiểm tra kết nối Internet rồi thử lại."
};

const recognitionMessages = {
  "no-speech": messages.noSpeech,
  "permission-denied": messages.permissionDenied,
  microphone: messages.microphone,
  network: messages.network,
  "not-configured": messages.notConfigured,
  "invalid-key": messages.invalidKey,
  quota: messages.quota
};

// How long the recognised words stay on screen before the next item starts.
const reviewDelayMs = 2500;

let books = [];
const maxAttempts = 2;
const progressKey = "english-agent-progress-v2";
const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;

const state = {
  currentIndex: 0,
  selectedBookId: "",
  selectedStartIndex: 0,
  loadingBooks: true,
  started: false,
  listening: false,
  speaking: false,
  reviewing: false,
  // Shown in the error panel with a "Thử lại" button; null when there is no error.
  error: null,
  // True once the server confirms it has an OpenAI key; otherwise the browser's recognition is used.
  serverRecognition: false,
  promptToken: 0,
  progress: loadProgress(),
  items: []
};

const el = {
  bookSelect: document.querySelector("#book-select"),
  startSelect: document.querySelector("#start-select"),
  passedCount: document.querySelector("#passed-count"),
  retryCount: document.querySelector("#retry-count"),
  progressBar: document.querySelector("#progress-bar"),
  agentMessage: document.querySelector("#agent-message"),
  itemType: document.querySelector("#item-type"),
  attemptCount: document.querySelector("#attempt-count"),
  attemptDots: document.querySelector("#attempt-dots"),
  attempts: document.querySelector("#attempts"),
  meaningText: document.querySelector("#meaning-text"),
  targetText: document.querySelector("#target-text"),
  transcript: document.querySelector("#transcript"),
  replayBtn: document.querySelector("#replay-btn"),
  micBtn: document.querySelector("#mic-btn"),
  errorPanel: document.querySelector("#error-panel"),
  errorText: document.querySelector("#error-text"),
  errorRetryBtn: document.querySelector("#error-retry-btn"),
  reloadBtn: document.querySelector("#reload-btn"),
  queueList: document.querySelector("#queue-list")
};

let recognition = null;
let availableVoices = [];

function refreshVoices() {
  availableVoices = window.speechSynthesis.getVoices();
}

function selectVoice(lang, preference = "default") {
  const voices = availableVoices.length ? availableVoices : window.speechSynthesis.getVoices();
  const normalizedLang = lang.toLowerCase();
  const langMatches = voices.filter((voice) => voice.lang.toLowerCase().startsWith(normalizedLang));

  if (preference === "british-female") {
    const femaleNameHints = ["female", "woman", "susan", "hazel", "sonia", "libby", "serena", "kate", "emma"];
    const britishVoices = langMatches.length
      ? langMatches
      : voices.filter((voice) => voice.lang.toLowerCase().startsWith("en-gb"));
    const femaleVoice = britishVoices.find((voice) =>
      femaleNameHints.some((hint) => voice.name.toLowerCase().includes(hint))
    );
    return femaleVoice || britishVoices[0] || null;
  }

  return langMatches[0] || null;
}

async function loadBooks() {
  state.loadingBooks = true;
  render();

  try {
    const indexResponse = await fetch("data/books/index.json", { cache: "no-store" });
    if (!indexResponse.ok) {
      throw new Error(`Book index request failed: ${indexResponse.status}`);
    }

    const entries = await indexResponse.json();
    const loadedBooks = await Promise.all(
      entries.map(async (entry) => {
        const response = await fetch(`data/books/${entry.file}`, { cache: "no-store" });
        if (!response.ok) {
          throw new Error(`${entry.file} request failed: ${response.status}`);
        }
        return response.json();
      })
    );

    books = loadedBooks;
    state.selectedBookId = books[0]?.id || "";
    state.selectedStartIndex = 0;
    el.agentMessage.textContent = "Book data loaded.";
  } catch (error) {
    books = [];
    state.selectedBookId = "";
    state.selectedStartIndex = 0;
    el.agentMessage.textContent = "Could not load book files. Check data/books/index.json.";
    console.error(error);
  } finally {
    state.loadingBooks = false;
    renderBookOptions();
    renderStartOptions();
    resetSessionFromSelection();
  }
}

function loadProgress() {
  const saved = JSON.parse(localStorage.getItem(progressKey) || "null");
  return saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {};
}

function saveProgress() {
  localStorage.setItem(progressKey, JSON.stringify(state.progress));
}

function selectedBook() {
  return books.find((book) => book.id === state.selectedBookId) || books[0] || null;
}

function createSessionItems() {
  const book = selectedBook();
  if (!book) return [];
  return book.items.slice(state.selectedStartIndex).map((item, offset) => ({
    ...item,
    bookId: book.id,
    bookTitle: book.title,
    bookPosition: state.selectedStartIndex + offset,
    attempts: 0,
    maxAttempts,
    status: "new",
    practiceLanguage: "en",
    supportLanguage: "vi",
    nextReviewAt: state.progress[item.id]?.nextReviewAt || null
  }));
}

function resetSessionFromSelection() {
  state.started = false;
  state.listening = false;
  state.reviewing = false;
  state.speaking = false;
  state.error = null;
  stopListening();
  state.promptToken += 1;
  state.currentIndex = 0;
  state.items = createSessionItems();
  window.speechSynthesis.cancel();
  render();
}

function currentItem() {
  return state.items[state.currentIndex];
}

function normalize(value) {
  return value
    .toLowerCase()
    .replace(/[^\w\s']/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function isCorrect(transcript, target) {
  return normalize(transcript) === normalize(target);
}

function speak(text, lang = "en-US", onEnd = null, preference = "default") {
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = lang;
  utterance.voice = selectVoice(lang, preference);
  utterance.rate = 0.82;
  const done = () => {
    if (state.speaking !== utterance) return;
    state.speaking = false;
    render();
    if (onEnd) onEnd();
  };
  utterance.onend = done;
  utterance.onerror = done;
  state.speaking = utterance;
  window.speechSynthesis.speak(utterance);
  render();
}

// Replay the target without starting the microphone afterwards.
function replayCurrent() {
  const item = currentItem();
  if (!item || state.listening || state.speaking || state.reviewing) return;
  state.promptToken += 1;
  window.speechSynthesis.cancel();
  speak(item.text, "en-GB", null, "british-female");
}

function showError(message) {
  state.error = message;
  el.agentMessage.textContent = message;
  render();
}

function retryAfterError() {
  state.error = null;
  render();
  listen();
}

// The big round button: starts (or restarts) the session, then records the answer.
function onMicClick() {
  if (!state.started || !currentItem()) {
    startSession();
    return;
  }
  listen();
}

function shouldAutoListen(token, itemId) {
  const item = currentItem();
  return state.started && token === state.promptToken && item?.id === itemId && !state.listening;
}

function speakCurrent() {
  const item = currentItem();
  if (!item) return;
  const token = (state.promptToken += 1);
  window.speechSynthesis.cancel();
  state.error = null;
  el.agentMessage.textContent = `${item.meaningVi}. ${messages.listenRepeat}`;
  speak(
    item.text,
    "en-GB",
    () => {
      if (shouldAutoListen(token, item.id)) {
        listen();
      }
    },
    "british-female"
  );
}

function startSession() {
  if (state.started && !currentItem()) {
    resetSessionFromSelection();
  }
  state.started = true;
  state.currentIndex = findNextPlayableIndex();
  el.agentMessage.textContent = messages.start;
  render();
  speakCurrent();
}

function findNextPlayableIndex() {
  const index = state.items.findIndex((item) => item.status === "new" || item.status === "practicing");
  return index === -1 ? state.items.length : index;
}

async function listenWithWhisper(item) {
  const token = state.promptToken;
  state.listening = true;
  item.status = "practicing";
  el.transcript.textContent = "Bạn nói: đang nghe...";
  render();

  try {
    const transcript = await whisper.listen((status) => {
      if (status === "processing" && token === state.promptToken) {
        el.transcript.textContent = "Bạn nói: đang xử lý...";
      }
    }, item.text);
    state.listening = false;
    if (token !== state.promptToken || currentItem() !== item) return;
    el.transcript.textContent = `Bạn nói: ${transcript}`;
    render();
    handleResult(transcript);
  } catch (error) {
    state.listening = false;
    if (token !== state.promptToken || error.code === "aborted") {
      render();
      return;
    }
    el.transcript.textContent = "Bạn nói: ...";
    if (error.code === "not-configured") state.serverRecognition = false;
    showError(recognitionMessages[error.code] || messages.recognitionUnavailable);
  }
}

function listen() {
  const item = currentItem();
  if (!item || state.listening || state.speaking || state.reviewing) return;
  state.error = null;

  if (whisper.supported && state.serverRecognition) {
    listenWithWhisper(item);
    return;
  }

  if (!SpeechRecognition) {
    showError(messages.unsupported);
    return;
  }

  listenWithBrowser(item);
}

// Fallback when OpenAI is not available: the browser's own recognition (Chrome sends audio to Google).
// Chrome ends on the first pause by itself, so listen continuously and decide the end ourselves,
// with the same hesitation rule as whisper-recognizer.js.
const browserNoSpeechMs = 8000;
const browserEndSilenceMs = 1200;
const browserHesitationMs = 3500;

function countWords(text) {
  return String(text || "").trim().split(/\s+/).filter(Boolean).length;
}

function listenWithBrowser(item) {
  const token = state.promptToken;
  const targetWords = countWords(item.text);
  const session = new SpeechRecognition();
  recognition = session;
  session.lang = "en-US";
  session.continuous = true;
  session.interimResults = true;
  session.maxAlternatives = 1;
  state.listening = true;
  item.status = "practicing";
  el.transcript.textContent = "Bạn nói: đang nghe...";
  render();

  let heard = "";
  let failure = null;
  let timer = null;
  const current = () => token === state.promptToken && recognition === session && currentItem() === item;
  const waitFor = (ms) => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => session.stop(), ms);
  };
  waitFor(browserNoSpeechMs);

  session.onresult = (event) => {
    heard = Array.from(event.results, (result) => result[0].transcript).join(" ").replace(/\s+/g, " ").trim();
    if (!current()) return;
    el.transcript.textContent = `Bạn nói: ${heard || "đang nghe..."}`;
    // Until most of the target has been said, a pause is a hesitation, not the end of the answer.
    const mostlySaid = countWords(heard) >= Math.ceil(targetWords * 0.6);
    waitFor(mostlySaid ? browserEndSilenceMs : browserHesitationMs);
  };

  session.onerror = (event) => {
    failure = event.error;
  };

  session.onend = () => {
    window.clearTimeout(timer);
    if (recognition === session) recognition = null;
    if (!current()) return;
    state.listening = false;
    if (heard) {
      handleResult(heard);
      return;
    }
    if (failure === "aborted") {
      render();
      return;
    }
    const code = failure === "not-allowed" || failure === "service-not-allowed" ? "permission-denied"
      : !failure || failure === "no-speech" ? "no-speech" : failure;
    showError(recognitionMessages[code] || messages.recognitionFailed);
  };

  session.start();
}

// Stops whichever recogniser is running, without handling its result.
function stopListening() {
  whisper.stop();
  if (recognition) {
    const session = recognition;
    recognition = null;
    session.abort();
  }
  state.listening = false;
}

function updateProgress(item) {
  state.progress[item.id] = {
    status: item.status,
    attempts: item.attempts,
    nextReviewAt: item.nextReviewAt,
    lastPracticedAt: new Date().toISOString()
  };
  saveProgress();
}

function repeatCurrentItem() {
  const item = currentItem();
  if (!item) return;
  const token = (state.promptToken += 1);
  window.speechSynthesis.cancel();
  speak(
    item.text,
    "en-GB",
    () => {
      if (shouldAutoListen(token, item.id)) {
        listen();
      }
    },
    "british-female"
  );
}

async function reloadAgent() {
  state.promptToken += 1;
  state.reviewing = false;
  stopListening();
  refreshVoices();
  el.transcript.textContent = "Bạn nói: ...";
  el.agentMessage.textContent = "Reloading agent...";
  state.speaking = false;
  state.error = null;
  await loadBooks();
  checkServerRecognition();
}

// Ask the server whether it has an OpenAI key; without one, fall back to the browser's recognition.
function checkServerRecognition() {
  if (!whisper.supported) return;
  whisper
    .isConfigured()
    .then((configured) => {
      state.serverRecognition = configured;
      if (!configured && !state.started) el.agentMessage.textContent = messages.notConfigured;
    })
    .catch(() => {
      state.serverRecognition = false;
    });
}

function handleResult(transcript) {
  const item = currentItem();
  if (!item) return;

  if (isCorrect(transcript, item.text)) {
    passCurrentItem(true);
    return;
  }

  item.attempts += 1;
  if (item.attempts >= maxAttempts) {
    retryLater(true);
    return;
  }

  el.agentMessage.textContent = `${messages.incorrect} ${item.text}. ${messages.tryAgain}`;
  updateProgress(item);
  render();
  repeatCurrentItem();
}

function passCurrentItem(afterSpeech = false) {
  const item = currentItem();
  if (!item || state.reviewing) return;
  item.status = "passed";
  item.nextReviewAt = null;
  el.agentMessage.textContent = messages.correct;
  updateProgress(item);
  advance(afterSpeech);
}

function retryLater(afterSpeech = false) {
  const item = currentItem();
  if (!item || state.reviewing) return;
  item.status = "retry_later";
  item.nextReviewAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  el.agentMessage.textContent = messages.retryLater;
  updateProgress(item);
  advance(afterSpeech);
}

// After a spoken answer, keep the target and recognised words visible before moving on.
function advance(afterSpeech) {
  if (!afterSpeech) {
    moveNext();
    return;
  }
  state.reviewing = true;
  const token = (state.promptToken += 1);
  window.speechSynthesis.cancel();
  render();
  window.setTimeout(() => {
    if (token !== state.promptToken) return;
    state.reviewing = false;
    moveNext();
  }, reviewDelayMs);
}

function moveNext() {
  state.currentIndex = findNextPlayableIndex();
  el.transcript.textContent = "Bạn nói: ...";
  render();
  if (currentItem()) {
    window.setTimeout(speakCurrent, 500);
  } else {
    el.agentMessage.textContent = messages.finished;
    speak("Finished. Good practice.", "en-GB", null, "british-female");
    render();
  }
}

function renderBookOptions() {
  el.bookSelect.innerHTML = "";
  books.forEach((book) => {
    const option = document.createElement("option");
    option.value = book.id;
    option.textContent = book.title;
    option.selected = book.id === state.selectedBookId;
    el.bookSelect.appendChild(option);
  });
}

function renderStartOptions() {
  const book = selectedBook();
  el.startSelect.innerHTML = "";
  if (!book) return;
  book.items.forEach((item, index) => {
    const option = document.createElement("option");
    option.value = String(index);
    option.textContent = `${index + 1}. ${item.text} - ${item.meaningVi}`;
    option.selected = index === state.selectedStartIndex;
    el.startSelect.appendChild(option);
  });
}

function renderQueue() {
  el.queueList.innerHTML = "";
  state.items.forEach((item, index) => {
    const row = document.createElement("li");
    row.className = `${item.status}${index === state.currentIndex ? " current" : ""}`;
    row.innerHTML = `<span>${item.bookPosition + 1}. ${item.text}</span><strong>${item.status.replace("_", " ")}</strong>`;
    el.queueList.appendChild(row);
  });
}

function render() {
  const item = currentItem();
  const sessionActive = state.started && Boolean(item);
  const book = selectedBook();
  const passed = state.items.filter((entry) => entry.status === "passed").length;
  const retry = state.items.filter((entry) => entry.status === "retry_later").length;
  const done = passed + retry;

  el.passedCount.textContent = passed;
  el.retryCount.textContent = retry;
  el.progressBar.style.width = state.items.length ? `${(done / state.items.length) * 100}%` : "0%";

  if (item) {
    el.itemType.textContent = `${book?.title || "Book"} / ${item.type}`;
    el.attemptCount.textContent = `${item.attempts} / ${maxAttempts}`;
    el.meaningText.textContent = `${item.meaningVi}`;
    el.targetText.textContent = item.text;
  } else {
    el.itemType.textContent = state.loadingBooks ? "loading" : "done";
    el.attemptCount.textContent = `0 / ${maxAttempts}`;
    el.meaningText.textContent = "";
    el.targetText.textContent = state.loadingBooks ? "Loading books..." : "Finished";
  }

  el.bookSelect.disabled = state.loadingBooks || sessionActive;
  el.startSelect.disabled = state.loadingBooks || sessionActive;
  const busy = state.loadingBooks || state.listening || Boolean(state.speaking) || state.reviewing;
  el.replayBtn.disabled = busy || !sessionActive;
  el.micBtn.disabled = busy || state.items.length === 0;
  el.micBtn.classList.toggle("recording", state.listening);
  el.micBtn.setAttribute("aria-label",
    !sessionActive ? "Bắt đầu luyện nói" : state.listening ? "Đang nghe" : "Bắt đầu thu âm");

  const used = item ? item.attempts : 0;
  el.attemptDots.innerHTML = "";
  for (let index = 0; index < maxAttempts; index += 1) {
    const dot = document.createElement("i");
    if (index < used) dot.className = "used";
    el.attemptDots.appendChild(dot);
  }
  el.attempts.setAttribute("aria-label", `Đã dùng ${used} trên ${maxAttempts} lượt đọc`);

  el.errorPanel.hidden = !state.error;
  el.errorText.textContent = state.error || "";

  renderQueue();
}

el.bookSelect.addEventListener("change", () => {
  state.selectedBookId = el.bookSelect.value;
  state.selectedStartIndex = 0;
  renderStartOptions();
  resetSessionFromSelection();
});

el.startSelect.addEventListener("change", () => {
  state.selectedStartIndex = Number(el.startSelect.value);
  resetSessionFromSelection();
});

el.replayBtn.addEventListener("click", replayCurrent);
el.micBtn.addEventListener("click", onMicClick);
el.errorRetryBtn.addEventListener("click", retryAfterError);
el.reloadBtn.addEventListener("click", reloadAgent);

refreshVoices();
if ("onvoiceschanged" in window.speechSynthesis) {
  window.speechSynthesis.onvoiceschanged = refreshVoices;
}

loadBooks();
checkServerRecognition();

