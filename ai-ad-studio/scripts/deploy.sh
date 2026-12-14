#!/usr/bin/env bash
# Copy the AI Ad Studio app template into a project folder and deploy it to Graphed Cloud.
#
#   deploy.sh --account <act_…> [--slug ai-ad-studio] [--name "AI Ad Studio"] [--dir apps/<slug>] [--dry-run]
#
# Re-running updates the same project: code is re-copied from the skill's app/ folder, and the folder's
# .graphed.json (account link) is kept. The Postgres data and stored files live in the cloud and are never touched.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP="$HERE/../app"
SLUG="ai-ad-studio"; NAME="AI Ad Studio"; DIR=""; ACCOUNT=""; DRY=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --account) ACCOUNT="$2"; shift 2 ;;
    --slug) SLUG="$2"; shift 2 ;;
    --name) NAME="$2"; shift 2 ;;
    --dir) DIR="$2"; shift 2 ;;
    --dry-run) DRY="--dry-run"; shift ;;
    *) echo "unknown arg: $1" >&2; exit 2 ;;
  esac
done

[[ "$SLUG" =~ ^[a-z0-9][a-z0-9-]{1,40}$ ]] || { echo "slug must be lowercase letters, digits and dashes" >&2; exit 2; }
DIR="${DIR:-apps/$SLUG}"
if [[ -z "$ACCOUNT" && -f "$DIR/.graphed.json" ]]; then
  ACCOUNT="$(node -e 'console.log(require(process.argv[1]).account_id||"")' "$(cd "$DIR" && pwd)/.graphed.json")"
fi
[[ -n "$ACCOUNT" ]] || { echo "pass --account <act_…> (see: graphed --format json accounts list)" >&2; exit 2; }

# rsync --delete below removes files that are not in the app template, so the target must be new, empty, or an
# earlier AI Ad Studio install. Checked before anything is copied, also with --dry-run.
TARGET="$(node -e 'console.log(require("path").resolve(process.argv[1]))' "$DIR")"
ROOT="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
for bad in / "$HOME" "$ROOT" "$(pwd)"; do
  [[ "$TARGET" == "$bad" || "$TARGET" == "$bad/" ]] && { echo "refusing to deploy into $TARGET: pass --dir with a folder of its own (default apps/$SLUG)" >&2; exit 2; }
done
if [[ -d "$DIR" && -n "$(ls -A "$DIR" 2>/dev/null)" ]]; then
  if [[ ! -f "$DIR/.ai-ad-studio" && ! ( -f "$DIR/lib/mask.mjs" && -f "$DIR/graphed.yaml" ) ]]; then
    echo "refusing: $DIR has files and is not an AI Ad Studio install. Use an empty or new folder." >&2; exit 2
  fi
fi

mkdir -p "$DIR"
# Copy code. Keep the folder's .graphed.json and .git (graphed deploy pushes that repo to its remote), never ship
# node_modules or a local database.
rsync -a --delete --exclude node_modules --exclude .data --exclude .env --exclude ".env.*" --exclude .graphed.json --exclude .git --exclude .ai-ad-studio "$APP/" "$DIR/"
touch "$DIR/.ai-ad-studio"   # marks the folder as an install, so a re-run may update it
# Set slug and name in the copied manifest (node, so this works the same on macOS and Linux).
node -e 'const fs=require("fs");const [f,slug,name]=process.argv.slice(1);fs.writeFileSync(f,fs.readFileSync(f,"utf8").replace(/^slug: .*$/m,`slug: ${slug}`).replace(/^name: .*$/m,`name: ${name}`))' "$DIR/graphed.yaml" "$SLUG" "$NAME"
(cd "$DIR" && npm install --silent --no-audit --no-fund >/dev/null && npm test >/dev/null)

graphed deploy --file "$DIR/graphed.yaml" --account "$ACCOUNT" $DRY
[[ -n "$DRY" ]] && exit 0

echo
graphed --format json services list --project "$SLUG" --account "$ACCOUNT" \
  | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);const a=j.services||j;for(const x of (Array.isArray(a)?a:[])) console.log(`${x.name||x.slug||"web"}: ${x.url||x.public_url||JSON.stringify(x)}`)})'
