---
name: verify
description: Use after a change to Chat, before saying it's done — runs the checks, then tries the change in the web page or a separate copy of the desktop app and shows screenshots.
---

# Verify a change

1. Checks (same as the Stop hook, ~30s):
   ```sh
   bash scripts/check.sh   # tsc, eslint, vitest, the desktop tests
   ```
2. Run the page: `npm run dev` in the background (http://localhost:3000). It needs a model server
   (LM Studio on :1234) only if the change touches sending, streaming or the model list.
3. Do the thing you changed as a person would, then take screenshots with the chrome-devtools
   browser at 1440x900 and 390x844, light and dark. Save them in the scratchpad, look at each one,
   and show them.
4. Changed `desktop/`, or how the page behaves inside it: run a separate copy, never the installed
   app. `agent_docs/desktop.md` has `CHAT_APP_PORT` with `CHAT_APP_USER_DATA=<temp folder>`, and how
   to drive the menus and test dictation without a microphone.
5. Changed the interface: run `/audit-ui` on the files you touched and fix what it finds.
6. Try one thing that should fail, such as a server address nothing answers on, and check that the
   message says what is wrong and what to do.
7. `npm run build` proves the production build, but the installed Chat.app serves this checkout's
   `.next/`, so it shows the new build at its next start. Run it for changes to routes, config or
   dependencies, and say that you did.
8. Stop what you started, by its process id. Report what you ran and what you saw.
