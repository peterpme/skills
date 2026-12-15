// Terminal access. In the cloud:
//   graphed exec --project <slug> -- node cli.mjs <command>
// Commands:
//   setup                    what is still missing (Slack tokens, agent login, memory, address)
//   settings                 show the settings
//   set <key> <value>        change one: site | allowed | guests
//   slack-link               print the Slack "create app from manifest" link (runs anywhere, no database)
//   runs                     last 20 runs
//   show <run_id>            one run: steps, answer, error
//   ask "<prompt>"           queue a run (no Slack); `show` it later
//   ask --continue <run_id> "<prompt>"   the next request in that run's thread
//   memory <website>         the agent reads the website + connected data and writes its memory (a run)
//   hello <email|member id>  Slack test: the bot DMs that person and answers a first question there (a run)
//   slack                    is Slack connected? (workspace, bot handle, where the tokens come from)
//   spend                    credits today, per day and per person
//   sandboxes                Modal sandboxes this app made
//   stop-sandboxes           stop every live sandbox
//   brain                    print ~/brain/CLAUDE.md and the file list
//   brain-put <base64>       write CLAUDE.md into the brain (base64 of the file; other brain files stay)
//   brain-reset              put brain-seed/ back as the brain (old brain kept as brain/brain-<time>.tgz)
//   threads                  threads with a saved session / work folder
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const [cmd, ...args] = process.argv.slice(2);
const out = (x) => console.log(typeof x === "string" ? x : JSON.stringify(x, null, 2));
const needDb = async () => (await import("./lib/db.mjs")).db();
const needStore = async () => {
  const store = await import("./lib/storage.mjs");
  if (!store.storageReady()) throw new Error("no storage env: run this through `graphed exec` (cloud) or `graphed dev run` (local)");
  return store;
};
export { slackLink } from "./lib/slackapp.mjs";
import { slackLink, HANDLE } from "./lib/slackapp.mjs";
const tarOpts = { env: { ...process.env, COPYFILE_DISABLE: "1" }, maxBuffer: 200 * 1024 * 1024 };

async function main() {
  if (cmd === "slack-link") {
    const l = slackLink();
    out(`Slack app "${l.name}", handle @${l.handle}. Open this link, pick the workspace, press Create:\n\n${l.url}`);
  } else if (cmd === "setup") {
    const d = await needDb();
    const { getSettings } = await import("./lib/settings.mjs");
    const { cfg } = await import("./lib/sandbox.mjs");
    const { brainWritten } = await import("./lib/brain.mjs");
    const store = await import("./lib/storage.mjs");
    const dash = (v) => (["", "-", "none", "*"].includes(String(v || "").trim()) ? "" : String(v));
    const st = await getSettings(d);
    const { readSlackTokens, vaultReady } = await import("./lib/vault.mjs");
    const pageTok = await readSlackTokens(d);
    const saved = Boolean(pageTok.bot && pageTok.app);
    let brainOk = false;
    if (store.storageReady()) {
      const buf = await store.getBuffer(store.keys.brain);
      if (buf) {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "brain-"));
        try {
          execFileSync("tar", ["-xzf", "-", "-C", dir], { input: buf, ...tarOpts });
          const md = path.join(dir, "CLAUDE.md");
          brainOk = fs.existsSync(md) && brainWritten(fs.readFileSync(md, "utf8"));
        } finally {
          fs.rmSync(dir, { recursive: true, force: true });
        }
      }
    }
    const rows = [
      ["Object storage", store.storageReady()],
      ["Service address saved (set site)", Boolean(st.site)],
      ["Slack tokens (setup page, or secrets SLACK_BOT_TOKEN + SLACK_APP_TOKEN)", Boolean(dash(process.env.SLACK_BOT_TOKEN) && dash(process.env.SLACK_APP_TOKEN)) || saved],
      ["Graphed login for the agent (secret GRAPHED_CLI_TOKEN)", Boolean(cfg.cliToken())],
      ["Memory written (brain-put)", brainOk],
    ];
    for (const [label, ok] of rows) out(`${ok ? "ok  " : "TODO"} ${label}`);
    out(rows.every((r) => r[1]) ? "\nAll set." : "\nSteps marked TODO are still open.");
  } else if (cmd === "settings") {
    const d = await needDb();
    const { getSettings, KEYS } = await import("./lib/settings.mjs");
    out(await getSettings(d, { fresh: true }));
    out(Object.entries(KEYS).map(([k, v]) => `${k}: ${v.help}`).join("\n"));
  } else if (cmd === "set") {
    const d = await needDb();
    const { setSetting } = await import("./lib/settings.mjs");
    const v = await setSetting(d, args[0], args.slice(1).join(" "));
    out(`${args[0]} = ${v === "" ? "(empty)" : v}`);
  } else if (cmd === "runs") {
    const d = await needDb();
    const { rows } = await d.q(
      `select id, status, user_name, left(prompt, 70) as prompt, step_count, round(coalesce(credits, (llm->>'cost')::numeric * 100), 1) as credits, created_at
         from runs order by created_at desc limit 20`,
    );
    console.table(rows);
  } else if (cmd === "show") {
    const d = await needDb();
    const { rows } = await d.q(`select * from runs where id = $1`, [args[0]]);
    if (!rows[0]) out("not found");
    else {
      const r = rows[0];
      delete r.token;
      out({ ...r, steps: (r.steps || []).map((s) => s.text) });
    }
  } else if (cmd === "ask") {
    const d = await needDb();
    const { queueRun } = await import("./lib/setup.mjs");
    // ask --continue <run_id> "<prompt>": go on in that run's thread (same session and work folder)
    let thread = null;
    if (args[0] === "--continue") {
      const { rows } = await d.q("select thread_key from runs where id = $1 and channel is null", [args[1]]);
      if (!rows[0]) throw new Error(`no CLI or status-page run "${args[1]}" to continue`);
      thread = rows[0].thread_key;
      args.splice(0, 2);
    }
    const prompt = args.join(" ").trim();
    if (!prompt) throw new Error('usage: ask [--continue <run_id>] "<prompt>"');
    const id = await queueRun(d, { prompt, userName: "CLI", threadKey: thread });
    out(`queued ${id} (the web service picks it up within a few seconds)`);
  } else if (cmd === "memory") {
    const d = await needDb();
    const { normalizeSite, memoryPrompt, queueRun } = await import("./lib/setup.mjs");
    const site = normalizeSite(args[0]);
    if (!site) throw new Error("usage: memory <website>   (for example acme.com)");
    const id = await queueRun(d, { prompt: memoryPrompt(site), userName: "Setup page" });
    out(`queued ${id}: the agent is reading ${site} and your Graphed data (about 2 minutes). Check it with: show ${id}`);
  } else if (cmd === "hello" || cmd === "slack") {
    const d = await needDb();
    const slack = await import("./lib/slack.mjs");
    const { readSlackTokens } = await import("./lib/vault.mjs");
    const pageTok = slack.tokensFromSecrets() ? {} : await readSlackTokens(d);
    if (pageTok.bot) slack.setTokens({ bot: pageTok.bot, app: pageTok.app });
    const { getSettings } = await import("./lib/settings.mjs");
    const st = await getSettings(d, { fresh: true });
    if (cmd === "slack") {
      // both tokens are needed: the bot token sends, the app-level token (Socket Mode) is how @mentions and DMs arrive
      const me = await slack.whoami();
      const from = slack.tokensFromSecrets() ? "project secrets" : "the setup page";
      const appTok = slack.tokensFromSecrets() ? process.env.SLACK_APP_TOKEN : pageTok.app;
      if (pageTok.unreadable) out("not connected: the saved Slack tokens cannot be read with this TOKEN_KEY (the key secret was replaced). Paste both tokens again on the setup page.");
      else if (!me) out("not connected: no working bot token yet (setup steps 1 to 3)");
      else if (!appTok) out(`half connected: the bot token works (workspace "${me.team}", @${HANDLE}), but there is no app-level token, so @mentions and DMs do not arrive (setup step 4, Connect)`);
      else {
        const c = await slack.checkTokens(slack.tokensFromSecrets() ? process.env.SLACK_BOT_TOKEN : pageTok.bot, appTok);
        out(c.ok ? `connected: workspace "${me.team}", bot @${HANDLE} (${me.userId}), both tokens from ${from}` : `half connected: the bot token works, but the app-level token does not: ${c.error}`);
      }
    } else {
      const { startHello } = await import("./lib/setup.mjs");
      const r = await startHello(d, slack, { who: args.join(" "), handle: HANDLE });
      out(`sent a direct message to ${r.name} and queued ${r.runId} in that thread. Check it with: show ${r.runId}`);
    }
  } else if (cmd === "spend") {
    const d = await needDb();
    const { spentToday, spendReport } = await import("./lib/spend.mjs");
    const b = await spentToday(d);
    out(`Today (UTC): ${b.total.toFixed(1)} credits (LLM ${b.llm.toFixed(1)}, sandbox ${b.sandbox.toFixed(1)}). There is no spend limit.`);
    const r = await spendReport(d);
    console.table(r.days);
    console.table(r.people);
  } else if (cmd === "sandboxes") {
    const d = await needDb();
    console.table((await d.q(`select * from sandboxes order by created_at desc limit 20`)).rows);
  } else if (cmd === "stop-sandboxes") {
    const d = await needDb();
    const { stopSandbox } = await import("./lib/sandbox.mjs");
    const { rows } = await d.q(`select id from sandboxes where stopped_at is null`);
    for (const s of rows) await stopSandbox(d, s.id, "cli");
    out(`stopped ${rows.length}`);
  } else if (cmd === "threads") {
    const d = await needDb();
    console.table((await d.q(`select key, session_id, workspace_bytes, runs, updated_at from threads where runs > 0 order by updated_at desc limit 30`)).rows);
  } else if (cmd === "brain" || cmd === "brain-reset" || cmd === "brain-put") {
    const store = await needStore();
    const seedTgz = () => execFileSync("tar", ["-czf", "-", "-C", path.join(here, "brain-seed"), "."], tarOpts);
    if (cmd === "brain-reset") {
      const old = await store.getBuffer(store.keys.brain);
      if (old) await store.putBuffer(`brain/brain-${Date.now()}.tgz`, old, "application/gzip");
      await store.putBuffer(store.keys.brain, seedTgz(), "application/gzip");
      out(old ? "brain reset to brain-seed/ (old copy kept)" : "brain seeded");
    }
    if (cmd === "brain-put") {
      const b64 = String(args[0] || "");
      if (!/^[A-Za-z0-9+/=\s]+$/.test(b64) || b64.length < 8) throw new Error("usage: brain-put <base64 of CLAUDE.md>   e.g. \"$(base64 < CLAUDE.md | tr -d '\\n')\"");
      const md = Buffer.from(b64, "base64");
      if (md.length > 200_000) throw new Error("CLAUDE.md is over 200 KB: keep the memory short and put long notes in brain/notes/");
      // one writer at a time with the dispatcher's own brain merge (same advisory lock)
      const d = await needDb();
      let done = false;
      for (let i = 0; i < 60 && !done; i++) {
        done = await d.withLock(515151, async () => {
          const cur = (await store.getBuffer(store.keys.brain)) || seedTgz();
          const dir = fs.mkdtempSync(path.join(os.tmpdir(), "brain-"));
          try {
            execFileSync("tar", ["-xzf", "-", "-C", dir], { input: cur, ...tarOpts });
            fs.writeFileSync(path.join(dir, "CLAUDE.md"), md);
            await store.putBuffer(store.keys.brain, execFileSync("tar", ["-czf", "-", "-C", dir, "."], tarOpts), "application/gzip");
          } finally {
            fs.rmSync(dir, { recursive: true, force: true });
          }
          await d.q("insert into brain_log (run_id, changed) values ('cli', $1)", [JSON.stringify(["CLAUDE.md"])]);
          return true;
        });
        if (!done) await new Promise((r) => setTimeout(r, 500));
      }
      if (!done) throw new Error("the brain is busy (a run is saving it): try again");
      out(`CLAUDE.md written (${md.length} bytes)`);
    }
    const buf = await store.getBuffer(store.keys.brain);
    if (!buf) out("(no brain yet)");
    else {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "brain-"));
      try {
        execFileSync("tar", ["-xzf", "-", "-C", dir], { input: buf, ...tarOpts });
        const md = path.join(dir, "CLAUDE.md");
        out(fs.existsSync(md) ? fs.readFileSync(md, "utf8") : "(no CLAUDE.md)");
        out(execFileSync("find", [".", "-type", "f"], { cwd: dir }).toString());
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  } else {
    out(fs.readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").filter((l) => l.startsWith("//")).join("\n"));
  }
}

// only when run as a program (test.mjs imports slackLink)
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main();
    process.exit(0);
  } catch (e) {
    console.error(`error: ${e.message}`);
    process.exit(1);
  }
}
