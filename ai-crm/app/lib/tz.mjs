// The app's timezone comes from graphed.yaml (the jobs' schedule), so the manifest is the one place to change
// it (deploy.sh --timezone writes it). APP_TIMEZONE overrides. "Today" for the brief, the day's plan and the
// database follows this zone.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
let yaml = "";
try { yaml = fs.readFileSync(path.join(here, "..", "graphed.yaml"), "utf8"); } catch {}

const valid = (tz) => { try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return /^[A-Za-z_]+(\/[A-Za-z0-9_+-]+){0,2}$/.test(tz); } catch { return false; } };
const fromYaml = yaml.match(/^\s+timezone:\s*"?([^"\s]+)"?/m)?.[1];
export const TIMEZONE = [process.env.APP_TIMEZONE, fromYaml, "America/New_York"].find((t) => t && valid(t));

// "6am EST": when the daily job (plan, work, brief) runs.
const cron = yaml.match(/daily:[\s\S]*?cron:\s*"(\d+)\s+(\d+)\s/);
const hour = cron ? Number(cron[2]) : 6, minute = cron ? Number(cron[1]) : 0;
const short = new Intl.DateTimeFormat("en-US", { timeZone: TIMEZONE, timeZoneName: "short" }).formatToParts(new Date()).find((p) => p.type === "timeZoneName")?.value || TIMEZONE;
export const DAILY_LABEL = `${hour % 12 || 12}${minute ? `:${String(minute).padStart(2, "0")}` : ""}${hour < 12 ? "am" : "pm"} ${short}`;

// YYYY-MM-DD in the app's timezone. A date with no time (a close date, a due date) comes from the database as
// midnight UTC: it is shown as it is, not moved a day.
export const localDay = (d = new Date()) => {
  const x = new Date(d);
  if (Number.isNaN(+x)) return "";
  if (x.getUTCHours() + x.getUTCMinutes() + x.getUTCSeconds() + x.getUTCMilliseconds() === 0) return x.toISOString().slice(0, 10);
  return x.toLocaleDateString("en-CA", { timeZone: TIMEZONE });
};
