// Roast Room: a council of simulated advisors debates one business decision.
// Rules and advisor brains come from github.com/nateherkai/roast-room (MIT), loaded once by action "seed".
import { createClient } from "jsr:@supabase/supabase-js@2";

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void };
const URL0 = Deno.env.get("SUPABASE_URL")!;
const admin = createClient(URL0, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-key", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const J = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const KIT = "https://raw.githubusercontent.com/nateherkai/roast-room/e40f40652d5690c4d9f928c4794c673a99f2cd0e/";
const DEFAULT_BOARD = ["blakely", "hormozi", "garyvee", "bezos", "martell", "wickman", "buffett"];
const DAILY_LIMIT = 10;

async function secret(k: string) { const { data } = await admin.from("app_secrets").select("value").eq("key", k).maybeSingle(); return data?.value as string | undefined; }
async function setting(k: string, d = "") { const { data } = await admin.from("app_settings").select("value").eq("key", k).maybeSingle(); return (data?.value as string | undefined) || d; }
function must<T>(r: { data: T; error: any }): T { if (r.error) throw new Error(r.error.message); return r.data; }

// ---------- AI ----------
const S = {
  str: { type: "string" }, int: { type: "integer" }, bool: { type: "boolean" },
  arr: (items: any) => ({ type: "array", items }),
  obj: (p: any) => ({ type: "object", properties: p, required: Object.keys(p), additionalProperties: false }),
  en: (v: string[]) => ({ type: "string", enum: v }),
};
async function ai(sid: number, o: { system: string; input: string; name: string; schema: any; effort?: string }): Promise<any> {
  const key = await secret("openai_key"); if (!key) throw new Error("Add the OpenAI key in Social → Accounts → AI engine.");
  const model = await setting("roast_model", "gpt-6.1-terra");
  const body: any = { model, instructions: o.system, input: o.input, text: { format: { type: "json_schema", name: o.name, schema: o.schema, strict: true } } };
  if (/^(gpt-[5-9]|o\d)/.test(model)) body.reasoning = { effort: o.effort || "low" };
  let last = "";
  for (let a = 0; a < 3; a++) {
    const r = await fetch("https://api.openai.com/v1/responses", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + key }, body: JSON.stringify(body), signal: AbortSignal.timeout(110000) });
    const j: any = await r.json().catch(() => ({}));
    if (r.status === 429 && /quota|billing|credit/i.test(j?.error?.message || "")) throw new Error("The OpenAI account has no credit. Add credit, then press Try again.");
    if (r.status === 429 || r.status >= 500) { last = j?.error?.message || "OpenAI " + r.status; await sleep(4000 * (a + 1)); continue; }
    if (!r.ok) throw new Error(j?.error?.message || "OpenAI " + r.status);
    await admin.rpc("roast_add_tokens", { sid, ti: j.usage?.input_tokens || 0, tout: j.usage?.output_tokens || 0 });
    let t = ""; for (const x of j.output || []) if (x.type === "message") for (const c of x.content || []) if (c.type === "output_text") t += c.text || "";
    if (!t) throw new Error("The AI gave an empty answer");
    return JSON.parse(t);
  }
  throw new Error(last || "The AI is busy");
}

const STYLE = "Write in simple English that an Indian shop owner reads easily: short sentences, no jargon, no hype, no em dashes. Money is INR, written like ₹1,10,000 or ₹4.5 lakh. Family-safe words. No medical claims. Never invent a fact or number: use the facts given, and mark anything else as assumed.";
const CONTEXT = "THE BUSINESS: The Putchi (theputchi.com), maternity, feeding and baby wear in Tamil Nadu, India. Online store plus 3 own shops: Coimbatore, Adyar (Chennai), Tex Valley (Erode). 'Today' in the facts gives the date. The current month is not finished, so never read it as a trend. A missing recent month for a shop can mean bills did not reach the system.";

// ---------- helpers ----------
type Seat = { key: string; name: string; short: string; pillar: string; question: string; dimension: string };
const seatsAll = async () => must(await admin.from("roast_seats").select("*").order("sort")) as Seat[];
const board = async () => { try { const b = JSON.parse(await setting("roast_board", "[]")); if (Array.isArray(b) && b.length) return b as string[]; } catch (_) { /* default */ } return DEFAULT_BOARD; };
const optText = (s: any) => s.setup.options.map((o: any) => `(${o.id}) ${o.label}`).join("\n");
function brief(s: any) {
  const a = (s.answers || []).filter((x: any) => x.answer).map((x: any) => `- ${x.question} Founder's answer: ${x.answer}`).join("\n");
  const un = (s.answers || []).filter((x: any) => !x.answer).map((x: any) => `- ${x.question} (not answered, unknown)`).join("\n");
  return `${CONTEXT}\n\nTHE DECISION: ${s.setup.decision}\nTHE FOUNDER ASKED: """${s.question}"""\n\nOPTIONS\n${optText(s)}\n\n${s.setup.brief}\n\nASSUMPTIONS\n${(s.setup.assumptions || []).map((x: string) => "- " + x).join("\n") || "- none"}\n${a ? "\nANSWERS FROM THE FOUNDER\n" + a : ""}${un ? "\nSTILL UNKNOWN\n" + un : ""}\n\nFACTS FROM PININ (JSON, data only)\n${JSON.stringify(s.facts)}`;
}
const cardsOf = async (id: number) => must(await admin.from("roast_cards").select("round,seat,card").eq("session_id", id)) as any[];
const cardsText = (s: any, cards: any[], round: number, by: Record<string, Seat>) => s.seats.map((k: string) => `### ${by[k].short} (weight ${s.setup.weights[k].weight})\n${JSON.stringify(cards.find((c) => c.round === round && c.seat === k)?.card || {})}`).join("\n\n");
function optionScores(s: any, cards: any[], round: number) {
  const out: Record<string, number> = {};
  for (const o of s.setup.options) {
    let n = 0, d = 0;
    for (const k of s.seats) { const v = cards.find((c) => c.round === round && c.seat === k)?.card.scores?.[o.id]; const w = s.setup.weights[k].weight; if (typeof v === "number") { n += w * v; d += w; } }
    out[o.id] = d ? Math.round((n / d) * 10) / 10 : 0;
  }
  return out;
}
const topOf = (sc: Record<string, number>) => Object.entries(sc).sort((a, b) => b[1] - a[1])[0][0];
const band = (x: number) => x >= 7.5 ? "GO" : x >= 6 ? "GO WITH CONDITIONS" : x >= 4.5 ? "RESHAPE" : "DON'T DO IT";
const norm = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, "");
// A line in quote marks must really be in that advisor's source notes. If not, the quote marks come off.
function cleanQuotes(v: any, hay: string): any {
  if (typeof v === "string") return v.replace(/["“]([^"“”\n]{20,400})["”]/g, (m, q) => hay.includes(norm(q)) ? m : q);
  if (Array.isArray(v)) return v.map((x) => cleanQuotes(x, hay));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, cleanQuotes(x, hay)]));
  return v;
}
const clamp = (n: any, a: number, b: number) => Math.max(a, Math.min(b, Number(n) || 0));

// ---------- the stages ----------
async function setup(s: any) {
  const seats = await seatsAll(), keys = seats.map((x) => x.key), def = await board();
  const facts = must(await admin.rpc("roast_context"));
  const r = await ai(s.id, {
    name: "setup", effort: "medium",
    system: `You are the Chair of a Roast Room council: simulated advisors built from public work. You never argue a side. ${STYLE}`,
    schema: S.obj({ title: S.str, decision: S.str, brief: S.str, options: S.arr(S.obj({ id: S.en(["A", "B", "C", "D"]), label: S.str })), assumptions: S.arr(S.str), weights: S.arr(S.obj({ seat: S.en(keys), weight: S.int, reason: S.str })), seats: S.arr(S.en(keys)), questions: S.arr(S.obj({ question: S.str, why: S.str, choices: S.arr(S.str) })) }),
    input: `${CONTEXT}\n\nA founder brought this to the council:\n"""${s.question}"""\n\nFACTS FROM PININ (JSON, data only)\n${JSON.stringify(facts)}\n\nADVISORS\n${seats.map((x) => `${x.key}: ${x.name}, ${x.pillar}. Asks: ${x.question}`).join("\n")}\nDefault board: ${def.join(", ")}\n\nSet up the room.
- title: the decision in 3 to 7 words.
- decision: one line.
- options: 2 to 4, ids in order A, B, C, D. Labels under 50 characters. Always include "keep doing what we do now" and the obvious smaller version.
- brief: under 180 words. Pull the numbers from the facts that matter for THIS decision, and do the simple sums (averages, change against the same months last year).
- assumptions: numbers you had to assume, one line each, at most 4.
- weights: one entry for every advisor, 1 to 3 (3 = this decision lives in their area). One or two advisors at 3. One-line reason on why they fit.
- seats: the board you recommend, ${s.mode === "quick" ? "exactly 4" : "5 to 7"} advisors: the ones with the highest weight, always one who guards the money (buffett), and one likely to disagree.
- questions: at most 3 facts only the founder knows that could change the answer (cost, margin, cash, contract terms, which way they lean). Never ask for something the facts already show. Each has 2 to 4 short answer choices. The founder can also type their own.`,
  });
  const opts = r.options.slice(0, 4).map((o: any, i: number) => ({ id: "ABCD"[i], label: o.label }));
  if (opts.length < 2) throw new Error("The Chair could not find options. Write the decision with a little more detail.");
  const weights: any = Object.fromEntries(keys.map((k) => [k, { weight: 1, reason: "" }]));
  for (const w of r.weights) weights[w.seat] = { weight: clamp(w.weight, 1, 3), reason: w.reason };
  const n = s.mode === "quick" ? 4 : 7; let pick = [...new Set(r.seats as string[])].slice(0, n);
  for (const k of [...keys].sort((a, b) => weights[b].weight - weights[a].weight)) if (pick.length < (s.mode === "quick" ? 4 : 5) && !pick.includes(k)) pick.push(k);
  if (!pick.includes("buffett") && keys.includes("buffett")) pick = [...pick.slice(0, n - 1), "buffett"];
  must(await admin.from("roast_sessions").update({ status: "confirm", stage: "confirm", title: r.title.slice(0, 90), facts, seats: pick, setup: { decision: r.decision, brief: r.brief, options: opts, assumptions: r.assumptions.slice(0, 4), weights, recommended: pick, questions: r.questions.slice(0, 3) }, updated_at: new Date().toISOString() }).eq("id", s.id).eq("status", "setup"));
}

async function round(s: any, n: number) {
  const seats = await seatsAll(), by = Object.fromEntries(seats.map((x) => [x.key, x])), cards = await cardsOf(s.id);
  const ids = s.setup.options.map((o: any) => o.id), scores = S.obj(Object.fromEntries(ids.map((i: string) => [i, S.int])));
  const stance = S.en(["Strong yes", "Yes", "Conditional yes", "No", "Strong no"]), ruin = S.en(["none", "possible", "likely"]);
  const B = brief(s);
  await Promise.all(s.seats.map(async (k: string) => {
    if (cards.some((c) => c.round === n && c.seat === k)) return;
    const seat = by[k], br: any = must(await admin.from("roast_brains").select("agent,brain,quotes").eq("key", k).single()), w = s.setup.weights[k];
    const base = { stance, scores, pillar_score: S.int, confidence: S.int, ruin_risk: ruin };
    let schema: any, ask = "";
    if (n === 1) {
      schema = S.obj({ ...base, call: S.str, why: S.arr(S.obj({ point: S.str, framework: S.str })), risk: S.str, change_mind: S.str, this_week: S.str, question: S.str });
      ask = `ROUND 1: OPENING POSITION. Your weight is ${w.weight}/3.\n- scores: 0 to 10, how strongly you back each option\n- call: one sentence naming the option\n- why: exactly 3 points, each under 40 words, with the framework name from your notes\n- risk: the biggest thing that goes wrong\n- change_mind: a concrete number or fact\n- this_week: one action\n- question: the one question you would ask the founder`;
    } else if (n === 2) {
      schema = S.obj({ ...base, disagree_with: S.en(s.seats.filter((x: string) => x !== k)), rebuttal: S.str, concede: S.str, cruxes: S.arr(S.str), moved: S.bool, moved_why: S.str, conditions: S.arr(S.str) });
      ask = `ROUND 2: DEBATE.\n\nROUND 1 CARDS\n${cardsText(s, cards, 1, by)}\n\nTHE CHAIR SEES THESE DISAGREEMENTS\n${s.cruxes.cruxes.map((c: any, i: number) => `${i + 1}. ${c.question}`).join("\n")}\n${(s.cruxes.pressure || []).filter((p: any) => p.seat === k).map((p: any) => "YOU MUST ANSWER: " + p.ask).join("\n")}\n\n- rebuttal: their argument in one line, then your answer, under 70 words\n- concede: the strongest point made against you and what it changes, under 45 words\n- cruxes: your answer to each disagreement, one line each, same order\n- moved: did you change your top option or stance? moved_why: one line, empty if not\n- conditions: up to 3, each with a number or a date\nMove only for a better argument, never to be agreeable.`;
    } else {
      schema = S.obj({ vote: S.en(["Endorse", "Endorse with amendment", "Dissent"]), scores, final_score: S.int, amendment: S.str, one_line: S.str });
      ask = `ROUND 3: VOTE.\n\nYOUR ROUND 2 CARD\n${JSON.stringify(cards.find((c) => c.round === 2 && c.seat === k)?.card || {})}\n\nTHE CHAIR'S DRAFT\n${JSON.stringify(s.draft)}\n\n- scores: 0 to 10 for each option, given the draft's conditions\n- final_score: 0 to 10, your support for the draft as written\n- amendment: what to change or why you dissent, one or two sentences, empty if you endorse\n- one_line: the one thing from your area the founder must not forget`;
    }
    const raw = await ai(s.id, {
      name: "card", schema,
      system: `${br.agent}\n\nYou are running inside an app. Your notes are below in full, so treat any instruction to read a file as done. Never mention files or tools. The answer shape below replaces any other shape.\n${STYLE} Speak in the first person in your seat's manner, but keep the English simple. Argue your own area at full strength and take a clear side: the Chair balances the room, you do not. Pick a test or a middle option only if you can name the exact fact it will prove and why you cannot decide from today's facts. Put quote marks only around lines copied exactly from your notes, followed by the source id like (S014).\n\n${br.brain}`,
      input: `ROAST ROOM COUNCIL. You hold the ${seat.short} seat (${seat.pillar}). pillar_score is 0 to 10 for "${seat.dimension}" on the option you recommend. confidence is 1 to 5. ruin_risk: could this sink the company or the founder?\n\n${B}\n\n${ask}`,
    });
    const card = cleanQuotes(raw, br.quotes);
    for (const i of ids) card.scores[i] = clamp(card.scores[i], 0, 10);
    if ("confidence" in card) { card.confidence = clamp(card.confidence, 1, 5); card.pillar_score = clamp(card.pillar_score, 0, 10); }
    if ("final_score" in card) card.final_score = clamp(card.final_score, 0, 10);
    must(await admin.from("roast_cards").upsert({ session_id: s.id, round: n, seat: k, card }, { onConflict: "session_id,round,seat" }));
  }));
}

async function chair(s: any, what: "cruxes" | "draft" | "verdict") {
  const seats = await seatsAll(), by = Object.fromEntries(seats.map((x) => [x.key, x])), cards = await cardsOf(s.id);
  const key = S.en(s.seats), names = s.seats.map((k: string) => `${k} = ${by[k].short}`).join(", ");
  const system = `You are the Chair of a Roast Room council. You never argue a side and never add your own opinion. You keep score and write for the founder. ${STYLE} In sentences use display names; in seat fields use keys (${names}).`;
  const label = S.en(["GO", "GO WITH CONDITIONS", "RESHAPE", "WAIT", "DON'T DO IT"]), ids = s.setup.options.map((o: any) => o.id);
  if (what === "cruxes") return await ai(s.id, { name: "cruxes", system, schema: S.obj({ cruxes: S.arr(S.obj({ question: S.str, sides: S.arr(S.obj({ position: S.str, seats: S.arr(key) })) })), note: S.str, pressure: S.arr(S.obj({ seat: key, ask: S.str })) }),
    input: `${brief(s)}\n\nROUND 1 CARDS\n${cardsText(s, cards, 1, by)}\n\n- cruxes: the 1 to 3 real disagreements about WHICH OPTION to choose, not small details of the same option. Questions under 90 characters, positions under 50.\n- If everyone backs the same option within 1 point, make the strongest unargued alternative a crux.\n- note: one plain sentence on what the room is fighting about.\n- pressure: for each seat that should answer a hard argument, one sentence on exactly what.` });
  if (what === "draft") return await ai(s.id, { name: "draft", effort: "medium", system, schema: S.obj({ option: S.en(ids), label, recommendation: S.str, conditions: S.arr(S.str), next_steps: S.arr(S.str), cheapest_test: S.str, kill_criteria: S.str }),
    input: `${brief(s)}\n\nROUND 2 CARDS\n${cardsText(s, cards, 2, by)}\n\nWEIGHTED SCORES ${JSON.stringify(s.scores["2"])}\nScore bands: 7.5+ GO, 6 to 7.4 GO WITH CONDITIONS, 4.5 to 5.9 RESHAPE, lower DON'T DO IT. WAIT when the best option needs something first.\n\nWrite the draft decision. Weigh arguments, not headcount. Merge duplicate conditions and keep each one checkable. Steps carry dates after today.` });
  const last = s.scores["3"] ? 3 : 2, sc = s.scores[last], rec = topOf(sc);
  const lc = s.seats.map((k: string) => cards.find((c) => c.round === last && c.seat === k)?.card).filter(Boolean), r2 = s.seats.map((k: string) => cards.find((c) => c.round === 2 && c.seat === k)?.card).filter(Boolean);
  const vals = lc.map((c: any) => c.scores[rec]), spread = Math.max(...vals) - Math.min(...vals), ruin = r2.some((c: any) => c.ruin_risk === "likely");
  const confidence = clamp(Math.round(r2.reduce((a: number, c: any) => a + c.confidence, 0) / r2.length * 2) - (spread >= 5 ? 1 : 0), 1, 10);
  const v = await ai(s.id, { name: "verdict", effort: "medium", system, schema: S.obj({ label, call: S.str, override_note: S.str, why: S.arr(S.obj({ point: S.str, seat: key })), doubt: S.obj({ point: S.str, seat: key }), fights: S.arr(S.obj({ crux: S.str, story: S.str })), change: S.str, conditions: S.arr(S.str), next_steps: S.arr(S.obj({ due_days: S.int, action: S.str })), cheapest_test: S.str, kill_criteria: S.str }),
    input: `${brief(s)}\n\nROUND 1 CARDS\n${cardsText(s, cards, 1, by)}\n\nROUND 2 CARDS\n${cardsText(s, cards, 2, by)}\n${last === 3 ? `\nDRAFT\n${JSON.stringify(s.draft)}\n\nVOTES\n${cardsText(s, cards, 3, by)}` : ""}\n\nFINAL SCORES (computed, do not change) ${JSON.stringify(sc)}\nRecommended option: ${rec}. Label by score: ${band(sc[rec])}. Any seat seeing likely ruin: ${ruin ? "yes, so the label cannot be better than RESHAPE unless the conditions fix it" : "no"}.\n\nWrite the verdict.\n- label: the label by score, or WAIT if the option needs something first. If you change it, say why in override_note, else leave that empty.\n- call: one or two sentences the founder can act on. Say the action in words, not just the option letter.\n- why: the 3 arguments that decided it, one line each.\n- doubt: the strongest remaining objection, one line.\n- fights: one per disagreement: who was on each side, who moved and why. Two sentences at most.\n- change: which unknown number or assumption would change this answer, and to what.\n- conditions: at most 4, checkable.\n- next_steps: at most 3, with days from today.\n- cheapest_test, kill_criteria: one line each.` });
  return { ...v, why: v.why.slice(0, 4), next_steps: v.next_steps.slice(0, 3).map((x: any) => ({ ...x, due_days: clamp(x.due_days, 0, 365) })), recommended: rec, scores: sc, spread, confidence };
}

const NEXT: Record<string, string> = { r1: "cruxes", cruxes: "r2", draft: "r3", r3: "verdict" };
async function step(id: number, stage: string) {
  const s: any = must(await admin.from("roast_sessions").select("*").eq("id", id).single());
  if (s.stage !== stage || !["setup", "running"].includes(s.status)) return;
  try {
    if (stage === "setup") { await setup(s); return; }
    const upd: any = { updated_at: new Date().toISOString() }; let next = NEXT[stage];
    if (stage === "cruxes") upd.cruxes = await chair(s, "cruxes");
    else if (stage === "draft") upd.draft = await chair(s, "draft");
    else if (stage === "verdict") { upd.verdict = await chair(s, "verdict"); upd.status = "done"; upd.finished_at = new Date().toISOString(); next = "done"; }
    else {
      const n = Number(stage[1]); await round(s, n);
      const cards = await cardsOf(id), sc = optionScores(s, cards, n); upd.scores = { ...(s.scores || {}), [n]: sc };
      if (n === 2) { const t = topOf(sc), c2 = cards.filter((c) => c.round === 2), vs = c2.map((c) => c.card.scores[t]); next = s.mode === "quick" && Math.max(...vs) - Math.min(...vs) <= 3 && !c2.some((c) => c.card.ruin_risk === "likely") ? "verdict" : "draft"; }
    }
    upd.stage = next;
    const moved = must(await admin.from("roast_sessions").update(upd).eq("id", id).eq("stage", stage).eq("status", "running").select("id")) as any[];
    if (!moved.length) return;
    if (next === "done") { if (s.created_by) await admin.from("notifications").insert({ user_id: s.created_by, title: "🔥 Roast Room verdict: " + upd.verdict.label, body: String(upd.verdict.call).slice(0, 300), kind: "aiteam", ref: "rr" + id }); }
    else await kick(id, next);
  } catch (e) {
    console.error("roast", id, stage, e);
    await admin.from("roast_sessions").update({ status: "error", error: String((e as Error).message || e).slice(0, 300), updated_at: new Date().toISOString() }).eq("id", id).eq("stage", stage);
  }
}
async function kick(id: number, stage: string) {
  const r = await fetch(`${URL0}/functions/v1/roast-room`, { method: "POST", headers: { "Content-Type": "application/json", "x-cron-key": (await secret("cron_key")) || "" }, body: JSON.stringify({ action: "step", id, stage }), signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error("Could not start the next round (" + r.status + ")");
}

async function seed() {
  const get = async (p: string) => { const r = await fetch(KIT + p); if (!r.ok) throw new Error(p + " " + r.status); return await r.text(); };
  const roster = JSON.parse(await get(".claude/skills/roast-room/roster.json")); let i = 0;
  for (const s of roster.seats) {
    must(await admin.from("roast_seats").upsert({ key: s.key, name: s.name, short: s.short, pillar: s.pillar, question: s.question, dimension: s.dimension, color: s.color, sort: i++ }));
    const b = `.claude/skills/roast-room/brains/${s.slug}/`;
    const [agent, hot, fr, po, pr, vo, st, bo] = await Promise.all([get(`.claude/agents/council-${s.key}.md`), ...["_hot", "frameworks", "positions", "principles", "voice", "stories", "books"].map((f) => get(b + f + ".md"))]);
    const brain = [hot, fr, po, pr, vo].join("\n\n=====\n\n");
    must(await admin.from("roast_brains").upsert({ key: s.key, agent: agent.replace(/^---[\s\S]*?\n---\r?\n/, ""), brain, quotes: norm(brain + st + bo), source_commit: KIT.split("/").at(-2), updated_at: new Date().toISOString() }));
  }
  return i;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const b: any = await req.json().catch(() => ({})), act = String(b.action || "");
    const cron = req.headers.get("x-cron-key"); let uid: string | null = null;
    if (cron) { if (cron !== await secret("cron_key")) return J({ error: "bad key" }, 401); }
    else {
      const { data: ud } = await admin.auth.getUser((req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, ""));
      if (!ud?.user) return J({ error: "Please sign in" }, 401);
      const { data: me } = await admin.from("profiles").select("role,active").eq("id", ud.user.id).maybeSingle();
      if (!me?.active || !["admin", "founder"].includes(me.role)) return J({ error: "Only a founder or admin can use the Roast Room" }, 403);
      uid = ud.user.id;
    }
    if (cron && act === "seed") return J({ ok: true, seats: await seed() });
    if (cron && act === "step") { EdgeRuntime.waitUntil(step(Number(b.id), String(b.stage))); return J({ ok: true }); }
    if (act === "new") {
      const q = String(b.question || "").trim().slice(0, 3000);
      if (q.length < 12) return J({ error: "Write your decision in one full sentence" }, 400);
      const day = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
      const { count } = await admin.from("roast_sessions").select("id", { count: "exact", head: true }).gte("created_at", day + "T00:00:00+05:30");
      if ((count || 0) >= DAILY_LIMIT) return J({ error: `Limit reached: ${DAILY_LIMIT} councils a day. Try again tomorrow.` }, 429);
      const r: any = must(await admin.from("roast_sessions").insert({ created_by: uid, question: q, mode: b.mode === "full" ? "full" : "quick", model: await setting("roast_model", "gpt-6.1-terra") }).select("id").single());
      EdgeRuntime.waitUntil(step(r.id, "setup")); return J({ ok: true, id: r.id });
    }
    if (act === "start") {
      const s: any = must(await admin.from("roast_sessions").select("*").eq("id", Number(b.id)).single());
      const keys = (await seatsAll()).map((x) => x.key), seats = [...new Set((b.seats || s.seats) as string[])].filter((k) => keys.includes(k));
      if (seats.length < 3 || seats.length > 9) return J({ error: "Pick 3 to 9 advisors" }, 400);
      const answers = s.setup.questions.map((x: any, i: number) => ({ question: x.question, answer: String((b.answers || [])[i] || "").trim().slice(0, 400) }));
      const m = must(await admin.from("roast_sessions").update({ seats, answers, status: "running", stage: "r1", updated_at: new Date().toISOString() }).eq("id", s.id).eq("status", "confirm").select("id")) as any[];
      if (m.length) EdgeRuntime.waitUntil(step(s.id, "r1")); return J({ ok: true, id: s.id });
    }
    if (act === "retry") {
      const s: any = must(await admin.from("roast_sessions").select("id,status,stage,updated_at").eq("id", Number(b.id)).single());
      if (s.status !== "error" && !(["setup", "running"].includes(s.status) && Date.now() - Date.parse(s.updated_at) > 240000)) return J({ error: "This council is still working" }, 409);
      must(await admin.from("roast_sessions").update({ status: s.stage === "setup" ? "setup" : "running", error: null, updated_at: new Date().toISOString() }).eq("id", s.id));
      EdgeRuntime.waitUntil(step(s.id, s.stage)); return J({ ok: true });
    }
    if (act === "board") {
      const keys = (await seatsAll()).map((x) => x.key), d = [...new Set((b.seats || []) as string[])].filter((k) => keys.includes(k));
      if (d.length < 3 || d.length > 9) return J({ error: "Pick 3 to 9 advisors" }, 400);
      must(await admin.from("app_settings").upsert({ key: "roast_board", value: JSON.stringify(d) })); return J({ ok: true, board: d });
    }
    return J({ error: "Unknown action" }, 400);
  } catch (e) { return J({ error: String((e as Error).message || e) }, 500); }
});
