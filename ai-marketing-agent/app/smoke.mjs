// Cloud check. Run it inside the project:
//   graphed exec --project <slug> -- sh -c 'node smoke.mjs; sleep 5'
//   graphed exec --project <slug> -- sh -c 'node smoke.mjs --paid; sleep 5'
// The plain run is free and removes what it makes. --paid also makes one small LLM call and one
// Modal sandbox (about 1 Graphed credit) to prove the two paid paths work.
// It sends nothing to Slack and starts no run.
import crypto from "node:crypto";

const paid = process.argv.includes("--paid");
const ok = (m) => console.log("ok  ", m);
const todo = (m) => console.log("TODO", m);
const fail = (m) => {
  console.log("FAIL", m);
  process.exitCode = 1;
};
const unset = (v) => ["", "-", "none", "*"].includes(String(v || "").trim());

try {
  const { db } = await import("./lib/db.mjs");
  const d = await db();
  const { getSettings } = await import("./lib/settings.mjs");
  const st = await getSettings(d, { fresh: true });
  ok("database + migrations");
  st.site ? ok(`service address saved: ${st.site}`) : todo("service address: open the status page once, or `node cli.mjs set site https://<this service>`");

  // object storage: write, read back, signed GET and signed PUT (what the sandbox uses), delete
  const store = await import("./lib/storage.mjs");
  if (!store.storageReady()) fail("object storage env is missing");
  else {
    const key = `smoke/${Date.now()}-${crypto.randomBytes(3).toString("hex")}.txt`;
    const body = Buffer.from(`smoke ${new Date().toISOString()}`);
    await store.putBuffer(key, body, "text/plain");
    const back = await store.getBuffer(key);
    back && back.equals(body) ? ok("object storage write + read") : fail("object storage read did not match");
    const got = await fetch(await store.signGet(key, 300));
    got.ok && (await got.text()) === body.toString() ? ok("signed download link") : fail(`signed GET ${got.status}`);
    const put = await fetch(await store.signPut(key, 300), { method: "PUT", headers: { "content-type": "application/gzip" }, body });
    put.ok ? ok("signed upload link") : fail(`signed PUT ${put.status}`);
    await store.remove(key).then(() => ok("cleaned up"), (e) => fail(`delete: ${e.message}`));
    (await store.exists(store.keys.brain)) ? ok("memory file exists (brain/brain.tgz)") : todo("no memory yet: it is made on the first run, or with `node cli.mjs brain-put`");
  }

  // Graphed Tools with the service's runtime token, at the address the sandbox will use
  const sandbox = await import("./lib/sandbox.mjs");
  const toolsUrl = sandbox.publicToolsUrl();
  /^https:\/\//.test(toolsUrl) && !/cluster\.local/.test(toolsUrl) ? ok(`tools address for the sandbox is public (${new URL(toolsUrl).host})`) : fail(`tools address is not public: ${toolsUrl}`);
  const { Graphed } = await import("@graphed-inc/sdk");
  try {
    const t = await new Graphed().tools.describe("modal:sandbox");
    ok(`Graphed Tools answers: ${t.id}`);
  } catch (e) {
    fail(`Graphed Tools: ${e.message}`);
  }
  sandbox.cfg.cliToken() ? ok("agent's Graphed login is set (GRAPHED_CLI_TOKEN)") : todo("agent login: scripts/agent-login.sh (without it the agent has no graphed CLI)");
  /^act_[A-Za-z0-9]+$/.test(process.env.GRAPHED_ACCOUNT || "") ? ok("account id is set (GRAPHED_ACCOUNT)") : todo("secret GRAPHED_ACCOUNT is not an account id");

  // Slack: token works, and the user lookup the access check depends on
  // the tokens are project secrets, or were pasted on the setup page (then they are in the database)
  const slackLib = await import("./lib/slack.mjs");
  const vault = await import("./lib/vault.mjs");
  vault.vaultReady() ? ok("key for saved Slack tokens is set (TOKEN_KEY)") : todo("secret TOKEN_KEY is not set: run the skill's deploy.sh again (tokens pasted on the setup page are kept encrypted with it)");
  const savedTok = slackLib.tokensFromSecrets() ? {} : await vault.readSlackTokens(d);
  if (savedTok.unreadable) fail("the saved Slack tokens cannot be read with this TOKEN_KEY: paste them again on the setup page");
  if (!slackLib.tokensFromSecrets() && savedTok.bot) slackLib.setTokens({ bot: savedTok.bot, app: savedTok.app });
  // the pair the service really uses (both from one source), not "some token exists somewhere"
  const haveBot = slackLib.slackReady();
  const haveApp = slackLib.slackConfigured();
  const { rows: plain } = await d.q("select 1 from slack_tokens where (bot_token is not null and bot_token not like 'enc:v1:%') or (app_token is not null and app_token not like 'enc:v1:%')");
  plain.length ? fail("a Slack token is stored unencrypted") : ok("no Slack token is stored unencrypted");
  if (!haveBot) todo("Slack bot token: follow the setup guide on the status page (or graphed secrets set SLACK_BOT_TOKEN, then deploy again)");
  else {
    const slack = await import("./lib/slack.mjs");
    const me = await slack.whoami();
    if (!me) fail("Slack bot token is refused (auth.test)");
    else {
      ok(`Slack bot token works (workspace "${me.team}")`);
      const u = await slack.userInfo(me.userId);
      u.found ? ok("Slack user lookup works (users:read)") : fail(`Slack user lookup: ${u.error}`);
      const { rows } = await d.q("select user_id from runs where user_id is not null order by created_at desc limit 1");
      if (rows[0]) {
        const p = await slack.userInfo(rows[0].user_id);
        p.found ? ok(`last requester is a ${p.guest ? "guest" : p.external ? "person from another workspace" : "member"}`) : fail(`lookup of the last requester: ${p.error}`);
      }
    }
    haveApp ? ok("Slack app-level token is set (Socket Mode)") : todo("Slack app-level token: setup step 4 on the status page (or graphed secrets set SLACK_APP_TOKEN, then deploy again)");
  }

  if (paid) {
    const r = await fetch(`${toolsUrl.replace(/\/$/, "")}/openrouter/v1/chat/completions`, {
      method: "POST",
      headers: { authorization: `Bearer ${process.env.GRAPHED_TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({ model: process.env.SMALL_LLM || "anthropic/claude-haiku-5.5", max_tokens: 5, messages: [{ role: "user", content: "Say ok" }] }),
    });
    const j = await r.json().catch(() => ({}));
    r.ok && j.choices?.[0] ? ok(`LLM proxy answers (cost $${Number(j.usage?.cost || 0).toFixed(5)})`) : fail(`LLM proxy ${r.status}: ${JSON.stringify(j).slice(0, 200)}`);
    const before = (await d.q("select coalesce(sum(credits), 0)::float as c from spend")).rows[0].c;
    const p = await sandbox.probeSandbox(d);
    p.exitCode === 0 && /node=v\d+/.test(p.stdout) ? ok(`Modal sandbox runs the agent image: ${p.stdout}`) : fail(`sandbox: exit ${p.exitCode} ${p.stdout}`);
    const billed = (await d.q("select coalesce(sum(credits), 0)::float as c from spend")).rows[0].c - before;
    billed > 0 ? ok(`Graphed reported the bill for it: ${billed.toFixed(2)} credits`) : todo("Graphed reported no bill for the sandbox calls yet; sandbox spend is estimated from running time");
  } else console.log("     (add --paid to test the LLM proxy and a Modal sandbox, about 1 credit)");
} catch (e) {
  fail(e.stack || e.message);
}
await new Promise((r) => setTimeout(r, 500));
process.exit(process.exitCode || 0);
