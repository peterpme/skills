// Settings an admin can change without a deploy (CLI `set`).
// A value in the settings table wins, then an environment variable, then the default.
export const KEYS = {
  site: { env: "PUBLIC_URL", def: "", help: "this service's public https address (the sandbox calls back here)" },
  allowed: { env: "ALLOWED_USERS", def: "", help: "Slack user ids, comma separated; when set, only they can use the agent" },
  guests: { env: "ALLOW_GUESTS", def: "off", help: "on = guests and Slack Connect users may use the agent" },
  slack_app: { env: "SLACK_APP_ID", def: "", help: "the Slack app's ID (A0…, in its api.slack.com address); the setup page links straight to that app's pages" },
};

const TTL_MS = 10_000;
const cache = new WeakMap();

const clean = (v) => {
  const s = String(v ?? "").trim();
  return ["-", "none", "*"].includes(s) ? "" : s;
};

export function validate(key, value) {
  if (!KEYS[key]) throw new Error(`unknown setting "${key}" (one of: ${Object.keys(KEYS).join(", ")})`);
  const v = String(value ?? "").trim();
  if (key === "slack_app") {
    if (v && !/^A[A-Z0-9]{6,20}$/.test(v)) throw new Error("slack_app is the app ID from the Slack address (api.slack.com/apps/<app ID>/…)");
  } else if (key === "guests") {
    if (!["on", "off"].includes(v)) throw new Error("guests must be on or off");
  } else if (key === "site") {
    if (v && !/^https?:\/\/[^\s/]+$/.test(v.replace(/\/$/, ""))) throw new Error("site must look like https://host");
    // the run tokens travel to this address: plain http only on this machine (development)
    if (/^http:\/\//.test(v) && !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?\/?$/.test(v)) throw new Error("site must be https (http only for localhost)");
    return v.replace(/\/$/, "");
  } else if (key === "allowed") {
    const ids = v.split(",").map((x) => x.trim()).filter(Boolean);
    for (const id of ids) if (!/^[UW][A-Z0-9]{5,}$/.test(id)) throw new Error(`"${id}" is not a Slack user id (they look like U0123ABCD)`);
    return ids.join(",");
  }
  return v;
}

/** { site, allowed: [ids], guests: bool } (the name and handle are fixed: lib/slackapp.mjs) */
export async function getSettings(d, { fresh = false } = {}) {
  const hit = cache.get(d);
  if (!fresh && hit && Date.now() - hit.at < TTL_MS) return hit.value;
  const { rows } = await d.q("select key, value from settings");
  const stored = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  const raw = {};
  for (const [k, def] of Object.entries(KEYS)) raw[k] = stored[k] != null ? stored[k] : clean(process.env[def.env]) || def.def;
  const value = {
    site: raw.site.replace(/\/$/, ""),
    allowed: raw.allowed.split(",").map((x) => x.trim()).filter(Boolean),
    guests: raw.guests === "on",
    slackApp: raw.slack_app,
  };
  cache.set(d, { at: Date.now(), value });
  return value;
}

export async function setSetting(d, key, value) {
  const v = validate(key, value);
  await d.q(
    `insert into settings (key, value) values ($1, $2)
     on conflict (key) do update set value = excluded.value, updated_at = now()`,
    [key, v],
  );
  cache.delete(d);
  return v;
}
