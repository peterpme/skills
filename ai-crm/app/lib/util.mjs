// Small shared helpers. No I/O.
import { localDay } from "./tz.mjs";
export const low = (s) => String(s || "").trim().toLowerCase();
export const clip = (s, n) => { const t = String(s || ""); return t.length > n ? `${t.slice(0, n)}…` : t; };
export const day = (d = new Date()) => localDay(d);
export const daysAgo = (n) => new Date(Date.now() - n * 864e5);
export const daysBetween = (a, b = new Date()) => Math.floor((new Date(b) - new Date(a)) / 864e5);
export const usd = (n) => (n == null ? "" : `$${Math.round(Number(n)).toLocaleString("en-US")}`);
export const fail = (code, msg) => Object.assign(new Error(msg), { code });

export const FREE_MAIL = new Set(["gmail.com", "googlemail.com", "yahoo.com", "hotmail.com", "outlook.com", "live.com", "icloud.com", "me.com", "aol.com",
  "proton.me", "protonmail.com", "msn.com", "gmx.com", "hey.com", "pm.me", "mail.com", "yandex.com", "zoho.com", "fastmail.com", "duck.com"]);
// Machines, not people. Mail from them is skipped at capture (a bounce is kept as a signal).
const ROBOT = /^(no-?reply|do-?not-?reply|notifications?|mailer-daemon|postmaster|bounces?|alerts?|news(letter)?|updates?|billing|receipts?|invoices?|support|help|team|info|hello|marketing|digest|calendar-notification|drive-shares-noreply|jobs|careers|security|account|accounts|admin|system|automated|orders?)(\+.*)?@/i;
const ROBOT_DOMAIN = /(^|\.)(noreply|notifications?|mail|email|e|send|mailer|bounce|mg|mailgun|sendgrid|amazonses|mandrillapp|intercom-mail|mailchimp|mcsv|rsgsv|substack|beehiiv|calendly|docusign|zoom|google|linkedin|facebookmail|x|twitter|github|slack|notion|atlassian|stripe|paypal|apple|microsoft)\.(com|net|io|us|co)$/i;
export const isRobot = (email) => ROBOT.test(email) || ROBOT_DOMAIN.test(domainOf(email));
export const isBounce = (email, subject = "") => /^(mailer-daemon|postmaster)@/i.test(email) || /^(undeliverable|delivery status notification|mail delivery (failed|subsystem)|returned mail)/i.test(subject);

export const domainOf = (email) => low(String(email || "").split("@")[1] || "");
// "Jane Doe <jane@acme.com>", "jane@acme.com", {email,name} → { name, email }
export function parseAddress(x) {
  if (!x) return null;
  if (typeof x === "object") { const email = low(x.email || x.emailAddress?.address || x.address); return email.includes("@") ? { email, name: String(x.name || x.displayName || x.emailAddress?.name || "").trim() } : null; }
  const s = String(x).trim();
  const m = s.match(/^\s*"?([^"<]*)"?\s*<([^>]+)>\s*$/);
  const email = low(m ? m[2] : s);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  return { email, name: (m ? m[1] : "").trim() };
}
export function parseAddressList(x) {
  if (!x) return [];
  const parts = Array.isArray(x) ? x : String(x).split(/,(?![^<]*>)/);
  return parts.map(parseAddress).filter(Boolean);
}
export const nameFromEmail = (email) => String(email).split("@")[0].replace(/[._+-]+/g, " ").replace(/\d+/g, "").trim().replace(/\b\w/g, (c) => c.toUpperCase());
export const companyFromDomain = (d) => { const root = String(d).split(".").slice(0, -1).pop() || d; return root.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()); };
// Strip quoted replies and signatures so the model reads only what is new in a message.
export function newText(body) {
  const t = String(body || "").replace(/\r/g, "");
  const cut = t.search(/\n(On .{5,120} wrote:|-{2,}\s*Original Message\s*-{2,}|From: .{3,120}\nSent: |_{10,}|> )/);
  return (cut > 40 ? t.slice(0, cut) : t).replace(/\n{3,}/g, "\n\n").trim();
}
export const stripHtml = (h) => String(h || "").replace(/<(style|script)[\s\S]*?<\/\1>/gi, " ").replace(/<br\s*\/?>|<\/p>|<\/div>/gi, "\n").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#39;|&rsquo;/g, "'").replace(/&quot;/g, '"').replace(/[ \t]+/g, " ").replace(/\n\s*\n\s*\n+/g, "\n\n").trim();
// Find the first array of objects anywhere in a tool answer (connection tools have no fixed shape).
export function findArray(o, keys = [], depth = 0) {
  if (Array.isArray(o)) return o.length && typeof o[0] === "object" ? o : (o.length ? null : o);
  if (!o || typeof o !== "object" || depth > 5) return null;
  for (const k of keys) if (Array.isArray(o[k])) return o[k];
  for (const v of Object.values(o)) { const a = findArray(v, keys, depth + 1); if (a && a.length) return a; }
  return null;
}
export const pickKey = (o, names) => { for (const n of names) if (o?.[n] != null && o[n] !== "") return o[n]; return undefined; };
export const emailsIn = (x) => [...new Set((JSON.stringify(x || "").match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi) || []).map(low))];

// Every number in a text, as plain numbers ("$249k" → 249000, "52,000" → 52000). Used to check that a sentence
// the model wrote has no number that is not in the facts it was given.
export const numbersIn = (text) => [...String(text || "").matchAll(/\$?(\d[\d,]*(?:\.\d+)?)\s?([kKmM])?\b/g)]
  .map((m) => Number(m[1].replace(/,/g, "")) * (m[2] ? (m[2].toLowerCase() === "k" ? 1e3 : 1e6) : 1)).filter((n) => Number.isFinite(n));
export const onlyKnownNumbers = (sentence, facts) => { const known = new Set(numbersIn(facts)); return numbersIn(sentence).every((n) => known.has(n)); };
