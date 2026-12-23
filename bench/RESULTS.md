# Performance: method and results (December 2026)

`npm run bench` builds the app and runs the train scenarios against `next start`. For an A/B, build
both checkouts and run `node bench/run.mjs <label> --base=<other checkout>` from this one: every rep
runs both apps back to back (order alternating), and the `B/A` lines give the median of the paired
ratios and how many pairs agree. `--split=test` runs the held-out scenarios, `--split=all` both;
`--profile` prints self time by function. Results land in `bench/results/<label>.json`.

`bench/hillclimb-log.md` is an earlier session with the previous harness (localStorage seeding,
which the app no longer reads, and system Chrome). Its numbers aren't comparable with these.

## Setup

- Production build, `next start`, Playwright's Chromium (headless shell). System Chrome 159 under
  playwright-core 1.66 exits about 31 s after launch, which cut the long stream runs short; it is
  still available with `--channel=chrome`.
- 4x CPU throttling for every measured part; load also has 10 Mbps / 40 ms network.
- Chats are written into the page's own IndexedDB (`chat-app-chats`, the rows
  `src/lib/storage/indexeddb.ts` writes) from a page on the app's origin before the app first
  opens. Generated content (`bench/content.mjs`): prose, lists, tables, ts/python/unlabeled code
  blocks; filler chats of 2–24 turns, every tenth longer.
- `bench/fake-server.mjs`: an OpenAI-compatible SSE server streaming a scripted reply at ~300
  tokens/s (3 tokens every 10 ms), ending with `finish_reason` (the AI SDK errors without one).
- Fresh browser per run. Event Timing (`durationThreshold: 16`) gives per-key/per-click latency
  to the next paint; 16 ms is the floor (a key under it isn't reported and counts as 16).

## Scenarios

| Scenario | Split | What | Main metrics |
| --- | --- | --- | --- |
| load-empty | train | first load, no chats | hydrated, TBT, JS bytes |
| load-seeded | train | first load, 300 chats + a 60-message chat | hydrated, chats listed, TBT |
| long-reply | train | new chat, 4000-token reply streams in, 300 chats | script per commit, script, blocking, longest task |
| long-history | train | 3000-token reply after 60 long messages | same |
| type-long | train | typing 57 characters in the composer of a 120-message chat, 300 chats | key latency p50/p90, script per key |
| switch-chats | train | opening 8 chats from the sidebar, 300 chats | click latency, script per click |
| search-many | train | ⌘K, then typing "stream buffer", 500 chats | ⌘K to paint (openPaint), per-key latency |
| load-heldout | test | 1000 chats + a 200-message chat | as load |
| stream-heldout | test | tables, 400 reasoning tokens, 40-message history, 800 chats | as stream |
| type-heldout | test | 400 short messages, 1000 chats | as type |
| switch-heldout | test | 1000 chats, other picks | as switch |
| search-heldout | test | 1500 chats, "async latency ma" | as search |

Held-out scenarios have their own seeds and shapes and were run once, at the end.

Streaming saturates the main thread under 4x throttling, so React commits less often when renders
are slow; total task time then hardly moves. Script time per commit (the cost of one streamed
update), blocking time (long-task time over 50 ms) and the longest task are what change.

## Noise

A paired A/A of two identical builds (4 reps, `bench/results/aa2.json`): every main metric within
±2% (most within ±1%). Unpaired runs drift far more: an earlier A/A run in blocks moved typing and
search by 25% and blocking by 55–95% when machine load stepped mid-run, which is why every
decision below is paired. Rule used: keep a change when a main metric improves by more than 5%
with at least 3 of 4 pairs agreeing, nothing else regresses by more than 5%, and
`npx tsc --noEmit && npm run lint && npm test && npm run build` pass. `lag` (the end of the stream
to the last token on screen) is read with 100 ms polling and isn't used; `save` (time in
IndexedDB `put`, the synchronous part of a save) stayed at 0–2 ms throughout.

## Baseline → final

Baseline is commit 98ec19a (the harness, before any change); final is HEAD. Paired, 4 reps,
medians (`bench/results/final.json`).

| Scenario | Metric | Baseline | Final | Change |
| --- | --- | --- | --- | --- |
| bundle | initial JS of `/`, gzip | 667 KB | 499 KB | -25% |
| load-empty | hydrated | 805 ms | 629 ms | -22% |
| load-seeded | hydrated / chats listed | 794 / 1071 ms | 628 / 879 ms | -21% / -18% |
| load-seeded | TBT | 134 ms | 80 ms | -40% |
| long-reply | script per commit | 40.7 ms | 2.4 ms | -94% |
| long-reply | blocking / longest task | 5261 / 276 ms | 156 / 184 ms | -97% / -33% |
| long-history | blocking / longest task | 3696 / 216 ms | 19 / 69 ms | -99.5% / -68% |
| type-long | key latency p50 / script per key | 80 / 76 ms | 16 / 4.0 ms | -80% / -95% |
| switch-chats | click latency p50 | 136 ms | 64 ms | -53% |
| search-many | ⌘K to paint | 184 ms | 48 ms | -75% |
| search-many | per-key latency (mean) | 34.5 ms | 34.2 ms | unchanged |

Held-out (test), same run:

| Scenario | Metric | Baseline | Final | Change |
| --- | --- | --- | --- | --- |
| load-heldout | hydrated / listed / TBT | 793 / 1375 / 408 ms | 629 / 1150 / 311 ms | -21% / -16% / -24% |
| stream-heldout | script per commit / blocking / longest task | 110 / 10579 / 436 ms | 2.4 / 20 / 70 ms | -98% / -99.8% / -84% |
| type-heldout | key latency p50 / script per key | 276 / 261 ms | 16 / 7.0 ms | -94% / -97% |
| switch-heldout | click latency p50 | 324 ms | 80 ms | -76% |
| search-heldout | ⌘K to paint | 476 ms | 52 ms | -89% |
| search-heldout | per-key latency (mean) | 44.3 ms | 46.5 ms | +5% (3/4 pairs; p50 unchanged at 40) |

The held-out set moves the same way as train, by more where the app holds more chats, so the
changes aren't fitted to the train shapes. The one soft spot is held-out search typing (+5%, at
the edge of the threshold): see round 5.

## Rounds

Each round was profiled first (`--profile`), changed one thing, and was A/B'd against the build
before it. Numbers are paired medians, B/A, with pairs agreeing.

| # | Change | Before → after | Kept |
| --- | --- | --- | --- |
| 1 | Stable `onSettings` for the memoized sidebar (`chat-app.tsx`): an inline arrow made `memo(Sidebar)` re-render 300 rows on every keystroke and streamed frame | typing p50 80 → 16 ms, script/key 73 → 4.5 ms; stream script/commit 38 → 2.8 ms, blocking 4727 → 222 ms; search open 249 → 131 ms (all 4/4) | yes (6ba404f) |
| 2 | Memoized `WidgetHostContext` value in `MessageView`: a new object per render made React walk the whole streaming reply for context readers (`propagateParentContextChanges` was the top self time) | stream script/commit -29% (3/4) long-reply, -17% (4/4) long-history | yes (53564f3) |
| 3 | Model libraries load on first use: `streamChat` moved to `src/lib/stream.ts` (dynamic import from `client.ts`), Anthropic's model list imports `anthropic.ts` on demand, both preloaded when the page goes idle | initial JS 667 → 498 KB gzip; hydrated 805 → 641 ms (-20%, 4/4); seeded listed 1038 → 871 ms (-16%) | yes (4aff74f) |
| 4 | Memoized sidebar chat rows, `onSelect(id)` instead of a closure per row | switch-chats click 136 → 64 ms (-53%, 4/4); stream blocking -51% / -81% (4/4) | yes (53e43a7) |
| 5 | Search opens before indexing: the index is built just after the box paints (or on the first key) | ⌘K to paint 72 → 48 ms (-40%, 3/3); per-key unchanged | yes (71e1600) |
| 6 | One shared chat menu (Base UI detached triggers) instead of a closed menu per row | load-seeded TBT 95 → 68 ms (-29%, 5/5), listed -3% (5/5); long-reply script -9% (4/5) | yes (e3fa11e) |

Notes on the rounds:

- Round 4's and round 6's streaming script changes disagree between the paired-ratio median and
  the pooled medians, so treat those as noise; their kept effects are switching, blocking and
  load TBT, which agree both ways.
- Round 6, first try: mounting the shared menu at hydration cost +3–4% hydration (4/4). It now
  mounts with the first chat row (r6b), which removed that.
- Round 6 changes how the menu is wired, so `bench/check-menu.mjs` drives the menu (open, items,
  placement, Pin, Rename, keyboard open and arrow keys, focus return) and printed the same output
  for the build before and after.
- An experiment, not a round: removing the row menus entirely (`exp-nomenu`, not committed) showed
  the menus were 15% of the time to list 300 chats; the shared menu recovers part of that (the
  triggers remain).
- Round 3's `jsKB` (bytes fetched within 1.5 s of hydration) rises 1% because the idle preload of
  the model libraries now lands inside that window; the initial bundle (scripts in the HTML) is
  what dropped.

## Dropped / not done

- Trimming the rest of the model stack from the initial bundle: `@ai-sdk/provider-utils` (57 KB raw)
  stays because `gen-ui/tools.ts` and `gen-ui/bridge.ts` import `tool` from `ai`; moving the prompt
  strings and `widgetTools` out would drop it. Estimated 2–3% of hydration: under the threshold.
- Lazy-loading the bridge (`@ui-sdk/core`, 146 KB raw): it subscribes to widget changes at module
  load, so loading it later could miss a change the person makes. Not tried.
- Lazy-loading Settings: `chat-app.tsx` imports `isSection` from `settings/panel.tsx`, so the panel
  stays in the bundle unless that moves, and `settings/` was off limits this session.
- Project pages (form, home, list, review pane, ~42 KB raw): ~2% of hydration. Not tried.

## What I'd try next

1. Search typing on very many chats: the per-key scan runs a Unicode look-behind regex over every
   chat's whole text (up to 400 KB each). A pre-split word index or `useDeferredValue` on the query
   would keep keys at one frame past ~2000 chats.
2. Opening a chat with unlabeled code blocks: highlight.js auto-detection (`detect: true`) runs every
   registered grammar on each unlabeled block and compiles grammars on first use (about a third
   of the script in switch-chats after round 4). A `subset` of likely languages would cut it but could
   change which colors a block gets.
3. The remaining native cost ("(program)" in profiles) while streaming and opening chats: style
   and layout for the growing reply. `content-visibility: auto` on settled messages is the obvious
   lever, but it interacts with stick-to-bottom scrolling and needs a look by eye.
4. IndexedDB load: `load()` reads every chat with all its messages before the list can show. A small
   index row per chat (title, dates, flags) would let the sidebar draw first and messages load
   after; listed time is ~250 ms after hydration with 1000 chats at 4x.

## Seen, left alone

- In the held-out stream with system Chrome, the browser process exited ~31 s after launch; it
  happens with an empty page too (playwright-core 1.66 with Chrome 159), so it is a harness/browser
  pairing issue, not the app.
- The fake server's reply first had no `finish_reason`, and the AI SDK threw
  `AI_InvalidResponseDataError: Response stream ended without a finish reason` at the end of the
  stream. Real servers send one; a server that doesn't may end every reply in an error. Not
  checked what the page shows then.

## The features from other chat apps (2026-12-23)

3a1d224 (before) against 7cc87b8 + the one-layout fix in `use-thread-scroll.ts`, paired, on battery
with other work running on the Mac (load 25–50), so only differences that repeat count. Results:
`bench/results/grab-{type,switch,stream}.json`.

| Scenario | Metric | Before | After | Pairs |
| --- | --- | --- | --- | --- |
| type-long | key latency p50 | 40 ms | 32 ms | 5/5 |
| type-long | script per key | 16.1 ms | 5.7 ms | 5/5 |
| switch-chats | click latency p50 | 68 ms | 80 ms | 7/8 (script per click +4%, 5/8) |
| long-reply | script | 5906 ms | 5880 ms | 3/5 |

- Opening a chat: the fix alone took about 22% off (5/6). What's left is one 8 ms step of Event
  Timing at 4x throttling; the same build against itself moved more than that (+28%, 2/4).
- `scriptPerCommit` rose about 60% on long-reply and `commits` fell about 40%, but that isn't a
  slowdown. `use-stick-to-bottom` committed React again as the text grew and `useThreadScroll`
  doesn't. Counting DOM text changes instead gave 850 and 528 before, 749 and 744 after. Don't
  compare scriptPerCommit across that change; use `script`.

## Settings in its own chunk: tried, not kept (2026-12-23)

Measured together with that day's clean-ups. Loading the Settings panel after the first screen took 10 KB gzipped off the page's scripts, but moved
nothing a person would see (5 pairs, `bench/results/clean-load.json`): hydrated −1% with no chats and
+7% with 300, FCP −4% (3/5 pairs both times), and 13 KB more downloaded in all once it was preloaded.
