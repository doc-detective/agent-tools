#!/usr/bin/env bash
# Evaluates LoRA checkpoints from train.py, and the base model, on spec-generation and
# inline: one llama-server per checkpoint, the short prompt, thinking on. Most training
# records hold a short plan in <think>, so the prompt must leave the plan to the model.
#
#   bash evals/training-data/eval-checkpoints.sh <run> <checkpoint|base>... [-- <run-eval args>]
#
# <run> is the training run's folder under ~/ft/runs in WSL. Results go to the flows
# .claude/hillclimb/ft-<run>-think-spec-generation and ft-<run>-think-inline. THINK=false
# turns thinking off and ends the names in `-nothink-...` instead, so the two never share rows. `base` is variant
# `baseline`; a checkpoint is variant v<records trained>, so v500 saw 500 records.
# A model is served as base-<base hash> or <checkpoint>-<adapter hash>-<base hash>; new weights
# under the same name then stop at the runners' model check instead of resuming the old rows.
# Args after `--` go to both runners, for example `--approve-harness` on a first run.
# Windows (Git Bash) with WSL; the environment is as for evals/training-data/filter.mjs.
set -euo pipefail
AT="$(cd "$(dirname "$0")/../.." && pwd)"; cd "$AT"
RUN=${1:?usage: eval-checkpoints.sh <run> <checkpoint|base>... [-- <run-eval args>]}; shift
CKPTS=(); while (($#)) && [ "$1" != -- ]; do CKPTS+=("$1"); shift; done; [ "${1:-}" = -- ] && shift
THINK=${THINK:-true}
case $THINK in true) FLOW=ft-$RUN-think;; false) FLOW=ft-$RUN-nothink;; *) echo "\`THINK\` must be \`true\` or \`false\`." >&2; exit 2;; esac
WSL_RUN=/home/hawkeyexl/ft/runs/$RUN
BASE_GGUF=${BASE_GGUF:-'C:\Users\hawkeyexl\.hawkeyexl-inference\models\Qwen3.5-4B-Q8_0.gguf'}
# The folder in WSL with the base model's config.json. For Bonsai, set this and BASE_GGUF.
LORA_BASE=${LORA_BASE:-'$(ls -d ~/.cache/huggingface/hub/models--*[Qq]wen3.5-4[Bb]*/snapshots/* | head -1)'}
LLAMA=${LLAMA_SERVER:-/c/llama/llama-server.exe}
# The Windows PIDs listening on a TCP port, one per line.
listeners() { netstat -ano | tr -d '\r' | awk -v p=":$1" '$1=="TCP" && $2 ~ p"$" && $4=="LISTENING" {print $5}' | sort -u; }
# Each invocation takes the first free port from 8095 (off 8080, which other local servers often hold).
PORT=${PORT:-$(for p in $(seq 8095 8194); do [ -z "$(listeners "$p")" ] && { echo "$p"; break; }; done)}
[ -n "$PORT" ] || { echo "Couldn't find a free port from 8095 to 8194. Set \`PORT\`." >&2; exit 1; }
LORA_DIR="$AT/.tmp/lora/$RUN"; mkdir -p "$LORA_DIR"
export DD_REPO=${DD_REPO:-'C:\Users\hawkeyexl\Documents\Workspaces\doc-detective\.claude\worktrees\finetuned-llm-doc-detective-69059a'}
export MANNI_PREFIX="$(cygpath -w "$AT/.tmp/npm-global")" MANNI_VERSION=2.6.0 DD_NODE_DIR="$(dirname "$(which node)")"
wsl() { command wsl -d Ubuntu-22.04 -u hawkeyexl -- bash -lc "$1"; }

for f in spec-generation inline; do
  d=".claude/hillclimb/$FLOW-$f"
  [ -f "$d/_state.json" ] || { mkdir -p "$d"; sed "s/\"flow\": \"local-$f\"/\"flow\": \"$FLOW-$f\"/" ".claude/hillclimb/local-$f/_state.json" > "$d/_state.json"; }
done

BASE_FP=$(sha1sum < "$(cygpath -u "$BASE_GGUF")" | cut -c1-8)

SERVER=
stop() { [ -n "$SERVER" ] && kill "$SERVER" 2>/dev/null; wait "$SERVER" 2>/dev/null || true; SERVER=; }
trap stop EXIT

for ck in "${CKPTS[@]}"; do
  lora=()
  if [ "$ck" = base ]; then variant=baseline alias=base-$BASE_FP
  else
    records=$(wsl "python3 -c 'import json;print(json.load(open(\"$WSL_RUN/$ck/train_state.json\"))[\"records\"])'")
    # The weights' hash names the GGUF and the served model, so retrained weights never
    # reuse an old conversion or resume an old variant's rows.
    fp=$(wsl "sha1sum $WSL_RUN/$ck/adapter_model.safetensors" | cut -c1-8)
    variant=v$records alias=$ck-$fp-$BASE_FP
    gguf="$LORA_DIR/$ck-$fp.gguf"
    if [ ! -f "$gguf" ]; then
      # Convert beside the final name, so a conversion that stops halfway is never reused.
      wsl "cd ~/ft && . .venv/bin/activate && python llama.cpp/convert_lora_to_gguf.py --outtype f16 \
        --base $LORA_BASE \
        --outfile '/mnt/${gguf:1:1}${gguf:2}.part' $WSL_RUN/$ck > /dev/null"
      # Weights rewritten during the conversion would sit under the old hash.
      if [ "$(wsl "sha1sum $WSL_RUN/$ck/adapter_model.safetensors" | cut -c1-8)" != "$fp" ]; then
        rm -f "$gguf.part"; echo "Couldn't convert $ck: its adapter changed during conversion. Rerun once training stops." >&2; exit 1
      fi
      mv "$gguf.part" "$gguf"
    fi
    lora=(--lora "$(cygpath -w "$gguf")")
  fi
  echo "== $ck -> $variant"
  # A server already on the port, even one still loading, would answer the health check below with other weights or thinking.
  if [ -n "$(listeners "$PORT")" ]; then
    echo "Couldn't start llama-server for $ck: port $PORT is already in use. Stop that server, or set \`PORT\`." >&2; exit 1
  fi
  "$LLAMA" -m "$BASE_GGUF" "${lora[@]}" -a "$alias" --port "$PORT" -ngl 99 -c 196608 -np 4 -n 8192 --cache-ram 2048 \
    --chat-template-kwargs "{\"enable_thinking\":$THINK}" > "$LORA_DIR/$ck.server.log" 2>&1 &
  SERVER=$!
  until curl -sf "http://127.0.0.1:$PORT/health" > /dev/null; do
    kill -0 "$SERVER" 2>/dev/null || { echo "Couldn't start llama-server for $ck. See $LORA_DIR/$ck.server.log." >&2; exit 1; }
    sleep 2
  done
  # Another process that took the port meanwhile could have answered instead.
  if [ "$(listeners "$PORT")" != "$(cat "/proc/$SERVER/winpid")" ]; then
    echo "Couldn't start llama-server for $ck: another process is listening on port $PORT. Stop it, or set \`PORT\`." >&2; exit 1
  fi
  for f in spec-generation inline; do
    node "evals/$f/run-eval.mjs" --flow ".claude/hillclimb/$FLOW-$f" --variant "$variant" \
      --backend openai --base-url "http://127.0.0.1:$PORT/v1" --model "$alias" --prompt short --concurrency 4 "$@" | tail -2 || rc=$?
    # 1 is failed cases; anything else, such as a usage error (2), stops the script.
    case ${rc:-0} in 0) ;; 1) echo "$f $variant: some cases failed; see its results.jsonl." ;; *) exit "$rc" ;; esac; rc=
  done
  stop
done
