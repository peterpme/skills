// The Slack tokens a person pastes on the setup page are kept in Postgres, encrypted. The key is the
// project secret TOKEN_KEY (deploy.sh makes it once, at the first deploy). So a database dump, a backup
// or a SQL query shows no usable token; reading one needs the database and the secret together.
// AES-256-GCM, a new random nonce per value, and the field name bound in, so values cannot be swapped.
import crypto from "node:crypto";

const PREFIX = "enc:v1:";
export const NO_KEY =
  "The key that protects saved tokens is not set (project secret TOKEN_KEY). Run the skill's deploy.sh again: it makes the key. Or set both Slack tokens as project secrets.";

function key() {
  const k = String(process.env.TOKEN_KEY || "").trim();
  if (k.length < 32) return null; // also "-", the placeholder for a secret that is not set
  return crypto.createHash("sha256").update(`slack tokens v1\n${k}`).digest();
}

export const vaultReady = () => key() !== null;
export const isSealed = (v) => typeof v === "string" && v.startsWith(PREFIX);

export function seal(plain, label) {
  const k = key();
  if (!k) throw Object.assign(new Error(NO_KEY), { status: 503 });
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", k, iv);
  c.setAAD(Buffer.from(String(label)));
  const body = Buffer.concat([c.update(String(plain), "utf8"), c.final()]);
  return PREFIX + [iv, c.getAuthTag(), body].map((b) => b.toString("base64url")).join(".");
}

/** The value back, or null when it cannot be read (no key, another key, a changed or moved value). */
export function unseal(stored, label) {
  const k = key();
  if (!k || !isSealed(stored)) return null;
  try {
    const [iv, tag, body] = stored.slice(PREFIX.length).split(".").map((x) => Buffer.from(x, "base64url"));
    const c = crypto.createDecipheriv("aes-256-gcm", k, iv);
    c.setAAD(Buffer.from(String(label)));
    c.setAuthTag(tag);
    return Buffer.concat([c.update(body), c.final()]).toString("utf8");
  } catch {
    return null;
  }
}

/**
 * The saved Slack tokens: { bot, app, unreadable }.
 * unreadable = a token is stored but this service cannot read it (the key is missing or was replaced):
 * the person pastes the tokens again.
 * A row from before encryption (plain text) is read once and encrypted in place when the key is there.
 */
export async function readSlackTokens(d) {
  const { rows } = await d.q("select bot_token, app_token from slack_tokens where id = 1");
  const row = rows[0];
  if (!row) return { bot: null, app: null, unreadable: false };
  const out = { bot: null, app: null, unreadable: false };
  for (const [field, col] of [["bot", "bot_token"], ["app", "app_token"]]) {
    const v = row[col];
    if (!v) continue;
    if (isSealed(v)) {
      out[field] = unseal(v, col);
      if (out[field] === null) out.unreadable = true;
    } else {
      out[field] = v;
      if (vaultReady()) await d.q(`update slack_tokens set ${col} = $1 where id = 1 and ${col} = $2`, [seal(v, col), v]);
    }
  }
  return out;
}

/** Save the pair (or the bot token alone, app = null), encrypted. Throws NO_KEY (status 503) without the key. */
export async function saveSlackTokens(d, { bot, app = null, team = null, teamId = null, appId = null }) {
  await d.q(
    `insert into slack_tokens (id, bot_token, app_token, team, team_id, app_id, updated_at) values (1, $1, $2, $3, $4, $5, now())
     on conflict (id) do update set bot_token = excluded.bot_token, app_token = excluded.app_token, team = excluded.team,
       team_id = excluded.team_id, app_id = excluded.app_id, updated_at = now()`,
    [seal(bot, "bot_token"), app ? seal(app, "app_token") : null, team, teamId, appId],
  );
}
