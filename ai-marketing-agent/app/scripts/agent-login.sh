#!/usr/bin/env bash
# Give the agent its own Graphed CLI login, so it can use the full `graphed` CLI in its sandbox.
#
#   scripts/agent-login.sh --account <act_…> --project <slug> [--no-deploy]
#
# It logs in with a throwaway HOME, so your own `graphed login` is not touched. You approve the
# login in the browser. The new token is stored as the project secret GRAPHED_CLI_TOKEN and is
# never printed. Then the service is deployed again (a changed secret reaches the service only
# with a new deployment) and live sandboxes are stopped (a sandbox keeps the token it started with).
#
# The token has the same access as the person who approves it: every project, secret and credit
# in that Graphed account. Approve it with an account you are happy for the agent to act as.
set -euo pipefail

ACCOUNT=""; PROJECT=""; DEPLOY=1
while [[ $# -gt 0 ]]; do
  case "$1" in
    --account) ACCOUNT="$2"; shift 2 ;;
    --project) PROJECT="$2"; shift 2 ;;
    --no-deploy) DEPLOY=0; shift ;;
    *) echo "unknown arg: $1" >&2; exit 2 ;;
  esac
done
[[ "$ACCOUNT" =~ ^act_[A-Za-z0-9]+$ ]] || { echo "pass --account <act_…> (see: graphed --format json accounts list)" >&2; exit 2; }
[[ "$PROJECT" =~ ^[a-z0-9][a-z0-9-]{1,40}$ ]] || { echo "pass --project <slug>" >&2; exit 2; }

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TMPHOME="$(mktemp -d "${TMPDIR:-/tmp}/graphed-agent-login.XXXXXX")"
cleanup() { [[ -n "${TMPHOME:-}" && -d "$TMPHOME" ]] && rm -rf -- "$TMPHOME"; return 0; }
trap cleanup EXIT

echo "1/4 Log the agent in: approve it in the browser."
HOME="$TMPHOME" graphed login

echo "2/4 Saving the token as secret GRAPHED_CLI_TOKEN on project $PROJECT."
TOKEN="$(node -e '
const fs = require("fs"), path = require("path");
const dir = path.join(process.argv[1], ".config", "graphed");
const find = (o) => { if (!o || typeof o !== "object") return null; for (const [k, v] of Object.entries(o)) { if (typeof v === "string" && /token/i.test(k) && v.length > 20) return v; const x = find(v); if (x) return x; } return null; };
let t = null;
for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) { try { t = t || find(JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"))); } catch {} }
if (!t) process.exit(1);
process.stdout.write(t);
' "$TMPHOME")" || { echo "no token found after login: was the login approved?" >&2; exit 1; }
# The CLI takes a secret from --value or from a typed prompt only (a pipe is not read), so the token is
# an argument of this one command on your own machine for a moment.
graphed secrets set GRAPHED_CLI_TOKEN --value "$TOKEN" --project "$PROJECT" --account "$ACCOUNT" >/dev/null
unset TOKEN
echo "   saved."

if [[ "$DEPLOY" == 0 ]]; then
  echo "   the next deploy gives the service the new login."
  exit 0
fi

echo "3/4 Deploying again so the service gets the secret."
date -u +%Y-%m-%dT%H:%M:%SZ > "$DIR/deploy-stamp.txt"   # a changed file makes a new deployment
(cd "$DIR" && graphed deploy --account "$ACCOUNT" | grep -E "^Status|^Readiness" || true)

echo "4/4 Stopping live sandboxes (they were made without the token)."
graphed exec --project "$PROJECT" --account "$ACCOUNT" -- sh -c 'node cli.mjs stop-sandboxes; sleep 5' 2>&1 | grep -E "stopped" || true
echo "Done. The next run uses the full graphed CLI."
