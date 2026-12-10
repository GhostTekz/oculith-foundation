# Measuring performance

How to see where time goes in Oculith Draw on a real drawing, and how to
run the repeatable performance check.

## Timings inside the app

The app times its main operations as they happen (`js/core/perf.js`):

- full redraws and pan/zoom frames
- the markup index rebuild
- the Markups List build
- page renders
- saves
- operations an edition plug-in adds

It also counts main-thread stalls: frames that arrive more than 100 ms late.
Only operation names and times are kept, never drawing content.

- **Start with `OPDS_PERF=1`** to write a summary to the app log every minute. The summary is under the `perf` target in `open-pdf-studio.log`, in the app's log folder. Each line gives count, mean, p50, p95 and max per operation.
- **Read them through the MCP bridge** with `app_perf_snapshot`. Pass `reset: true` to start a clean measurement, and `flush: true` to also write the summary to the log.

## The web inspector

- **On the machine itself:** start the app with `OPDS_DEVTOOLS=1` and the web inspector opens with the window. Use the Timelines tab for JavaScript, layout, paint and frames.
- **From another machine (Linux):** start the app with `WEBKIT_INSPECTOR_HTTP_SERVER=127.0.0.1:9333`. Forward that port over SSH and open `http://127.0.0.1:9333` in a WebKit-based browser such as GNOME Web.

## The performance run

1. **Make workloads** with the seeded generator:
   ```
   node scripts/perf/make-workload.mjs work/w-1x20k.pdf --sheets 1 --markups 20000
   node scripts/perf/make-workload.mjs work/w-10x2k.pdf --sheets 10 --markups 2000
   node scripts/perf/make-workload.mjs work/w-dense.pdf --sheets 1 --markups 500 --segments 200000
   ```
   Real drawings can go in the same folder; keep them out of the repository.
2. **Run against an installed build**, with the app closed:
   ```
   node scripts/perf/perf-run.mjs <path-to-open-pdf-studio> work results --label <build>
   ```
   The run starts the app with isolated settings. For each workload it opens the file, zooms in and out, pages through and saves, then records the app's own timings and the memory of the app and its web process.

It prints a table against these budgets, and against the previous run in the results folder:

| Measure | Budget |
| --- | --- |
| Open to first paint (first content on screen) | 3 s |
| Pan/zoom frame, p95 | 16.7 ms |
| Full redraw, p95 | 50 ms |
| Markups List build, p95 | 300 ms |
| Save | 2 s |
| Longest stall | 200 ms |
| Memory, app and web process | 1.5 GB |

A measure fails when it is over budget or more than 25 % worse than last time. A workload also fails when a step of it failed (an open that returns without a document counts as one), or when a measure is not a finite number. A measure that is absent leaves the workload incomplete, unless the run records why it does not apply (the Markups List build of a drawing without markups); a counter the platform cannot read (memory without `/proc`) is recorded as unsupported and leaves it incomplete as well. Zero is a measurement.

The open is timed three ways: `open.command` when the open command returns, `open.firstPaint` when the sheet first shows content (its preview or bitmap on screen) and `open.settled` when its full bitmap is drawn, from the app's own timings. Only first paint has a budget; a sheet that shows nothing within 60 s of the open is a failed step. A previous run that has no `open.command` measured the command's return as first paint, so first paint is not compared with it.

The exit status says which: 0 when every workload passed, 1 when one failed, 4 when none failed but one is incomplete or was never reached. 2 is a harness error and 3 means the app was already open. The results file keeps every measure as before and adds a `verdict` with each workload's status and problems.
