<!-- Built by Hari - MIT License -->
# Model manager: shared spec (Windows reference, Mac to match)

Reference implementation: `src/`. Behaviour the Mac (Swift) port must match; tests in `test/` are the conformance cases.

**Hardware**: GPU vendor + VRAM (NVIDIA exact; others by name, VRAM unknown, treated as CPU), RAM, free bytes on the volume holding the Ollama models folder (`OLLAMA_MODELS` or `~/.ollama/models`), on-battery flag. Mac: Apple silicon counts as unified memory, budget = 0.6 x RAM.

**Catalog**: per tier {tiny 1.7B, small 4B, medium 8B, large 14B, xl 32B} one Standard (`qwen3:<size>`) and one Uncensored (`huihui_ai/qwen3-abliterated:<size>`) tag. Shared data file: `win/ai/core/data/models.json`. A tag is `verified` only if an HTTP HEAD on `registry.ollama.ai/v2/<ns>/<name>/manifests/<tag>` returned 200.

**Recommendation** (`recommendModel`): the tier ceiling comes from the shared picker (memory budget). Profiles: `fast` (default) = min(ceiling, small/4B); `bigger` = ceiling; `battery` = fast minus one tier (min tiny); `auto` = battery when on battery else fast. Tiers whose size + 2 GB reserve exceed free disk are skipped, with a warning.

**Download state machine** (one at a time): `downloading -> done | paused | waiting | error`. Events `{modelId,state,received,total,percent,status,error,code}`; progress sums all layers from `/api/pull` lines (`digest,total,completed`) and never goes backwards.
- Precheck before every attempt: free >= (total - received) x 1.05 + 1 GB, else error `disk_space`, nothing started.
- Retry: network drop, stall (no bytes 60 s), HTTP 5xx/408/429, unknown stream errors; exponential backoff 2 s doubling to 60 s; 5 consecutive failures without new bytes = error. Not retried: `disk_full`, `not_found`, `denied`, other 4xx. Resume is Ollama's own (re-POST `/api/pull`; finished layers are skipped).
- Success needs a final `status:"success"` line, then `/api/show` must return details and `/api/tags` must list the model; optional pinned digest compared with the tags digest (mismatch: delete model, error `digest_mismatch`).
- Cancel = pause (partial data kept); `discard` forgets the job. Journal file persists `{state,received,total}`; on load everything unfinished becomes `paused` (no auto-resume after restart).
- Game Mode: if on at start or turned on mid-pull, abort the stream, state `waiting`, do not start Ollama, resume automatically when it ends.

**Process policy**: start Ollama only from a user action (download, uninstall, send message, Wake); probe-only calls never start it; stop it only if we started it (a pre-existing Ollama just gets the model unloaded); keep-alive 10 min; a running pull blocks the idle stop.

**Uninstall**: needs explicit confirmation, refuses the active/downloading model, `DELETE /api/delete {model}`, returns freed bytes.
