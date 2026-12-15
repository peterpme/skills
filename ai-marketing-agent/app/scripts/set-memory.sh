#!/usr/bin/env bash
# Write the agent's memory file (CLAUDE.md) into its brain in project storage.
#
#   scripts/set-memory.sh --account <act_…> --project <slug> <path to CLAUDE.md>
#
# Only CLAUDE.md is replaced; notes, scripts and skills in the brain stay. Start from
# brain-seed/CLAUDE.md, fill in the headings, and delete its "setup: not written yet" line.
set -euo pipefail

ACCOUNT=""; PROJECT=""; FILE=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --account) ACCOUNT="$2"; shift 2 ;;
    --project) PROJECT="$2"; shift 2 ;;
    -*) echo "unknown arg: $1" >&2; exit 2 ;;
    *) FILE="$1"; shift ;;
  esac
done
[[ "$ACCOUNT" =~ ^act_[A-Za-z0-9]+$ ]] || { echo "pass --account <act_…>" >&2; exit 2; }
[[ "$PROJECT" =~ ^[a-z0-9][a-z0-9-]{1,40}$ ]] || { echo "pass --project <slug>" >&2; exit 2; }
[[ -f "$FILE" ]] || { echo "pass the path to the memory file (CLAUDE.md)" >&2; exit 2; }
[[ "$(wc -c < "$FILE")" -le 60000 ]] || { echo "the memory file is over 60 KB: keep it short" >&2; exit 2; }
if grep -q "setup: not written yet" "$FILE"; then
  echo "the file still has the 'setup: not written yet' line: fill it in and delete that line first" >&2; exit 2
fi

# base64 has only A-Z a-z 0-9 + / =, so it is safe as one shell word
B64="$(base64 < "$FILE" | tr -d '\n')"
graphed exec --project "$PROJECT" --account "$ACCOUNT" -- sh -c "node cli.mjs brain-put $B64 > /dev/null && echo memory written; sleep 5" 2>&1 | grep -E "^\[runtime[^]]*\] ?(memory written|error:)" | sed -E 's/^\[runtime [^]]+\] ?//' \
  || echo "sent. Check with: graphed exec --project $PROJECT --account $ACCOUNT -- sh -c 'node cli.mjs setup; sleep 5'"
