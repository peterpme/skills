// Setup steps a person or their coding agent runs: the memory from a website, and a test in Slack
// (a direct message to the person plus a real first request, end to end). Used by the status page
// (server.mjs) and the terminal (cli.mjs memory | hello).
import crypto from "node:crypto";

export const safeKey = (s) => String(s).replace(/[^A-Za-z0-9._-]/g, "_");

/** "acme.com", "https://acme.com/about" -> "https://acme.com/about"; anything else -> null. */
export function normalizeSite(v) {
  let s = String(v || "").trim();
  if (!s || s.length > 200 || /\s/.test(s)) return null;
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  try {
    const u = new URL(s);
    if (!/^https?:$/.test(u.protocol) || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(u.hostname)) return null;
    return u.toString().replace(/\/$/, "");
  } catch {
    return null;
  }
}

export function memoryPrompt(site) {
  return [
    `Set up your memory. The company's website is ${site}.`,
    "",
    "1. Read the website: the home page, and the product, pricing and about pages if they exist.",
    "2. Run `graphed sources list`. For each connected source, run `graphed warehouse schema <schema>` and note the main tables.",
    "3. Rewrite ~/brain/CLAUDE.md. Keep its headings and fill them in: the company (what it sells, to whom, the main marketing channels), the data (the account id, each source with its schema and main tables), and tool notes. Delete the line that says `setup: not written yet`. Keep it under 80 short lines.",
    "4. Reply with a short summary of what you wrote and which data you found. No card.",
  ].join("\n");
}

export const helloPrompt = (name) =>
  [
    `This is the setup test, ${name} is checking that you work. Answer in this thread in at most 4 short lines:`,
    "say hi, say in one line which data sources you can see (run `graphed sources list`), and give two example",
    "questions they could ask you. No card.",
  ].join(" ");

const newRunId = () => `run_${Date.now().toString(36)}${crypto.randomBytes(3).toString("hex")}`;

/** Queue a run outside Slack (the status page or the terminal). Returns the run id. */
export async function queueRun(d, { prompt, userName, threadKey = null }) {
  const id = newRunId();
  const key = threadKey || `web-${id}`;
  await d.q(`insert into runs (id, token, thread_key, user_name, prompt) values ($1,$2,$3,$4,$5)`, [id, crypto.randomBytes(24).toString("hex"), key, userName, prompt]);
  await d.q(`insert into threads (key) values ($1) on conflict do nothing`, [key]);
  return id;
}

/**
 * The Slack test: find the person (Slack member id, or email with the users:read.email scope),
 * send them a direct message from the bot, and queue a real request in that DM thread as if they
 * had asked it. The dispatcher runs it like any Slack request. Returns { runId, channel, user, name }
 * or throws an Error with a sentence a person can act on.
 */
export async function startHello(d, slack, { who, handle = "graphed" }) {
  const target = String(who || "").trim();
  if (!slack.slackReady()) throw new Error("Slack is not connected yet: save the two tokens first (setup page, or the project secrets and a deploy).");
  let user = null;
  if (/^[UW][A-Z0-9]{6,}$/.test(target)) user = target;
  else if (/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(target)) {
    const j = await slack.call("users.lookupByEmail", { email: target });
    if (!j.ok) {
      if (j.error === "missing_scope") throw new Error("This Slack app cannot look up people by email (it needs the scope users:read.email). Give the person's Slack member ID instead: their profile → ⋮ → Copy member ID.");
      if (j.error === "users_not_found") throw new Error(`No one in this Slack workspace uses ${target}. Check the email, or give their Slack member ID.`);
      throw new Error(`Slack could not find ${target} (${j.error}).`);
    }
    user = j.user?.id;
  } else throw new Error("Give the person's Slack email or member ID (it looks like U0123ABCD).");
  const info = await slack.userInfo(user);
  if (!info.found) throw new Error(`Slack does not show the user ${user} to this app (${info.error}).`);
  const open = await slack.call("conversations.open", { users: user });
  if (!open.ok) throw new Error(`Slack did not open a direct message with ${info.name} (${open.error}).`);
  const channel = open.channel?.id;
  const first = info.name.split(/\s+/)[0] || info.name;
  const welcome = await slack.call("chat.postMessage", {
    channel,
    text: `Hi ${first}, I'm @${handle}, your AI teammate on Graphed. I'm connected. This thread is my setup test: I'm answering a first question now. After this, mention me in a channel or message me here.`,
    unfurl_links: false,
  });
  if (!welcome.ok) throw new Error(`Slack did not take the message (${welcome.error}).`);
  const threadTs = welcome.ts;
  const threadKey = safeKey(`${channel}-${threadTs}`);
  const id = newRunId();
  await d.q(
    `insert into runs (id, token, channel, channel_type, thread_ts, msg_ts, thread_key, user_id, user_name, prompt) values ($1,$2,$3,'im',$4,null,$5,$6,$7,$8)`,
    [id, crypto.randomBytes(24).toString("hex"), channel, threadTs, threadKey, user, info.name, helloPrompt(first)],
  );
  await d.q(`insert into threads (key, channel, thread_ts) values ($1,$2,$3) on conflict do nothing`, [threadKey, channel, threadTs]);
  const status = await slack.call("chat.postMessage", { channel, thread_ts: threadTs, text: "On it…", unfurl_links: false });
  if (status.ok) await d.q("update runs set status_ts = $2 where id = $1", [id, status.ts]);
  return { runId: id, channel, user, name: info.name };
}
