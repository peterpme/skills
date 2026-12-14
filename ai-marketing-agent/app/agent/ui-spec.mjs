// A "UI spec" is the JSON the agent writes to ./outbox/ui.json when its answer is better shown
// than told: a card with key numbers, one table, charts and buttons. The format is json-render's
// (https://json-render.dev) with the Chat SDK card components (https://chat-sdk.dev): the
// dispatcher turns a valid spec into native Slack blocks.
//
// This file is the one place that says what a valid spec is. It runs in the sandbox (the agent
// checks its own file with ui-check.mjs before it finishes) and in the dispatcher (lib/ui.mjs).
import { toCard, CardSpecError } from "@json-render/chat";

export const UI_FILE = "ui.json";
export const MAX_SPEC_BYTES = 200_000;

// What one Slack message can hold. Past these the Slack renderer quietly turns a table or chart
// into plain text, so a spec that goes over is refused with a readable reason.
export const LIMITS = {
  tables: 1,
  charts: 2,
  fields: 10,
  tableRows: 100, // including the header row
  tableColumns: 20,
  chartTitle: 50,
  chartLabel: 20,
  chartSeries: 12,
  chartPoints: 20,
};
export const MAX_BUTTONS = 5;
export const MAX_BUTTON_LABEL = 75;

/** Parse the text of a ui.json file. Returns { spec } or { issues: [..] }. */
export function parseSpec(text) {
  if (Buffer.byteLength(String(text)) > MAX_SPEC_BYTES) return { issues: [`the file is over ${MAX_SPEC_BYTES / 1000} KB: show less data (a table holds 100 rows)`] };
  try {
    const spec = JSON.parse(text);
    if (!spec || typeof spec !== "object" || Array.isArray(spec)) return { issues: ["the file must hold one JSON object with \"root\" and \"elements\""] };
    return { spec };
  } catch (e) {
    return { issues: [`not valid JSON: ${e.message}`] };
  }
}

/**
 * Check a spec. Returns { ok: true, card } (a Chat SDK card) or { ok: false, issues: [..] } with
 * one readable line per problem.
 */
export function checkSpec(spec) {
  const issues = [];
  if (!spec || typeof spec !== "object" || typeof spec.root !== "string" || !spec.elements || typeof spec.elements !== "object") {
    return { ok: false, issues: ['a spec is { "root": "<key>", "elements": { "<key>": { "type", "props", "children" } } }'] };
  }
  // our own rules for buttons: a click sends the button's LABEL back as the next request
  const buttons = Object.entries(spec.elements).filter(([, e]) => e?.type === "Button");
  if (buttons.length > MAX_BUTTONS) issues.push(`at most ${MAX_BUTTONS} Button elements per message`);
  for (const [key, e] of buttons) {
    const label = String(e?.props?.label ?? "");
    if (label.trim().length < 3) issues.push(`${key}: a Button label is the request it sends when clicked, so write it as one (for example "Break this down by campaign")`);
    if (label.length > MAX_BUTTON_LABEL) issues.push(`${key}: a Button label is ${MAX_BUTTON_LABEL} characters at most`);
  }
  for (const [key, e] of Object.entries(spec.elements)) {
    const url = e?.type === "LinkButton" ? e.props?.url : e?.type === "Image" ? e.props?.url : e?.type === "Card" ? e.props?.imageUrl : null;
    if (url != null && !/^https:\/\/[^\s]+$/i.test(String(url))) issues.push(`${key}: the URL must start with https://`);
  }
  let card = null;
  try {
    card = toCard(spec, { limits: LIMITS, maxElements: 400 });
  } catch (e) {
    if (e instanceof CardSpecError) issues.push(...e.issues);
    else issues.push(String(e?.message || e));
  }
  return issues.length ? { ok: false, issues } : { ok: true, card };
}
