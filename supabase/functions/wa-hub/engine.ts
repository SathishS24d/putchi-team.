// deno-lint-ignore-file no-explicit-any
// Automation engine: workflows, auto replies, AI intent + agent, basic automations, assignment, jobs, campaigns.
import { admin, ai, addEvent, bump, cfg, contactById, cosine, embed, emit, fill, getTemplate, hmacHex, notify, now, put, sendBot, sendRaw, sendTemplateTo, setting, settingJ, shopifyOrderAction, sleep, waUsers, buildComponents, renderTemplateText, razorpayLink, HUB } from "./core.ts";

// ================= settings =================
const AUTO_DEF = { tz_offset_min: 330, hours: { mon: ["10:00", "20:00"], tue: ["10:00", "20:00"], wed: ["10:00", "20:00"], thu: ["10:00", "20:00"], fri: ["10:00", "20:00"], sat: ["10:00", "20:00"], sun: null }, welcome: { on: false, text: "Hi {first_name}! 👋 Welcome to Putchi. How can we help you today?", mode: "new" }, ooo: { on: false, text: "Hi {first_name}, thanks for your message! We're closed right now and will reply as soon as we're back." }, delayed: { on: false, minutes: 15, text: "Sorry for the wait, {first_name}! Our team will be with you shortly." } };
const CHAT_DEF = { auto_close_hours: 24, bot_pause_hours: 12, assign_mode: "off", csat_on: false, csat_text: "How was your chat with us today?" };
const AI_DEF = { intent_on: false, intent_threshold: 0.75, agent_on: false, agent_type: "support", persona: "You are Putchi's friendly WhatsApp assistant. Putchi sells maternity, feeding and baby wear in India.", instructions: "", lead_fields: [], handoff_keywords: ["agent", "human", "call me", "talk to someone"], max_turns: 12 };
export const getAuto = () => settingJ("wa_auto", AUTO_DEF);
export const getChat = () => settingJ("wa_chat", CHAT_DEF);
export const getAI = () => settingJ("wa_ai", AI_DEF);

function inHours(auto: any, at = new Date()) {
  const t = new Date(at.getTime() + (auto.tz_offset_min ?? 330) * 60000);
  const day = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"][t.getUTCDay()];
  const h = auto.hours?.[day]; if (!h || !h[0]) return false;
  const mins = t.getUTCHours() * 60 + t.getUTCMinutes();
  const p = (s: string) => { const [a, b] = String(s).split(":").map(Number); return a * 60 + (b || 0); };
  return mins >= p(h[0]) && mins < p(h[1]);
}

// ================= inbound pipeline =================
export async function afterInbound(ct: any, x: { type: string; body: string | null; payload: any }, m: any, flags: { isNewContact: boolean; wasClosed: boolean; prevInboundAt: string | null }) {
  // conversation tracking
  const { data: cv } = await admin.from("wa_convs").select("id,msgs_in").eq("contact_id", ct.id).is("closed_at", null).order("id", { ascending: false }).limit(1);
  let conv = cv?.[0]; const newConv = !conv;
  if (!conv) conv = (await admin.from("wa_convs").insert({ contact_id: ct.id, assignee: ct.assignee || null, msgs_in: 1 }).select("id,msgs_in").single()).data;
  else await admin.from("wa_convs").update({ msgs_in: (conv.msgs_in || 0) + 1 }).eq("id", conv.id);
  await emit("message_received", { contact_id: ct.id, phone: ct.phone, type: x.type, text: x.body, wamid: m.id });

  // CSAT reply
  const rid = m.interactive?.button_reply?.id || m.interactive?.list_reply?.id || "";
  if (rid.startsWith("csat:")) { await addEvent(ct.id, "csat", { score: Number(rid.slice(5)) }); await bump("csat_" + rid.slice(5)); await sendBot(ct, { type: "text", text: { body: "Thank you for the feedback! 💚" } }, "csat"); return; }

  // assignment (new chat or reopened)
  if ((newConv || flags.wasClosed) && !ct.assignee) await autoAssign(ct, x, conv.id);

  // delayed-response timer
  const auto = await getAuto();
  if (auto.delayed?.on && newConv) await admin.from("wa_jobs").insert({ kind: "delayed_reply", run_at: new Date(Date.now() + Math.max(1, Number(auto.delayed.minutes) || 15) * 60000).toISOString(), payload: { contact_id: ct.id, conv_id: conv.id }, dedupe: "delay:" + conv.id });

  // bot paused (human took over)?
  if (ct.bot_paused_until && new Date(ct.bot_paused_until) > new Date()) return;
  const text = String(x.body || "").trim();

  try {
    // 1. active workflow session
    if (await continueSession(ct, x, m)) return;
    // 2. commerce: menu selections, carts, address capture
    const com = await import("./commerce.ts");
    if (await com.handleCommerceInbound(ct, x, m)) return;
    // 3. keyword auto replies
    if (text && await matchAutoReply(ct, text)) return;
    // 4. workflow keyword triggers
    if (text && await matchWorkflowTrigger(ct, text)) return;
    // 5. campaign button → workflow
    if (x.type === "button" && await campaignButtonFlow(ct, text, m)) return;
    // 6. AI intent matching
    const aic = await getAI();
    if (text && aic.intent_on && await aiIntent(ct, text, aic)) return;
    // 7. AI agent
    if (text && aic.agent_on && await aiAgent(ct, text, aic)) return;
  } catch (e) { console.error("pipeline", e); }

  // 8. basic automations
  const open = inHours(auto);
  if (!open && auto.ooo?.on && (newConv || flags.wasClosed)) { await sendBot(ct, { type: "text", text: { body: fill(auto.ooo.text, ct) } }, "ooo"); await bump("auto_ooo"); return; }
  const returning = flags.prevInboundAt && Date.now() - new Date(flags.prevInboundAt).getTime() > 24 * 3600e3;
  if (auto.welcome?.on && (flags.isNewContact || (auto.welcome.mode === "new_or_return" && returning))) { await sendBot(ct, { type: "text", text: { body: fill(auto.welcome.text, ct) } }, "welcome"); await bump("auto_welcome"); }
}

// ================= assignment =================
async function autoAssign(ct: any, x: any, convId: number) {
  const text = String(x.body || "").toLowerCase();
  const { data: rules } = await admin.from("wa_assign_rules").select("*").eq("enabled", true).order("priority");
  let pick: string | null = null;
  const { data: lastCamp } = await admin.from("wa_messages").select("campaign_id").eq("contact_id", ct.id).not("campaign_id", "is", null).order("id", { ascending: false }).limit(1);
  for (const r of rules || []) {
    const c = r.cond || {}; const v = String(c.value || "").toLowerCase();
    const ok = c.type === "tag" ? (ct.tags || []).map((t: string) => t.toLowerCase()).includes(v)
      : c.type === "keyword" ? v.split(",").map((s) => s.trim()).filter(Boolean).some((k) => text.includes(k))
      : c.type === "source" ? String(ct.source || "").toLowerCase() === v
      : c.type === "campaign" ? String(lastCamp?.[0]?.campaign_id || "") === v
      : false;
    if (ok && r.assignee) { pick = r.assignee; break; }
  }
  if (!pick) {
    const chat = await getChat();
    if (chat.assign_mode === "round_robin" || chat.assign_mode === "load") {
      const users = await waUsers();
      const { data: st } = await admin.from("wa_agent_status").select("user_id,online");
      const off = new Set((st || []).filter((s: any) => !s.online).map((s: any) => s.user_id));
      const online = users.filter((u) => !off.has(u) && (!chat.agents?.length || chat.agents.includes(u)));
      if (online.length) {
        if (chat.assign_mode === "load") {
          const { data: open } = await admin.from("wa_contacts").select("assignee").eq("status", "open").not("assignee", "is", null);
          const load: Record<string, number> = {}; online.forEach((u) => load[u] = 0); (open || []).forEach((o: any) => { if (o.assignee in load) load[o.assignee]++; });
          pick = online.sort((a, b) => load[a] - load[b])[0];
        } else {
          const last = await setting("wa_rr_last", ""); const i = online.indexOf(last); pick = online[(i + 1) % online.length]; await put("wa_rr_last", pick);
        }
      }
    }
  }
  if (pick) {
    await admin.from("wa_contacts").update({ assignee: pick }).eq("id", ct.id); ct.assignee = pick;
    await admin.from("wa_convs").update({ assignee: pick }).eq("id", convId);
    const { data: p } = await admin.from("profiles").select("name").eq("id", pick).single();
    await admin.from("wa_messages").insert({ contact_id: ct.id, direction: "event", type: "event", body: "Auto-assigned to " + (p?.name || "agent") });
  }
}

// ================= auto replies =================
function norm(s: string) { return s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim(); }
function lev(a: string, b: string) { const m = a.length, n = b.length; if (!m) return n; if (!n) return m; let p = Array.from({ length: n + 1 }, (_, j) => j); for (let i = 1; i <= m; i++) { const c = [i]; for (let j = 1; j <= n; j++) c[j] = Math.min(p[j] + 1, c[j - 1] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); p = c; } return p[n]; }
function kwMatch(text: string, kws: string[], mode: string) {
  const t = norm(text);
  return kws.some((k0) => { const k = norm(k0); if (!k) return false;
    if (mode === "exact") return t === k;
    if (mode === "fuzzy") return t.includes(k) || (t.length <= k.length + 4 && lev(t, k) <= Math.max(1, Math.floor(k.length / 5))) || t.split(" ").some((w) => w.length > 3 && lev(w, k) <= 1);
    return (" " + t + " ").includes(" " + k + " ") || (k.includes(" ") && t.includes(k)); });
}
async function matchAutoReply(ct: any, text: string) {
  const { data: rules } = await admin.from("wa_auto_replies").select("*").eq("enabled", true).order("id");
  if ((await setting("wa_auto_replies_on", "1")) === "0") return false;
  for (const r of rules || []) if (kwMatch(text, r.keywords || [], r.match)) { await runAutoReply(ct, r); return true; }
  return false;
}
export async function runAutoReply(ct: any, r: any) {
  const p = r.payload || {};
  if (r.action === "text") await sendBot(ct, { type: "text", text: { body: fill(p.text || "", ct), preview_url: /https?:/.test(p.text || "") } }, "auto_reply:" + r.id);
  else if (r.action === "media") { const k = ["image", "video", "document", "audio"].includes(p.kind) ? p.kind : "image"; await sendBot(ct, { type: k, [k]: { link: p.url, ...(p.caption && k !== "audio" ? { caption: fill(p.caption, ct) } : {}) } }, "auto_reply:" + r.id); }
  else if (r.action === "template") await sendTemplateTo(ct, p.template, p.lang || null, p.var_map || {}, p.header_media || null, { ctx: { bot: "auto_reply:" + r.id } });
  else if (r.action === "workflow") await startWorkflow(ct, Number(p.workflow_id), {});
  else if (r.action === "assign") { await assignTo(ct, p.assignee, "auto reply"); if (p.text) await sendBot(ct, { type: "text", text: { body: fill(p.text, ct) } }, "auto_reply:" + r.id); }
  await admin.from("wa_auto_replies").update({ sent: (r.sent || 0) + 1 }).eq("id", r.id);
  await bump("auto_reply");
}
async function assignTo(ct: any, uid: string | null, why: string) {
  if (!uid) { const us = await waUsers(); await notify(us, "🙋 Customer needs a person", (ct.name || ct.phone) + " · " + why, "c" + ct.id); return; }
  await admin.from("wa_contacts").update({ assignee: uid, bot_paused_until: new Date(Date.now() + 12 * 3600e3).toISOString() }).eq("id", ct.id);
  const { data: p } = await admin.from("profiles").select("name").eq("id", uid).single();
  await admin.from("wa_messages").insert({ contact_id: ct.id, direction: "event", type: "event", body: "Assigned to " + (p?.name || "agent") + " (" + why + ")" });
  await notify([uid], "💬 WhatsApp chat for you", (ct.name || ct.phone) + " · " + why, "c" + ct.id);
}

// ================= workflows =================
const WFS_DEF = { followup_on: false, followup_text: "Hey, it seems like you are busy at the moment, just a friendly reminder to get back to us whenever you are ready. We're here to assist you!", followup_min: 60, idle_on: true, idle_min: 1435 };
export const getWfSettings = () => settingJ("wa_wf_settings", WFS_DEF);
// safe arithmetic: numbers, + - * / ( ) — no eval
export function calcSafe(expr: string): number | null {
  const t = String(expr || "").replace(/\s+/g, "").match(/\d+(?:\.\d+)?|[()+\-*/]/g); if (!t || !t.length) return null;
  let i = 0;
  const peek = () => t[i]; const take = () => t[i++];
  const factor = (): number => { const x = take(); if (x === "(") { const v = expr2(); if (take() !== ")") throw new Error("bracket"); return v; } if (x === "-") return -factor(); if (x === "+") return factor(); const n = Number(x); if (!isFinite(n)) throw new Error("num"); return n; };
  const term = (): number => { let v = factor(); while (peek() === "*" || peek() === "/") { const o = take(); const r = factor(); v = o === "*" ? v * r : (r === 0 ? NaN : v / r); } return v; };
  const expr2 = (): number => { let v = term(); while (peek() === "+" || peek() === "-") { const o = take(); const r = term(); v = o === "+" ? v + r : v - r; } return v; };
  try { const v = expr2(); return i === t.length && isFinite(v) ? Math.round(v * 100) / 100 : null; } catch (_) { return null; }
}
function ruleCheck(r: any, t: string, x: any): string | null {
  const ty = r.type || "text";
  let v: string | null = validate(ty === "time" ? "text" : ty, t, x);
  if (ty === "time") v = /^([01]?\d|2[0-3])[:.]?([0-5]\d)?\s*(am|pm)?$/i.test(t.trim()) ? t.trim() : null;
  if (ty === "document") v = ["document", "image"].includes(x.type) ? (t || x.type) : null;
  if (v === null) return null;
  const c = r.cond, w = r.value;
  if (!c || w === "" || w == null) return v;
  if (ty === "number") { const n = Number(v), m = Number(w);
    const ok = c === "gt" ? n > m : c === "lt" ? n < m : c === "gte" ? n >= m : c === "lte" ? n <= m : c === "eq" ? n === m : true; return ok ? v : null; }
  if (c === "min_len") return v.length >= Number(w) ? v : null;
  if (c === "max_len") return v.length <= Number(w) ? v : null;
  if (c === "contains") return v.toLowerCase().includes(String(w).toLowerCase()) ? v : null;
  return v;
}
async function saveAnswer(s: any, wf: any, ct: any, node: any, nodeId: string, value: string, save: any, vars: any) {
  if (save?.key) {
    if (save.target === "var") vars[save.key] = value;
    else if (["name", "email"].includes(save.key)) { await admin.from("wa_contacts").update({ [save.key]: value }).eq("id", ct.id); ct[save.key] = value; vars[save.key] = value; }
    else { ct.traits = { ...(ct.traits || {}), [save.key]: value }; await admin.from("wa_contacts").update({ traits: ct.traits }).eq("id", ct.id); vars[save.key] = value; }
  }
  try { await admin.from("wa_wf_answers").insert({ session_id: s.id, workflow_id: wf.id, contact_id: ct.id, node_id: nodeId, question: String(node.data?.text || node.type).slice(0, 500), answer: String(value).slice(0, 2000) }); } catch (_) { /* optional */ }
}
async function waitAt(s: any, nodeId: string, waiting: string, vars: any) {
  const ws = await getWfSettings();
  const up: any = { node_id: nodeId, waiting, vars, updated_at: now() };
  if (ws.idle_on) up.expires_at = new Date(Date.now() + Math.max(5, Number(ws.idle_min) || 1435) * 60000).toISOString();
  await admin.from("wa_wf_sessions").update(up).eq("id", s.id);
  if (ws.followup_on && waiting !== "timer") await admin.from("wa_jobs").insert({ kind: "wf_followup", run_at: new Date(Date.now() + Math.max(1, Number(ws.followup_min) || 60) * 60000).toISOString(), payload: { session_id: s.id, node: nodeId, at: now() } });
}
async function matchWorkflowTrigger(ct: any, text: string) {
  const { data: wfs } = await admin.from("wa_workflows").select("id,trigger").eq("status", "active");
  for (const w of wfs || []) { const t = w.trigger || {};
    if (t.type === "keyword" && (t.match === "any" || kwMatch(text, t.keywords || [], t.match || "contains"))) {
      const vars: any = {}; if (t.save?.key) { if (t.save.target === "var") vars[t.save.key] = text; else { ct.traits = { ...(ct.traits || {}), [t.save.key]: text }; await admin.from("wa_contacts").update({ traits: ct.traits }).eq("id", ct.id); } }
      await startWorkflow(ct, w.id, vars); return true; } }
  return false;
}
async function campaignButtonFlow(ct: any, text: string, m: any) {
  // template quick-reply button on a campaign message → mapped workflow
  const ctxId = m.context?.id; if (!ctxId) return false;
  const { data: om } = await admin.from("wa_messages").select("campaign_id").eq("wamid", ctxId).maybeSingle();
  if (!om?.campaign_id) return false;
  const { data: cp } = await admin.from("wa_campaigns").select("action").eq("id", om.campaign_id).single();
  const map = cp?.action?.reply_flows || {};
  const wf = map[text] || map[text.toLowerCase()];
  if (wf) { await startWorkflow(ct, Number(wf), {}); return true; }
  const { data: wfs } = await admin.from("wa_workflows").select("id,trigger").eq("status", "active");
  const hit = (wfs || []).find((w: any) => w.trigger?.type === "campaign" && (w.trigger.campaigns || []).map(Number).includes(Number(om.campaign_id)));
  if (hit) { const vars: any = { button: text }; const sv = hit.trigger.save; if (sv?.key) { if (sv.target === "var") vars[sv.key] = text; else { ct.traits = { ...(ct.traits || {}), [sv.key]: text }; await admin.from("wa_contacts").update({ traits: ct.traits }).eq("id", ct.id); } }
    await startWorkflow(ct, hit.id, vars); return true; }
  return false;
}
export async function startWorkflow(ct: any, wfId: number, vars: any) {
  const { data: wf } = await admin.from("wa_workflows").select("*").eq("id", wfId).single();
  if (!wf) return false;
  await admin.from("wa_wf_sessions").update({ status: "stopped", updated_at: now() }).eq("contact_id", ct.id).eq("status", "active");
  const timeout = Number(wf.trigger?.timeout_hours) || 24;
  const { data: s } = await admin.from("wa_wf_sessions").insert({ contact_id: ct.id, workflow_id: wf.id, node_id: wf.graph?.start, vars: vars || {}, expires_at: new Date(Date.now() + timeout * 3600e3).toISOString() }).select("*").single();
  await admin.from("wa_workflows").update({ runs: (wf.runs || 0) + 1 }).eq("id", wf.id);
  await bump("workflow_runs");
  if (!s) return false;
  await runFrom(ct, wf, s, wf.graph?.start);
  return true;
}
async function continueSession(ct: any, x: any, m: any) {
  const { data: s } = await admin.from("wa_wf_sessions").select("*").eq("contact_id", ct.id).eq("status", "active").maybeSingle();
  if (!s) return false;
  if (s.expires_at && new Date(s.expires_at) < new Date()) { await admin.from("wa_wf_sessions").update({ status: "timed_out", updated_at: now() }).eq("id", s.id); return false; }
  if (!s.waiting) return false;
  const { data: wf } = await admin.from("wa_workflows").select("*").eq("id", s.workflow_id).single();
  if (!wf) return false;
  const node = wf.graph?.nodes?.[s.node_id]; if (!node) return false;
  const text = String(x.body || "").trim();
  const replyId = m.interactive?.button_reply?.id || m.interactive?.list_reply?.id || "";
  const vars = { ...(s.vars || {}) };
  let next: string | null | undefined;
  if (s.waiting === "choice") {
    const opts = [...(node.data?.buttons || []), ...(node.data?.list?.rows || [])];
    let hit = opts.find((o: any, i: number) => replyId === `${s.node_id}:${i}` || (o.id && replyId === `${s.node_id}:${o.id}`));
    if (!hit && node.type === "carousel") { const all = (node.data?.cards || []).flatMap((c: any, ci: number) => (c.buttons || []).filter((b: any) => b.title).map((b: any, bi: number) => ({ id: `c${ci}b${bi}`, title: b.title, next: b.next || node.next }))); hit = all.find((o: any) => replyId === `${s.node_id}:${o.id}`) || all.find((o: any) => norm(o.title) === norm(text)); }
    if (!hit && text) hit = opts.find((o: any) => norm(o.title || "") === norm(text)) || opts.find((_o: any, i: number) => norm(text) === String(i + 1));
    if (!hit) {
      const tries = Number(vars._tries || 0) + 1;
      if (tries > 2) { await endSession(s, wf, ct, vars, "stopped"); return false; }
      vars._tries = tries; await admin.from("wa_wf_sessions").update({ vars, updated_at: now() }).eq("id", s.id);
      await sendBot(ct, { type: "text", text: { body: node.data?.retry || "Please choose one of the options above 🙏" } }, "workflow:" + wf.id);
      return true;
    }
    delete vars._tries;
    if (node.data?.var) vars[node.data.var] = hit.title;
    if (node.data?.save?.key || node.type === "carousel") await saveAnswer(s, wf, ct, node, s.node_id, hit.title, node.data?.save, vars);
    next = hit.next || node.next;
  } else if (s.waiting === "form") {
    if (x.type !== "form") { await sendBot(ct, { type: "text", text: { body: "Please fill the form above to continue 🙏" } }, "workflow:" + wf.id); return true; }
    const resp = x.payload?.form || {};
    for (const mp of (node.data?.map || [])) { const v = resp[mp.field]; if (v == null || !mp.key) continue; await saveAnswer(s, wf, ct, node, s.node_id, String(v), { target: mp.target || "trait", key: mp.key }, vars); }
    for (const [k, v] of Object.entries(resp)) if (k !== "flow_token") vars["form_" + k] = v;
    await addEvent(ct.id, "flow_completed", { workflow_id: wf.id, form: node.data?.flow_id || null });
    next = node.next;
  } else if (s.waiting === "input" && node.type === "message") {
    const rules = (node.data?.validation || []).filter((r: any) => r && r.type);
    let val: string | null = text || (x.type !== "text" ? x.type : null); let err = "";
    for (const r of rules) { const ok = ruleCheck(r, text, x); if (ok === null) { val = null; err = r.error || "Enter a valid Response"; break; } val = ok; }
    if (val === null) {
      const tries = Number(vars._tries || 0) + 1;
      if (tries > 3) { await endSession(s, wf, ct, vars, "stopped"); return false; }
      vars._tries = tries; await admin.from("wa_wf_sessions").update({ vars, updated_at: now() }).eq("id", s.id);
      await sendBot(ct, { type: "text", text: { body: err || "Enter a valid Response" } }, "workflow:" + wf.id);
      return true;
    }
    delete vars._tries;
    await saveAnswer(s, wf, ct, node, s.node_id, val, node.data?.save, vars);
    next = node.next;
  } else if (s.waiting === "input") {
    const v = validate(node.data?.validate || "text", text, x);
    if (v === null) {
      const tries = Number(vars._tries || 0) + 1;
      if (tries > 2) { await endSession(s, wf, ct, vars, "stopped"); return false; }
      vars._tries = tries; await admin.from("wa_wf_sessions").update({ vars, updated_at: now() }).eq("id", s.id);
      await sendBot(ct, { type: "text", text: { body: node.data?.error || "That doesn't look right, please try again." } }, "workflow:" + wf.id);
      return true;
    }
    delete vars._tries;
    vars[node.data?.var || "answer"] = v;
    try { await admin.from("wa_wf_answers").insert({ session_id: s.id, workflow_id: wf.id, contact_id: ct.id, node_id: s.node_id, question: String(node.data?.text || "").slice(0, 500), answer: String(v).slice(0, 2000) }); } catch (_) { /* */ }
    if (node.data?.save_trait) await admin.from("wa_contacts").update({ traits: { ...(ct.traits || {}), [node.data.save_trait]: v } }).eq("id", ct.id).then(() => { ct.traits = { ...(ct.traits || {}), [node.data.save_trait]: v }; });
    if (node.data?.save_trait === "email" || node.data?.var === "email") await admin.from("wa_contacts").update({ email: v }).eq("id", ct.id);
    if (node.data?.var === "name" && !ct.name) await admin.from("wa_contacts").update({ name: v }).eq("id", ct.id);
    next = node.next;
  } else return false;
  s.vars = vars;
  await admin.from("wa_wf_sessions").update({ vars, waiting: null, updated_at: now() }).eq("id", s.id);
  await runFrom(ct, wf, s, next || null);
  return true;
}
function validate(kind: string, t: string, x: any): string | null {
  if (kind === "location" && x.type === "location") return t;
  if (!t) return null;
  if (kind === "email") return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t) ? t.toLowerCase() : null;
  if (kind === "phone") { const d = t.replace(/\D/g, ""); return d.length >= 10 ? d.slice(-10) : null; }
  if (kind === "number") { const n = Number(t.replace(/[,₹\s]/g, "")); return isFinite(n) ? String(n) : null; }
  if (kind === "pincode") { const d = t.replace(/\D/g, ""); return d.length === 6 ? d : null; }
  if (kind === "date") { const d = new Date(t); return isNaN(d.getTime()) ? (/\d{1,2}[\/\-.]\d{1,2}/.test(t) ? t : null) : d.toISOString().slice(0, 10); }
  return t.slice(0, 1000);
}
function getPath(o: any, p: string) { return String(p || "").split(".").filter(Boolean).reduce((a, k) => (a == null ? a : a[k]), o); }
async function endSession(s: any, wf: any, ct: any, vars: any, status = "done") {
  await admin.from("wa_wf_sessions").update({ status, waiting: null, vars, updated_at: now() }).eq("id", s.id);
  if (status === "done") {
    await admin.from("wa_workflows").update({ completed: (wf.completed || 0) + 1 }).eq("id", wf.id);
    const clean = Object.fromEntries(Object.entries(vars || {}).filter(([k]) => !k.startsWith("_")));
    if (Object.keys(clean).length) await admin.from("wa_wf_responses").insert({ workflow_id: wf.id, contact_id: ct.id, vars: clean });
    await addEvent(ct.id, "workflow_completed", { workflow_id: wf.id, workflow: wf.name, ...clean });
  }
}
export async function runFrom(ct: any, wf: any, s: any, nodeId: string | null) {
  const nodes = wf.graph?.nodes || {}; const vars = { ...(s.vars || {}) };
  const F = (t: string) => fill(t || "", ct, { vars, event: vars._event || {} }, "");
  for (let step = 0; step < 30 && nodeId; step++) {
    const n = nodes[nodeId]; if (!n) break;
    const d = n.data || {}; const lbl = "workflow:" + wf.id;
    try {
      switch (n.type) {
        case "message": {
          const btns = (d.buttons || []).filter((b: any) => b.title).slice(0, 3);
          const rows = (d.list?.rows || []).filter((r: any) => r.title).slice(0, 10);
          let msg: any;
          if (btns.length) msg = { type: "interactive", interactive: { type: "button", ...(d.media_url ? { header: { type: d.media_kind || "image", [d.media_kind || "image"]: { link: d.media_url } } } : {}), body: { text: F(d.text) || "Choose an option" }, ...(d.footer ? { footer: { text: d.footer } } : {}), action: { buttons: btns.map((b: any, i: number) => ({ type: "reply", reply: { id: `${nodeId}:${i}`, title: String(b.title).slice(0, 20) } })) } } };
          else if (rows.length) msg = { type: "interactive", interactive: { type: "list", body: { text: F(d.text) || "Choose an option" }, ...(d.footer ? { footer: { text: d.footer } } : {}), action: { button: String(d.list.button || "Options").slice(0, 20), sections: [{ title: String(d.list.title || "Options").slice(0, 24), rows: rows.map((r: any, i: number) => ({ id: `${nodeId}:${i}`, title: String(r.title).slice(0, 24), ...(r.desc ? { description: String(r.desc).slice(0, 72) } : {}) })) }] } } };
          else if (d.url?.link && d.url?.text) msg = { type: "interactive", interactive: { type: "cta_url", ...(d.media_url && d.media_kind !== "document" ? { header: { type: d.media_kind || "image", [d.media_kind || "image"]: { link: d.media_url } } } : {}), body: { text: F(d.text) || "…" }, action: { name: "cta_url", parameters: { display_text: String(F(d.url.text)).slice(0, 20), url: F(d.url.link) } } } };
          else if (d.media_url) { const k = d.media_kind || "image"; msg = { type: k, [k]: { link: d.media_url, ...(d.text && k !== "audio" ? { caption: F(d.text) } : {}) } }; }
          else msg = { type: "text", text: { body: F(d.text) || "…", preview_url: /https?:/.test(d.text || "") } };
          await sendBot(ct, msg, lbl);
          if (btns.length || rows.length) { await waitAt(s, nodeId, "choice", vars); return; }
          if (d.save?.key || (d.validation || []).length) { await waitAt(s, nodeId, "input", vars); return; }
          nodeId = n.next; break;
        }
        case "ask": {
          await sendBot(ct, { type: "text", text: { body: F(d.text) || "Please reply" } }, lbl);
          await waitAt(s, nodeId, "input", vars); return;
        }
        case "template": {
          await sendTemplateTo(ct, d.name, d.lang || null, d.var_map || {}, d.header_media || null, { ctx: { vars, event: vars._event || {}, bot: lbl }, force: true });
          if ((d.buttons || []).length) { await waitAt(s, nodeId, "choice", vars); return; }
          nodeId = n.next; break;
        }
        case "condition": {
          const left = d.left === "tag" ? null : F(d.left || "");
          const v = F(d.value || ""); let ok = false;
          if (d.op === "has_tag") ok = (ct.tags || []).includes(v);
          else if (d.op === "not_tag") ok = !(ct.tags || []).includes(v);
          else if (d.op === "exists") ok = !!left;
          else if (d.op === "contains") ok = String(left).toLowerCase().includes(v.toLowerCase());
          else if (d.op === "more_than") ok = Number(left) > Number(v);
          else if (d.op === "less_than") ok = Number(left) < Number(v);
          else if (d.op === "is_not") ok = String(left).toLowerCase() !== v.toLowerCase();
          else if (d.op === "in_hours") ok = inHours(await getAuto());
          else ok = String(left).toLowerCase() === v.toLowerCase();
          nodeId = ok ? d.yes : d.no; break;
        }
        case "tag": {
          const add = (d.add || []).map(F).filter(Boolean), rem = (d.remove || []).map(F).filter(Boolean);
          const tags = [...new Set([...(ct.tags || []), ...add])].filter((t) => !rem.includes(t));
          await admin.from("wa_contacts").update({ tags }).eq("id", ct.id); ct.tags = tags; nodeId = n.next; break;
        }
        case "field": {
          const v = F(d.value);
          if (d.target === "var") vars[d.key] = v;
          else if (["name", "email"].includes(d.key)) { await admin.from("wa_contacts").update({ [d.key]: v }).eq("id", ct.id); ct[d.key] = v; }
          else { ct.traits = { ...(ct.traits || {}), [d.key]: v }; await admin.from("wa_contacts").update({ traits: ct.traits }).eq("id", ct.id); }
          nodeId = n.next; break;
        }
        case "calc": {
          const expr = F(d.expr || "").replace(/[^0-9+\-*/().\s]/g, "");
          const v = calcSafe(expr);
          const out = v == null ? "" : v;
          if (d.save?.target === "trait" && d.save.key) { ct.traits = { ...(ct.traits || {}), [d.save.key]: out }; await admin.from("wa_contacts").update({ traits: ct.traits }).eq("id", ct.id); }
          vars[(d.save?.target === "var" && d.save.key) || d.var || "result"] = out; nodeId = n.next; break;
        }
        case "clear": {
          if (d.mode === "field" && d.value) { const tr = { ...(ct.traits || {}) }; delete tr[d.value]; ct.traits = tr; await admin.from("wa_contacts").update({ traits: tr, ...(["email"].includes(d.value) ? { email: null } : {}) }).eq("id", ct.id); }
          else if (d.mode === "tag" && d.value) { const tags = (ct.tags || []).filter((t: string) => t !== d.value); await admin.from("wa_contacts").update({ tags }).eq("id", ct.id); ct.tags = tags; }
          else for (const k of (d.vars || (d.value ? [d.value] : []))) delete vars[k];
          nodeId = n.next; break;
        }
        case "fieldtag": {
          const tr = { ...(ct.traits || {}) }; const up: any = {};
          for (const f of (d.fields || [])) { if (!f.key) continue; const v = F(f.value || ""); if (["name", "email"].includes(f.key)) { up[f.key] = v; ct[f.key] = v; } else tr[f.key] = v; }
          up.traits = tr; ct.traits = tr;
          const add = (d.tags || []).map(F).filter(Boolean); if (add.length) { up.tags = [...new Set([...(ct.tags || []), ...add])]; ct.tags = up.tags; }
          await admin.from("wa_contacts").update(up).eq("id", ct.id);
          for (const v of (d.vars || [])) if (v.key) vars[v.key] = F(v.value || "");
          nodeId = n.next; break;
        }
        case "form": {
          if (!d.flow_id) throw new Error("No WhatsApp form selected");
          await sendBot(ct, { type: "interactive", interactive: { type: "flow", body: { text: F(d.text) || "Please fill this form" }, action: { name: "flow", parameters: { flow_message_version: "3", flow_token: "wf_" + s.id, flow_id: String(d.flow_id), flow_cta: String(d.button || "Open form").slice(0, 20), flow_action: d.nav === "data_exchange" ? "data_exchange" : "navigate", ...(d.nav !== "data_exchange" && d.screen ? { flow_action_payload: { screen: d.screen } } : {}) } } } }, lbl);
          await waitAt(s, nodeId, "form", vars); return;
        }
        case "carousel": {
          const cards = (d.cards || []).filter((c: any) => c.image_url || c.body).slice(0, 10);
          if (d.text) await sendBot(ct, { type: "text", text: { body: F(d.text) } }, lbl);
          let anyBtn = false;
          for (let ci = 0; ci < cards.length; ci++) { const c = cards[ci]; const bs = (c.buttons || []).filter((b: any) => b.title).slice(0, 3);
            if (bs.length) { anyBtn = true; await sendBot(ct, { type: "interactive", interactive: { type: "button", ...(c.image_url ? { header: { type: "image", image: { link: c.image_url } } } : {}), body: { text: F(c.body) || "…" }, action: { buttons: bs.map((b: any, bi: number) => ({ type: "reply", reply: { id: `${nodeId}:c${ci}b${bi}`, title: String(b.title).slice(0, 20) } })) } } }, lbl); }
            else if (c.image_url) await sendBot(ct, { type: "image", image: { link: c.image_url, ...(c.body ? { caption: F(c.body) } : {}) } }, lbl);
            else await sendBot(ct, { type: "text", text: { body: F(c.body) } }, lbl); }
          if (anyBtn) { n.data.buttons = cards.flatMap((c: any, ci: number) => (c.buttons || []).filter((b: any) => b.title).slice(0, 3).map((b: any, bi: number) => ({ id: `c${ci}b${bi}`, title: b.title, next: b.next || n.next }))); await waitAt(s, nodeId, "choice", vars); return; }
          nodeId = n.next; break;
        }
        case "webhook": {
          try {
            const body = d.body ? F(d.body) : JSON.stringify({ contact: { id: ct.id, phone: ct.phone, name: ct.name, traits: ct.traits }, vars });
            const r = await fetch(F(d.url), { method: d.method || "POST", headers: { "Content-Type": "application/json", ...(d.headers || {}) }, body: (d.method || "POST") === "GET" ? undefined : body, signal: AbortSignal.timeout(15000) });
            const j: any = await r.json().catch(() => ({}));
            for (const sv of (d.save || [])) if (sv.var) vars[sv.var] = getPath(j, sv.path);
            vars._webhook_status = r.status; nodeId = r.ok ? n.next : (d.on_error || n.next);
          } catch (_) { vars._webhook_status = 0; nodeId = d.on_error || n.next; }
          break;
        }
        case "assign": { await assignTo(ct, d.user || null, "workflow " + wf.name); if (d.text) await sendBot(ct, { type: "text", text: { body: F(d.text) } }, lbl); nodeId = n.next; break; }
        case "wait": {
          const mins = Math.max(1, Number(d.minutes) || 1);
          await admin.from("wa_wf_sessions").update({ node_id: n.next, waiting: "timer", vars, updated_at: now() }).eq("id", s.id);
          await admin.from("wa_jobs").insert({ kind: "wf_resume", run_at: new Date(Date.now() + mins * 60000).toISOString(), payload: { session_id: s.id, node: n.next } });
          return;
        }
        case "event": { const tr: any = {}; for (const t of (d.traits || [])) if (t.key) tr[t.key] = F(t.value || "");
          await addEvent(ct.id, F(d.name || "custom"), { workflow_id: wf.id, ...(Object.keys(tr).length ? tr : Object.fromEntries(Object.entries(vars).filter(([k]) => !k.startsWith("_")))) }); nodeId = n.next; break; }
        case "shopify": {
          const oid = F(d.order_id || "{var.order_id}");
          try {
            if (!oid || oid.includes("{")) throw new Error("order_id is missing");
            if (d.action === "address") vars._shopify = await shopifyOrderAction(oid, "address", undefined, undefined, { address1: F(d.address1 || "{var.address1}"), address2: F(d.address2 || ""), city: F(d.city || "{var.city}"), province: F(d.province || "{var.state}"), zip: F(d.zip || "{var.pincode}"), phone: F(d.phone || "") || ct.phone, name: F(d.ship_name || "") || ct.name || "" });
            else vars._shopify = await shopifyOrderAction(oid, d.action || "confirm", d.tag ? F(d.tag) : undefined, d.note ? F(d.note) : undefined);
            if (d.action === "confirm") await addEvent(ct.id, "CoD Order Confirmed", { order_id: oid });
            nodeId = n.next; }
          catch (e) { vars._shopify_error = String((e as Error).message).slice(0, 200); if (d.error_text) await sendBot(ct, { type: "text", text: { body: F(d.error_text) } }, lbl); nodeId = d.on_error || null; }
          break;
        }
        case "payment": {
          try { const amt = Number(F(d.amount)); if (!(amt > 0)) throw new Error("Payment amount is empty"); const l = await razorpayLink(amt, "wf_" + s.id + "_" + Date.now(), F(d.desc || "Putchi order"), ct, Number(d.expiry_hours) || 24); vars.payment_link = l.url; vars.payment_link_id = l.id;
            const txt = String(d.text || "Tap below to pay").includes("{{Payment_Link}}") ? F(String(d.text).replace(/\{\{Payment_Link\}\}/g, l.url)) : F(d.text || "Tap below to pay {var.amount}");
            if (String(d.text || "").includes("{{Payment_Link}}")) await sendBot(ct, { type: "text", text: { body: txt, preview_url: true } }, lbl);
            else await sendBot(ct, { type: "interactive", interactive: { type: "cta_url", body: { text: txt }, action: { name: "cta_url", parameters: { display_text: String(d.button || "Pay now").slice(0, 20), url: l.url } } } }, lbl);
            nodeId = n.next; }
          catch (e) { vars._payment_error = String((e as Error).message); nodeId = d.on_error || n.next; }
          break;
        }
        case "end": { if (d.text) await sendBot(ct, { type: "text", text: { body: F(d.text) } }, lbl); nodeId = null; break; }
        default: nodeId = n.next;
      }
    } catch (e) {
      console.error("wf node", nodeId, e);
      vars._error = String((e as Error).message).slice(0, 200);
      if (d.error_text) { try { await sendBot(ct, { type: "text", text: { body: F(d.error_text) } }, "workflow:" + wf.id); } catch (_) { /* */ } }
      nodeId = d.on_error || null;
    }
  }
  await endSession({ ...s }, wf, ct, vars, "done");
}

// ================= AI =================
async function aiIntent(ct: any, text: string, aic: any) {
  const [{ data: ars }, { data: wfs }] = await Promise.all([admin.from("wa_auto_replies").select("id,name,keywords,action,payload").eq("enabled", true), admin.from("wa_workflows").select("id,name,trigger").eq("status", "active")]);
  const cands = [...(ars || []).map((a: any) => ({ id: "a" + a.id, title: a.name || a.keywords?.[0], examples: a.keywords })), ...(wfs || []).filter((w: any) => w.trigger?.keywords?.length || w.trigger?.intent).map((w: any) => ({ id: "w" + w.id, title: w.name, examples: [...(w.trigger.keywords || []), w.trigger.intent].filter(Boolean) }))];
  if (!cands.length) return false;
  const r = await ai("You map a customer's WhatsApp message to one of the business's existing automated replies. Return JSON {\"match\":\"<id or none>\",\"confidence\":0-1}. Only match when the customer's intent clearly equals the option's purpose.", JSON.stringify({ message: text, options: cands }), 300).catch(() => null);
  if (!r || !r.match || r.match === "none" || Number(r.confidence) < Number(aic.intent_threshold || 0.75)) return false;
  await admin.from("wa_ai_logs").insert({ contact_id: ct.id, kind: "intent", input: text, output: JSON.stringify(r) });
  await bump("ai_intent");
  if (String(r.match).startsWith("a")) { const a = (ars || []).find((x: any) => "a" + x.id === r.match); if (a) { await runAutoReply(ct, { ...a, sent: undefined }); return true; } }
  if (String(r.match).startsWith("w")) { await startWorkflow(ct, Number(String(r.match).slice(1)), {}); return true; }
  return false;
}
async function kbSearch(q: string, k = 5) {
  const { data } = await admin.from("wa_kb").select("id,title,url,content,embedding").not("embedding", "is", null).limit(2000);
  if (!data?.length) return [];
  const [qe] = await embed([q]);
  return data.map((d: any) => ({ ...d, score: cosine(qe, d.embedding) })).sort((a: any, b: any) => b.score - a.score).slice(0, k).filter((d: any) => d.score > 0.25);
}
async function productSearch(q: string) {
  const words = norm(q).split(" ").filter((w) => w.length > 2).slice(0, 5);
  if (!words.length) return [];
  const { data } = await admin.from("shop_products").select("product_id,variant_id,title,variant,price,mrp,stock,image,tags,ptype").eq("active", true).or(words.map((w) => `title.ilike.%${w}%,tags.ilike.%${w}%,ptype.ilike.%${w}%`).join(",")).limit(40);
  const seen = new Set<string>(); const out: any[] = [];
  for (const p of data || []) { if (seen.has(p.product_id)) continue; seen.add(p.product_id); out.push(p); if (out.length >= 6) break; }
  return out;
}
async function aiAgent(ct: any, text: string, aic: any) {
  const low = text.toLowerCase();
  if ((aic.handoff_keywords || []).some((k: string) => k && low.includes(k.toLowerCase()))) { await sendBot(ct, { type: "text", text: { body: "Sure! Connecting you to our team now 🙏" } }, "ai_agent"); await assignTo(ct, null, "asked for a person"); await admin.from("wa_contacts").update({ bot_paused_until: new Date(Date.now() + 12 * 3600e3).toISOString() }).eq("id", ct.id); return true; }
  const { data: hist } = await admin.from("wa_messages").select("direction,body,type").eq("contact_id", ct.id).in("direction", ["in", "out"]).order("id", { ascending: false }).limit(aic.max_turns || 12);
  const kb = await kbSearch(text).catch(() => []);
  const prods = aic.agent_type === "sales" || /price|size|stock|kurti|dress|feeding|maternity|nighty|top|available|colour|color|buy|cost|₹|rs/i.test(text) ? await productSearch(text) : [];
  const store = await setting("wa_store_url", "https://putchi.in");
  const leadFields = (aic.lead_fields || []).filter((f: any) => f.key);
  const sys = [aic.persona, aic.instructions,
    "Reply on WhatsApp: short, warm, simple English (or the customer's language), max ~70 words, no markdown headings. Use only the knowledge and product data given; never invent prices, policies or stock. If unsure or the customer is upset, wants a refund/complaint handled, or asks for a person, set handoff=true.",
    aic.agent_type === "leads" && leadFields.length ? "You are qualifying a lead. Naturally ask for any missing fields: " + leadFields.map((f: any) => f.label + " (" + f.key + ")").join(", ") + ". Put captured values in lead{}." : "",
    aic.agent_type === "sales" || prods.length ? "When products fit, recommend up to 3 with price and a link like " + store + "/search?q=<product name>." : "",
    'Return JSON {"reply":"...","handoff":false,"confidence":0-1,"lead":{},"tags":[],"sources":[ids]}'].filter(Boolean).join("\n");
  const input = JSON.stringify({ customer: { name: ct.name, traits: ct.traits, tags: ct.tags }, conversation: (hist || []).reverse().map((h: any) => (h.direction === "in" ? "Customer: " : "Us: ") + (h.body || "[" + h.type + "]")), knowledge: kb.map((k: any) => ({ id: k.id, title: k.title, text: k.content.slice(0, 1500) })), products: prods.map((p: any) => ({ title: p.title, variant: p.variant, price: p.price, mrp: p.mrp, in_stock: p.stock == null ? null : p.stock > 0 })) });
  const r = await ai(sys, input, 900).catch((e) => { console.error("agent", e); return null; });
  if (!r?.reply) return false;
  await sendBot(ct, { type: "text", text: { body: String(r.reply).slice(0, 4000), preview_url: /https?:/.test(r.reply) } }, "ai_agent");
  await admin.from("wa_ai_logs").insert({ contact_id: ct.id, kind: "agent", input: text, output: r.reply, sources: { kb: kb.map((k: any) => ({ id: k.id, title: k.title, url: k.url })), products: prods.map((p: any) => p.title), confidence: r.confidence } });
  await bump("ai_agent");
  const up: any = {};
  if (r.lead && Object.keys(r.lead).length) up.traits = { ...(ct.traits || {}), ...r.lead };
  const tags = [...(r.tags || []), ...(aic.agent_type === "leads" && r.lead && Object.keys(r.lead).length ? ["lead"] : [])].filter(Boolean);
  if (tags.length) up.tags = [...new Set([...(ct.tags || []), ...tags])];
  if (Object.keys(up).length) await admin.from("wa_contacts").update(up).eq("id", ct.id);
  if (r.handoff || Number(r.confidence) < 0.35) { await assignTo(ct, null, "AI handed over"); await admin.from("wa_contacts").update({ bot_paused_until: new Date(Date.now() + 12 * 3600e3).toISOString() }).eq("id", ct.id); }
  return true;
}
export async function kbIngest(items: { title: string; url?: string; content: string; source: string }[]) {
  const chunks: any[] = [];
  for (const it of items) {
    const t = it.content.replace(/\s+/g, " ").trim(); if (t.length < 40) continue;
    for (let i = 0; i < t.length && chunks.length < 400; i += 1100) chunks.push({ title: it.title, url: it.url || null, source: it.source, content: t.slice(Math.max(0, i - 100), i + 1100) });
  }
  for (let i = 0; i < chunks.length; i += 64) { const part = chunks.slice(i, i + 64); const em = await embed(part.map((c) => c.title + "\n" + c.content)); await admin.from("wa_kb").insert(part.map((c, j) => ({ ...c, embedding: em[j] }))); }
  return chunks.length;
}
function htmlText(h: string) { return h.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<noscript[\s\S]*?<\/noscript>|<svg[\s\S]*?<\/svg>|<nav[\s\S]*?<\/nav>|<footer[\s\S]*?<\/footer>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#39;|&rsquo;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, " ").trim(); }
export async function kbCrawl(start: string, max = 25) {
  const base = new URL(start.startsWith("http") ? start : "https://" + start);
  let urls: string[] = [base.href];
  try { const sm = await (await fetch(base.origin + "/sitemap_pages_1.xml", { signal: AbortSignal.timeout(15000) })).text(); urls.push(...[...sm.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1])); } catch (_) { /* */ }
  for (const p of ["/pages/faq", "/pages/faqs", "/pages/about-us", "/pages/contact", "/policies/shipping-policy", "/policies/refund-policy", "/policies/privacy-policy", "/pages/size-chart", "/pages/exchange-policy"]) urls.push(base.origin + p);
  urls = [...new Set(urls)].slice(0, max);
  const items: any[] = [];
  for (const u of urls) { try { const r = await fetch(u, { signal: AbortSignal.timeout(15000), headers: { "User-Agent": "PutchiBot/1.0" } }); if (!r.ok) continue; const h = await r.text(); const title = (/<title>([^<]+)<\/title>/i.exec(h)?.[1] || u).trim(); const t = htmlText(h); if (t.length > 200) items.push({ title, url: u, content: t.slice(0, 12000), source: "website" }); } catch (_) { /* */ } }
  await admin.from("wa_kb").delete().eq("source", "website");
  return { pages: items.length, chunks: await kbIngest(items) };
}

// ================= ongoing / API campaigns =================
function propMatch(v: any, op: string, want: any) {
  const sv = v == null ? "" : Array.isArray(v) ? v.join(", ") : typeof v === "object" ? JSON.stringify(v) : String(v);
  const w = String(want ?? "");
  if (op === "is_not") return sv.toLowerCase() !== w.toLowerCase();
  if (op === "contains") return sv.toLowerCase().includes(w.toLowerCase());
  if (op === "not_contains") return !sv.toLowerCase().includes(w.toLowerCase());
  if (op === "more_than") return Number(sv) > Number(w);
  if (op === "less_than") return Number(sv) < Number(w);
  if (op === "has_any") return sv !== "";
  if (op === "not_set") return sv === "";
  return sv.toLowerCase() === w.toLowerCase();
}
function istMinutes(d = new Date()) { const t = new Date(d.getTime() + 330 * 60000); return t.getUTCHours() * 60 + t.getUTCMinutes(); }
function hm(s: string) { const [a, b] = String(s || "0:0").split(":").map(Number); return a * 60 + (b || 0); }
// push a time out of quiet hours (IST)
function outOfQuiet(at: Date, q: any) {
  if (!q?.on || !q.from || !q.to) return at;
  const f = hm(q.from), t = hm(q.to), m = istMinutes(at);
  const inQ = f > t ? (m >= f || m < t) : (m >= f && m < t);
  if (!inQ) return at;
  let wait = t - m; if (wait <= 0) wait += 1440;
  return new Date(at.getTime() + wait * 60000);
}
export async function triggerEvent(ct: any, name: string, props: any, eventId: number | null) {
  const { data: camps } = await admin.from("wa_campaigns").select("*").in("kind", ["ongoing", "api"]).eq("status", "live");
  for (const c of camps || []) {
    const t = c.trig || {};
    if ((t.type || "event") === "event" && t.event !== name) continue;
    if (t.type === "field_updated" && !(name === "field_updated" && (!t.field || props.field === t.field))) continue;
    if (t.type === "date_field") continue;
    if (t.cod_only && !props.cod) continue;
    if (t.min_total && Number(props.total || 0) < Number(t.min_total)) continue;
    if ((t.filters || []).some((f: any) => f.prop && !propMatch(props?.[f.prop], f.op || "is", f.value))) continue;
    const delay = Math.max(0, Number(t.delay_minutes) || 0, Number(t.not_within?.minutes) || 0);
    const at = outOfQuiet(new Date(Date.now() + delay * 60000), c.sched?.quiet);
    await admin.from("wa_jobs").insert({ kind: "ongoing", run_at: at.toISOString(), payload: { campaign_id: c.id, contact_id: ct.id, event_id: eventId, event: { ...props, at: props.at || now() }, name, first_at: now() }, dedupe: `camp:${c.id}:${eventId || props.order_id || props.checkout_id || Date.now()}` }).then(() => {}, () => {});
  }
}
async function runOngoing(p: any) {
  const { data: c } = await admin.from("wa_campaigns").select("*").eq("id", p.campaign_id).single();
  if (!c || c.status !== "live") return "skip:status";
  const ct = await contactById(p.contact_id); if (!ct) return "skip:contact";
  const t = c.trig || {}; const sc = c.sched || {};
  if (sc.only_opted !== false && !ct.opted) return "skip:opted_out";
  // "and doesn't do X within N minutes of the first event" (cart recovery = checkout abandoned + no order)
  const nw = t.not_within || (p.name === "checkout_abandoned" ? { events: ["order_placed", "cod_order_placed"] } : null);
  if (nw) {
    const evs = nw.events || (nw.event ? [nw.event] : []);
    if (evs.length) { const { data: done } = await admin.from("wa_events").select("id").eq("contact_id", ct.id).in("name", evs).gte("created_at", p.event?.at || p.first_at || new Date(Date.now() - 864e5).toISOString()).limit(1); if (done?.length) return "skip:did_event"; }
  }
  // trait / past-event qualifiers (same rule format as segments)
  if (c.qualifiers?.conds?.length) { const { data: ok } = await admin.rpc("wa_contact_matches", { cid: ct.id, rules: c.qualifiers }); if (!ok) return "skip:qualifier"; }
  // frequency cap
  const capDays = Number(sc.cap_days || t.once_per_days || 0), capMax = Number(sc.cap_max || 1);
  if (capDays) { const { count } = await admin.from("wa_messages").select("id", { count: "exact", head: true }).eq("contact_id", ct.id).eq("campaign_id", c.id).gte("created_at", new Date(Date.now() - capDays * 864e5).toISOString()); if ((count || 0) >= capMax) return "skip:cap"; }
  // quiet hours at send time
  const q = outOfQuiet(new Date(), sc.quiet); if (q.getTime() - Date.now() > 60000) { await admin.from("wa_jobs").insert({ kind: "ongoing", run_at: q.toISOString(), payload: p }); return "deferred:quiet"; }
  await admin.rpc("wa_campaign_bump", { cid: c.id, d_att: 1, d_sent: 0, d_del: 0, d_read: 0, d_fail: 0, d_rep: 0 });
  try {
    if (c.action?.workflow_id) { await startWorkflow(ct, Number(c.action.workflow_id), { _event: p.event, ...(p.event?.order_id ? { order_id: p.event.order_id, order_name: p.event.order_name } : {}) }); await admin.rpc("wa_campaign_bump", { cid: c.id, d_att: 0, d_sent: 1, d_del: 0, d_read: 0, d_fail: 0, d_rep: 0 }); return "workflow"; }
    await sendTemplateTo(ct, c.template_name, c.template_lang, c.var_map, c.header_media, { campaignId: c.id, ctx: { event: p.event } });
    await admin.rpc("wa_campaign_bump", { cid: c.id, d_att: 0, d_sent: 1, d_del: 0, d_read: 0, d_fail: 0, d_rep: 0 });
    await admin.from("wa_events").insert({ contact_id: ct.id, name: "notification_sent", props: { campaign_id: c.id, campaign: c.name, template: c.template_name } });
    return "sent";
  } catch (e) {
    const code = (e as any).code || null;
    const { data: fm } = await admin.from("wa_messages").insert({ contact_id: ct.id, direction: "out", type: "template", body: c.template_name, status: "failed", error: String((e as Error).message).slice(0, 300), error_code: code, template_name: c.template_name, campaign_id: c.id, payload: { event: p.event } }).select("id").single();
    await admin.rpc("wa_campaign_bump", { cid: c.id, d_att: 0, d_sent: 0, d_del: 0, d_read: 0, d_fail: 1, d_rep: 0 });
    if (fm) await scheduleRetry(c, fm.id, code, 0);
    return "failed";
  }
}
// retries for failed messages (e.g. 131049 "limited by Meta"), per campaign settings
export async function scheduleRetry(c: any, messageId: number, code: number | null, attempt: number) {
  const r = c.retry_cfg || (c.retry ? { on: true, after_hours: 0.5, times: 1, codes: [] } : null);
  if (!r?.on || attempt >= Number(r.times || 1)) return;
  const codes: number[] = (r.codes || []).map(Number);
  const tempCodes = [131049, 130429, 80007, 131056, 131000, 131016, 1, 2];
  if (codes.length ? !codes.includes(Number(code)) : (code != null && !tempCodes.includes(Number(code)))) return;
  await admin.from("wa_jobs").insert({ kind: "retry_msg", run_at: new Date(Date.now() + Math.max(0.1, Number(r.after_hours) || 24) * 3600e3).toISOString(), payload: { campaign_id: c.id, message_id: messageId, attempt: attempt + 1 } });
}
async function retryMsg(p: any) {
  const { data: m } = await admin.from("wa_messages").select("*").eq("id", p.message_id).single(); if (!m || m.status !== "failed") return "skip";
  const { data: c } = await admin.from("wa_campaigns").select("*").eq("id", p.campaign_id).single(); if (!c) return "skip";
  const ct = await contactById(m.contact_id); if (!ct) return "skip";
  try {
    await sendTemplateTo(ct, c.template_name, c.template_lang, c.var_map, c.header_media, { campaignId: c.id, ctx: { event: m.payload?.event || {} } });
    await admin.from("wa_messages").update({ payload: { ...(m.payload || {}), retried: true, retry_ok: true } }).eq("id", m.id);
    await admin.rpc("wa_campaign_bump", { cid: c.id, d_att: 0, d_sent: 1, d_del: 0, d_read: 0, d_fail: -1, d_rep: 0 });
    return "sent";
  } catch (e) {
    await admin.from("wa_messages").update({ payload: { ...(m.payload || {}), retried: true }, error: String((e as Error).message).slice(0, 300), error_code: (e as any).code || m.error_code }).eq("id", m.id);
    await scheduleRetry(c, m.id, (e as any).code || null, Number(p.attempt) || 1);
    return "failed";
  }
}
// "After the date in a customer field" campaigns, run once a day
export async function dailyDateCampaigns() {
  const { data: camps } = await admin.from("wa_campaigns").select("*").eq("kind", "ongoing").eq("status", "live");
  let n = 0;
  for (const c of camps || []) {
    const t = c.trig || {}; if (t.type !== "date_field" || !/^[a-z0-9_]+$/.test(t.field || "")) continue;
    const off = Number(t.offset_days || 0); // +N = N days after, -N = N days before
    const target = new Date(Date.now() + 330 * 60000 - off * 864e5).toISOString().slice(0, 10);
    const yearly = !!t.yearly;
    const { data: cs } = await admin.from("wa_contacts").select("id,traits").not(`traits->>${t.field}`, "is", null).limit(20000);
    for (const ct of cs || []) {
      const v = String(ct.traits?.[t.field] || "").slice(0, 10); if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) continue;
      if (yearly ? v.slice(5) !== target.slice(5) : v !== target) continue;
      const at = new Date(); const [hh, mm] = String(t.at || "10:00").split(":").map(Number); const ist = new Date(Date.now() + 330 * 60000); ist.setUTCHours(hh || 10, mm || 0, 0, 0);
      const runAt = new Date(Math.max(at.getTime(), ist.getTime() - 330 * 60000));
      await admin.from("wa_jobs").insert({ kind: "ongoing", run_at: runAt.toISOString(), payload: { campaign_id: c.id, contact_id: ct.id, event: { field: t.field, date: v }, name: "date_field", first_at: now() }, dedupe: `date:${c.id}:${ct.id}:${target}` }).then(() => { n++; }, () => {});
    }
  }
  return n;
}
// ================= one-time campaign fan-out =================
export async function campaignRun(id: number, deadline: number) {
  const lockKey = "wa_run_" + id; const lk = await setting(lockKey);
  if (lk && Date.now() - Number(lk) < 90000) return { skipped: "running" };
  await put(lockKey, String(Date.now()));
  try {
    const c = await cfg(true);
    const { data: cp } = await admin.from("wa_campaigns").select("*").eq("id", id).single();
    if (!cp || cp.status !== "sending") return { skipped: cp?.status };
    const tpl = await getTemplate(cp.template_name, cp.template_lang);
    if (!tpl || tpl.status !== "APPROVED") { await admin.from("wa_campaigns").update({ status: "failed", error: "Template missing or not approved", finished_at: now() }).eq("id", id); return { error: "template" }; }
    let cursor = Number(cp.cursor || 0), done = 0;
    const per = Math.max(1, Math.min(40, Number(cp.throttle) || 40));
    while (Date.now() < deadline) {
      const { data: batch, error } = await admin.rpc("wa_audience", { aud: cp.audience || {}, after_id: cursor, lim: per });
      if (error) throw new Error(error.message);
      if (!batch?.length) { await admin.from("wa_campaigns").update({ status: "completed", finished_at: now(), cursor, updated_at: now() }).eq("id", id); if (cp.retry && !cp.retry_cfg) await admin.from("wa_jobs").insert({ kind: "campaign_retry", run_at: new Date(Date.now() + 30 * 60000).toISOString(), payload: { campaign_id: id }, dedupe: "retry:" + id }).then(() => {}, () => {}); break; }
      const { data: already } = await admin.from("wa_messages").select("contact_id").eq("campaign_id", id).in("contact_id", batch.map((x: any) => x.id));
      const skip = new Set((already || []).map((a: any) => a.contact_id));
      const todo = batch.filter((x: any) => !skip.has(x.id) && !(tpl.category === "MARKETING" && !x.opted));
      let sent = 0, failed = 0;
      for (let i = 0; i < todo.length; i += 8) {
        await Promise.all(todo.slice(i, i + 8).map(async (ct: any) => {
          const comps = await buildComponents(tpl, cp.var_map, ct, cp.header_media, {}, id);
          const body = renderTemplateText(tpl, comps);
          try {
            const wamid = await sendRaw(c, ct.phone, { type: "template", template: { name: tpl.name, language: { code: tpl.language }, ...(comps.length ? { components: comps } : {}) } });
            await admin.from("wa_messages").insert({ contact_id: ct.id, direction: "out", type: "template", body, payload: { category: tpl.category }, wamid, status: "sent", template_name: tpl.name, campaign_id: id, status_at: now() });
            await admin.from("wa_contacts").update({ last_msg_at: now(), last_preview: "📣 " + body.slice(0, 120), updated_at: now() }).eq("id", ct.id);
            await admin.from("wa_events").insert({ contact_id: ct.id, name: "notification_sent", props: { campaign_id: id, campaign: cp.name, template: tpl.name } });
            sent++;
          } catch (e) {
            const { data: fm } = await admin.from("wa_messages").insert({ contact_id: ct.id, direction: "out", type: "template", body, payload: { category: tpl.category, code: (e as any).code || null }, status: "failed", error: String((e as Error).message).slice(0, 300), error_code: (e as any).code || null, template_name: tpl.name, campaign_id: id, status_at: now() }).select("id").single();
            if (fm) await scheduleRetry(cp, fm.id, (e as any).code || null, 0);
            failed++;
            if ((e as any).code === 190 || (e as any).code === 131042) throw e;
          }
        }));
        await sleep(cp.throttle ? 1000 : 150);
      }
      cursor = batch[batch.length - 1].id; done += todo.length;
      await admin.rpc("wa_campaign_bump", { cid: id, d_att: todo.length, d_sent: sent, d_del: 0, d_read: 0, d_fail: failed, d_rep: 0 });
      await admin.from("wa_campaigns").update({ cursor }).eq("id", id);
      await put(lockKey, String(Date.now()));
      const { data: st } = await admin.from("wa_campaigns").select("status").eq("id", id).single();
      if (st?.status !== "sending") break;
    }
    return { done, cursor };
  } catch (e) {
    await admin.from("wa_campaigns").update({ status: "failed", error: String((e as Error).message).slice(0, 300), updated_at: now() }).eq("id", id);
    throw e;
  } finally { await admin.from("app_settings").delete().eq("key", lockKey); }
}
async function campaignRetry(id: number) {
  // resend once to contacts whose send failed for temporary reasons
  const { data: cp } = await admin.from("wa_campaigns").select("*").eq("id", id).single(); if (!cp) return;
  const { data: f } = await admin.from("wa_messages").select("id,contact_id,error,payload").eq("campaign_id", id).eq("status", "failed").limit(500);
  const temp = (f || []).filter((m: any) => !m.payload?.retried && /rate limit|too many|try again|held this marketing|timeout|busy/i.test(m.error || ""));
  let ok = 0, bad = 0;
  for (const m of temp) {
    const ct = await contactById(m.contact_id); if (!ct) continue;
    try { await sendTemplateTo(ct, cp.template_name, cp.template_lang, cp.var_map, cp.header_media, { campaignId: id }); ok++; } catch (_) { bad++; }
    await admin.from("wa_messages").update({ payload: { ...(m.payload || {}), retried: true } }).eq("id", m.id);
    await sleep(200);
  }
  if (ok) await admin.rpc("wa_campaign_bump", { cid: id, d_att: 0, d_sent: ok, d_del: 0, d_read: 0, d_fail: -ok, d_rep: 0 });
  return { ok, bad };
}

// ================= jobs + tick =================
async function runJob(j: any) {
  const p = j.payload || {};
  if (j.kind === "delayed_reply") {
    const auto = await getAuto(); if (!auto.delayed?.on) return "off";
    const { data: cv } = await admin.from("wa_convs").select("first_reply_at,closed_at").eq("id", p.conv_id).single();
    if (!cv || cv.first_reply_at || cv.closed_at) return "replied";
    const ct = await contactById(p.contact_id); if (!ct) return "gone";
    if (ct.last_inbound_at && Date.now() - new Date(ct.last_inbound_at).getTime() > 23.5 * 3600e3) return "window";
    await sendBot(ct, { type: "text", text: { body: fill(auto.delayed.text, ct) } }, "delayed"); await bump("auto_delayed"); return "sent";
  }
  if (j.kind === "wf_resume") {
    const { data: s } = await admin.from("wa_wf_sessions").select("*").eq("id", p.session_id).single();
    if (!s || s.status !== "active" || s.waiting !== "timer") return "skip";
    const { data: wf } = await admin.from("wa_workflows").select("*").eq("id", s.workflow_id).single();
    const ct = await contactById(s.contact_id); if (!wf || !ct) return "skip";
    await admin.from("wa_wf_sessions").update({ waiting: null }).eq("id", s.id);
    await runFrom(ct, wf, s, p.node || null); return "resumed";
  }
  if (j.kind === "wf_followup") {
    const { data: s } = await admin.from("wa_wf_sessions").select("*").eq("id", p.session_id).single();
    if (!s || s.status !== "active" || !s.waiting || s.node_id !== p.node || new Date(s.updated_at) > new Date(new Date(p.at).getTime() + 5000)) return "skip";
    const ct = await contactById(s.contact_id); if (!ct) return "gone";
    if (ct.last_inbound_at && new Date(ct.last_inbound_at) > new Date(p.at)) return "replied";
    const ws = await getWfSettings(); if (!ws.followup_on) return "off";
    await sendBot(ct, { type: "text", text: { body: fill(ws.followup_text || WFS_DEF.followup_text, ct) } }, "workflow:" + s.workflow_id); return "sent";
  }
  if (j.kind === "ongoing") return await runOngoing(p);
  if (j.kind === "retry_msg") return await retryMsg(p);
  if (j.kind === "campaign_retry") return JSON.stringify(await campaignRetry(p.campaign_id));
  if (j.kind === "webhook_out") {
    const { data: h } = await admin.from("wa_webhooks_out").select("*").eq("id", p.hook).single(); if (!h || !h.enabled) return "off";
    const body = JSON.stringify({ event: p.event, data: p.data, at: p.at });
    const sig = await hmacHex(h.secret, body);
    const r = await fetch(h.url, { method: "POST", headers: { "Content-Type": "application/json", "X-Putchi-Event": p.event, "X-Putchi-Signature": "sha256=" + sig }, body, signal: AbortSignal.timeout(10000) }).catch(() => null);
    await admin.from("wa_webhooks_out").update({ last_status: r?.status || 0, last_at: now() }).eq("id", h.id);
    if (!r || !r.ok) throw new Error("HTTP " + (r?.status || "error"));
    return "ok";
  }
  if (j.kind === "pos_ebill") { const pos = await import("./pos.ts"); return await pos.sendPosBill(p); }
  if (j.kind === "cod_prepaid") { const com = await import("./commerce.ts"); return await com.codPrepaidSend(p); }
  return "unknown";
}
export async function tick() {
  // scheduled one-time campaigns
  await admin.from("wa_campaigns").update({ status: "sending", started_at: now() }).eq("status", "scheduled").eq("kind", "one_time").lte("scheduled_at", now());
  const deadline = Date.now() + 45000;
  // jobs
  const { data: due } = await admin.from("wa_jobs").select("id").eq("status", "pending").lte("run_at", now()).order("run_at").limit(60);
  for (const d of due || []) {
    if (Date.now() > deadline - 15000) break;
    const { data: j } = await admin.from("wa_jobs").update({ status: "running" }).eq("id", d.id).eq("status", "pending").select("*").maybeSingle();
    if (!j) continue;
    try { const r = await runJob(j); await admin.from("wa_jobs").update({ status: "done", error: String(r || "").slice(0, 200) }).eq("id", j.id); }
    catch (e) { const tries = (j.tries || 0) + 1; await admin.from("wa_jobs").update({ status: tries < 5 ? "pending" : "failed", tries, error: String((e as Error).message).slice(0, 300), run_at: new Date(Date.now() + Math.pow(2, tries) * 60000).toISOString() }).eq("id", j.id); }
  }
  // auto-close idle chats (+ CSAT)
  const chat = await getChat();
  if (Number(chat.auto_close_hours) > 0) {
    const cut = new Date(Date.now() - Number(chat.auto_close_hours) * 3600e3).toISOString();
    const { data: idle } = await admin.from("wa_contacts").select("id,phone,name,last_inbound_at").eq("status", "open").not("last_msg_at", "is", null).lt("last_msg_at", cut).limit(100);
    for (const ct of idle || []) {
      await admin.from("wa_contacts").update({ status: "closed" }).eq("id", ct.id);
      await admin.from("wa_convs").update({ closed_at: now() }).eq("contact_id", ct.id).is("closed_at", null);
      await admin.from("wa_messages").insert({ contact_id: ct.id, direction: "event", type: "event", body: "Auto-closed after " + chat.auto_close_hours + "h of no activity" });
    }
  }
  await admin.from("wa_wf_sessions").update({ status: "timed_out" }).eq("status", "active").lt("expires_at", now());
  await admin.from("wa_jobs").delete().in("status", ["done"]).lt("created_at", new Date(Date.now() - 7 * 864e5).toISOString());
  // one-time campaign fan-out
  const { data } = await admin.from("wa_campaigns").select("id").eq("status", "sending").order("id").limit(3);
  for (const c of data || []) { if (Date.now() > deadline) break; try { await campaignRun(c.id, deadline); } catch (e) { console.error("camp", e); } }
}
export async function sendCsat(ct: any) {
  const chat = await getChat(); if (!chat.csat_on) return;
  if (!ct.last_inbound_at || Date.now() - new Date(ct.last_inbound_at).getTime() > 23 * 3600e3) return;
  await sendBot(ct, { type: "interactive", interactive: { type: "button", body: { text: chat.csat_text || "How was your chat with us?" }, action: { buttons: [{ type: "reply", reply: { id: "csat:3", title: "😀 Great" } }, { type: "reply", reply: { id: "csat:2", title: "🙂 Okay" } }, { type: "reply", reply: { id: "csat:1", title: "🙁 Not good" } }] } } }, "csat");
}
export { HUB };
