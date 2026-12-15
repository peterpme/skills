// Rich answers in Slack: the agent's UI spec (agent/ui-spec.mjs) -> a Chat SDK card -> native
// Slack blocks (header, key numbers, data table, chart, buttons), rendered by the Chat SDK's
// Slack adapter. The dispatcher posts those blocks itself.
import { defineCatalog } from "@json-render/core";
import { schema, standardComponentDefinitions } from "@json-render/chat";
import { cardToBlockKit, cardToFallbackText } from "@chat-adapter/slack";
import { checkSpec, LIMITS, MAX_BUTTONS, MAX_BUTTON_LABEL, UI_FILE } from "../agent/ui-spec.mjs";

export { checkSpec, UI_FILE };

// A button of ours carries this action id. A click on any other button is not ours to handle.
export const ASK_PREFIX = "ask:";
const SLACK_MAX_BLOCKS = 50;

/**
 * Turn a spec into what chat.postMessage needs. Returns { ok, blocks, text, fullText } or
 * { ok: false, issues }. `text` is the short line notifications show; `fullText` is the whole card
 * as plain text, for a Slack that refuses the blocks.
 *
 * Buttons: Slack needs a different action_id for each button in a message, and the agent's own
 * ids and values are not used. A click sends the button's visible LABEL back as the next request
 * (server.mjs), so a person only ever starts what they could read on the button.
 */
export function renderUi(spec) {
  const checked = checkSpec(spec);
  if (!checked.ok) return checked;
  const blocks = cardToBlockKit(checked.card);
  if (blocks.length > SLACK_MAX_BLOCKS) return { ok: false, issues: [`the card needs ${blocks.length} Slack blocks; a message holds ${SLACK_MAX_BLOCKS}`] };
  let n = 0;
  for (const b of blocks) {
    if (b.type !== "actions") continue;
    for (const el of b.elements || []) {
      if (el.type !== "button") continue;
      n++;
      if (el.url) el.action_id = `link:${n}`;
      else {
        el.action_id = `${ASK_PREFIX}${n}`;
        delete el.value;
      }
    }
  }
  const fullText = cardToFallbackText(checked.card);
  return { ok: true, blocks, text: fullText.slice(0, 3000), fullText };
}

let guide;
/** The part of the agent's instructions that says how to write a UI spec. */
export function uiGuide() {
  if (guide) return guide;
  // the component list comes from the installed catalog, so it always matches what toCard accepts
  const prompt = defineCatalog(schema, { components: standardComponentDefinitions }).prompt();
  const from = prompt.indexOf("AVAILABLE COMPONENTS");
  const to = prompt.indexOf("\n\n", prompt.indexOf("\n- ", from));
  const components = from >= 0 && to > from ? prompt.slice(prompt.indexOf("\n- ", from) + 1, to) : "";
  guide = [
    `Write the card as one JSON object in \`./outbox/${UI_FILE}\`: \`{ "root": "<key>", "elements": { "<key>": { "type": "...", "props": { ... }, "children": ["<key>", ...] } } }\`.`,
    "Every element has `type`, `props` and `children` (`[]` for a leaf). The root is a `Card`; everything else is inside it.",
    "",
    "Components:",
    components.replace(/ - Interactive button\. id is the action id the bot handles with onAction\./, " - A next step. A click sends the LABEL to you as the person's next request in this thread, so write the label as that request. `id` can be any word; `value` is ignored."),
    "",
    "Rules:",
    "- `Field` goes inside `Fields`. `Button` and `LinkButton` go inside `Actions`.",
    "- `Text` content is markdown (**bold**, _italic_, `code`, [label](https://url)); no headings.",
    "- Every series of a bar, line or area `Chart` has one value per category, in category order.",
    `- One message holds: ${LIMITS.tables} Table (${LIMITS.tableRows} rows with the header, ${LIMITS.tableColumns} columns), ${LIMITS.charts} Charts (${LIMITS.chartSeries} series, ${LIMITS.chartPoints} categories, title ${LIMITS.chartTitle} characters), ${LIMITS.fields} Fields, ${MAX_BUTTONS} Buttons (label ${MAX_BUTTON_LABEL} characters). More rows than that: put the full data in a CSV in \`./outbox/\` and show the top rows.`,
    "- URLs start with https://.",
    "",
    "Example:",
    "```json",
    JSON.stringify(
      {
        root: "card",
        elements: {
          card: { type: "Card", props: { title: "Google Ads, last 7 days", subtitle: "Nov 22 to Nov 28" }, children: ["kpis", "table", "chart", "next"] },
          kpis: { type: "Fields", props: {}, children: ["spend", "conv"] },
          spend: { type: "Field", props: { label: "Spend", value: "$1,240" }, children: [] },
          conv: { type: "Field", props: { label: "Conversions", value: 38 }, children: [] },
          table: { type: "Table", props: { headers: ["Campaign", "Spend", "Conv."], rows: [["Brand", "$400", 20], ["Search", "$840", 18]], align: ["left", "right", "right"] }, children: [] },
          chart: { type: "Chart", props: { title: "Spend by day", chart: { type: "bar", categories: ["Mon", "Tue", "Wed"], series: [{ name: "Spend", values: [150, 190, 170] }] } }, children: [] },
          next: { type: "Actions", props: {}, children: ["more", "open"] },
          more: { type: "Button", props: { id: "more", label: "Break this down by keyword" }, children: [] },
          open: { type: "LinkButton", props: { label: "Open Google Ads", url: "https://ads.google.com" }, children: [] },
        },
      },
      null,
      1,
    ),
    "```",
  ].join("\n");
  return guide;
}
