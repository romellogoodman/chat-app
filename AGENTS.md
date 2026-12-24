# Chat

A chat app for any OpenAI-compatible model server (Ollama, LM Studio, llama.cpp, OpenAI), made for
one person's own machine: no accounts, and nothing is kept on a server. The same Next.js page is both the
website (chat.romellogoodman.com, on Vercel) and the inside of a macOS Electron app (`desktop/`).

Before changing `desktop/`, or how the page behaves inside it, read `agent_docs/desktop.md`: running
a test copy, starting the server, sync, agents, Dictate anywhere.
Before changing an API route, the bridge, previews or what an agent may do, read `agent_docs/security.md`.

## Verify a change

```sh
npx tsc --noEmit && npm run lint && npm test && npm run build
cd desktop && npm test    # when desktop/ changed: the dictation flow and its Swift helper
```

- `npm test` covers the logic in `src/lib` and `desktop/lib`, not components. For UI changes, use the
  app too (`npm run dev`) with a local model server (LM Studio on :1234 or Ollama on :11434).
- ESLint skips `desktop/`, so a clean lint says nothing about it.
- The installed Chat.app serves the `.next/` of the checkout it was built from, so a build in that
  checkout changes what the installed app shows at its next start.
- For speed, `node bench/run.mjs <label> --base=<other checkout>` compares two builds pair by pair.
  Read `bench/RESULTS.md` first: it has the method, and what was already tried.

## Rules the code doesn't show

The page
- Desktop-only behavior goes behind `window.chatAppDesktop` or `html[data-desktop]`, not in a fork of
  a component, because both apps are the same page. Check each bridge method before calling it: the
  website has none, and an older app build may lack the newest.
- `cacheComponents` is on, so `export const dynamic` isn't allowed, and `new Date()` or `Date.now()`
  can't run while a prerendered part draws. That is why the sidebar shows no dates.
- shadcn here is the `base-nova` style on Base UI, not Radix: `render={...}` instead of `asChild`, and
  menu labels need a group around them.
- Style UI SDK state (`src/components/gen-ui/`) with `aria-selected:` / `aria-pressed:`. shadcn's
  `data-selected:` variant expects `="true"`, which UI SDK doesn't write, so it silently never matches.
- The page listens for `onQuickReply` only once the chats are read (`ready`). The desktop app takes
  that as the sign it can deliver a menu action, so listening earlier would export an empty file.

Chats
- Incognito chats (`Chat.private`) live in memory only. Anything that writes, lists, searches or
  exports chats reads `savedChats()`, not `state.chats`, or they leak.
- Build and measure requests with `settingsForChat` and `openingMessages`, so "About you" stays out of
  incognito chats and the context count matches what is sent.
- The start of a request must stay the same from turn to turn: local servers reuse their work on a
  prompt only as far as it matches the last one. Put anything that changes after the newest message
  (`test/lib/prefix.test.ts` measures this).
- Deletes leave tombstones in both databases, because sync needs to carry them to other Macs.
- Chats from before the database, in localStorage, are deliberately not moved over.
- `/api/chat` and `/api/models` forward to whatever address the page names, so they stay off on Vercel
  (`src/lib/proxy.ts`), where they would be an open proxy.

Words on screen
- An error says what is wrong and what to do about it, without blaming the person. The sentences live
  in `src/lib/messages.ts`; the server's own words go under Details.
- One reply's failure belongs to that reply (`message.error`). Anything else goes through
  `src/lib/notices.ts`, so an action that fails after its menu has closed still says so.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
