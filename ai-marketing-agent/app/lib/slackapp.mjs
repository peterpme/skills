// The Slack app a customer makes for their own workspace, from slack-manifest.json.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

// Every install is the same app: name Graphed, handle @graphed.
export const APP_NAME = "Graphed";
export const HANDLE = "graphed";

/** Slack's "create an app from this manifest" link. */
export function slackLink() {
  const m = JSON.parse(fs.readFileSync(path.join(here, "..", "slack-manifest.json"), "utf8"));
  m.display_information.name = APP_NAME;
  m.features.bot_user.display_name = HANDLE;
  return {
    name: m.display_information.name,
    handle: m.features.bot_user.display_name,
    manifest: m,
    url: `https://api.slack.com/apps?new_app=1&manifest_json=${encodeURIComponent(JSON.stringify(m))}`,
  };
}

/** The app id inside an app-level token: xapp-1-<APP_ID>-<number>-<secret>. */
export function appIdOfAppToken(t) {
  const m = /^xapp-\d+-(A[A-Z0-9]+)-/.exec(String(t || ""));
  return m ? m[1] : null;
}
