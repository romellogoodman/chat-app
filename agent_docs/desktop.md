# The desktop app (`desktop/`)

Read this before changing anything under `desktop/` or how the page behaves inside Electron.

- `desktop/main.mjs` makes one window (hidden title bar, background the sidebar's grey; the 52px top
  row of the sidebar, or of the thread while the sidebar is closed, is the title bar, and
  `.desktop-inset` in `src/app/globals.css` leaves 84px for the traffic lights).
- `desktop/lib/server.mjs` attaches to a chat-app already answering `/api/health` on `127.0.0.1:4848`
  (`PORT`, line 11), else runs the checkout's production build with `next start` under Electron's own
  Node (`ELECTRON_RUN_AS_NODE`), run from the `Chat Helper.app` binary: the main binary run as Node
  gets its own "exec" icon in the Dock, the helper (LSUIElement) doesn't. It only stops a server it started, and stops it however the app ends (quit, SIGTERM/SIGINT/SIGHUP, exit). If something else holds 4848, the server starts on a free port (remembered in `~/Library/Logs/chat-app-server.port`, so a server left from a crash is found again) and `lib/port-forward.mjs` intercepts `http` in the app's session to send requests for `BASE` there: the windows still load `127.0.0.1:4848`. The page's address is fixed on purpose:
  localStorage is per origin, and settings live there, so a new port would lose them. (Chats kept
  in localStorage before `chats.db` aren't moved by the app.) Chats and projects live in
  `userData/chats.db` (see the bridge table), which no port change touches.
- Test the database without the app: `lib/db.mjs` doesn't need Electron when given a path, so
  `ELECTRON_RUN_AS_NODE=1 desktop/node_modules/.bin/electron script.mjs` can open a temp file.
  A copy run with `CHAT_APP_USER_DATA` has its own `chats.db`.
- The packaged app runs from the checkout recorded in `desktop/checkout.json` (written at build
  time). It needs `.next/` from `npm run build` at the root; `npm run build:mac` does that first.
- `npm run install:mac` builds and moves `Chat.app` into `/Applications` (unsigned, `target: dir`).
  After changing web code, rebuild the root (`npm run build`) and restart the app; after changing
  `desktop/` itself, run `install:mac` again.
- Icons: edit `desktop/build/icon.svg` (and `icon-dev.svg`, the Dock icon for `npm start`), then
  `npm run icons`. `public/icon.svg` and `public/apple-icon.png` are the web copies.
- Server log: `~/Library/Logs/chat-app-server.log`.
- Running `npm start` while the installed Chat.app is open only brings Chat.app forward (they share
  userData and its single-instance lock). `CHAT_APP_USER_DATA=/some/dir npm start` runs a separate copy.

## The bridge: `window.chatAppDesktop`

`desktop/preload.cjs` puts one object on `window`; `desktop/bridge.d.ts` types it
(`import type { ChatAppDesktop } from "../../desktop/bridge"`). The website has no such object and
older app builds may lack methods, so the page checks each method before calling it. Every message
is checked again in `main.mjs`: it must come from the top frame of one of the app's windows showing
`BASE` (`127.0.0.1:4848`), with arguments of the right types; anything else is dropped or rejected.

| Feature | Bridge | Main side |
| --- | --- | --- |
| Dock badge | `setBadge(text \| null)` | `app.dock.setBadge`, one bounce if unfocused; cleared when a window is focused |
| File paths | `getPathForFile(file)` | `webUtils` in the preload; `""` for files with no path (a dropped folder's path) |
| Attach | `pickAttachments()` | `dialog.showOpenDialog` for files and folders together; files ≤ 20 MB come back as bytes, folders as path + top-level names (≤ 200) |
| Chats and projects | `db.load()`, `db.save(changes, pictures)`, `db.pictures(hashes)`, `db.onChange(cb)` | `lib/db-main.mjs` → `lib/db.mjs`: `userData/chats.db`, SQLite through Node's built-in `node:sqlite` (WAL). Rows of JSON with `changed_at` and tombstones (`deleted_at`) for sync; pictures once each by SHA-256 in `pictures`, dropped at open when no live chat uses them. A save is one transaction and goes to the app's other windows (not quick entry) |
| Sync | `sync.status()`, `sync.test(url)`, `sync.connect(url)`, `sync.disconnect()`, `sync.now()`, `sync.onStatus(cb)` | `lib/sync-main.mjs` → `lib/sync.mjs`: the person's own Postgres (`postgres` package), shared by several Macs. The connection string lives in secrets as `app.sync-url` (pages can't read `app.` secrets). Pulled changes go to every window as `db-change`; status as `sync-status` |
| Window places | — | `lib/window-state.mjs` → `userData/window-state.json`, one slot per open window, pulled back on screen |
| Secrets | `getSecret(name)`, `setSecret(name, value \| null)` | `lib/secrets.mjs`: `safeStorage` (Keychain key), ciphertext in `userData/secrets.json` |
| Menus, theme | `onMenuAction(cb)`, `setThemeSource(src)` | menu in `main.mjs`; right-click menu in `lib/context-menu.mjs` (spelling, links, images) |
| Quit guard | `setBusy(bool)` | ⌘Q or closing a busy window asks; "Don't ask again" → `userData/prefs.json` |
| Model servers | `modelServers()`, `startModelServer(id)`, `stopModelServer(id)` | `lib/model-servers.mjs`: `ollama serve` (stopped on quit) / `lms server start\|stop`, found on the login shell's PATH |
| Prompt links | `onOpenPrompt(cb)` | `chat://new?prompt=…&model=…` via `open-url` / `second-instance`; held until the page subscribes |
| Quick entry | `quickEntryShortcut()`, `quickSubmit(text)`, `quickHide()`, `quickResize(h)`, `onQuickShown(cb)` | `lib/quick-entry.mjs`: global ⌥Space (⌃⌥Space if taken) toggles a frameless, transparent `panel` window on `BASE/quick` (`src/components/chat/quick-entry.tsx`, the composer alone); Enter → `open-prompt` with `send: true` in the main window; Esc or blur hides |
| Dictate anywhere | `dictateAnywhere()`, `setDictateAnywhere(on)`, `openAccessibilitySettings()`, `onDictateAnywhereStatus(cb)`; the pill's page: `onDictate(cb)`, `dictateDone(take, result)` | `lib/dictate-anywhere.mjs` (switch in `prefs.json`, the pill window) → `lib/dictate-flow.mjs` (one take) → `lib/dictate-helper.mjs` → `Chat Dictation.app` (`helper/ChatDictation.swift`): hold Right ⌥ in any app, the pill on `BASE/dictate` (`src/components/chat/dictate-hud.tsx`) records and transcribes through `/api/transcribe`, the helper pastes (clipboard, ⌘V, clipboard back after 500 ms; not if another app came forward); Right ⌥ ⇧ writes with the person's model from the spoken instruction and the selected text |
| Finder, Dock | `onOpenFiles(cb)`, `finderServices()`, `setFinderServices(on)` | `open-file` (Dock drop, Open With, Send to Chat) → `readPicks` → a new chat's draft; `lib/services.mjs` writes two Quick Actions to `~/Library/Services` from Settings › Shortcuts |
| Windows | `openWindow(chatId?)` | `BASE/?chat=<id>` or `BASE/` in a new window |
| Find | `find(text, opts)`, `stopFind()`, `onFindResult(cb)` | `webContents.findInPage` |
| Screenshot | `captureScreen()`, `onScreenshot(cb)` | `lib/screenshot.mjs`: `screencapture -i -x`; global hotkey ⌘⇧2 |
| Microphone | `askMicrophone()` | `systemPreferences.askForMediaAccess`; the session grants audio (not video) to `BASE` only |
| Updates | `checkForUpdates()` | `lib/updates.mjs`: electron-updater, generic feed from `CHAT_APP_UPDATE_URL` or `userData/update.json` |
| Project folders | `pickProjectFolder(id)`, `listProjectFiles(id)`, `readProjectFile(id, rel)`, `openProjectFolder(id)` | `lib/projects.mjs`: project → folder in `userData/projects.json` (only main writes it, only from the open dialog); reads resolve symlinks and stay inside; listings follow `.gitignore` |
| Agent chats | `startAgent`, `sendToAgent`, `answerApproval`, `answerQuestion`, `abortAgent`, `stopAgent`, `onAgentEvent`, `agentPreflight`, `agentState`, `setAgentNetwork` | `lib/agents-main.mjs` → `lib/agent.mjs`: `pi --mode rpc` per chat in the project folder, `PI_CODING_AGENT_DIR=userData/pi-agent` (models.json from Chat's settings), sessions in `userData/agent-sessions`, only `agent/chat-gate.ts` loaded |
| Checkpoints | `agentCheckpoint`, `agentChanges`, `agentUndo`, `openProjectPath` | `lib/git.mjs`: a commit built with a temporary index, one before a run and one after, each under `refs/chat-app/runs/<chat>/` (pruned: 50 runs a chat, 90 days idle); undo copies first (`refs/chat-app/undo/`) and rolls back if it fails; branch, index and stash untouched |

- Sync (desktop only; the website never syncs): chats.db stays what the app reads, Postgres is
  the shared copy (`chat_app_chats`, `chat_app_projects`, `chat_app_pictures`, made on first connect).
  Push sends rows whose `changed_at` is past the cursor in chats.db's `meta` (`sync.pushed`); the
  upsert only wins when the incoming `changed_at` is newer, so re-sending is harmless. Pull reads rows
  whose `rev` (one sequence, fresh on every insert and update) is past `sync.pulled.<table>`, writes
  them with their own `changed_at` when newer, pictures first. Pushes take an advisory lock so revs
  show up in order. Deletes are tombstones and travel like rows. A local write's `changed_at` is
  never below one already in the file, so a skewed clock on another Mac can't hide later edits.
  When: start, window focus (≥10s apart), every 60s, 2s after a save, Sync now; never two at once.
  A failure only sets the status. Connect and Disconnect reset the cursors. `jsonb` can't hold
  U+0000, so it goes up as U+FFFD. Test with a PGlite socket server (`@electric-sql/pglite-socket`)
  and two chats.db files under `ELECTRON_RUN_AS_NODE=1`.
- Running a separate copy without touching the real server log: start `next start -p <port>`
  yourself (with your own log) and launch with `CHAT_APP_PORT=<port>`; the app attaches to it.
- Menu actions go to the focused window. A page that hasn't called `onMenuAction` gets its own
  shortcuts as keystrokes instead (⌘⇧O, ⌘B, ⌘,), so the menu keeps working before the page is wired.
  With every window closed, Settings, Search, Import and Export open one and are held (`pending`)
  until its page listens for both `menu-action` and `quick-reply`: the second only starts once the
  chats are read, and before that Settings would close again and an export would be empty.
- Agents: pi must be on the login shell's PATH or under nvm (`npm i -g @earendil-works/pi-coding-agent`).
  `agent/chat-gate.ts` asks before `edit`/`write`/`bash` (modes ask | edits | all) and blocks writes
  outside the folder. It also swaps in pi's bash with a spawn hook that runs every command under
  `sandbox-exec`: reads anywhere except `userData/pi-agent` (keys), writes only in the folder and
  temp/cache folders, no network unless the chat's "Allow network" file (`pi-agent/network/<chat>`,
  written by `setAgentNetwork`) says so. Anthropic runs on pi's own `anthropic` provider with the key
  in `pi-agent/auth.json` (0600); other providers are a `chat` provider in `pi-agent/models.json`. `lib/agent.mjs` and `lib/git.mjs` don't import
  Electron, so a Node script can drive them directly.
- Agent questions: chat-gate adds the `ask_user` tool. Questions use pi's `ui.input`, approvals
  `ui.select`, and `agent.mjs` keeps and answers them apart (`reply` / `answer`), so model text
  can't become an approval and no answer or approval mode allows anything through a question. A
  message sent while one is open closes it and is read next; Stop cancels it.
- While agents run: `powerSaveBlocker` ("prevent-app-suspension") while any run is going and not
  waiting for a person (`AgentRunner.working()`; check `pmset -g assertions`), and a notification
  on finish, failure, question or approval when that chat isn't in front (`lib/agent-notices.mjs`;
  no chat content in it; a click opens the chat). Reloading or crashing a window stops its runs.
- Permissions are allow-listed for `BASE`: microphone (audio only), notifications, clipboard,
  fullscreen. Everything else is denied.
- `chat://` belongs to the packaged app only (`protocols` in `electron-builder.yml`); under
  `npm start`, test links with `npx electron . "chat://new?prompt=hi"` while it's running.
- Finder's Send to Chat: Electron has no NSServices provider, so it's two Automator Quick Actions
  (written by `lib/services.mjs`, only when the person presses Add in Settings › Shortcuts): **Send to
  Chat** runs `open -b com.romellogoodman.chat <paths>` (→ `open-file`, attached to a new draft;
  folders as their top-level names), **New Chat with Text** opens `chat://new?prompt=…` (a draft,
  never sent). To turn them on: System Settings › Keyboard › Keyboard Shortcuts… › Services, tick
  them under Files and Folders and Text; Finder shows them under right-click › Quick Actions (or
  Services). They target the packaged app's id, so under `npm start` they open the installed copy.
  `CFBundleDocumentTypes` (rank Alternate) in `electron-builder.yml` makes Dock drops and Open With
  work. Test `open-file` in a dev copy with `open -a desktop/node_modules/electron/dist/Electron.app <file>`.
- Quick entry: the page at `/quick` sends its height (`quickResize`); the window keeps its top edge.
  Under Playwright, pages are pinned to light: `emulateMedia({ colorScheme: null })` to follow the
  app's theme.
- Dictate anywhere: Electron can't watch a lone modifier, read another app's selection or post ⌘V,
  so `helper/ChatDictation.swift` does (JSON lines over stdio; the protocol is at the top of the
  file). `npm run helper` builds it into `helper-build/Chat Dictation.app` (also run by `npm start`
  and `build:mac`; electron-builder copies it to `Chat.app/Contents/Resources`). The hold's rules are
  `Hold` in the Swift file: down at once (recording starts on key-down), < 300 ms or a key, click or
  other modifier during the hold → cancel, Shift at any point → "ask". `npm test` here runs
  `test/dictate-anywhere.mjs`: the flow with fakes, the helper's `--self-test`, its protocol.
- Accessibility (TCC) and the helper: macOS asks about the *responsible* process, which for a child
  of Electron's main is Chat.app (and under `npm start` from a terminal, the terminal). The helper
  re-execs itself at start with `responsibility_spawnattrs_setdisclaim` (private; Chromium, Qt and
  LLDB use it), so it is judged on its own and gets its own row, "Chat Dictation". Chat.app is
  ad-hoc "linker-signed" with id `Electron` and an unbound Info.plist, so a grant to Chat would hold
  only until the next Electron upgrade, and would give the whole app Accessibility. The helper is
  ad-hoc signed with a fixed identifier (`com.romellogoodman.chat.dictation`), and its CDHash is the
  binary's: `build-helper.mjs` rebuilds only when the source, Info.plist, the script or the compiler
  changed (`helper-build/stamp.json`), and swiftc's output is byte-for-byte the same for the same
  input, so reinstalling Chat keeps the grant. Changing the Swift file (or Xcode) means granting
  again: in System Settings remove the old Chat Dictation row and turn the new one on. Check the
  disclaim with `chat-dictation --probe` (`"responsible": true`).
- Testing Dictate anywhere without a person: `CHAT_DICTATION_DRY_PASTE=1` (the helper says what it
  would paste and touches nothing), `CHAT_DICTATION_NO_DISCLAIM=1` (the helper borrows the launching
  terminal's Accessibility, so synthetic Right ⌥ events posted with `CGEvent` reach its tap),
  `CHAT_APP_FAKE_MIC=<file.wav>` (Chromium's fake capture device plays the file, e.g. one made with
  `say -o x.wav --data-format=LEI16@48000 "…"`; the microphone is never asked for),
  `CHAT_DICTATION_DEBUG=1` (events and outcomes, never the words, on stdout). Synthetic holds are
  cut short by real key presses at the same time.
- Screenshots of other apps' windows need Screen Recording permission for Chat; without it macOS
  returns only the desktop. Installing updates needs a signed build (Squirrel.Mac), which this
  project doesn't make yet; checking works unsigned.
