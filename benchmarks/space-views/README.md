# Space views benchmark

English | [中文](README.zh.md)

[space-views.bench.client.ts](space-views.bench.client.ts) measures animation-frame intervals and main-thread task time of the shipped `list`, `board`, and `gantt` renderers of [client-ui-space-views](../../packages/experimental/client-ui-space-views/README.md) over a database of 2,000 synthetic records. The list sample scrolls the whole list down and back with trusted wheel input; the board sample drags a card between the first and fourth of six columns ten times with trusted pointer input, including the drop that rewrites the card's stage and re-derives the board. The Gantt scroll sample scrolls the schedule down and back with trusted wheel input; the Gantt drag sample drags a bar three days later or earlier ten times with trusted pointer input, including the drop that saves both dates and rebuilds the schedule, its links, and its critical path.

## Run

`pnpm run test:bench` builds libraries and workers before running the serial benchmark inventory. With artifacts built, select this directory through `pnpm exec vitest run --config vitest.bench.config.ts benchmarks/space-views`. Install Chromium through the benchmark workspace before the first run. The files are outside the `packages/*/*/src` coverage include, so the per-file 100% gate does not apply to them; the benchmark tests its own statistics helper and budget comparison.

## Workload

[synthetic-records.client.ts](synthetic-records.client.ts) generates the rows from a fixed seed: 2,000 rows where every fifth is a top-level record and the other four are its subtasks, titles of varying length, a `Stage` select with a skewed six-value distribution (585 Backlog down to 178 Blocked), a text property, and about a quarter of the rows with a workflow status. The list expands every subtask, so it holds 2,000 virtualized lines. The board derives six columns of 178 to 585 cards each, and the 1680 px viewport shows the first six. The Gantt database has 2,000 dated rows over about eight months with two- to ten-day bars and one finish-to-start dependency per row (the previous row, or an earlier row for every third), so links cross the viewport; the today marker is pinned. No recorded Session, user data, or network service supplies content.

## Harness

The Web scaffold seeds Sessions, not Space databases, and the renderers' input is the `space.database.view` owner props. [harness.client.tsx](harness.client.tsx) therefore mounts the production `ListView`, `BoardView`, and `GanttView` components with those props in a minimal page. The Node orchestration bundles the harness and the package sources with Vite in production mode into a private `mkdtemp` directory (React resolves from the views package) and loads the bundle into a fresh Chromium process per sample. The harness `onCell` saver updates the stored cell values and resolves, as the Space host does; the host's persistence is not measured.

## Measurements

Each scenario runs an unrecorded warm-up so the engine tiers up, then a recorded pass in a fresh Chromium with a 1680×900 viewport. Every input step awaits two animation frames. Three quantities are recorded per sample:

- Frame interval: the time between consecutive animation frames across the scenario, reported as the nearest-rank 95th percentile and the maximum. The 60 Hz display interval (about 16.7 ms) is the floor, so a healthy renderer reports a 95th percentile just above one frame and a stall appears as the maximum.
- Task time per input step: the main-thread busy time Chromium reports (`Performance.getMetrics` `TaskDuration`) over the recorded pass divided by its trusted input steps. It includes the harness's per-step frame wait, which is constant, and responds to render work that stays inside a frame.
- Drop commit (board and Gantt drag): the slowest time from the drop event to the second animation frame after it, which includes re-deriving the board or the schedule from 2,000 rows and rendering it.

The verdict is the median across three samples of each quantity. All raw samples print.

## Budgets

| Quantity | Reference expectation | CI budget |
|---|---|---|
| List frame interval, 95th percentile | 18 ms | 45 ms |
| List frame interval, maximum | 35 ms | 88 ms |
| List task time per step | 6 ms | 15 ms |
| Board frame interval, 95th percentile | 18 ms | 45 ms |
| Board frame interval, maximum | 35 ms | 88 ms |
| Board task time per step | 1.6 ms | 4 ms |
| Board drop commit | 35 ms | 88 ms |
| Gantt scroll frame interval, 95th percentile | 18 ms | 45 ms |
| Gantt scroll frame interval, maximum | 35 ms | 88 ms |
| Gantt scroll task time per step | 6 ms | 15 ms |
| Gantt drag frame interval, 95th percentile | 18 ms | 45 ms |
| Gantt drag frame interval, maximum | 35 ms | 88 ms |
| Gantt drag task time per step | 3 ms | 8 ms |
| Gantt drop commit | 35 ms | 88 ms |

The budgets are reviewed constants in the benchmark: each reference expectation times the shared 2× CI time scale and 1.25× variance headroom, rounded up. The expectations come from 36 fresh-browser samples per scenario (12 runs of three; task time was recorded in the last 18) on an arm64 laptop whose load average stayed between 8 and 14 because of concurrent builds. Observed spread: frame 95th percentile 16.8 to 18.6 ms; frame maximum 17.6 to 18.8 ms with two samples of 32 to 49 ms and one of 167 ms, which the median ignores; list task time 3.4 to 7.0 ms (run medians 4.1 to 5.7); board task time 0.9 to 1.6 ms (run medians 1.2 to 1.4); drop commit 31.8 to 33.3 ms, two display frames. These are measurements of this machine, not of the CI runner: the first CI runs of the `node 24 / benchmarks` job should confirm the headroom before the budgets are treated as tuned, and the report artifact shows each median against its budget.

Sensitivity check: with the list's line overscan raised to 5,000 so that windowing no longer limits rendering, list task time rose from about 5 ms to 15 to 17 ms per step and crossed its budget, while the frame quantities and the board did not move. Task time is therefore the quantity that detects render-cost regressions; the frame quantities detect dropped frames and stalls. The statistics and budget comparison also run on synthetic slow series that must fail.

A board regression trips the budgets only when it is large. Board task time sits at 0.8 to 1.6 ms per step against a 4 ms budget, so the per-step cost of dragging has to grow about threefold (about 2.5× the largest sample) before task time fails, and the drop commit has to reach 88 ms against 33 ms, which is more than two additional frames of work in one drop. Raising the card overscan to 5,000 (every card of the dragged columns rendered) moved board task time only to 3.1 to 3.6 ms and did not trip it. The budget stays at 4 ms because the 36 samples leave no gap that supports a tighter value once the 2× CI time scale applies; a tighter board gate needs a heavier drag workload, such as more cards per column or swimlanes, not a lower constant.

The Gantt expectations come from one run of three fresh-browser samples on the same laptop: scroll frame 95th percentile 17.6 to 17.7 ms, frame maximum 17.8 ms with one sample of 33.3 ms, task time 4.0 to 4.7 ms per step (median 4.6); drag frame 95th percentile 17.5 to 17.6 ms, frame maximum 17.7 to 17.8 ms, task time 2.3 to 2.6 ms per step (median 2.5), drop commit 32.5 to 32.6 ms, two display frames. They are not yet a 36-sample calibration, and the Gantt budgets reuse the frame constants of the list and board. The Gantt scroll task time sits at the list's, which shows that rebuilding dependency curves only when the rendered rows change keeps scrolling at windowed cost; a sensitivity run without windowing was not made for the Gantt.

The [frontend performance budgets decision](../../.agents/notes/implemented/testing/2026-09-06-frontend-performance-budgets.md) records the shared calibration and exclusions. Excluded: paint on real display hardware, the Space host and persistence, window resizing, board and Gantt horizontal scrolling, Gantt zoom, and per-column card scrolling.
