// Cron entry: queue one `daily` job per workspace that has the daily refresh on (settings.daily !== false;
// a new workspace starts with it off). The web service's worker runs it.
import * as db from "./lib/db.mjs";
import { enqueue } from "./lib/runner.mjs";

const kind = process.argv[2] || "daily";
await db.open();
for (const w of await db.all(`SELECT id, slug, settings FROM workspaces ORDER BY id`)) {
  if (kind === "daily" && w.settings?.daily === false) { console.log(`${w.slug}: daily refresh off`); continue; }
  const id = await enqueue({ ws_id: w.id, kind, payload: { day: new Date().toISOString().slice(0, 10) } });
  console.log(`${w.slug}: queued ${kind} job ${id}`);
}
await db.close();
