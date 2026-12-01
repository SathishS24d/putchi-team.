import { createClient } from "jsr:@supabase/supabase-js@2";

// Replaces the n8n "AI Sales Plan" and "Call Transcribe & Insights" workflows.
// Same request/response contract: sales-ai and cs-ai POST here with x-putchi-key, we answer at once,
// do the work in the background, then POST the result back to them with x-ai-key.
const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const BASE = "https://tnnfzwzwpunjpjqtxpbf.supabase.co/functions/v1/";
const J = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
async function secret(k: string) { const { data } = await admin.from("app_secrets").select("value").eq("key", k).maybeSingle(); return data?.value as string | undefined; }
async function setting(k: string, d = "") { const { data } = await admin.from("app_settings").select("value").eq("key", k).maybeSingle(); return (data?.value as string) || d; }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function llm(instructions: string, input: string, maxTokens = 8000): Promise<string> {
  const key = await secret("openai_key");
  if (!key) throw new Error("OpenAI key missing");
  const model = await setting("aiworker_model", await setting("aiteam_model", "gpt-5-mini"));
  const body: any = { model, instructions, input, max_output_tokens: maxTokens, text: { format: { type: "json_object" } } };
  if (/^(gpt-5|o\d)/.test(model)) body.reasoning = { effort: "low" };
  let last = "";
  for (let a = 0; a < 3; a++) {
    const r = await fetch("https://api.openai.com/v1/responses", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + key }, body: JSON.stringify(body), signal: AbortSignal.timeout(120000) });
    const j = await r.json().catch(() => ({}));
    if (r.status === 429 || r.status >= 500) { last = j?.error?.message || ("OpenAI " + r.status); await sleep(2500 * (a + 1)); continue; }
    if (!r.ok) throw new Error(j?.error?.message || ("OpenAI " + r.status));
    let t = ""; for (const x of j.output || []) if (x.type === "message") for (const c of x.content || []) if (c.type === "output_text") t += c.text || "";
    return t;
  }
  throw new Error("AI busy: " + last.slice(0, 120));
}
function parseJSON(t: string) { t = String(t || "").replace(/```json|```/g, ""); const a = t.indexOf("{"), b = t.lastIndexOf("}"); return JSON.parse(t.slice(a, b + 1)); }

async function transcribe(buf: Uint8Array, name: string, mime: string, lang?: string) {
  const key = await secret("openai_key");
  const fd = new FormData();
  fd.append("file", new Blob([buf], { type: mime }), name);
  fd.append("model", await setting("aiworker_stt_model", "whisper-1"));
  fd.append("temperature", "0");
  if (lang) fd.append("language", lang);
  const r = await fetch("https://api.openai.com/v1/audio/transcriptions", { method: "POST", headers: { Authorization: "Bearer " + key }, body: fd, signal: AbortSignal.timeout(110000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j?.error?.message || ("transcribe " + r.status));
  return String(j.text || "").trim();
}

/* ---------------- SALES PLAN ---------------- */
const SALES_SYS = `You are a senior e-commerce growth strategist for Indian D2C fashion brands. You analyse a Shopify store's real sales data and write a practical, numbers-based sales plan for the founder.

Rules:
- Use ONLY the data given. Quote real numbers in INR using lakh/k formatting (₹3.6L, ₹45k). Never invent metrics you were not given (no website traffic or conversion rate).
- Account for Indian seasonality (Diwali/festive Oct-Nov, wedding season Nov-Feb, Pongal mid-Jan, end-of-season sales) and remember the current month is partial.
- Be specific to maternity / feeding wear and mom-and-kid twinning products when suggesting offers, bundles and content.
- Targets must be realistic: base them on recent daily run-rate and trend, then give safe / target / stretch.
- If ad data looks like a test entry or is tiny, mention it under data_gaps instead of drawing conclusions.
- Short, plain English sentences a busy founder can act on today.

OUTPUT: return ONLY one valid JSON object with these keys:
- headline: string, one-line diagnosis
- summary: string, 3-4 sentences
- health: array of 4-6 objects with keys label, value, status (good, warn or bad), note
- targets: object with keys this_month (object: amount number in rupees, rationale string), next_month (object: label like 'December 2026', safe number, target number, stretch number, rationale string), daily_needed (number, rupees per day needed for the rest of this month)
- weekly_plan: array of exactly 4 objects (next 4 weeks starting today) with keys week (e.g. '22-28 Nov'), focus, target (number), actions (array of 2-4 strings)
- actions: array of 6-8 objects ordered by priority with keys priority (high, medium or low), title, detail, impact, owner (Founder, Marketing or Ops)
- product_focus: array of 3-5 objects with keys product, why, action
- marketing: array of 3-5 objects with keys channel, plan
- risks: array of strings
- data_gaps: array of strings`;
function yamlish(v: any, ind = 0): string {
  const pad = "  ".repeat(ind);
  if (v === null || v === undefined) return "none";
  if (Array.isArray(v)) { if (!v.length) return "none"; if (v.every((x) => x === null || typeof x !== "object")) return v.join(", ");
    return "\n" + v.map((x) => pad + "- " + (typeof x === "object" ? Object.entries(x).map(([k, val]) => k + ": " + (val === null ? "-" : String(val))).join(" | ") : String(x))).join("\n"); }
  if (typeof v === "object") return "\n" + Object.entries(v).map(([k, val]) => pad + k + ": " + yamlish(val, ind + 1)).join("\n");
  return String(v);
}
async function salesJob(b: any) {
  let report = null, error = null;
  try { report = parseJSON(await llm(SALES_SYS, "STORE DATA:\n" + yamlish(b.context || {}) + "\n\nFOUNDER NOTE: " + String(b.note || "none") + "\n\nAnalyse this and return the sales plan as one JSON object, exactly as described in your instructions.")); }
  catch (e) { error = "Could not write the plan: " + String((e as Error).message).slice(0, 200); }
  await fetch(BASE + "sales-ai", { method: "POST", headers: { "Content-Type": "application/json", "x-ai-key": (await secret("ai_hook_key")) || "" }, body: JSON.stringify({ job: b.job, report, error }) });
}

/* ---------------- CALL ANALYSIS ---------------- */
const CALL_SYS = `You analyse customer phone calls for The Putchi, an Indian maternity and baby clothing brand in Chennai. Calls are recovery calls to customers who left items in their cart, or support calls about orders. Most calls are in Tamil or Tanglish (Tamil mixed with English words), sometimes English, Hindi, Telugu, Malayalam or Kannada.
You get TWO speech-recognition versions of the same call. Version A used auto language detection and is usually right for English words but may garble Tamil or wrongly output another language or script. Version B was forced to Tamil and is usually right for Tamil words but may garble English words. Both contain recognition errors. Compare them line by line and reconstruct what was really said. Use shop context to fix mistakes: words like Putchi, maternity dress, feeding dress, nursing, kurti, nighty, top, frock, baby set, size S M L XL XXL, COD, cash on delivery, prepaid, UPI, GPay, offer, discount, coupon, delivery, courier, tracking, exchange, return, refund, order, cart, website, WhatsApp, rupees amounts. Common Tamil phrases: naalaiku = tomorrow, saayangalam = evening, kaalaiyila = morning, madhiyam = afternoon, raathiri = night, apram = later, order panren = I will order, yosichu solren = I will think and tell, call pannunga = please call, vendam = do not want, size sariya illa = size not fitting. Never invent words; if a part is truly unclear write [unclear].
If the customer gives any time commitment (for example 'I will order by evening', 'call me tomorrow 11 o clock', 'after salary on 1st'), convert it to an exact date-time in India time (+05:30) based on the call time. Evening = 18:00, morning = 10:00, afternoon = 14:00, night = 20:00, tomorrow = next day; if only a day is given use 11:00.
OUTPUT: return ONLY one valid JSON object with keys:
- language: main language spoken (e.g. Tamil, Tanglish, English)
- transcript_original: the corrected conversation as actually spoken, in the original language (Tamil words in Tamil script, English words in English), one line per turn starting with 'Agent:' or 'Customer:'
- transcript_en: the same conversation translated to clear English, same 'Agent:' / 'Customer:' lines
- summary: 1-2 sentence summary in English
- intent: one of will_order, ordered_already, interested, thinking, callback, price_concern, size_query, delivery_query, complaint, not_interested, wrong_number, no_conversation
- promise: what the customer committed to, translated to English (empty string if none)
- follow_up_at: ISO date-time with +05:30 when the team should call/check again, or empty string
- order_likelihood: number 0-100
- sentiment: positive, neutral or negative
- issue: object with keys has_issue (true/false), category (delivery, exchange_size, return_refund, quality, payment, order_status, product_query, other), subject (short)
- key_points: array of short strings
- next_action: one clear instruction for the support person
- agent_feedback: one short tip on how the agent handled the call
- confidence: number 0-100 for how sure you are of the transcript`;
async function callJob(b: any) {
  const out: any = { call_id: b.call_id, transcript: null, ai: null, error: null };
  try {
    const okExt = ["flac", "mp3", "mp4", "mpeg", "mpga", "m4a", "ogg", "wav", "webm"];
    let ext = String(b.ext || "mp3").toLowerCase(), mime = b.mime || "audio/mpeg";
    if (!okExt.includes(ext)) { ext = ext === "aac" ? "mp3" : "m4a"; mime = ext === "mp3" ? "audio/mpeg" : "audio/mp4"; }
    const r = await fetch(b.url, { signal: AbortSignal.timeout(60000) });
    if (!r.ok) throw new Error("Could not download the recording");
    const buf = new Uint8Array(await r.arrayBuffer());
    const [A, T] = await Promise.allSettled([transcribe(buf, "call." + ext, mime), transcribe(buf, "call." + ext, mime, "ta")]);
    const ta = A.status === "fulfilled" ? A.value : "", tt = T.status === "fulfilled" ? T.value : "";
    if (!ta && !tt) { const e = A.status === "rejected" ? A.reason : T.status === "rejected" ? T.reason : null; throw new Error(e ? "Transcription failed: " + String(e.message || e).slice(0, 200) : "No speech found in the recording"); }
    out.transcript = tt || ta;
    const ctx = ["Customer: " + (b.customer || "unknown"), "Call reason: " + (b.reason || "support call"), "Cart / products: " + (b.items || "n/a"), "Call time (IST): " + (b.call_time || ""), "Call length seconds: " + (b.duration || ""), "Agent notes: " + (b.notes || "none")].join("\n");
    const tx = "VERSION A - auto language detection (better for English words):\n" + (ta || "(empty)") + "\n\nVERSION B - Tamil mode (better for Tamil words):\n" + (tt || "(empty)");
    try { const ai = parseJSON(await llm(CALL_SYS, "CALL DETAILS:\n" + ctx + "\n\nTWO MACHINE TRANSCRIPTS OF THE SAME CALL (Tamil, Tanglish, English or mixed):\n" + tx + "\n\nReturn the analysis JSON now.")); out.ai = ai; if (ai?.transcript_original) out.transcript = ai.transcript_original; }
    catch (_) { out.error = "Could not analyse this call"; }
  } catch (e) { out.error = String((e as Error).message || e).slice(0, 300); }
  await fetch(BASE + "cs-ai", { method: "POST", headers: { "Content-Type": "application/json", "x-ai-key": (await secret("call_ai_key")) || "" }, body: JSON.stringify(out) });
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return J({ ok: true });
  const k = req.headers.get("x-putchi-key") || "";
  const b = await req.json().catch(() => ({}));
  const [hk, ck] = await Promise.all([secret("ai_hook_key"), secret("call_ai_key")]);
  let job: Promise<void> | null = null;
  if (hk && k === hk && b.job) job = salesJob(b);
  else if (ck && k === ck && b.call_id) job = callJob(b);
  else return J({ error: "bad key" }, 401);
  // @ts-ignore EdgeRuntime is provided by Supabase
  EdgeRuntime.waitUntil(job.catch((e) => console.error("ai-worker", e)));
  return J({ ok: true, message: "Workflow got started." });
});
