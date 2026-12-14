// One place that takes secrets out of text before it leaves the service: Slack messages, a run's error
// and answer, sandbox notes and the log. It knows the secret values this service holds and the look of a
// Slack token. It is a last line: the code does not put secrets in such text on purpose.
const MASK = "[removed]";
const SLACK_TOKEN = /\b(?:xox[a-z]|xapp)-[A-Za-z0-9-]{10,}/g;
const ENV_SECRETS = ["GRAPHED_CLI_TOKEN", "GRAPHED_TOKEN", "SLACK_BOT_TOKEN", "SLACK_APP_TOKEN", "TOKEN_KEY"];
const known = new Set();

const usable = (v) => typeof v === "string" && v.trim().length >= 12;

/** Remember a secret value the service got at run time (a Slack token saved on the setup page). */
export function addSecret(v) {
  if (usable(v)) known.add(v.trim());
}

/** The text with every known secret value and every Slack token taken out. `extra`: more values, such as a run token. */
export function redact(text, extra = []) {
  let s = String(text ?? "");
  const values = [...known, ...ENV_SECRETS.map((k) => process.env[k]), ...extra].filter(usable).map((v) => v.trim());
  // longest first, so a secret that holds another one goes whole
  for (const v of [...new Set(values)].sort((a, b) => b.length - a.length)) s = s.split(v).join(MASK);
  return s.replace(SLACK_TOKEN, MASK);
}
