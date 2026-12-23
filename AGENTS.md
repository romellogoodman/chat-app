# Chat

A chat app for any OpenAI-compatible model server (Ollama, LM Studio, llama.cpp, OpenAI). One
Next.js 16 app (App Router, shadcn on Base UI, Tailwind 4) is both the website
(chat.romellogoodman.com, on Vercel) and the page inside a macOS Electron app (`desktop/`).

## Map

- `src/components/chat/chat-app.tsx` — the whole screen: sidebar, thread, composer, settings; `respond` streams a reply into a chat
- `src/lib/store.ts` — chats and projects in memory via `useSyncExternalStore`, saved through `src/lib/storage/` (only what changed); settings in localStorage; no accounts
- `src/lib/storage/` — where chats are kept: `sqlite.ts` on desktop (`userData/chats.db`, owned by `desktop/lib/db.mjs` in main, reached through `chatAppDesktop.db`), `indexeddb.ts` on the website (database `chat-app-chats`, other tabs told over a BroadcastChannel), `local.ts` (localStorage) only where neither opens; both databases keep tombstones on delete; `pictures.ts` stores each picture once, by hash, as bytes
- `src/lib/chats-zip.ts` + `src/lib/zip-writer.ts` — Export all chats as a .zip: `chats.json` plus `pictures/<hash>.<ext>`; importing it puts the pictures back
- `src/lib/portable.ts` — the chats file (`chat-app.chats` v1, checked with zod) and Markdown for one chat; `src/lib/files.ts` saves/opens files (native dialogs on desktop) and merges imports by id, newer wins
- `src/lib/compose.ts` — makes the messages people send and new chats (`userMessage`, `startChat`, `addMessage`); `src/lib/format.ts` — file sizes, `~` paths, clock times; `src/lib/use-copied.ts` — every copy button
- `src/lib/client.ts` — picks the route for a request: through `/api/*` or straight from the browser (`streamChat`)
- `src/lib/model.ts` — OpenAI-compatible servers through the AI SDK (`streamText` runs in the page); its `fetch` goes through `/api/chat` or straight to the server
- `src/lib/openai.ts` — OpenAI wire format shared by browser and server: model lists, errors
- `src/components/chat/composer.tsx` — the message box: the page's one raised card, holding attachments, the words, then a row of Attach, the model, Dictate and Send; `attachments.tsx` + `src/lib/attachments.ts` (caps, and how pictures/text/folders go to each provider), `voice.tsx` + `src/lib/transcribe.ts` (dictation)
- `src/app/api/transcribe` — local dictation (warm `scripts/whisper-server.py`, Cohere Transcribe 2 Nano via mlx-audio and `uv`, the same model orcc uses); only where the proxy is on
- `src/lib/gen-ui/` — the widget kit's contract: zod schemas (shared by tools and ```ui fences), the tools and their prompts, and how past widgets go back to the model; `bridge.ts` is UI SDK's agent over the widget roots (`[data-gen-ui]`): it reports the person's widget changes into the next turn and, in Tools mode, gives the model `widgets_act` to change widgets in place (Undo in `act-line.tsx`)
- `src/components/gen-ui/` — the widgets (Variants, Choices, Chart, Steps) and their registry; the only place `@ui-sdk/react` is used. Style UI SDK state with `aria-selected:`/`aria-pressed:`, not `data-selected:` (shadcn's variant expects `="true"`)
- `src/app/api/{chat,models,health}` — the forwarding proxy; `src/lib/proxy.ts:4` turns it off on Vercel, because there it would be an open proxy
- `src/lib/projects.ts`, `src/lib/context.ts`, `src/lib/project-files.ts` — projects: instructions, files (IndexedDB) and the context budget; `contextLength` is the Settings value, else what the server reports (`ModelInfo.context`), else 8192
- `src/lib/compact.ts` — a plain chat that outgrows the context: before a send that won't fit, the same model summarizes the oldest messages into `Chat.summary`, and sends carry the summary plus the messages after it; the thread keeps every message. `context-meter.tsx` shows in every plain chat
- `src/components/chat/sidebar.tsx` — Claude's sidebar: New chat, Search, Projects, then Pinned (projects and chats, by `pinnedAt`) and Recents (flat, newest first; no clock in it)
- Projects are pages, not dialogs (state `page` in `chat-app.tsx`, addresses `?projects`, `?projects=new`, `?project=<id>`, `?project=<id>&edit`): `projects-page.tsx` (the card grid), `project-home.tsx` (a project's page: composer, its chats, the Instructions / Files / Folder rail), `project-form.tsx` (New project and Edit project, one form). `src/lib/project-theme.ts` + `project-mark.tsx`: a project's icon and color, as `[data-project-color]` CSS variables in `globals.css`
- `src/components/chat/settings/` — Settings (`?settings=<section>`), loaded on its own after the first screen: `sections.ts` (the list, light enough for `chat-app.tsx`), `panel.tsx` (Claude desktop's layout: a big panel, search over every row, saves as you go with Undo) built from `ui.tsx`'s rows; the person's name feeds the new-chat greeting
- `src/components/chat/text-panel.tsx` — the right-hand panel for long text: a code block over `LONG_BLOCK_LINES` draws in a reply as a chip (`BlockChip`, from `markdown.tsx`) and opens here as an editor whose edits are saved into the reply; it shares the right side with `review-pane.tsx`, one at a time
- Problems: one reply's failure is `message.error`, drawn by `ReplyError` in `message.tsx` (plain sentence, Open Settings / Try again, the server's words under Details); the sentences live in `src/lib/messages.ts`, shared by page and routes. Problems that aren't one reply's go through `src/lib/notices.ts` + `notices.tsx`: `setStanding` for a bar that stays (can't save, offline), `note()` for a note that leaves (Deleted, with Undo). `reply-guard.tsx`, `src/app/error.tsx` and `global-error.tsx` catch what throws while drawing
- Incognito chats are `Chat.private`: in memory only. `savedChats()` in `store.ts` is what gets written, listed, searched and exported; `chat-app.tsx` drops one when the person leaves it
- `desktop/lib/sync.mjs` + `sync-main.mjs`, `src/components/chat/settings/sync.tsx` — desktop only: sync chats.db with the person's own Postgres (Settings › Chats › Sync); newer `changed_at` wins, see `agent_docs/desktop.md`
- `src/lib/queue.ts` (what waits, per chat, in localStorage) + `queue-run.ts` (when it goes) + `queue-list.tsx` — messages waiting for a reply or an agent run; paused after Stop, a failure or a reload
- `src/components/chat/use-thread-scroll.ts` (+ `src/lib/scroll.ts`) — how the thread scrolls: a sent message holds near the top, Latest follows. `landing.ts` + `src/lib/jump.ts` land on a message and mark words (Search, the list of your messages in `message-list.tsx`); `quote-button.tsx` + `src/lib/quote.ts` quote selected text
- `src/components/chat/review-diff.tsx` + `src/lib/review-comments.ts` — comments on the lines of a run's diff, in memory until they go in the message box; `src/lib/diff.ts` reads git patches
- `src/lib/memory.ts` — "About you" (Settings › Prompts): sent after the system prompt in plain and agent chats, never incognito; build requests with `settingsForChat` + `openingMessages`
- `src/components/chat/first-model.tsx` + `src/lib/first-model.ts` — with no usable model: the local servers that answered and the providers, under the message box; `firstRun` makes the first run's automatic pick
- `src/lib/side-chat.ts` + `src/components/chat/side-chat.tsx` — Side chat (⌘;): questions about the open chat, kept in memory only; `src/lib/request.ts` builds the request for both it and `respond`, so they start the same (`test/lib/prefix.test.ts`)
- `src/lib/step-groups.ts` — an agent's reply folds each stretch of work between two texts into one line (`Work` in `agent-reply.tsx`), worked out when drawing; approvals, questions, failures and cut-off steps stay outside
- `src/lib/search.ts` + `search-dialog.tsx` — Search (⌘K, or Edit › Search Chats… on desktop): keyword search over titles and message text, in the page; no embeddings
- `src/lib/agent.ts` + `src/components/chat/agent-*.tsx`, `review-pane.tsx` — agent chats (desktop): pi events → message `steps`, approvals, review and undo
- `src/lib/importers/` — ChatGPT and Claude data exports (conversations.json, or the .zip via `zip.ts`) → chats with ids `chatgpt-…` / `claude-…`; `parseImport` in `portable.ts` picks the reader
- `src/app/quick` + `src/components/chat/quick-entry.tsx` — the desktop app's ⌥Space floating composer; it can also reply to a recent chat (`desktop/lib/quick-send.mjs` checks in main, `src/lib/quick-reply.ts` in the window)
- Dictate anywhere (desktop, off by default; Settings › Shortcuts): hold Right ⌥ in any app to type by voice, Right ⌥ ⇧ to have the model write. `desktop/helper/ChatDictation.swift` (key, selection, paste; built by `desktop/scripts/build-helper.mjs`), `desktop/lib/dictate-*.mjs`, the pill `src/app/dictate` + `src/components/chat/dictate-hud.tsx`, the writing prompt `src/lib/dictate-anywhere.ts`; tests: `cd desktop && npm test`
- `desktop/` — Electron shell with its own `package.json`

## More docs

- `agent_docs/desktop.md` — how the Electron shell starts the server, builds, installs and draws its icon

## Rules that hold everywhere

- The web and desktop apps are the same page. Desktop-only behavior goes behind `window.chatAppDesktop` / `html[data-desktop]` (set in `src/app/layout.tsx:24`), never in a fork of a component.
- `cacheComponents` is on: no `export const dynamic`; keep `new Date()`/`Date.now()` out of render paths that prerender (the sidebar has no dates for this reason; `when()` in `project-home.tsx` reads the clock, so it is only used on pages drawn after load).
- shadcn here is the `base-nova` style on Base UI, not Radix: use `render={...}` rather than `asChild`, and menu labels need a group.

## Verify a change

```sh
npx tsc --noEmit && npm run lint && npm test && npm run build
```

Tests: Vitest (`npm test`, well under a second), in `test/` mirroring what they cover (`test/lib/` for `src/lib`, `test/desktop/` for `desktop/lib`, which runs `chats.db` on temp files and sync against an in-memory Postgres stand-in). Node environment; `@/` resolves as in the app. They cover the pure logic (chats file, importers, zip, search, context, compaction, store merges, error sentences), not components. A known bug can sit as `it.fails` until it's fixed.

Performance: `npm run bench` builds and measures first load, a long reply streaming in, typing in a long chat, opening chats and Search, with hundreds of chats seeded into IndexedDB; `node bench/run.mjs <label> --base=<other checkout>` compares two builds pair by pair. Method, held-out scenarios and the last results: `bench/RESULTS.md`.

For UI changes, run `npm run dev` and use the app against a local model server (LM Studio on :1234 or Ollama on :11434).

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
