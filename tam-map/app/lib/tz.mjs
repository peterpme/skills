// The app's timezone and the daily run's hour come from graphed.yaml (the `daily` job's schedule), so the
// manifest is the one place to change them (deploy.sh --timezone writes it). APP_TIMEZONE overrides.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
let yaml = "";
try { yaml = fs.readFileSync(path.join(here, "..", "graphed.yaml"), "utf8"); } catch {}

const valid = (tz) => { try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true; } catch { return false; } };
const fromYaml = yaml.match(/^\s+timezone:\s*"?([^"\s]+)"?/m)?.[1];
export const TIMEZONE = [process.env.APP_TIMEZONE, fromYaml, "America/New_York"].find((t) => t && valid(t));

const cron = yaml.match(/^\s+cron:\s*"(\d+)\s+(\d+)\s/m);
const hour = cron ? Number(cron[2]) : 7, minute = cron ? Number(cron[1]) : 0;
const short = new Intl.DateTimeFormat("en-US", { timeZone: TIMEZONE, timeZoneName: "short" }).formatToParts(new Date()).find((p) => p.type === "timeZoneName")?.value || TIMEZONE;
// "7am EST"
export const DAILY_LABEL = `${hour % 12 || 12}${minute ? `:${String(minute).padStart(2, "0")}` : ""}${hour < 12 ? "am" : "pm"} ${short}`;

// YYYY-MM-DD in the app's timezone.
export const todayLocal = (d = new Date()) => d.toLocaleDateString("en-CA", { timeZone: TIMEZONE });
