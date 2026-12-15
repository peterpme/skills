// Brain text files: merge a run's line edits on top of a newer copy.
// Prose (md, txt) and rows (csv) merge by line. A structured file must still parse after the
// merge; when that cannot be shown, both versions are kept (mergeText returns a conflict).
/** 3-way line merge: apply (base -> mine) line adds/removes on top of cur. */
export function mergeLines(base, cur, mine) {
  const b = base.split("\n");
  const m = mine.split("\n");
  const bset = new Set(b);
  const mset = new Set(m);
  const removed = new Set(b.filter((l) => l.trim() && !mset.has(l)));
  let out = cur.split("\n").filter((l) => !removed.has(l));
  const have = new Set(out);
  for (let i = 0; i < m.length; i++) {
    const l = m[i];
    if (bset.has(l) || have.has(l) || !l.trim()) continue;
    // put it after the nearest line above it that is still there, else at the end
    let at = -1;
    for (let j = i - 1; j >= 0 && at < 0; j--) at = out.lastIndexOf(m[j]);
    out.splice(at < 0 ? out.length : at + 1, 0, l);
    have.add(l);
  }
  return out.join("\n");
}


/**
 * Merge one brain text file that another run changed since this run read it.
 *   { text }      the merged file
 *   { conflict }  the two edits cannot be safely combined: keep the current file, save this run's as a copy
 */
export function mergeText(file, base, cur, mine) {
  if (cur === mine) return { text: cur };
  if (/\.json$/i.test(file)) {
    // two valid edits can merge into invalid JSON (both add a last property: no comma between them)
    const text = mergeLines(base, cur, mine);
    try {
      JSON.parse(text);
      return { text };
    } catch {
      return { conflict: true };
    }
  }
  // YAML: indentation carries meaning and there is no parser here to check the result
  if (/\.ya?ml$/i.test(file)) return { conflict: true };
  return { text: mergeLines(base, cur, mine) };
}

/** Where this run's version goes when it cannot be merged: notes.json -> notes.conflict-<run>.json */
export function conflictName(file, runId) {
  const tag = String(runId).replace(/[^A-Za-z0-9_-]/g, "_");
  const dot = file.lastIndexOf(".");
  const slash = file.lastIndexOf("/");
  return dot > slash + 1 ? `${file.slice(0, dot)}.conflict-${tag}${file.slice(dot)}` : `${file}.conflict-${tag}`;
}
