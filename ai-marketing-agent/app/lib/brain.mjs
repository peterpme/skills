// The agent's memory folder ("brain"): the template check, and applying one run's changes to it.
import fs from "node:fs";
import path from "node:path";
import { mergeText, conflictName } from "./merge.mjs";

// The brain's CLAUDE.md starts as a template (brain-seed/). This line marks it as not written yet.
export const BRAIN_TODO = "setup: not written yet";
export const brainWritten = (md) => Boolean(String(md || "").trim()) && !String(md).includes(BRAIN_TODO);

// Which runs' changes are already in this copy of the brain. It is a file INSIDE the brain, so
// the record and the memory are saved together (one upload) and cannot disagree.
export const APPLIED_FILE = ".applied-runs.json";
const APPLIED_KEEP = 500;
const TEXT = /\.(md|txt|csv|json|ya?ml)$/i;

function readApplied(dir) {
  try {
    const a = JSON.parse(fs.readFileSync(path.join(dir, APPLIED_FILE), "utf8"));
    return Array.isArray(a) ? a.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/** Path inside dir for a patch entry, or null when it would leave dir or is the record file. */
function inside(dir, p) {
  const dest = path.resolve(dir, String(p));
  if (!dest.startsWith(dir + path.sep)) return null;
  if (path.relative(dir, dest) === APPLIED_FILE) return null;
  return dest;
}

/**
 * Apply one run's brain patch { put: {path: base64}, del: [path], base: {path: base64} } to the
 * brain unpacked in `dir`.
 *
 * A patch is applied once per run id. The end of a run can be saved again after a failure, and
 * by then another run may have changed the brain: applying the old patch a second time would put
 * old files (a new note or script has no base to merge with) over the newer ones. So a patch whose
 * run id is already in the record is skipped.
 *
 * Returns { applied: false } for a replay, else { applied: true, changed: [...] }.
 */
export function applyBrainPatch(dir, runId, patch, log = () => {}) {
  dir = path.resolve(dir);
  const applied = readApplied(dir);
  if (applied.includes(String(runId))) return { applied: false, changed: [] };
  const changed = [];
  for (const [p, b64] of Object.entries(patch?.put || {})) {
    const dest = inside(dir, p);
    if (!dest) continue;
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const mine = Buffer.from(String(b64), "base64");
    const base = patch.base?.[p] != null ? Buffer.from(String(patch.base[p]), "base64").toString("utf8") : null;
    // another run changed this text file since this run read it: keep both sets of line edits, or
    // (a structured file that would not parse after a line merge) keep both files
    if (base != null && fs.existsSync(dest) && TEXT.test(p)) {
      const cur = fs.readFileSync(dest, "utf8");
      if (cur !== base) {
        const m = mergeText(p, base, cur, mine.toString("utf8"));
        if (m.conflict) {
          const copy = conflictName(p, runId);
          const copyDest = inside(dir, copy);
          if (copyDest) fs.writeFileSync(copyDest, mine);
          changed.push(`conflict:${copy}`);
          log("brain conflict", runId, p, "->", copy);
        } else {
          fs.writeFileSync(dest, m.text);
          changed.push(p);
        }
        continue;
      }
    }
    fs.writeFileSync(dest, mine);
    changed.push(p);
  }
  for (const p of patch?.del || []) {
    const dest = inside(dir, p);
    if (!dest) continue;
    fs.rmSync(dest, { force: true });
    changed.push(`-${p}`);
  }
  applied.push(String(runId));
  fs.writeFileSync(path.join(dir, APPLIED_FILE), JSON.stringify(applied.slice(-APPLIED_KEEP)));
  return { applied: true, changed };
}
