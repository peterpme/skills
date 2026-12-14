// Scheduled entry point (graphed.yaml jobs). Only queues work; the web service's worker runs it.
import { migrate, pool } from "./lib/db.mjs";
import { scheduled } from "./lib/jobs.mjs";

await migrate();
const jobs = await scheduled();
console.log(`daily: queued ${jobs.length} runs`, jobs.map((j) => `${j.id}:brand${j.brand_id}`).join(" "));
await pool.end();
