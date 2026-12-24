# Security

Read before changing an API route, the desktop bridge, how replies or previews are drawn, or what an
agent may do.

Threat model: one person's chats and API keys on their own Mac, plus a public website that keeps nothing.
Everything a model writes is untrusted, and so are files, pasted links and other sites' pages.

## In place

- **The website is not a proxy.** `/api/chat`, `/api/models`, `/api/transcribe` and the Anthropic routes
  answer 403 on Vercel (`src/lib/proxy.ts`), and never use the machine's own credentials there. Leave
  `CHAT_APP_PROXY` unset on a public deployment.
- **The local server** is started on `127.0.0.1` only (`desktop/lib/server.mjs`).
- **Other sites' pages** get a 403 from every `/api` route (`src/proxy.ts`, rules in
  `src/lib/request-guard.ts`): the request must come from our own page, under a name only this machine has.
- **Keys**: in the desktop app they are encrypted with a key from the macOS Keychain
  (`desktop/lib/secrets.mjs`), and pages can't read names that start with `app.`. On the website they stay
  in that browser's localStorage.
- **Windows** run sandboxed with context isolation and no Node. Every bridge message is checked in
  `main.mjs`: the top frame of one of our windows, on our address, with arguments of the right types. Other
  links open in the browser. Only microphone, notifications, clipboard and fullscreen can be granted.
- **Previews of a model's HTML or SVG** are two nested sandboxed frames with no network
  (`src/lib/html-frame.ts` says why there are two).
- **Agents** ask before editing or running a command, write only in the chosen folder, and run commands
  under `sandbox-exec` with no network unless the chat allows it (`desktop/agent/chat-gate.ts`). Text from a
  model can never answer an approval.
- **Project folders** are picked by the person in the open dialog; reads follow links and stay inside.
- **Incognito chats** are never written, listed, searched, exported or synced.

## Accepted

- An agent's commands can read most of the disk, though not the app's own keys, and without network they
  can't send it anywhere. "Allow network" removes that second half: the setting should keep saying so.
- `chats.db` isn't encrypted; FileVault is what protects it. Sync puts a copy in the Postgres database the
  person names.
- Keys in the website's localStorage can be read by any script that runs on that page, so add no
  third-party scripts.
- The app is unsigned.

## When you add something

- An API route: keep it under `/api`, where `src/proxy.ts` covers it, and call `proxyEnabled()` first.
- A bridge method: check the sender and every argument in `main.mjs`, and give the page no paths or secrets.
- Anything that draws model output: Markdown through the existing renderer, HTML only in the preview.
