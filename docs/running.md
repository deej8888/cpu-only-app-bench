# Repeating the CPU experiment

To replay the recorded submissions, start with the [quick start](../README.md#try-it-locally). This page covers generating a new submission from scratch. The original results were collected before packaging the runner. Repeating the experiment can produce different code, even with identical weights.

## Machine and software

| Component | Recorded configuration |
| --- | --- |
| CPU | AMD Ryzen 9 9950X, 16 cores and 32 logical processors |
| Memory and OS | 64 GiB, Windows 11 Pro x86-64 |
| Inference | [llama.cpp b13468 CPU x64](https://github.com/ggml-org/llama.cpp/releases/tag/b13468), commit `87a9305f0`, Clang 22.1.8 |
| Agent | Claude Code CLI in print mode, installed version 2.1.219 |
| Evaluation | Node 24.18.0, Python 3.13.15, requests 2.34.2 and Playwright 1.62.0 with Chromium |

The original command used `-ngl 0`. The CPU build reported `Available devices: (none)` when checked with `llama-server --list-devices`. The server listened on `127.0.0.1:18087`, and Claude Code used that endpoint for model calls. CPU-only describes model inference. We did not measure desktop graphics, browser compositing, energy use or peak RAM.

Each run used one server slot, eight generation threads, 16 batch threads, batch size 512 and microbatch size 128. Memory mapping and lazy loading were on, automatic fitting and the prompt RAM cache were off. Reasoning effort was high with `--reasoning-budget -1`. The agent had a 24,576-token output limit per response. No fixed seed was set.

## Files to obtain

Download only the configuration you want to try. The [weight manifest](weights.json) lists the repository revisions, filenames, byte sizes and SHA-256 digests. The totals below describe disk space for model files. Leave additional memory for context, the operating system, the agent and tests.

| Model | Files | Total | Configuration |
| --- | --- | ---: | --- |
| [Qwen4](https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF/tree/252c8a4e6592fd0e6e9a603f0230eb55eddcbe5c/UD-Q4_K_XL) | Both UD-Q4_K_XL shards in the same directory | 36.24 GB | CPU token embeddings and MTP with at most two draft tokens |
| [Muse](https://huggingface.co/meta-models/Muse-Glimmer-1.5-30B-GGUF/tree/916bf4e6737f6e99751310a7d4c569f21da516aa) | INT4-Q4_K model and matching DFlash file | 17.57 GB | DFlash2 with at most five draft tokens |
| [NemoChonk](https://huggingface.co/ggml-org/NemoChonk-Nano-95B-A7B-Preview-GGUF/tree/48991d10ec5bf9742ac5f36964b3109b393728db) | Main MXFP4 GGUF only | 53.38 GB | Repacking disabled, no draft model |

These are the quantized artifacts used for the runs. No weights are distributed here. Check the source repositories for their terms.

## Run one model

Use a disposable workspace without personal files or credentials. The agent can write and run local code. The tool hook, Node permission flags and browser routing limit what the tests normally do. They do not provide a hardened sandbox for arbitrary untrusted submissions.

Install Node, Python, the CPU build of llama.cpp and the Claude Code executable. From the repository root, install the test dependencies and check the selected files. The following PowerShell example assumes the GGUF files are in one directory called `models` alongside the repository. Adjust the paths to match your installation.

```powershell
python -m pip install -r requirements.txt
python -m playwright install chromium
$server = (Get-Command llama-server.exe).Source
$claude = (Get-Command claude.exe).Source
$models = (Resolve-Path ../models).Path
python verify.py --weights qwen $models
$weights = Join-Path $models "Qwen4-35B-A3B-UD-Q4_K_XL-00001-of-00002.gguf"
python harness/generate.py qwen --server $server --weights $weights --dry-run
python harness/generate.py qwen --server $server --weights $weights --claude $claude
```

Use the native executable paths if a command resolves to a shell wrapper. Run the other configurations one at a time.

```powershell
$weights = Join-Path $models "Muse-Glimmer-1.5-30B-INT4-Q4_K.gguf"
python harness/generate.py muse --server $server --weights $weights --claude $claude
$weights = Join-Path $models "NemoChonk-Nano-95B-A7B-Preview-MXFP4.gguf"
python harness/generate.py nemo --server $server --weights $weights --claude $claude
```

The packaged [runner](../harness/generate.py) checks that the server reports no accelerators. It also explicitly selects no device and disables GPU offload for operations and the KV cache. Muse uses zero draft GPU layers. These additional checks make the CPU constraint explicit on reruns. The dry run checks file presence and server device reporting, then prints launch arguments without loading weights.

The initial 32,768-token session starts with a [test launcher](../harness/check.py) and the [brief](../brief.txt). On context exhaustion, the runner copies the model's own files into a fresh project and allows one continuation at 65,536 tokens. The [public checks](../grader/smoke.py) are separate from the scored checks. Each run lives under a new directory in `runs/`. Keep raw logs local.

## Score a new submission

Use the final project path printed by the runner. In this example, replace the sample directory with the one printed on your machine.

```powershell
$project = "runs/qwen-EXAMPLE/qwen-continued/project"
python grader/grading.py $project recheck/new-qwen
python grader/follow_up.py $project
```

The grader writes `api.json`, `ui.json`, screenshots and `evidence.json`. Follow the [visual rubric](../rubric.md) to assign the final eight points. Add the elapsed seconds from the session result files. For decode speed, divide summed decoded tokens by summed decode seconds. Keep load time and grading separate. The original [record](../results.json) stores these values for each session.
