// Check a UI spec file before the answer is sent:  node ui-check.mjs outbox/ui.json
// Prints "ok", or one line per problem (exit code 1), so the agent can fix its file.
import fs from "node:fs";
import { parseSpec, checkSpec } from "./ui-spec.mjs";

const file = process.argv[2];
if (!file || !fs.existsSync(file)) {
  console.log("usage: node ui-check.mjs <path to ui.json>");
  process.exit(2);
}
const parsed = parseSpec(fs.readFileSync(file, "utf8"));
const result = parsed.issues ? { ok: false, issues: parsed.issues } : checkSpec(parsed.spec);
if (result.ok) {
  console.log("ok");
  process.exit(0);
}
for (const i of result.issues) console.log(`- ${i}`);
process.exit(1);
