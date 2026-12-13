# The desktop app (`desktop/`)

Read this before changing anything under `desktop/` or how the page behaves inside Electron.

- `desktop/main.mjs` makes one window (hidden title bar; the page's 52px top bar is the title bar and
  `.desktop-inset` in `src/app/globals.css` leaves 80px for the traffic lights).
- `desktop/lib/server.mjs` attaches to a chat-app already answering `/api/health` on `127.0.0.1:4848`
  (`PORT`, line 11), else runs the checkout's production build with `next start` under Electron's own
  Node (`ELECTRON_RUN_AS_NODE`). It only stops a server it started. The port is fixed on purpose:
  localStorage is per origin, so a new port would lose everyone's chats.
- The packaged app runs from the checkout recorded in `desktop/checkout.json` (written at build
  time). It needs `.next/` from `npm run build` at the root; `npm run build:mac` does that first.
- `npm run install:mac` builds and moves `Chat.app` into `/Applications` (unsigned, `target: dir`).
  After changing web code, rebuild the root (`npm run build`) and restart the app; after changing
  `desktop/` itself, run `install:mac` again.
- Icons: edit `desktop/build/icon.svg` (and `icon-dev.svg`, the Dock icon for `npm start`), then
  `npm run icons`. `public/icon.svg` and `public/apple-icon.png` are the web copies.
- Server log: `~/Library/Logs/chat-app-server.log`.
