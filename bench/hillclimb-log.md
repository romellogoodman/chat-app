# Performance hillclimb log

An earlier session, with the previous harness (chats seeded into localStorage, system Chrome).
The current method and numbers are in `bench/RESULTS.md`.

Benchmark: `npm run build && node bench/run.mjs <label>` (5 reps, CPU throttled 4x, system Chrome).
Stream scenarios: `long-reply` and `long-history` are tuning ("train"); `heldout` (tables, reasoning,
different seed) is checked only in aggregate. Numbers are medians (±95% CI) in ms unless noted.
"task" is main-thread busy time while a reply streams in at ~300 tokens/s; at baseline the main
thread is saturated (task ≈ wall), so lower task = headroom.

Noise at baseline: task CI ±50–210 ms on 11–15 s; smallest gain worth keeping: 5% of task time.

| Round | Change | long-reply task | long-history task | heldout task | bundle gzip KB | load lcp / hydrated | Kept |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 0 | baseline | 14884 ±51 | 11237 ±210 | 14551 ±143 | 345 | 568 / 530 | — |

Rows from round 1 on: blocking time (sum of long-task time over 50 ms while streaming) is the
primary metric. Once a render gets cheaper, React commits more often within the same saturated
main thread, so task time alone understates gains; commits are shown to make that visible.

| Round | Change | long-reply task / blocking / commits | long-history task / blocking / commits | heldout task / blocking / commits | Kept |
| --- | --- | --- | --- | --- | --- |
| 0 | baseline | 14884 / 3952 / 237 | 11237 / 1757 / 281 | 14551 / 2072 / 530 | — |
| 1 | Markdown split into top-level blocks, memoized; only the last block re-parses while streaming | 12535 / 120 / 1390 | 11490 / 19 / 741 | 14017 / 61 / 1225 | yes |
| 2 | memo(MessageView) + store-reading, stable onRetry | 12313 / 122 / 1378 | 9476 / 6 / 1046 | 10713 / 59 / 1460 | yes |
| 3 | Sidebar memoized; fed a chat list (useChatList) that keeps identity while a reply streams | 6281 / 83 / 1463 | 4953 / 2 / 1094 | 4242 / 0 / 1495 | yes |
| 4 | Lazy-load the markdown renderer (React.lazy + idle preload; plain-text fallback) | 7108 / 84 / 1479 | 5682 / 0 / 1112 | 5332 / 0 / 1505 | yes |

Round 4 initial JS of `/`: 345 → 253 KB gzip (1111 → 791 KB raw). Load (4x CPU, 10 Mbps/40 ms):
LCP 568 → 516 ms, hydrated 530 → 481 ms (empty storage); LCP 620 → 560 ms (seeded).
Streaming numbers for round 4 come from an interleaved A/B against round 3 (`bench/ab.sh`), because
machine load from other work drifted between runs: round 3 measured 7187/5703/5246 and 7xxx/5831/5168
in the same session, so round 4 is neutral on streaming. From here on rounds are judged by A/B.
| 5 | Server-render the start screen (it was gated on localStorage having loaded); only the "Connected to" hint waits | (not run: path unchanged) | | | yes |

Round 5 A/B (load, 2×5 reps each side): LCP 524–556 → 180 ms (empty), 580–600 → 176–180 ms (seeded);
hydration unchanged (≈490–510 ms); seeded TBT 26–42 → 6–12 ms.
| 6 | Batch streamed tokens into the store once per animation frame | A/B below | | | yes |

Round 6 A/B (2 rounds × 3 reps each side; machine under load from other work, so absolute numbers
are higher than earlier rows). Task ms A → B, round 1 / round 2: long-reply 11891 → 8399 / 9061 → 6927;
long-history 8800 → 6313 / 7659 → 6205; heldout 8045 → 6317 / 6224 → 5146. Commits fall ~45%
(1453 → 815, 1083 → 611, 1507 → 836). Blocking mixed and small (long-reply 275/101 → 158/125).
| 7 | Build rehype-highlight's transformer once instead of on every render (it made a new highlight.js instance and recompiled grammars each time) | A/B below | | | yes |

Round 7 found with `bench/profile.mjs`: highlight.js `registerLanguage`/grammar compilation was the
top self time. A/B (2×3 reps), task ms A → B, round 1 / round 2: long-reply 9342 → 4905 / 7402 → 5485;
long-history 6863 → 4177 / 5946 → 4487; heldout 6774 → 5187 / 6245 → 4819. Script time ~halves
(long-reply 6229 → 2567 / 5119 → 2836).

## Noise check at the end (A/A)

A planned final A/B (baseline vs HEAD) was cut short by time. By mistake one pass ran HEAD against
itself (`bench/results/aa/`), which gives the end-of-session noise: task ms for the same build differed
4836 vs 5080 vs 5666 (long-reply), 4251 vs 4612 vs 4739 (long-history), 5034 vs 4784 vs 5348 (heldout),
so about ±10% between runs under the machine's load at the time. Every kept round beat that margin.

## Not tried (ideas left)

- `content-visibility: auto` on settled messages to cut the layout that the stick-to-bottom scroll forces
  every frame (~0.5 s of a long-reply run); it's CSS, so it belongs to the UI pass.
- Lazy-load SettingsDialog (Base UI Dialog) to trim the initial JS further; it's mounted closed on
  every load.
- Skip highlighting the still-growing last code block until it closes (visible change, so not done).
