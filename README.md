# English Agent

English Agent is a static browser app for English speaking practice with Vietnamese meanings. The user chooses a book, chooses the starting word or sentence, listens to the English prompt, then the app automatically listens and checks the user's speech.

## Features

- Book-based practice data in `data/books/*.json`
- Vietnamese meaning shown on screen
- British English voice preference for prompts
- Automatic listening after the agent speaks
- Speech recognition with OpenAI speech to text through the local server (falls back to the browser's built-in recognition)
- The recognised words stay on screen for a moment before the next item starts
- Two failed attempts before retrying later
- Local progress saved in the browser with `localStorage`

## Install Node.js on Windows

1. Open the official Node.js download page: <https://nodejs.org/en/download>
2. Download the Windows Installer for the LTS version.
3. Run the installer and keep the default options, including `npm` and `Add to PATH`.
4. Close and reopen Command Prompt or PowerShell.
5. Verify installation:

```powershell
node --version
npm --version
```

## Run the App on Windows

Double-click:

```text
run.bat
```

Or run from PowerShell:

```powershell
.\run.bat
```

The app opens at:

```text
http://127.0.0.1:5173
```

Keep the terminal window open while using the app. Press `Ctrl+C` in that window to stop the server.

## Development Commands

Run the local server directly:

```powershell
node server.js
```

Check JavaScript syntax:

```powershell
node --check app.js
node --check server.js
```

Validate book JSON files:

```powershell
Get-ChildItem data\books -Filter *.json | ForEach-Object { Get-Content -Raw $_.FullName | ConvertFrom-Json | Out-Null }
```

## Add or Edit Books

Each book lives in its own file:

```text
data/books/book-1.json
data/books/book-2.json
data/books/book-3.json
```

Register books in:

```text
data/books/index.json
```

Example item:

```json
{
  "id": "book-1-word-001",
  "text": "comfortable",
  "meaningVi": "thoải mái",
  "type": "word"
}
```

Use unique `id` values. Set `type` to `word` or `sentence`.

## Speech Recognition and Privacy

Each answer is recorded in the browser, then sent as a WAV file to the local server's `/api/transcribe` endpoint. The server forwards it to the OpenAI speech to text API and returns the text. Recordings are not stored.

To turn this on, copy `.env.example` to `.env.local` and fill in `OPENAI_API_KEY`. Git ignores `.env.local`. The key is read only by `server.js` and is never sent to the browser. The server reads only `.env.local`, not Windows environment variables. `OPENAI_TRANSCRIBE_MODEL` defaults to `gpt-transcribe`; `whisper-1` also works until OpenAI shuts it down on 2027-02-26.

The recording stops automatically about 1.2 seconds after you finish speaking. Until you have spoken long enough to cover most of the target (about 0.18 seconds of voice per word), a pause counts as hesitation and the app waits up to 3.5 seconds before stopping.

Controls: the round microphone button starts the session and records an answer, **Phát lại** replays the target, the **Lượt đọc** dots show attempts used, and **Thử lại** appears when recognition fails. **Reload agent** reloads the books.

Without a key, or in a browser that cannot record audio, the app uses the browser's built-in speech recognition instead, with the same pause handling. In Chrome that sends audio to Google.

### Netlify

`netlify.toml` publishes the repository root as a static site, and `netlify/functions/transcribe.mjs` serves `/api/transcribe` there. Set `OPENAI_API_KEY` (and optionally `OPENAI_TRANSCRIBE_MODEL`) in the site's environment variables, then redeploy. The site is public, so anyone with the link can spend the key through the app: the function allows 30 requests per minute per IP, and you should set a spending limit in your OpenAI account.

## Browser Notes

Use Chrome or Edge for the best speech recognition support. Allow microphone access when prompted. British English voice quality depends on voices installed in Windows and available to the browser.
