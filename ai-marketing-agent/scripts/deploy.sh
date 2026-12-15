#!/usr/bin/env bash
# Copy the Slack Agent app template into a project folder and deploy it to Graphed Cloud.
#
#   deploy.sh --account <act_…> [--slug slack-agent] [--name "Slack Agent"] [--dir apps/<slug>]
#             [--agent-login] [--dry-run]
#
# Every install is the same Slack app: name Graphed, handle @graphed.
#
# First run: makes the project, sets the secrets the manifest names (the account id, and "-" for the
# ones that are not there yet), deploys, saves the service's address, and prints the Slack link.
# Later runs update the same project: code is re-copied from the skill's app/ folder, and the folder's
# .graphed.json (account link) is kept. The database, the stored memory and the secrets are never touched,
# except GRAPHED_CLI_TOKEN with --agent-login (browser approval; the token is never printed).
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP="$HERE/../app"
SLUG="slack-agent"; NAME="Slack Agent"; DIR=""; ACCOUNT=""; DRY=""; LOGIN=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --account) ACCOUNT="$2"; shift 2 ;;
    --slug) SLUG="$2"; shift 2 ;;
    --name) NAME="$2"; shift 2 ;;
    --dir) DIR="$2"; shift 2 ;;
    --agent-login) LOGIN=1; shift ;;
    --dry-run) DRY="--dry-run"; shift ;;
    *) echo "unknown arg: $1" >&2; exit 2 ;;
  esac
done

[[ "$SLUG" =~ ^[a-z0-9][a-z0-9-]{1,40}$ ]] || { echo "slug must be lowercase letters, digits and dashes" >&2; exit 2; }
[[ "$NAME" =~ ^[A-Za-z0-9][A-Za-z0-9\ ._-]{0,59}$ ]] || { echo "name: letters, digits, spaces, dots and dashes only" >&2; exit 2; }
DIR="${DIR:-apps/$SLUG}"
if [[ -z "$ACCOUNT" && -f "$DIR/.graphed.json" ]]; then
  ACCOUNT="$(node -e 'console.log(require(process.argv[1]).account_id||"")' "$(cd "$DIR" && pwd)/.graphed.json")"
fi
[[ "$ACCOUNT" =~ ^act_[A-Za-z0-9]+$ ]] || { echo "pass --account <act_…> (see: graphed --format json accounts list)" >&2; exit 2; }

# The copy below deletes what is not in the template. So the target must be new, empty, or an earlier install
# of this app (its graphed.yaml names the same slug). Anything else is refused: `--dir .` would wipe a project.
if [[ -d "$DIR" && -n "$(ls -A "$DIR" 2>/dev/null)" ]]; then
  if [[ ! -f "$DIR/graphed.yaml" || ! -f "$DIR/handbook.md" ]] || ! grep -qx "slug: $SLUG" "$DIR/graphed.yaml"; then
    echo "$DIR is not empty and is not an install of this app with the slug $SLUG. Pass an empty or new --dir." >&2
    exit 2
  fi
fi
mkdir -p "$DIR"
# Copy code. Keep the folder's .graphed.json and .git (graphed deploy pushes that repo to its remote), never ship
# node_modules or a local database.
rsync -a --delete --exclude node_modules --exclude .data --exclude .env --exclude ".env.*" --exclude .graphed.json --exclude .git "$APP/" "$DIR/"
# Set slug and name in the copied manifest (node, so this works the same on macOS and Linux).
node -e 'const fs=require("fs");const [f,slug,name]=process.argv.slice(1);fs.writeFileSync(f,fs.readFileSync(f,"utf8").replace(/^slug: .*$/m,`slug: ${slug}`).replace(/^name: .*$/m,`name: ${name}`))' "$DIR/graphed.yaml" "$SLUG" "$NAME"
(cd "$DIR" && npm install --silent --no-audit --no-fund >/dev/null && npm test >/dev/null)
echo "offline tests passed"

if [[ -n "$DRY" ]]; then
  graphed deploy --file "$DIR/graphed.yaml" --account "$ACCOUNT" --dry-run
  exit 0
fi

# The project must exist before a secret can be set. "Already there" is fine.
(cd "$DIR" && graphed projects create --slug "$SLUG" --name "$NAME" --account "$ACCOUNT" >/dev/null 2>&1) || true

# Every secret the manifest names must exist. Only names are read here, never values.
HAVE="$(graphed --format json secrets list --project "$SLUG" --account "$ACCOUNT" \
  | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);const a=Array.isArray(j)?j:j.secrets||[];console.log(a.map(x=>x.name).join(" "))})')" \
  || { echo "could not read the project's secrets: is this account right, and are you logged in (graphed login)?" >&2; exit 1; }
graphed secrets set GRAPHED_ACCOUNT --value "$ACCOUNT" --project "$SLUG" --account "$ACCOUNT" >/dev/null
for S in SLACK_BOT_TOKEN SLACK_APP_TOKEN GRAPHED_CLI_TOKEN; do
  if [[ " $HAVE " != *" $S "* ]]; then
    graphed secrets set "$S" --value "-" --project "$SLUG" --account "$ACCOUNT" >/dev/null
    echo "secret $S: not set yet (placeholder made)"
  fi
done

# The key that encrypts Slack tokens pasted on the setup page. Made once and never replaced: a new key
# could not read what the old one saved. It is not printed.
if [[ " $HAVE " != *" TOKEN_KEY "* ]]; then
  graphed secrets set TOKEN_KEY --value "$(node -e 'process.stdout.write(require("crypto").randomBytes(32).toString("hex"))')" --project "$SLUG" --account "$ACCOUNT" >/dev/null
  echo "secret TOKEN_KEY: made (it encrypts the Slack tokens saved on the setup page)"
fi

if [[ -n "$LOGIN" ]]; then
  "$DIR/scripts/agent-login.sh" --account "$ACCOUNT" --project "$SLUG" --no-deploy
fi

# A changed secret reaches the service only with a new deployment, and a deploy with no file change
# reuses the running build: this file changes on every run.
date -u +%Y-%m-%dT%H:%M:%SZ > "$DIR/deploy-stamp.txt"
graphed deploy --file "$DIR/graphed.yaml" --account "$ACCOUNT"

URL="$(graphed --format json services list --project "$SLUG" --account "$ACCOUNT" \
  | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);const a=Array.isArray(j)?j:j.services||[];const w=a.find(x=>(x.name||x.slug)==="web")||a[0]||{};const u=String(w.url||w.public_url||"");try{console.log(new URL(u).origin)}catch{console.log("")}})')"

run_cli() { graphed exec --project "$SLUG" --account "$ACCOUNT" -- sh -c "$1; sleep 5" 2>&1 | grep -v -E "^(Command:|Kubernetes job:|Queued exec|Run:|Status:|Final status:)|^[[:space:]]*$" | sed -E 's/^\[runtime [^]]+\] ?//' || true; }

# The sandbox calls the service at this address. A URL has no quote in it; still, pass only what looks like one.
if [[ "$URL" =~ ^https://[A-Za-z0-9.-]+$ ]]; then
  run_cli "node cli.mjs set site $URL"
else
  echo "could not read the service address: open the status page once, or run: node cli.mjs set site https://<service>" >&2
fi
if [[ -n "$LOGIN" ]]; then run_cli "node cli.mjs stop-sandboxes"; fi

echo
echo "Status page: ${URL:-see graphed services list}"
echo
echo "Setup:"
run_cli "node cli.mjs setup"
echo
cat <<EOF
Next: open the status page (Graphed login). Its setup guide walks you through Slack:
  1. Create the Slack app "Graphed" (@graphed): one button, everything is filled in
  2. Install it and paste two tokens: each paste box sits next to the Slack screen it comes from.
     The page checks them and connects. No terminal, no redeploy.
  3. Add the logo, 4. teach it your company (your website), 5. say hi in Slack.

The page only works once the deploy above says "ready". Wait for that before you open it.
EOF
