# Can a desktop CPU build a full-stack app?

Three local models got the [same brief](brief.txt) and an empty project with one test command. Each built a pinball rental desk with a responsive frontend, a Node.js API and a persistent SQLite database. **Qwen4 finished in 41 minutes and 32 seconds. All three passed all 46 automated checks.**

Model inference ran on an **AMD Ryzen 9 9950X with 64 GiB RAM**, using llama.cpp and zero GPU layers. Claude Code ran the editing and test tools. Local models generated the three submissions. Codex helped run the experiment, grade the apps and investigate the results.

| Model | Active build time | Decode tokens/s | Automated | Visual review | Total |
| --- | ---: | ---: | ---: | ---: | ---: |
| [Qwen4 35B A3B](apps/qwen) | 41m 32s | 19.98 | 46/46 | 8/8 | **100/100** |
| [Muse Glimmer 1.5 30B](apps/muse) | 1h 32m 53s | 6.53 | 46/46 | 6/8 | **98/100** |
| [NemoChonk Nano 95B A7B Preview](apps/nemo) | 3h 18m 42s | 8.29 | 46/46 | 7/8 | **99/100** |

Each automated check was worth two points. The eight subjective design points account for the entire score difference. The table is ordered by time. These are single runs of different quantized configurations, with one context restart each.

[![Three implementations of Tilt Rentals on narrow phone screens](docs/phones.png)](docs/compare.html)

Full screenshots · [Qwen desktop](results/qwen/desktop.png) / [phone](results/qwen/phone.png) · [Muse desktop](results/muse/desktop.png) / [phone](results/muse/phone.png) · [NemoChonk desktop](results/nemo/desktop.png) / [phone](results/nemo/phone.png)

For a side-by-side comparison with build times, open [docs/compare.html](docs/compare.html) locally after downloading the repository. Select a screen to see the complete mobile page.

## What did the apps actually do?

Staff can quote weekend rates, book multiple machines, reschedule, check stock by day and mark rentals out or returned. The hard part was keeping inventory correct when several people acted at once.

- Two server processes received 32 simultaneous requests for the last Neon Reef machine. Every app accepted one and rejected 31.
- Sending the same booking 24 times produced one order. Of 16 edits based on the same version, exactly one succeeded.
- The browser tests booked through the real controls, dropped a successful response and checked the retry against the database-backed API.

The [rubric](rubric.md) covers 24 backend cases, 16 browser workflows and six checks of responsive layout and accessibility. See [the recorded tests and timings](results.json) for individual outcomes.

## The $280 booking that disappeared

After scoring, we held back an old response to a refresh, saved a $280 booking, then let that old response arrive. **Qwen and Muse showed zero bookings and $0 revenue.** The booking was still in SQLite. NemoChonk kept it on screen.

All three cleared the next customer's name if staff started typing while the previous save was in flight. The [follow-up report](follow-up/README.md) includes a patch for a separate Qwen copy and commands to repeat the tests. The scores above use the original files.

## Try it locally

You can verify the evidence, run the apps and repeat the grading without any model weights or cloud accounts. Use synthetic data. These are unauthenticated local demos with no payment processing.

**Check the recorded totals and SHA-256 hashes** with Python alone.

```sh
python verify.py
```

**Try a populated demo** with Node 24 and Python 3.13. Run from the repository root. Choose `qwen`, `muse` or `nemo`. Press Enter in the terminal to discard the temporary database.

```sh
python -m pip install -r requirements.txt
python demo.py qwen
```

Alternatively, run `node server.js` inside any folder under [apps](apps) and open [127.0.0.1:3000](http://127.0.0.1:3000/). This starts empty and keeps its own SQLite file between runs.

**Replay the automated checks** with Chromium. Use regular Python with assertions enabled. The grader launches temporary server processes and saves new captures under `recheck/`.

```sh
python -m playwright install chromium
python recheck.py
python grader/follow_up.py
```

Use `python recheck.py muse` for just one model. To generate new apps from scratch, see the [CPU-only runner and exact weight files](docs/running.md). Review generated code and use a disposable environment for new submissions.

## How to interpret the times

| Model | First session | Continuation | Decoded tokens |
| --- | ---: | ---: | ---: |
| Qwen4 | 25m 16s | 16m 16s | 45,521 |
| Muse | 1h 09m 34s | 23m 19s | 33,780 |
| NemoChonk | 1h 18m 22s | 2h 00m 20s | 91,201 |

All three hit the 32,768-token context limit. Each got a fresh 65,536-token session with the same brief, its own files and no hidden test results. Muse's files were already complete when the first session ended. Its continuation ran checks without changing the submitted files. Compare [first-session](first-session) with [apps](apps).

Active time sums both sessions, including reasoning, generation, tool calls, errors and public tests. It excludes loading weights, time between sessions and independent grading. Decode speed uses only llama.cpp evaluation time. A separate interactive local session shared the machine during part of the experiment. The timings give a sense of what happened on this PC. Repeated trials would be needed for a stable speed ranking.

The calendar wording was ambiguous. The final grader selects a seven-day interval before requiring seven days of stock counts and includes the new dates when checking a reschedule. Every app was graded with that same interpretation. The [results folders](results) include the exact prompts, public test snapshots, independent results and screenshots.

## With 1,000 bookings

An unscored check created 1,000 synthetic orders through each API, restarted the server and measured three reloads and searches in a warm browser. Median times on this machine were as follows.

| App | Reload | Customer search |
| --- | ---: | ---: |
| [Qwen4](results/qwen/history.json) | 102 ms | 26 ms |
| [Muse](results/muse/history.json) | 73 ms | 25 ms |
| [NemoChonk](results/nemo/history.json) | 104 ms | 29 ms |

After grading, repeat this with `python grader/history.py apps/muse recheck/muse`. Use `python grader/desk_check.py apps/muse recheck/muse` for the scrolling and conflicting staff edit checks.
