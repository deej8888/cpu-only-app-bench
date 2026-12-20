# When the network answers out of order

These four additional workflows were designed **after** scoring. Playwright delays or drops specific responses and compares visible bookings with the API. The [original snapshots](originals.json) and [patched snapshots](patched.json) include the booking list, revenue, quote, draft and visible error for each case.

| Expected behavior | Qwen | Muse | NemoChonk | Qwen with patch |
| --- | --- | --- | --- | --- |
| Keep the $280 sale visible when an older refresh arrives | Fail | Fail | Pass | Pass |
| Preserve the next customer's name while the first save completes | Fail | Fail | Fail | Pass |
| Keep the confirmed booking visible if the next read fails | Fail | Fail | Pass | Pass |
| Accept another customer after a lost confirmation | Fail | Pass | Pass | Pass |

The first scenario also exposed a stale $280 quote in Qwen after the quantity had reset to zero. A lost confirmation in the last scenario means the server already committed the first customer's order. Reusing the same retry key for a different customer correctly triggers a conflict on the backend.

The [example patch](qwen.patch) changes only Qwen's browser code. It applies the confirmed write immediately, ignores older refreshes, preserves input entered after submission and reuses a retry key only for the same order. Codex made this change after seeing the failures. It is a targeted repair outside the timed competition. The [original 46 checks](patched-evidence.json) still passed on the modified copy.

## Reproduce the comparison

Install the [test dependencies](../README.md#try-it-locally) first. From the root of a fresh clone, run the following commands once to create and test a separate copy. The scored files in `apps/` stay unchanged.

```sh
python grader/follow_up.py
python -c "import shutil;shutil.copytree('apps/qwen','recheck/patched')"
git apply --directory=recheck/patched --ignore-space-change follow-up/qwen.patch
python grader/follow_up.py recheck/patched
python grader/grading.py recheck/patched recheck/patched-checks
```

The [follow-up script](../grader/follow_up.py) prints one result per observation. A value of `True` means the interface behaved as expected. Details go into `recheck/follow-up/`.
