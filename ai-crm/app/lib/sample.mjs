// Sample data: a small, made-up pipeline so the app can be seen before a mailbox is connected.
// The emails, meetings and transcripts go in as activities, and the REAL organize code applies a scripted
// read-out for each company, so proof, promises, signals, history and undo all work as they do on real data.
// Everything is tied to runs with job "sample"; "Remove sample data" deletes exactly those rows.
import * as db from "./db.mjs";
import { personForEmail, startRun, endRun, step, setField } from "./records.mjs";
import { organizeCompany, freeSignals } from "./organize.mjs";
import { plan, saveOutcomes } from "./planner.mjs";
import { mailDraft } from "./work.mjs";
import { writeBrief } from "./brief.mjs";
import { fail } from "./util.mjs";

const E = (ago, dir, who, subject, body) => ({ kind: "email", ago, dir, who, subject, body });
const MT = (ago, subject, who = [0], meta = {}) => ({ kind: "meeting", ago, who, subject, body: "", meta });
const TR = (ago, subject, body) => ({ kind: "transcript", ago, who: [0], subject, body });
const P = (quote, item) => ({ quote, item });

export const SELLER = { name: "Northwind Dock Systems", domain: "northwinddock.com", pitch: "Dock scheduling and turn-time analytics software for warehouses, carriers and distributors" };

const STORY = [
  { co: ["Harbor Freight Lines", "harborfl.com", "Logistics", "201-500", "Savannah, GA"],
    people: [["Dana Whitfield", "dana.whitfield", "VP Operations", "champion"], ["Luis Ortega", "luis.ortega", "IT Director", "blocker"]],
    phases: [
      { items: [
        E(34, "in", 0, "A better way to track dock times?", "Hi, we run 14 docks across three sites and still track turn times in spreadsheets. I saw your demo video. Can we talk this week?"),
        MT(30, "Intro call: Harbor Freight Lines"),
        E(29.8, "out", 0, "Recap and next steps", "Dana, thanks for the time today. You said drivers wait 52 minutes on average and you want that under 30. I will send pricing for the three-site plan by Friday."),
        E(27, "out", 0, "Pricing for three sites", "As promised, here is the pricing sheet for the three-site plan. Happy to walk through it."),
      ], org: { relationship: "prospect", confidence: 0.85, summary: "Intro call done; pricing sent for three sites.",
        deal: { name: "Harbor Freight Lines: three-site plan", stage: "Meeting held", status: "open", next_step: "Dana reviews pricing with her team", why: "The intro call happened and pricing went out.", health: "good", proof: { stage: P("thanks for the time today", 2), next_step: P("here is the pricing sheet for the three-site plan", 3) } },
        people: [{ email: "dana.whitfield@harborfl.com", title: "VP Operations", role: "champion", proof: "we run 14 docks across three sites" }],
        signals: [{ type: "need", text: "Drivers wait 52 minutes on average; the goal is under 30.", proof: "drivers wait 52 minutes on average and you want that under 30", item: 2 }] } },
      { items: [
        E(6, "in", 0, "Re: Pricing for three sites", "We reviewed internally and want to move forward with a proposal for all three sites. Budget is approved up to $50k for this year. Luis in IT needs your security questionnaire before he signs off."),
        E(5, "out", 0, "Proposal attached", "Attached is the proposal at $48,000 for three sites, with onboarding in January. I will send the security questionnaire answers by Wednesday."),
        E(2, "in", 1, "Security questionnaire?", "Hi, Luis from IT here. We still have not received the security questionnaire. We cannot schedule the review without it, and our change freeze starts on the 20th."),
      ], org: { relationship: "prospect", confidence: 0.9, summary: "Proposal out at $48k. IT is waiting on our security questionnaire.",
        deal: { name: "Harbor Freight Lines: three-site plan", stage: "Proposal", status: "open", amount: 48000, next_step: "We send the security questionnaire to Luis", why: "Budget is approved and the proposal is out, but IT review is blocked on us.", health: "at_risk",
          proof: { stage: P("Attached is the proposal at $48,000 for three sites", 1), amount: P("the proposal at $48,000 for three sites", 1), next_step: P("We still have not received the security questionnaire", 2) } },
        people: [{ email: "luis.ortega@harborfl.com", title: "IT Director", role: "blocker", proof: "Luis in IT needs your security questionnaire before he signs off" }],
        promises: [{ text: "Send the security questionnaire answers to Luis", due: "D-3", proof: "I will send the security questionnaire answers by Wednesday", item: 1 }],
        signals: [{ type: "budget", text: "Budget is approved up to $50k for this year.", proof: "Budget is approved up to $50k for this year", item: 0 },
          { type: "timeline", text: "Their change freeze starts on the 20th; the IT review must happen before.", proof: "our change freeze starts on the 20th", item: 2 }] } },
    ] },
  { co: ["Meridian Dental Supply", "meridiandental.com", "Medical distribution", "501-1000", "Columbus, OH"],
    people: [["Priya Raman", "priya.raman", "Director of Distribution", "champion"], ["Tom Becker", "tom.becker", "CFO", "decision_maker"]],
    phases: [
      { items: [
        E(41, "out", 0, "Dock congestion at your Columbus DC", "Priya, I saw Meridian is opening a second distribution center. Teams your size usually lose 6 to 8 hours a week to dock rescheduling. Worth a short call?"),
        E(38, "in", 0, "Re: Dock congestion at your Columbus DC", "Good timing. We are planning the new DC now. Send me times next week."),
        MT(33, "Discovery: Meridian Dental Supply"),
        E(20, "out", 0, "Proposal for two distribution centers", "Priya, attached is the proposal for both DCs at $36,000 a year. You said you will take it to Tom, your CFO, this week."),
      ], org: { relationship: "prospect", confidence: 0.85, summary: "Proposal sent for two DCs at $36k.",
        deal: { name: "Meridian Dental Supply: two DCs", stage: "Proposal", status: "open", amount: 36000, next_step: "Priya takes the proposal to the CFO", why: "Discovery is done and the proposal is out.", health: "good", proof: { stage: P("attached is the proposal for both DCs at $36,000 a year", 3), amount: P("both DCs at $36,000 a year", 3), next_step: P("You said you will take it to Tom, your CFO, this week", 3) } },
        signals: [{ type: "expansion", text: "They are opening a second distribution center.", proof: "We are planning the new DC now", item: 1 }] } },
      { items: [
        TR(3, "Pricing review with Priya and Tom", `Tom Becker: I have read the proposal. The number works if we can start the second DC in March, not January.
You: March is fine. We can set the contract start to March 1 for the second site.
Tom Becker: Then I am comfortable. I will be honest, DockWise quoted us lower, but Priya's team did not like their driver app.
Priya Raman: The drivers would not use it. Yours they picked up in a day during the pilot.
Tom Becker: Send me the revised order form with the March start and I will sign this month. Legal needs about a week.
You: I will send the revised order form tomorrow.
Priya Raman: Let's meet again once legal has it, to plan the rollout.`),
        E(2.8, "out", 1, "Revised order form (March start for DC 2)", "Tom, as discussed, the revised order form is attached with a March 1 start for the second DC."),
        MT(-0.9, "Rollout planning: Meridian + Northwind", [0, 1]),
      ], org: { relationship: "prospect", confidence: 0.92, summary: "CFO agreed on the call; revised order form is with legal. Rollout meeting tomorrow.",
        deal: { name: "Meridian Dental Supply: two DCs", stage: "Negotiation", status: "open", amount: 36000, close_date: "D+14", next_step: "Their legal reviews the order form (about a week)", next_step_due: "D+5", why: "The CFO said he will sign this month once legal clears the revised order form.", health: "good",
          proof: { stage: P("Send me the revised order form with the March start and I will sign this month", 0), close_date: P("I will sign this month. Legal needs about a week", 0), next_step: P("Legal needs about a week", 0) } },
        people: [{ email: "tom.becker@meridiandental.com", title: "CFO", role: "decision_maker", proof: "Send me the revised order form with the March start and I will sign this month" }],
        promises: [{ text: "Send the revised order form with the March start", due: "D-2", proof: "I will send the revised order form tomorrow", item: 0 }], kept_promises: [],
        signals: [{ type: "competitor", text: "DockWise quoted lower, but the team did not like their driver app.", proof: "DockWise quoted us lower, but Priya's team did not like their driver app", item: 0 },
          { type: "decision_maker", text: "Tom Becker (CFO) signs.", proof: "I will sign this month", item: 0 }] } },
    ], after: { keptPromise: "revised order form" } },
  { co: ["Tallgrass Outfitters", "tallgrassoutfitters.com", "Retail", "51-200", "Boise, ID"],
    people: [["Marcus Hale", "marcus", "Head of Fulfillment", "champion"]],
    phases: [{ items: [
      E(40, "in", 0, "Demo request", "We ship about 900 orders a day out of one warehouse and carriers keep missing pickup windows. Can I see a demo?"),
      MT(35, "Demo: Tallgrass Outfitters"),
      E(34.8, "out", 0, "Thanks for today", "Marcus, great talking. You mentioned you want to trial it on the two outbound docks first. I will set up a trial account for you."),
      E(31, "out", 0, "Your trial account is ready", "The trial is live with your two outbound docks set up. After the trial, the plan for two docks is $18,000 a year. Want to do a 20 minute walkthrough with your shift leads?"),
      E(19, "out", 0, "Quick walkthrough?", "Marcus, checking whether next week works for the walkthrough with your shift leads."),
    ], org: { relationship: "prospect", confidence: 0.8, summary: "Demo done and trial set up; Marcus has not answered in three weeks.",
      deal: { name: "Tallgrass Outfitters: outbound docks", stage: "Meeting held", status: "open", amount: 18000, next_step: "Walkthrough with the shift leads", why: "The demo happened and a trial is live, but they went quiet after it.", health: "stalled", proof: { stage: P("great talking", 2), amount: P("the plan for two docks is $18,000 a year", 3), next_step: P("Want to do a 20 minute walkthrough with your shift leads?", 3) } },
      signals: [{ type: "need", text: "Carriers keep missing pickup windows; about 900 orders a day.", proof: "carriers keep missing pickup windows", item: 0 }, { type: "champion_silent", text: "Marcus has not answered two emails since the trial went live.", proof: "checking whether next week works", item: 4 }] } }] , amountNote: true },
  { co: ["Solstice Hotel Group", "solsticehotels.com", "Hospitality", "1001-5000", "Denver, CO"],
    people: [["Elena Marsh", "elena.marsh", "VP Supply Chain", "champion"], ["Grant Liu", "grant.liu", "Procurement Manager", "user"]],
    phases: [{ items: [
      E(52, "in", 1, "RFP: receiving dock scheduling for 22 properties", "We are running an RFP for dock scheduling across 22 properties. Please confirm you want to take part."),
      MT(44, "RFP walkthrough: Solstice Hotel Group", [0, 1]),
      E(30, "out", 0, "Proposal: 22 properties", "Elena, the proposal for 22 properties is attached: $64,000 a year, with phased rollout by region."),
      E(16, "in", 0, "Re: Proposal: 22 properties", "Thanks. We are down to two vendors. Our steering group meets on the 18th. One concern from the group: your reporting does not show vendor-level delays the way we need."),
      MT(-4, "Steering group Q&A: Solstice + Northwind", [0, 1], { moved: 2 }),
    ], org: { relationship: "prospect", confidence: 0.85, summary: "Final two in an RFP; one objection on vendor-level reporting. Q&A meeting moved twice.",
      deal: { name: "Solstice Hotel Group: 22 properties", stage: "Proposal", status: "open", amount: 64000, close_date: "D+30", next_step: "Answer the vendor-level reporting concern before the steering group", why: "We are one of two vendors left; the steering group has an open objection.", health: "at_risk",
        proof: { stage: P("the proposal for 22 properties is attached: $64,000 a year", 2), amount: P("$64,000 a year", 2), close_date: P("Our steering group meets on the 18th", 3), next_step: P("your reporting does not show vendor-level delays the way we need", 3) } },
      people: [{ email: "elena.marsh@solsticehotels.com", title: "VP Supply Chain", role: "champion", proof: "We are down to two vendors" }],
      signals: [{ type: "objection", text: "Reporting does not show vendor-level delays the way they need.", proof: "your reporting does not show vendor-level delays the way we need", item: 3 }, { type: "competitor", text: "One other vendor is still in the RFP.", proof: "We are down to two vendors", item: 3 }, { type: "timeline", text: "The steering group meets on the 18th.", proof: "Our steering group meets on the 18th", item: 3 }] } }] },
  { co: ["Ridgeway Manufacturing", "ridgewaymfg.com", "Manufacturing", "201-500", "Grand Rapids, MI"],
    people: [["Sam Okafor", "s.okafor", "Plant Logistics Manager", "champion"]],
    phases: [{ items: [
      E(9, "in", 0, "Inbound trailer backlog", "We have trailers stacking up at our Grand Rapids plant every Monday. A partner said you fixed this for them. What does a pilot look like?"),
      E(8.7, "out", 0, "Re: Inbound trailer backlog", "Sam, a pilot is one site for 30 days. I can show you how the Monday backlog would look on our schedule view. Does Thursday work?"),
      E(8, "in", 0, "Re: Inbound trailer backlog", "Thursday works. Budget wise we would be looking at something around $30k if the pilot proves out."),
      MT(-1.6, "Pilot scoping: Ridgeway Manufacturing"),
    ], org: { relationship: "prospect", confidence: 0.8, summary: "Referral lead; pilot scoping call booked. Budget around $30k if the pilot works.",
      deal: { name: "Ridgeway Manufacturing: plant pilot", stage: "Talking", status: "open", needs_reply: false, amount: 30000, next_step: "Pilot scoping call", why: "They asked for a pilot and a call is booked; no meeting has happened yet.", health: "good", proof: { stage: P("Thursday works", 2), amount: P("something around $30k if the pilot proves out", 2), next_step: P("I can show you how the Monday backlog would look on our schedule view. Does Thursday work?", 1) } },
      signals: [{ type: "need", text: "Trailers stack up every Monday at the Grand Rapids plant.", proof: "trailers stacking up at our Grand Rapids plant every Monday", item: 0 }, { type: "budget", text: "About $30k if the pilot proves out.", proof: "something around $30k if the pilot proves out", item: 2 }] } }] },
  { co: ["Northbank Foods", "northbankfoods.com", "Food distribution", "501-1000", "Minneapolis, MN"],
    people: [["Ingrid Dahl", "ingrid.dahl", "COO", "decision_maker"], ["Pete Novak", "pete.novak", "Warehouse Manager", "user"]],
    phases: [{ items: [
      MT(25, "Demo: Northbank Foods", [0, 1]),
      E(18, "out", 0, "Proposal: four cold-chain docks", "Ingrid, here is the proposal for the four cold-chain docks at $41,000 a year."),
      E(11, "in", 0, "Re: Proposal: four cold-chain docks", "We want to go ahead. Can you do $38,000 if we sign a two-year term? If yes, send the contract."),
      E(10.6, "out", 0, "Re: Proposal: four cold-chain docks", "Yes, $38,000 a year on a two-year term works. The contract is attached. I will also send references from two food distributors."),
      E(8, "out", 0, "References", "Two references as promised: a regional grocer and a produce distributor. Both are happy to take a call."),
      E(4, "in", 0, "Re: References", "Spoke to both. Contract is with our counsel, expect it back early next week."),
    ], org: { relationship: "prospect", confidence: 0.9, summary: "Agreed at $38k on a two-year term; contract is with their counsel.",
      deal: { name: "Northbank Foods: cold-chain docks", stage: "Negotiation", status: "open", needs_reply: false, amount: 38000, close_date: "D+7", next_step: "Their counsel returns the contract", next_step_due: "D+4", why: "Price and term are agreed and the contract is in legal review.", health: "good",
        proof: { stage: P("Contract is with our counsel, expect it back early next week", 5), amount: P("$38,000 a year on a two-year term works", 3), close_date: P("expect it back early next week", 5), next_step: P("Contract is with our counsel, expect it back early next week", 5) } },
      people: [{ email: "ingrid.dahl@northbankfoods.com", title: "COO", role: "decision_maker", proof: "We want to go ahead" }],
      signals: [{ type: "decision_maker", text: "Ingrid Dahl (COO) negotiates and signs.", proof: "We want to go ahead. Can you do $38,000 if we sign a two-year term?", item: 2 }] } }] },
  { co: ["Fennel & Rye Bakery Co", "fennelandrye.com", "Food production", "51-200", "Portland, OR"],
    people: [["Jo Castellano", "jo", "Operations Lead", "champion"]],
    phases: [{ items: [
      E(13, "in", 0, "Scheduling for 3 loading bays", "We are small, three loading bays, but flour deliveries and outbound trucks collide every morning. Is this overkill for us?"),
      MT(7, "Intro: Fennel & Rye"),
      E(6.8, "out", 0, "Recap", "Jo, not overkill. For three bays the starter plan is $15,000 a year. I will send a short ROI example from a bakery your size by Monday."),
    ], org: { relationship: "prospect", confidence: 0.8, summary: "Intro done; starter plan quoted at $15k. We owe an ROI example.",
      deal: { name: "Fennel & Rye: starter plan", stage: "Meeting held", status: "open", amount: 15000, next_step: "We send the ROI example", why: "The intro call happened and a price was quoted.", health: "good", proof: { stage: P("Jo, not overkill", 2), amount: P("the starter plan is $15,000 a year", 2), next_step: P("I will send a short ROI example from a bakery your size by Monday", 2) } },
      promises: [{ text: "Send a short ROI example from a bakery their size", due: "D+1", proof: "I will send a short ROI example from a bakery your size by Monday", item: 2 }] } }] },
  { co: ["Bluepeak Logistics", "bluepeaklogistics.com", "Third-party logistics", "201-500", "Reno, NV"],
    people: [["Aisha Karim", "aisha.karim", "Director of Operations", null]],
    phases: [{ items: [
      E(1.2, "in", 0, "Pricing for 3PL with 40 docks", "Hello, we are a 3PL with 40 docks in two buildings. Our customers ask for live dock status and we cannot give it. Do you integrate with Manhattan WMS, and what is pricing at our size?"),
    ], org: { relationship: "prospect", confidence: 0.7, summary: "New inbound lead: 3PL with 40 docks asking about pricing and a WMS integration.",
      deal: { name: "Bluepeak Logistics: 40 docks", stage: "New", status: "open", next_step: "Answer the pricing and integration question", why: "A new inbound request; nobody has answered yet.", health: "good", proof: { stage: P("what is pricing at our size?", 0), next_step: P("Do you integrate with Manhattan WMS, and what is pricing at our size?", 0) } },
      signals: [{ type: "need", text: "Customers ask for live dock status; they cannot give it today.", proof: "Our customers ask for live dock status and we cannot give it", item: 0 }] } }] },
  { co: ["Cinder Cycle Works", "cindercycle.com", "Manufacturing", "11-50", "Asheville, NC"],
    people: [["Rob Tanaka", "rob", "Founder", null]],
    phases: [{ items: [
      E(0.3, "in", 0, "Do you work with small shops?", "Hi, we build cargo bikes and have one dock. Our freight carrier shows up whenever. Is there a plan for a shop our size or are we too small?"),
    ], org: { relationship: "prospect", confidence: 0.6, summary: "New inbound lead: a one-dock bike maker asking if they are too small.",
      relationship_proof: "Is there a plan for a shop our size or are we too small?", deal: null } }] },
  { co: ["Orchard Valley Produce", "orchardvalleyproduce.com", "Food distribution", "201-500", "Fresno, CA"],
    people: [["Helen Ruiz", "helen.ruiz", "VP Operations", "champion"], ["David Chen", "david.chen", "CEO", "decision_maker"]],
    closed: { status: "won", ago: 6, created: 58 },
    phases: [{ items: [
      E(58, "in", 0, "Referral from Northbank", "Ingrid at Northbank said you cut their dock wait in half. We have the same problem in harvest season."),
      MT(50, "Demo: Orchard Valley Produce", [0, 1]),
      E(36, "out", 0, "Proposal", "Helen, the proposal for six docks is attached at $52,000 a year including the harvest-season surge plan."),
      E(6, "in", 1, "Signed", "Signed order form attached. Helen will run the rollout, so please set up the kickoff with her. We chose you because the pilot paid for itself in three weeks and your team answered fast."),
    ], org: { relationship: "customer", confidence: 0.95, summary: "Won: $52k a year, six docks. Rollout led by Helen.",
      deal: { name: "Orchard Valley Produce: six docks", stage: "Won", status: "won", amount: 52000, next_step: "Kick off rollout with Helen", why: "The CEO sent the signed order form.", health: "good", proof: { stage: P("Signed order form attached", 3), amount: P("at $52,000 a year including the harvest-season surge plan", 2), next_step: P("Helen will run the rollout, so please set up the kickoff with her", 3) } },
      people: [{ email: "david.chen@orchardvalleyproduce.com", title: "CEO", role: "decision_maker", proof: "Signed order form attached" }],
      signals: [{ type: "need", text: "Dock waits get long in harvest season.", proof: "We have the same problem in harvest season", item: 0 }, { type: "decision_maker", text: "Chose us because the pilot paid for itself in three weeks and the team answered fast.", proof: "the pilot paid for itself in three weeks and your team answered fast", item: 3 }] } }] },
  { co: ["Lumen Fieldworks", "lumenfieldworks.com", "Building materials", "201-500", "Tulsa, OK"],
    people: [["Carla Mendes", "carla.mendes", "Logistics Director", "champion"]],
    closed: { status: "won", ago: 33, created: 80 },
    phases: [{ items: [
      E(80, "out", 0, "Yard congestion at Lumen", "Carla, saw your post about yard congestion at the Tulsa site. We help building-materials distributors schedule inbound flatbeds."),
      MT(71, "Demo: Lumen Fieldworks"),
      E(33, "in", 0, "PO issued", "PO for $27,000 is issued. Your quick answers during the pilot made the difference versus the other vendor."),
    ], org: { relationship: "customer", confidence: 0.95, summary: "Won: $27k. PO issued after a pilot.",
      deal: { name: "Lumen Fieldworks: Tulsa yard", stage: "Won", status: "won", amount: 27000, why: "They issued the PO.", health: "good", proof: { stage: P("PO for $27,000 is issued", 2), amount: P("PO for $27,000 is issued", 2) } },
      signals: [{ type: "competitor", text: "Beat another vendor on speed of answers during the pilot.", proof: "Your quick answers during the pilot made the difference versus the other vendor", item: 2 }] } }] },
  { co: ["Kestrel Aviation Parts", "kestrelaviationparts.com", "Aerospace distribution", "501-1000", "Wichita, KS"],
    people: [["Neil Abbott", "neil.abbott", "Supply Chain Manager", "champion"]],
    closed: { status: "lost", ago: 21, created: 75 },
    phases: [{ items: [
      MT(70, "Demo: Kestrel Aviation Parts"),
      E(48, "out", 0, "Proposal", "Neil, proposal attached at $44,000 a year."),
      E(30, "out", 0, "Any questions on the proposal?", "Neil, checking in on the proposal. Happy to adjust scope."),
      E(21, "in", 0, "Re: Any questions on the proposal?", "Sorry for the slow reply. We went with DockWise. Their price was lower and procurement would not approve the difference. It took us two weeks to hear back on our integration question and by then the decision was made."),
    ], org: { relationship: "prospect", confidence: 0.95, summary: "Lost to DockWise on price; we were slow on an integration question.",
      deal: { name: "Kestrel Aviation Parts", stage: "Lost", status: "lost", amount: 44000, why: "They chose DockWise: lower price, and we took two weeks to answer an integration question.", health: "good", proof: { stage: P("We went with DockWise", 3), amount: P("proposal attached at $44,000 a year", 1) } },
      signals: [{ type: "competitor", text: "Lost to DockWise on price.", proof: "We went with DockWise. Their price was lower", item: 3 }, { type: "objection", text: "We took two weeks to answer their integration question.", proof: "It took us two weeks to hear back on our integration question", item: 3 }] } }] },
  { co: ["Pinecrest School District", "pinecrestsd.org", "Education", "1001-5000", "Bend, OR"],
    people: [["Ruth Yamada", "ryamada", "Facilities Coordinator", "user"]],
    closed: { status: "lost", ago: 44, created: 70 },
    phases: [{ items: [
      E(70, "in", 0, "Delivery scheduling for school kitchens", "We get food deliveries at 11 schools and want a simple booking calendar. We could spend about $12,000 a year on it."),
      MT(63, "Intro: Pinecrest School District"),
      E(44, "in", 0, "Not this year", "Thanks for the time. The board did not fund this for the coming year. We have no budget until next July at the earliest."),
    ], org: { relationship: "prospect", confidence: 0.9, summary: "Lost: no budget until next July.",
      deal: { name: "Pinecrest School District", stage: "Lost", status: "lost", amount: 12000, why: "The board did not fund it; no budget until next July.", health: "good", proof: { stage: P("The board did not fund this for the coming year", 2), amount: P("We could spend about $12,000 a year on it", 0) } },
      signals: [{ type: "budget", text: "No budget until next July at the earliest.", proof: "We have no budget until next July at the earliest", item: 2 }] } }] },
  { co: ["Alder Analytics", "alderanalytics.io", "Software", "11-50", "Austin, TX"],
    people: [["Chad Verner", "chad", "Account Executive", null]],
    phases: [{ items: [
      E(4, "in", 0, "Boost your pipeline 3x", "Hi there, I help companies like yours triple qualified pipeline with our intent data. Do you have 15 minutes this week?"),
      E(1.5, "in", 0, "Re: Boost your pipeline 3x", "Bumping this to the top of your inbox."),
    ], org: { relationship: "vendor", relationship_proof: "I help companies like yours triple qualified pipeline with our intent data", confidence: 0.9, summary: "A vendor selling intent data to us. Not a sales lead.", deal: null } }] },
];

const rel = (v) => (typeof v === "string" && /^D[+-]\d+$/.test(v) ? new Date(Date.now() + Number(v.slice(1)) * 864e5).toISOString().slice(0, 10) : v);
const fixDates = (o) => { if (!o?.deal && !o?.promises) return o; const c = structuredClone(o); if (c.deal) for (const k of ["close_date", "next_step_due"]) if (c.deal[k]) c.deal[k] = rel(c.deal[k]); for (const p of c.promises || []) p.due = rel(p.due); return c; };

// What the sample sets when a setting is empty. Clearing the sample takes a setting back only when it still
// has exactly this value: a budget or outcomes the user saved after loading the sample are theirs and stay.
const SAMPLE_OUTCOMES = [{ key: "meetings", label: "12 qualified meetings a month", target: 12, unit: "meetings/month" }, { key: "velocity", label: "No deal stuck for more than 7 days", target: 7, unit: "days" }];
const SAMPLE_BUDGET = 20;
export const hasSample = async () => (await db.count(`SELECT COUNT(*)::int AS n FROM runs WHERE job = 'sample' AND undone_at IS NULL`)) > 0;

export async function loadSample({ member = null } = {}) {
  if (await hasSample()) throw fail(409, "Sample data is already loaded.");
  const s = await db.settings();
  const flags = { company: !s.company.name, outcomes: !s.setup.outcomes, budget: !s.setup.budget };
  if (flags.company) await db.saveSettings({ company: SELLER });
  const run_id = await startRun("sample", member?.email || "person");
  const me = { email: member?.email || "you@local", name: member?.name || "You" };
  let seq = 0;
  for (const c of STORY) {
    const [name, domain, industry, size, location] = c.co;
    const people = [];
    for (const [pn, local] of c.people) people.push(await personForEmail(`${local}@${domain}`, { name: pn, run_id }));
    const co = people[0].company_id;
    await db.update("companies", co, { name, industry, size, location });
    for (const ph of c.phases) {
      for (const it of ph.items) {
        const who = (Array.isArray(it.who) ? it.who : [it.who]).map((i) => people[i]);
        const at = new Date(Date.now() - it.ago * 864e5 - ((seq * 37) % 180) * 60e3 * (it.ago > 1 ? 1 : 0));
        await db.insert("activities", { kind: it.kind, ext_id: `sample:${++seq}`, thread_id: it.kind === "email" ? `sample-t-${co}` : null, member_id: member?.id || null, company_id: co, person_id: who[0].id, at,
          direction: it.dir || null, subject: it.subject, body: it.body || "", participants: [...who.map((p) => ({ email: p.email, name: p.name })), me], meta: { ...(it.meta || {}), sample: true }, created_run: run_id });
      }
      await organizeCompany(co, { run_id, scripted: fixDates(ph.org) });
    }
    await db.run(`UPDATE companies SET last_activity_at = (SELECT MAX(at) FROM activities WHERE company_id = ? AND at <= now()) WHERE id = ?`, co, co);
    await db.run(`UPDATE people p SET last_activity_at = (SELECT MAX(at) FROM activities a WHERE a.person_id = p.id AND a.at <= now()) WHERE company_id = ?`, co);
    const first = (await db.one(`SELECT MIN(at) AS t FROM activities WHERE company_id = ?`, co)).t;
    await db.run(`UPDATE deals SET created_at = ?, owner_id = ?, closed_at = CASE WHEN status = 'open' THEN NULL ELSE ?::timestamptz END WHERE company_id = ?`, c.closed ? new Date(Date.now() - c.closed.created * 864e5) : first, member?.id || null, new Date(Date.now() - (c.closed?.ago || 0) * 864e5), co);
    if (c.after?.keptPromise) await db.run(`UPDATE tasks SET status = 'done', done_at = now() WHERE company_id = ? AND LOWER(title) LIKE ?`, co, `%${c.after.keptPromise}%`);
  }
  await freeSignals({ run_id });
  // An outside signal on a lost account: the kind of thing the ranked "signals" job finds.
  const kestrel = await db.one(`SELECT id FROM companies WHERE domain = 'kestrelaviationparts.com'`);
  await db.run(`INSERT INTO signals (company_id, type, text, url, source, weight, dedupe, run_id) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT (dedupe) DO NOTHING`, kestrel.id, "leadership", "Kestrel hired a new VP of Supply Chain from a company that uses dock scheduling software. A reason to reopen the talk.", null, "news", 2.5, `sample:kestrel`, run_id);
  await db.insert("asks", { question: "Is Tallgrass Outfitters still a live deal, or should I mark it lost?", context: "Marcus has not answered since the trial went live 31 days ago.", tbl: "deals", rec_id: (await db.one(`SELECT d.id FROM deals d JOIN companies c ON c.id = d.company_id WHERE c.domain = 'tallgrassoutfitters.com'`)).id, options: ["Still live", "Mark it lost"], run_id, dedupe: "sample:ask1" });
  await db.insert("playbooks", { version: 1, run_id, body: { who_buys: "Distributors and producers with 3 to 40 docks where trucks wait, most often food and building materials. The buyer is a VP or director of operations; the CFO or CEO signs.", titles: ["VP Operations", "Director of Distribution", "Logistics Director", "COO"],
    sources_that_win: ["Referrals from customers", "Inbound after a demo video"], common_objections: [{ objection: "A competitor quoted lower", what_worked: "A pilot that showed driver adoption in the first week" }, { objection: "Reporting gaps", what_worked: "Not enough data" }],
    what_wins: ["A pilot that pays back in weeks", "Fast answers during evaluation"], what_loses: ["Slow answers on integration questions", "No budget cycle (public sector)"], typical_days_to_close: 48, confidence: "low", deals_read: 4, won: 2, lost: 2 } });
  await db.run(`UPDATE deals SET learned = true WHERE status IN ('won','lost')`);
  if (flags.outcomes) await saveOutcomes(SAMPLE_OUTCOMES, "sample");
  if (flags.budget) await db.saveSettings({ budget: { ...(await db.settings()).budget, monthly_usd: SAMPLE_BUDGET }, setup: { ...(await db.settings()).setup, budget: true } });
  // Ten days of spend, so the budget page has a history to show.
  for (let d = 9; d >= 1; d--) {
    const at = new Date(Date.now() - d * 864e5);
    for (const [what, credits, floor] of [["capture mail", 2.4 + (d % 3) * 0.3, true], ["organize", 24 + ((d * 7) % 9), true], ["brief", 0.4, true], ["rescue draft", 9 + ((d * 5) % 12), false], ["meeting prep", d % 2 ? 8.5 : 0, false], ["signals", 4 + (d % 4) * 1.5, false]])
      if (credits) await db.query(`INSERT INTO ledger (run_id, what, credits, floor, at) VALUES (?,?,?,?,?)`, run_id, what, credits, floor, at);
  }
  // Today's plan, with the first pieces of work already done.
  await plan();
  const done = async (job, domain, credits, fn) => {
    const w = await db.one(`SELECT w.* FROM work_items w WHERE w.day = CURRENT_DATE AND w.job = ? AND w.status = 'planned' AND ((w.tbl = 'deals' AND w.rec_id IN (SELECT d.id FROM deals d JOIN companies c ON c.id = d.company_id WHERE c.domain = ?))
      OR (w.tbl = 'people' AND w.rec_id IN (SELECT p.id FROM people p JOIN companies c ON c.id = p.company_id WHERE c.domain = ?)) OR (w.tbl = 'activities' AND w.rec_id IN (SELECT a.id FROM activities a JOIN companies c ON c.id = a.company_id WHERE c.domain = ?))) LIMIT 1`, job, domain, domain, domain);
    if (!w) return;
    const result = await fn(w);
    await db.run(`UPDATE work_items SET status = 'done', result = ?::jsonb, credits = ?, run_id = ?, done_at = now() WHERE id = ?`, JSON.stringify(result || {}), credits, run_id, w.id);
    await db.query(`INSERT INTO ledger (run_id, what, credits, floor) VALUES (?,?,?,false)`, run_id, { rescue: "rescue draft", meeting_prep: "meeting prep", lead_response: "lead response" }[job], credits);
  };
  await done("rescue", "harborfl.com", 3.1, async (w) => {
    const d = await db.byId("deals", w.rec_id), p = await db.one(`SELECT * FROM people WHERE email = 'luis.ortega@harborfl.com'`);
    const id = await mailDraft({ kind: "rescue", deal_id: d.id, company_id: d.company_id, person_id: p.id, member_id: member?.id, to: p.email, subject: "Re: Security questionnaire?", thread_id: `sample-t-${d.company_id}`, run_id, work_item_id: w.id,
      why: "We promised the security questionnaire by Wednesday and Luis asked for it two days ago. Their change freeze starts on the 20th.",
      body: `Luis,\n\nYou are right, this is late and that is on us. The completed security questionnaire is attached: [ATTACH QUESTIONNAIRE].\n\nTo stay ahead of your change freeze on the 20th, could your team do the review on Thursday or Friday this week? I can have our security lead on the call to answer questions live.\n\n${(member?.name || "Sam").split(" ")[0]}` });
    await db.insert("asks", { question: "Harbor Freight Lines: the draft needs the completed security questionnaire attached", context: "The place is marked in [BRACKETS] in the draft.", tbl: "deals", rec_id: d.id, run_id, dedupe: "sample:ask2" });
    await step(run_id, "Harbor Freight Lines: draft to Luis Ortega (overdue security questionnaire)", "deals", d.id);
    return { draft_id: id, to: p.email };
  });
  await done("meeting_prep", "meridiandental.com", 4.2, async (w) => {
    const m = await db.byId("activities", w.rec_id);
    const brief = { headline: "Lock the rollout dates so legal has no reason to slow the signature.", where_we_are: "Tom (CFO) said on the last call he will sign this month. The revised order form with a March 1 start for the second DC went out the next day and is with their legal team.",
      people: [{ name: "Priya Raman", note: "Champion. Her drivers picked up the app in a day during the pilot." }, { name: "Tom Becker", note: "CFO, signs. Cares about the March start for DC 2." }],
      open_objections: ["DockWise quoted lower. Driver adoption is why they prefer us; keep it in front."], promises_open: [], news: [{ title: "Meridian Dental Supply breaks ground on second distribution center", why_it_matters: "Confirms the DC 2 timeline they gave us.", link: "" }],
      ask_them: ["Who on your legal team has the order form, and is anything unclear?", "Which docks go live first at the Columbus DC?", "Who trains the DC 2 shift leads in March?"], watch_out: "Do not reopen price. It is settled." };
    await db.insert("activities", { kind: "prep", ext_id: `prep:${m.id}`, company_id: m.company_id, person_id: m.person_id, member_id: m.member_id, at: new Date(), subject: `Prep: ${m.subject}`, body: brief.headline, meta: { meeting_id: m.id, meeting_at: m.at, brief, sample: true }, organized_at: new Date(), created_run: run_id });
    await step(run_id, `Meridian Dental Supply: brief ready for "${m.subject}"`, "companies", m.company_id);
    return { headline: brief.headline };
  });
  await done("lead_response", "bluepeaklogistics.com", 3.6, async (w) => {
    const p = await db.byId("people", w.rec_id);
    await setField("companies", p.company_id, "fit", 86, { by: "employee", run_id, proof: "3PL with 40 docks · operations director · asks for live dock status (a core use)", confidence: 0.6 });
    await db.update("companies", p.company_id, { fit_reasons: ["3PL with 40 docks: inside the size that buys", "The sender is a director of operations", "Asks for live dock status, a core use"] });
    const d = await db.one(`SELECT id FROM deals WHERE company_id = ?`, p.company_id);
    const id = await mailDraft({ kind: "lead_response", deal_id: d?.id, company_id: p.company_id, person_id: p.id, member_id: member?.id, to: p.email, subject: "Re: Pricing for 3PL with 40 docks", thread_id: `sample-t-${p.company_id}`, run_id, work_item_id: w.id,
      why: "New lead, fit 86: 3PL with 40 docks; director of operations; asks for live dock status.",
      body: `Aisha,\n\nYes on both. We connect to Manhattan WMS, and several 3PLs use the customer view to share live dock status with their shippers.\n\nPricing at 40 docks depends on how many buildings share a yard, so a 20 minute call is the fastest way to a number. Would Tuesday at 10 or Wednesday at 2 Pacific work?\n\n${(member?.name || "Sam").split(" ")[0]}` });
    await step(run_id, "Aisha Karim (Bluepeak Logistics): fit 86, first reply drafted", "people", p.id);
    return { fit: 86, draft_id: id };
  });
  await endRun(run_id, `Sample data: ${STORY.length} companies with their mail, meetings and notes, organized the same way real data is.`);
  await writeBrief({ run_id, send: false });
  await db.run(`INSERT INTO settings (key, value) VALUES ('sample', ?::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, JSON.stringify({ run_id, flags }));
  return { ok: true, companies: STORY.length, run_id };
}

export async function clearSample() {
  const ids = (await db.all(`SELECT id FROM runs WHERE job = 'sample'`)).map((r) => r.id);
  if (!ids.length) return { ok: true, removed: 0 };
  let removed = 0;
  for (const [t, col] of [["drafts", "run_id"], ["asks", "run_id"], ["tasks", "run_id"], ["signals", "run_id"], ["field_history", "run_id"], ["playbooks", "run_id"], ["ledger", "run_id"], ["run_steps", "run_id"], ["activities", "created_run"], ["deals", "created_run"], ["people", "created_run"], ["companies", "created_run"]])
    removed += (await db.run(`DELETE FROM ${t} WHERE ${col} = ANY(?::int[])`, ids)).changes;
  await db.run(`DELETE FROM work_items WHERE (tbl = 'deals' AND rec_id NOT IN (SELECT id FROM deals)) OR (tbl = 'people' AND rec_id NOT IN (SELECT id FROM people)) OR (tbl = 'companies' AND rec_id NOT IN (SELECT id FROM companies)) OR (tbl = 'activities' AND rec_id NOT IN (SELECT id FROM activities)) OR run_id = ANY(?::int[])`, ids);
  await db.run(`DELETE FROM field_locks WHERE (tbl = 'deals' AND rec_id NOT IN (SELECT id FROM deals)) OR (tbl = 'people' AND rec_id NOT IN (SELECT id FROM people)) OR (tbl = 'companies' AND rec_id NOT IN (SELECT id FROM companies))`);
  await db.run(`DELETE FROM briefs WHERE day = CURRENT_DATE`);
  await db.run(`DELETE FROM runs WHERE id = ANY(?::int[])`, ids);
  const flags = (await db.one(`SELECT value FROM settings WHERE key = 'sample'`))?.value?.flags || {};
  const s = await db.settings();
  if (flags.company && s.company.name === SELLER.name) await db.saveSettings({ company: { name: "", domain: "", pitch: "" } });
  if (flags.outcomes) {
    const now = await db.all(`SELECT key, label, target, unit FROM outcomes WHERE active ORDER BY key`);
    const mine = [...SAMPLE_OUTCOMES].sort((a, b) => a.key.localeCompare(b.key));
    const same = now.length === mine.length && now.every((o, i) => o.key === mine[i].key && o.label === mine[i].label && Number(o.target) === mine[i].target);
    if (same) { await db.run(`DELETE FROM outcomes`); await db.saveSettings({ setup: { ...(await db.settings()).setup, outcomes: false } }); }
  }
  if (flags.budget && Number((await db.settings()).budget.monthly_usd) === SAMPLE_BUDGET) await db.saveSettings({ budget: { ...(await db.settings()).budget, monthly_usd: 0 }, setup: { ...(await db.settings()).setup, budget: false } });
  await db.run(`DELETE FROM settings WHERE key = 'sample'`);
  return { ok: true, removed };
}
