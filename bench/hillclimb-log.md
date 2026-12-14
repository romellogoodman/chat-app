# Performance hillclimb log

Benchmark: `npm run build && node bench/run.mjs <label>` (5 reps, CPU throttled 4x, system Chrome).
Stream scenarios: `long-reply` and `long-history` are tuning ("train"); `heldout` (tables, reasoning,
different seed) is checked only in aggregate. Numbers are medians (±95% CI) in ms unless noted.
"task" is main-thread busy time while a reply streams in at ~300 tokens/s; at baseline the main
thread is saturated (task ≈ wall), so lower task = headroom.

Noise at baseline: task CI ±50–210 ms on 11–15 s; smallest gain worth keeping: 5% of task time.

| Round | Change | long-reply task | long-history task | heldout task | bundle gzip KB | load lcp / hydrated | Kept |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 0 | baseline | 14884 ±51 | 11237 ±210 | 14551 ±143 | 345 | 568 / 530 | — |
