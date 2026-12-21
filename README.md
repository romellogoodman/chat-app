# Chat

A small chat app for any model server that speaks the OpenAI API: Ollama, LM Studio, llama.cpp,
OpenAI, OpenRouter, or anything else with a `/v1/chat/completions` endpoint. Claude works too,
through the Anthropic API. The same Next.js app runs as a website and inside a macOS desktop app.

- Streams replies, including the "thinking" text some models send separately
- Markdown with highlighted code blocks and copy buttons
- A sidebar of Pinned chats and Recents (newest first), Projects, and Search (⌘K); rename, delete,
  retry, stop
- Settings: server URL (with presets), API key, model, system prompt
- Chats are kept on your device: in the browser's IndexedDB on the website, and in a SQLite file
  (`chats.db`) in the desktop app; nothing is stored on a server. Settings stay in localStorage
- Export all chats as a .zip (with their pictures) and import it back; ChatGPT and Claude data
  exports import too
- Desktop app: optional sync with your own Postgres database (Settings › Chats), so several Macs share
  one library
- Desktop app: a ⌥Space quick-entry box, dictation, and agent chats that work in a project's folder

## Run it

```sh
npm install
npm run dev        # http://localhost:3000
npm test           # Vitest, the pure logic
```

On first run it looks for Ollama (`:11434`), LM Studio (`:1234`) and llama.cpp (`:8080`) and picks the
first one that answers. Change it in Settings (⌘,).

## How requests reach the model

When the app runs on your own machine (`npm run dev`, `npm start`, the desktop app), the page sends
requests to `/api/chat` and `/api/models`, and the Next.js server forwards them to the model server.
No CORS setup needed.

On a public deployment that forwarding would be an open proxy, so it is off when `VERCEL` is set
(override with `CHAT_APP_PROXY=1` or `0`). There, the browser calls the model server directly, which
needs that server to allow the site's origin:

- **Ollama:** `OLLAMA_ORIGINS=https://chat.romellogoodman.com ollama serve`
- **LM Studio:** Developer › Server settings › Enable CORS

## Desktop app (macOS)

`desktop/` is a thin Electron shell. It starts this checkout's production build (`next start`, run
with Electron's own Node) on `127.0.0.1:4848` and opens a window on it; if a chat-app server is
already on that port it uses that one, and if something else holds the port the server starts on a
free one.

```sh
cd desktop
npm install
npm run install:mac   # builds the web app and Chat.app, moves it into /Applications
npm start             # or run the shell from the checkout
```

The app runs from the checkout it was built in (`desktop/checkout.json`), so rebuild it after
moving the folder. Server logs go to `~/Library/Logs/chat-app-server.log`. Icons are drawn in
`desktop/build/icon.svg`; re-render them with `npm run icons`.
