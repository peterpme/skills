// Cron entry points (graphed.yaml jobs). They only put a job in the queue; the web service does the work.
//   node cron.mjs hourly   read new mail, calendar, meeting notes; organize
//   node cron.mjs daily    the same, then plan, do the ranked work inside the day's budget, write the brief
//   node cron.mjs weekly   scorecards
import * as db from "./lib/db.mjs";
import { enqueue } from "./lib/runner.mjs";

const kind = process.argv[2];
if (!["hourly", "daily", "weekly"].includes(kind)) { console.error("usage: node cron.mjs hourly|daily|weekly"); process.exit(1); }
await db.open();
const s = await db.settings();
const conns = await db.count(`SELECT COUNT(*)::int AS n FROM connections WHERE status IN ('active','pending')`);
if (!s.schedule) console.log("Schedule is off (Settings → Schedule). Nothing queued.");
else if (!conns && kind !== "weekly") console.log("No connections yet. Nothing queued.");
else console.log(`queued ${kind} job ${await enqueue({ kind, payload: { trigger: "schedule", at: new Date().toISOString().slice(0, kind === "hourly" ? 13 : 10) } })}`);
await db.close();
