// Places for the USA bubble map. City → lat/lng through one Haiku call per 80 cities (cached in the
// geo table, so each city is paid for once); a state centroid is the fallback.
import * as db from "./db.mjs";
import { chatJson, FAST } from "./tools.mjs";

export const STATES = {
  AL: ["Alabama", 32.8, -86.8], AK: ["Alaska", 61.4, -152.3], AZ: ["Arizona", 34.2, -111.7], AR: ["Arkansas", 34.9, -92.4],
  CA: ["California", 37.2, -119.5], CO: ["Colorado", 39.0, -105.5], CT: ["Connecticut", 41.6, -72.7], DE: ["Delaware", 39.0, -75.5],
  DC: ["District of Columbia", 38.9, -77.0], FL: ["Florida", 28.6, -82.4], GA: ["Georgia", 32.7, -83.4], HI: ["Hawaii", 20.8, -156.3],
  ID: ["Idaho", 44.4, -114.6], IL: ["Illinois", 40.0, -89.2], IN: ["Indiana", 39.9, -86.3], IA: ["Iowa", 42.1, -93.5],
  KS: ["Kansas", 38.5, -98.4], KY: ["Kentucky", 37.5, -85.3], LA: ["Louisiana", 31.1, -92.0], ME: ["Maine", 45.4, -69.2],
  MD: ["Maryland", 39.0, -76.8], MA: ["Massachusetts", 42.3, -71.8], MI: ["Michigan", 44.3, -85.4], MN: ["Minnesota", 46.3, -94.3],
  MS: ["Mississippi", 32.7, -89.7], MO: ["Missouri", 38.4, -92.5], MT: ["Montana", 47.0, -109.6], NE: ["Nebraska", 41.5, -99.8],
  NV: ["Nevada", 39.3, -116.6], NH: ["New Hampshire", 43.7, -71.6], NJ: ["New Jersey", 40.2, -74.7], NM: ["New Mexico", 34.4, -106.1],
  NY: ["New York", 42.9, -75.5], NC: ["North Carolina", 35.6, -79.4], ND: ["North Dakota", 47.5, -100.5], OH: ["Ohio", 40.3, -82.8],
  OK: ["Oklahoma", 35.6, -97.5], OR: ["Oregon", 43.9, -120.6], PA: ["Pennsylvania", 40.9, -77.8], RI: ["Rhode Island", 41.7, -71.5],
  SC: ["South Carolina", 33.9, -80.9], SD: ["South Dakota", 44.4, -100.2], TN: ["Tennessee", 35.9, -86.4], TX: ["Texas", 31.5, -99.3],
  UT: ["Utah", 39.3, -111.7], VT: ["Vermont", 44.1, -72.7], VA: ["Virginia", 37.5, -78.9], WA: ["Washington", 47.4, -120.5],
  WV: ["West Virginia", 38.6, -80.6], WI: ["Wisconsin", 44.6, -89.9], WY: ["Wyoming", 43.0, -107.6],
};
const byName = Object.fromEntries(Object.entries(STATES).map(([k, v]) => [v[0].toLowerCase(), k]));
export function stateCode(s) {
  const x = String(s || "").trim();
  if (!x) return null;
  if (STATES[x.toUpperCase()]) return x.toUpperCase();
  return byName[x.toLowerCase()] || null;
}
export const isUS = (c) => !c.country || /^(us|usa|united states( of america)?)$/i.test(String(c.country).trim());
export const placeKey = (c) => { const st = stateCode(c.state); return c.city && st ? `${String(c.city).trim().toLowerCase()}, ${st}` : null; };

// Fill lat/lng on US accounts that have none. Returns credits used.
export async function geocode(ws, { job_id, chat = chatJson } = {}) {
  const rows = await db.all(`SELECT id, company FROM accounts WHERE ws_id = ? AND lat IS NULL`, ws.id);
  const us = rows.filter((r) => isUS(r.company) && stateCode(r.company.state));
  const want = [...new Set(us.map((r) => placeKey(r.company)).filter(Boolean))];
  const have = new Map((want.length ? await db.all(`SELECT * FROM geo WHERE place = ANY(?::text[])`, want) : []).map((g) => [g.place, g]));
  const missing = want.filter((p) => !have.has(p));
  let credits = 0;
  for (let i = 0; i < missing.length; i += 80) {
    const batch = missing.slice(i, i + 80);
    try {
      const { data, credits: c } = await chat({ model: FAST, maxTokens: 4000, system: "You are a geocoder for US cities.",
        prompt: `Give the latitude and longitude of each US city (2 decimals). Unknown → null. Return {"places":[{"i":<n>,"lat":<num>,"lng":<num>}]}.\n\n${batch.map((p, k) => `${k}. ${p}`).join("\n")}` });
      credits += c;
      for (const x of data.places || []) {
        const p = batch[x.i];
        const st = STATES[p?.split(", ")[1]];
        // Reject answers far from the state's centroid (bad geocodes).
        if (!p || !Number.isFinite(x.lat) || !Number.isFinite(x.lng) || !st || Math.abs(x.lat - st[1]) > 12 || Math.abs(x.lng - st[2]) > 20) continue;
        await db.run(`INSERT INTO geo (place, lat, lng) VALUES (?,?,?) ON CONFLICT (place) DO NOTHING`, p, x.lat, x.lng);
        have.set(p, { place: p, lat: x.lat, lng: x.lng });
      }
    } catch (e) { console.error("geocode:", e.message); }
  }
  await db.spend({ ws_id: ws.id, job_id, what: "geocode (LLM)", credits });
  for (const r of us) {
    const g = have.get(placeKey(r.company));
    const st = STATES[stateCode(r.company.state)];
    const [lat, lng] = g ? [g.lat, g.lng] : [st[1], st[2]];
    await db.update("accounts", r.id, { lat, lng });
  }
  return credits;
}
