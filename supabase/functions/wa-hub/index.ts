// deno-lint-ignore-file no-explicit-any
// Putchi WhatsApp CRM hub: Meta Cloud API webhook + sending + campaigns + Shopify contact import.
import { createClient } from "jsr:@supabase/supabase-js@2";
declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void };

const URL0 = Deno.env.get("SUPABASE_URL")!;
const admin = createClient(URL0, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-key", "Access-Control-Allow-Methods": "GET, POST, OPTIONS" };
const J = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const G = "https://graph.facebook.com/v25.0";
const now = () => new Date().toISOString();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const bg = (p: Promise<unknown>) => EdgeRuntime.waitUntil(p.catch((e) => console.error("bg", e)));

async function secret(k: string) { const { data } = await admin.from("app_secrets").select("value").eq("key", k).maybeSingle(); return data?.value as string | undefined; }
async function setting(k: string, d = "") { const { data } = await admin.from("app_settings").select("value").eq("key", k).maybeSingle(); return (data?.value as string | undefined) ?? d; }
async function put(k: string, v: string) { await admin.from("app_settings").upsert({ key: k, value: v, updated_at: now() }); }
async function cfg() {
  const [token, phone, waba] = await Promise.all([secret("wa_token"), secret("wa_phone_id"), secret("wa_waba_id")]);
  if (!token || !phone) throw new Error("WhatsApp is not connected yet. Open WhatsApp → Settings and add the number.");
  return { token, phone, waba: waba || "" };
}

// ---------- Meta Graph ----------
function friendly(e: any, status: number) {
  const code = e?.code; const m = e?.error_user_msg || e?.error_data?.details || e?.message || `Request failed (${status})`;
  if (code === 131047) return "24-hour window closed. Send an approved template instead.";
  if (code === 131026) return "This number is not on WhatsApp or can't receive messages.";
  if (code === 131051) return "Unsupported message type.";
  if (code === 132001) return "Template not found or not approved for this language.";
  if (code === 132000) return "Template variables don't match. Check the number of {{1}} {{2}} values.";
  if (code === 131049) return "Meta held this marketing message to protect the customer's experience (too many marketing messages recently).";
  if (code === 131050) return "Customer has stopped marketing messages from you.";
  if (code === 130472) return "Number is part of a Meta experiment and didn't get marketing messages.";
  if (code === 190) return "WhatsApp token expired or wrong. Update it in WhatsApp → Settings.";
  if (code === 131056) return "Too many messages to this person too fast. Try again in a moment.";
  if (code === 130429 || code === 80007) return "Rate limit hit. Slow down and try again.";
  return String(m);
}
async function graph(path: string, token: string, init: RequestInit = {}) {
  const r = await fetch(path.startsWith("http") ? path : `${G}/${path}`, { ...init, headers: { Authorization: `Bearer ${token}`, ...(init.body && typeof init.body === "string" ? { "Content-Type": "application/json" } : {}), ...(init.headers || {}) }, signal: AbortSignal.timeout(30000) });
  const t = await r.text(); let d: any = {}; try { d = JSON.parse(t); } catch (_) { d = { raw: t }; }
  if (!r.ok || d?.error) { const err: any = new Error(friendly(d?.error, r.status)); err.code = d?.error?.code; throw err; }
  return d;
}
async function sendRaw(c: { token: string; phone: string }, to: string, msg: any) {
  const d = await graph(`${c.phone}/messages`, c.token, { method: "POST", body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", to: to.replace(/^\+/, ""), ...msg }) });
  return d?.messages?.[0]?.id as string;
}

// ---------- helpers ----------
function normPhone(p: string | null | undefined) {
  const d = String(p || "").replace(/[^0-9]/g, "");
  if (d.length < 10) return null;
  const last = d.slice(-10);
  return d.length === 10 || d.startsWith("91") || d.startsWith("091") ? "+91" + last : "+" + d;
}
function fill(s: string, ct: any) {
  const first = String(ct?.name || "").trim().split(/\s+/)[0] || "";
  return String(s ?? "").replace(/\{(\w+)(?:\.(\w+))?\}/g, (_m, a, b) => {
    if (a === "name") return ct?.name || "there";
    if (a === "first_name") return first || "there";
    if (a === "phone") return ct?.phone || "";
    if (a === "email") return ct?.email || "";
    if (a === "trait" && b) { const v = ct?.traits?.[b]; return v == null ? "" : String(v); }
    return "";
  }).trim() || "-";
}
function preview(type: string, body: string | null) {
  if (body) return body.slice(0, 160);
  return ({ image: "📷 Photo", video: "🎥 Video", audio: "🎤 Voice", document: "📄 Document", sticker: "Sticker", location: "📍 Location", contacts: "👤 Contact", template: "Template" } as any)[type] || type;
}
// Build template components from the template definition + var map.
// var_map: { header: ["{name}"], body: ["{first_name}", "{trait.last_order_name}"], buttons: { "0": "{trait.checkout_url}" } }
function buildComponents(tpl: any, vm: any, ct: any, headerMedia?: string | null) {
  const comps: any[] = []; vm = vm || {};
  for (const c of (tpl?.components || [])) {
    if (c.type === "HEADER") {
      if (c.format === "TEXT" && /\{\{\d+\}\}/.test(c.text || "")) comps.push({ type: "header", parameters: (vm.header || ["{first_name}"]).map((v: string) => ({ type: "text", text: fill(v, ct) })) });
      else if (["IMAGE", "VIDEO", "DOCUMENT"].includes(c.format)) {
        const link = headerMedia || c.example?.header_handle?.[0];
        if (link) { const k = c.format.toLowerCase(); comps.push({ type: "header", parameters: [{ type: k, [k]: { link } }] }); }
      }
    }
    if (c.type === "BODY") {
      const n = (String(c.text || "").match(/\{\{\d+\}\}/g) || []).length;
      if (n) { const arr = vm.body || []; comps.push({ type: "body", parameters: Array.from({ length: n }, (_, i) => ({ type: "text", text: fill(arr[i] ?? "{first_name}", ct) })) }); }
    }
    if (c.type === "BUTTONS") {
      (c.buttons || []).forEach((b: any, i: number) => {
        if (b.type === "URL" && /\{\{1\}\}/.test(b.url || "")) comps.push({ type: "button", sub_type: "url", index: String(i), parameters: [{ type: "text", text: fill(vm.buttons?.[String(i)] ?? "", ct) }] });
        if (b.type === "COPY_CODE") comps.push({ type: "button", sub_type: "copy_code", index: String(i), parameters: [{ type: "coupon_code", coupon_code: fill(vm.buttons?.[String(i)] ?? "", ct) }] });
      });
    }
  }
  return comps;
}
function renderTemplateText(tpl: any, comps: any[]) {
  const body = (tpl?.components || []).find((c: any) => c.type === "BODY")?.text || tpl?.name || "";
  const p = comps.find((c) => c.type === "body")?.parameters || [];
  return String(body).replace(/\{\{(\d+)\}\}/g, (_m, i) => p[Number(i) - 1]?.text ?? "");
}
async function getTemplate(name: string, lang?: string | null) {
  let q = admin.from("wa_templates").select("*").eq("name", name);
  if (lang) q = q.eq("language", lang);
  const { data } = await q.limit(1);
  return data?.[0];
}
async function waUsers(): Promise<string[]> {
  const { data } = await admin.from("profiles").select("id,role,modules,active").eq("active", true);
  return (data || []).filter((p: any) => p.role === "admin" || p.role === "founder" || (p.modules || []).includes("whatsapp") || (p.modules || []).includes("support")).map((p: any) => p.id);
}

// ---------- outbound ----------
async function sendToContact(contactId: number, kind: "text" | "template" | "media", b: any, uid: string | null) {
  const c = await cfg();
  const { data: ct } = await admin.from("wa_contacts").select("*").eq("id", contactId).single();
  if (!ct) throw new Error("Contact not found");
  let msg: any, body = "", type = kind as string, tname: string | null = null, payload: any = {};
  if (kind === "text" || kind === "media") {
    if (!ct.last_inbound_at || Date.now() - new Date(ct.last_inbound_at).getTime() > 24 * 3600e3) throw new Error("24-hour window closed. Send an approved template instead.");
  }
  if (kind === "text") { body = String(b.text || "").trim(); if (!body) throw new Error("Type a message"); msg = { type: "text", text: { body: body.slice(0, 4096), preview_url: /https?:\/\//.test(body) } }; }
  else if (kind === "media") {
    const path = String(b.path || ""); if (!path) throw new Error("No file");
    const { data: su, error } = await admin.storage.from("wa-media").createSignedUrl(path, 3600); if (error) throw new Error(error.message);
    const mk = ["image", "video", "audio", "document"].includes(b.media) ? b.media : "document";
    type = mk; body = String(b.caption || "");
    msg = { type: mk, [mk]: { link: su.signedUrl, ...(body && mk !== "audio" ? { caption: body } : {}), ...(mk === "document" ? { filename: b.filename || path.split("/").pop() } : {}) } };
    payload = { filename: b.filename || null };
  } else {
    const tpl = await getTemplate(String(b.name || ""), b.lang || null); if (!tpl) throw new Error("Template not found. Sync templates first.");
    if (tpl.status !== "APPROVED") throw new Error("Template is " + String(tpl.status).toLowerCase() + ", not approved yet.");
    if (!ct.opted && tpl.category === "MARKETING") throw new Error("This contact opted out of marketing messages.");
    const comps = buildComponents(tpl, b.var_map, ct, b.header_media);
    msg = { type: "template", template: { name: tpl.name, language: { code: tpl.language }, ...(comps.length ? { components: comps } : {}) } };
    body = renderTemplateText(tpl, comps); tname = tpl.name; payload = { category: tpl.category, components: comps };
  }
  const wamid = await sendRaw(c, ct.phone, msg);
  const { data: row } = await admin.from("wa_messages").insert({ contact_id: ct.id, direction: "out", type, body, payload, wamid, status: "sent", template_name: tname, campaign_id: b.campaign_id || null, sent_by: uid, media_path: kind === "media" ? b.path : null, status_at: now() }).select("*").single();
  await admin.from("wa_contacts").update({ last_msg_at: now(), last_preview: "You: " + preview(type, body), unread: 0, updated_at: now() }).eq("id", ct.id);
  return row;
}

// ---------- webhook ----------
async function verifySig(raw: string, sig: string | null) {
  const appSecret = await secret("wa_app_secret");
  if (!appSecret) return true; // not configured: accept (verify token protects subscription)
  if (!sig?.startsWith("sha256=")) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(appSecret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(raw)));
  const hex = Array.from(mac).map((x) => x.toString(16).padStart(2, "0")).join("");
  const want = sig.slice(7); if (want.length !== hex.length) return false;
  let diff = 0; for (let i = 0; i < hex.length; i++) diff |= hex.charCodeAt(i) ^ want.charCodeAt(i);
  return diff === 0;
}
const RANK: Record<string, number> = { sent: 1, delivered: 2, read: 3, failed: 9 };
async function handleStatus(s: any) {
  const { data: m } = await admin.from("wa_messages").select("id,status,campaign_id").eq("wamid", s.id).maybeSingle();
  if (!m) return;
  const old = m.status || "sent", nw = String(s.status || "");
  if (!(nw in RANK) || RANK[nw] <= (RANK[old] || 0) || old === "failed") return;
  const err = s.errors?.[0] ? friendly({ code: s.errors[0].code, message: s.errors[0].error_data?.details || s.errors[0].title || s.errors[0].message }, 400) : null;
  await admin.from("wa_messages").update({ status: nw, status_at: new Date(Number(s.timestamp) * 1000 || Date.now()).toISOString(), ...(err ? { error: err } : {}) }).eq("id", m.id);
  if (m.campaign_id) {
    const dDel = (nw === "delivered" || nw === "read") && RANK[old] < 2 ? 1 : 0;
    const dRead = nw === "read" ? 1 : 0;
    const dFail = nw === "failed" ? 1 : 0;
    const dSent = nw === "failed" ? -1 : 0;
    await admin.rpc("wa_campaign_bump", { cid: m.campaign_id, d_att: 0, d_sent: dSent, d_del: dDel, d_read: dRead, d_fail: dFail, d_rep: 0 });
  }
}
function extract(m: any): { type: string; body: string | null; payload: any; media?: string } {
  const t = m.type;
  if (t === "text") return { type: t, body: m.text?.body || "", payload: {} };
  if (["image", "video", "audio", "document", "sticker"].includes(t)) return { type: t, body: m[t]?.caption || (t === "document" ? m[t]?.filename : null) || null, payload: { mime: m[t]?.mime_type, filename: m[t]?.filename, voice: m[t]?.voice }, media: m[t]?.id };
  if (t === "location") return { type: t, body: [m.location?.name, m.location?.address].filter(Boolean).join(", ") || `${m.location?.latitude},${m.location?.longitude}`, payload: m.location };
  if (t === "button") return { type: t, body: m.button?.text || "", payload: m.button };
  if (t === "interactive") { const r = m.interactive?.button_reply || m.interactive?.list_reply || {}; return { type: t, body: r.title || "", payload: m.interactive }; }
  if (t === "reaction") return { type: t, body: m.reaction?.emoji || "", payload: m.reaction };
  if (t === "contacts") return { type: t, body: (m.contacts || []).map((c: any) => c.name?.formatted_name).join(", "), payload: { contacts: m.contacts } };
  if (t === "order") return { type: t, body: "🛒 Order from catalog", payload: m.order };
  return { type: t || "unknown", body: m.errors?.[0]?.title || null, payload: m };
}
async function saveMedia(token: string, mediaId: string, contactId: number, wamid: string, mime?: string) {
  try {
    const meta = await graph(mediaId, token);
    const r = await fetch(meta.url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(60000) });
    if (!r.ok) return;
    const buf = new Uint8Array(await r.arrayBuffer());
    const ext = (String(mime || meta.mime_type || "").split("/")[1] || "bin").split(";")[0].replace("mpeg", "mp3").replace("ogg", "ogg");
    const path = `in/${contactId}/${wamid.replace(/[^A-Za-z0-9]/g, "").slice(-24)}.${ext}`;
    const up = await admin.storage.from("wa-media").upload(path, buf, { contentType: mime || meta.mime_type || "application/octet-stream", upsert: true });
    if (!up.error) await admin.from("wa_messages").update({ media_path: path }).eq("wamid", wamid);
  } catch (e) { console.error("media", e); }
}
async function handleInbound(m: any, contacts: any[]) {
  const phone = normPhone(m.from); if (!phone) return;
  const prof = contacts.find((c: any) => c.wa_id === m.from)?.profile?.name || null;
  let { data: ct } = await admin.from("wa_contacts").select("id,name,assignee,unread,opted").eq("phone", phone).maybeSingle();
  if (!ct) {
    const ins = await admin.from("wa_contacts").insert({ phone, name: prof, source: "whatsapp", tags: [] }).select("id,name,assignee,unread,opted").single();
    ct = ins.data || (await admin.from("wa_contacts").select("id,name,assignee,unread,opted").eq("phone", phone).single()).data;
  } else if (!ct.name && prof) await admin.from("wa_contacts").update({ name: prof }).eq("id", ct.id);
  if (!ct) return;
  const x = extract(m);
  if (x.type === "reaction") { // reaction to one of our messages: store on that message
    if (m.reaction?.message_id) { const { data: tm } = await admin.from("wa_messages").select("id,payload").eq("wamid", m.reaction.message_id).maybeSingle(); if (tm) await admin.from("wa_messages").update({ payload: { ...(tm.payload || {}), reaction: m.reaction.emoji || null } }).eq("id", tm.id); }
    return;
  }
  const ins = await admin.from("wa_messages").insert({ contact_id: ct.id, direction: "in", type: x.type, body: x.body, payload: { ...x.payload, context: m.context || undefined, referral: m.referral || undefined }, wamid: m.id, status: "received", created_at: new Date(Number(m.timestamp) * 1000 || Date.now()).toISOString() }).select("id").single();
  if (ins.error) return; // duplicate delivery
  const { data: unread } = await admin.rpc("wa_touch_in", { cid: ct.id, preview: preview(x.type, x.body) });
  // opt-out / opt-in keywords
  const txt = String(x.body || "").trim().toUpperCase();
  if (["STOP", "UNSUBSCRIBE", "STOP ALL", "OPT OUT"].includes(txt)) await admin.from("wa_contacts").update({ opted: false, opted_out_at: now() }).eq("id", ct.id);
  else if (["START", "SUBSCRIBE", "UNSTOP"].includes(txt) && !ct.opted) await admin.from("wa_contacts").update({ opted: true, opted_out_at: null }).eq("id", ct.id);
  // campaign reply attribution (latest campaign message in the last 3 days, counted once)
  const { data: lastOut } = await admin.from("wa_messages").select("id,campaign_id,payload").eq("contact_id", ct.id).eq("direction", "out").not("campaign_id", "is", null).gte("created_at", new Date(Date.now() - 3 * 864e5).toISOString()).order("id", { ascending: false }).limit(1);
  const lo = lastOut?.[0];
  if (lo && !lo.payload?.replied) {
    await admin.from("wa_messages").update({ payload: { ...(lo.payload || {}), replied: true } }).eq("id", lo.id);
    await admin.rpc("wa_campaign_bump", { cid: lo.campaign_id, d_att: 0, d_sent: 0, d_del: 0, d_read: 0, d_fail: 0, d_rep: 1 });
  }
  // notify on the first unread message of a burst
  if (Number(unread) === 1) {
    const who = ct.assignee ? [ct.assignee] : await waUsers();
    if (who.length) await admin.rpc("notify_users", { uids: who, t: "💬 " + (ct.name || prof || phone), b: preview(x.type, x.body), k: "wa", r: "c" + ct.id });
  }
  if (x.media) { const tok = await secret("wa_token"); if (tok) await saveMedia(tok, x.media, ct.id, m.id, x.payload?.mime); }
}
async function handleWebhook(body: any) {
  for (const e of body.entry || []) for (const ch of e.changes || []) {
    const v = ch.value || {};
    if (ch.field === "message_template_status_update") { await admin.from("wa_templates").update({ status: v.event, updated_at: now() }).eq("id", String(v.message_template_id)); continue; }
    if (ch.field === "message_template_quality_update") { await admin.from("wa_templates").update({ quality: v.new_quality_score, updated_at: now() }).eq("id", String(v.message_template_id)); continue; }
    if (ch.field === "phone_number_quality_update") { await put("wa_quality_event", JSON.stringify({ ...v, at: now() })); continue; }
    for (const m of v.messages || []) { try { await handleInbound(m, v.contacts || []); } catch (er) { console.error("in", er); } }
    for (const s of v.statuses || []) { try { await handleStatus(s); } catch (er) { console.error("st", er); } }
  }
}

// ---------- templates ----------
async function syncTemplates() {
  const c = await cfg(); if (!c.waba) throw new Error("Add the WhatsApp Business Account ID in Settings.");
  let url: string | null = `${c.waba}/message_templates?fields=id,name,language,status,category,components,quality_score&limit=100`;
  const seen: string[] = []; let n = 0;
  while (url) {
    const d: any = await graph(url, c.token);
    const rows = (d.data || []).map((t: any) => ({ id: String(t.id), name: t.name, language: t.language, category: t.category, status: t.status, components: t.components || [], quality: t.quality_score?.score || null, updated_at: now() }));
    if (rows.length) { const r = await admin.from("wa_templates").upsert(rows); if (r.error) throw new Error(r.error.message); }
    rows.forEach((r: any) => seen.push(r.id)); n += rows.length;
    url = d.paging?.next || null;
  }
  if (seen.length) await admin.from("wa_templates").delete().not("id", "in", `(${seen.map((s) => `"${s}"`).join(",")})`);
  else await admin.from("wa_templates").delete().neq("id", "");
  await put("wa_templates_sync", now());
  return n;
}
async function createTemplate(b: any) {
  const c = await cfg(); if (!c.waba) throw new Error("Add the WhatsApp Business Account ID in Settings.");
  const name = String(b.name || "").toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 512);
  if (!name) throw new Error("Give the template a name");
  const body = String(b.body || "").trim(); if (!body) throw new Error("Write the message body");
  const comps: any[] = [];
  if (b.header_text) comps.push({ type: "HEADER", format: "TEXT", text: String(b.header_text).slice(0, 60), ...(/\{\{1\}\}/.test(b.header_text) ? { example: { header_text: [b.header_example || "Priya"] } } : {}) });
  const nv = (body.match(/\{\{\d+\}\}/g) || []).length;
  comps.push({ type: "BODY", text: body, ...(nv ? { example: { body_text: [Array.from({ length: nv }, (_, i) => (b.examples || [])[i] || ["Priya", "#1234", "₹1,499", "tomorrow"][i] || "sample")] } } : {}) });
  if (b.footer) comps.push({ type: "FOOTER", text: String(b.footer).slice(0, 60) });
  const btns: any[] = [];
  for (const x of (b.buttons || []).slice(0, 10)) {
    if (x.type === "QUICK_REPLY" && x.text) btns.push({ type: "QUICK_REPLY", text: String(x.text).slice(0, 25) });
    if (x.type === "URL" && x.text && x.url) btns.push({ type: "URL", text: String(x.text).slice(0, 25), url: x.url, ...(/\{\{1\}\}/.test(x.url) ? { example: [x.url.replace("{{1}}", "sample")] } : {}) });
    if (x.type === "PHONE_NUMBER" && x.text && x.phone) btns.push({ type: "PHONE_NUMBER", text: String(x.text).slice(0, 25), phone_number: x.phone });
  }
  if (btns.length) comps.push({ type: "BUTTONS", buttons: btns });
  const d = await graph(`${c.waba}/message_templates`, c.token, { method: "POST", body: JSON.stringify({ name, language: b.language || "en", category: ["MARKETING", "UTILITY", "AUTHENTICATION"].includes(b.category) ? b.category : "MARKETING", components: comps }) });
  await admin.from("wa_templates").upsert({ id: String(d.id), name, language: b.language || "en", category: d.category || b.category || "MARKETING", status: d.status || "PENDING", components: comps, updated_at: now() });
  return d;
}

// ---------- campaigns ----------
async function campaignRun(id: number, deadline: number) {
  const lockKey = "wa_run_" + id; const lk = await setting(lockKey);
  if (lk && Date.now() - Number(lk) < 90000) return { skipped: "running" };
  await put(lockKey, String(Date.now()));
  try {
    const c = await cfg();
    const { data: cp } = await admin.from("wa_campaigns").select("*").eq("id", id).single();
    if (!cp || cp.status !== "sending") return { skipped: cp?.status };
    const tpl = await getTemplate(cp.template_name, cp.template_lang);
    if (!tpl || tpl.status !== "APPROVED") { await admin.from("wa_campaigns").update({ status: "failed", error: "Template missing or not approved", finished_at: now() }).eq("id", id); return { error: "template" }; }
    let cursor = Number(cp.cursor || 0), done = 0;
    while (Date.now() < deadline) {
      const { data: batch, error } = await admin.rpc("wa_audience", { aud: cp.audience || {}, after_id: cursor, lim: 40 });
      if (error) throw new Error(error.message);
      if (!batch?.length) { await admin.from("wa_campaigns").update({ status: "completed", finished_at: now(), cursor, updated_at: now() }).eq("id", id); break; }
      // skip contacts who already got this campaign (safe re-runs)
      const { data: already } = await admin.from("wa_messages").select("contact_id").eq("campaign_id", id).in("contact_id", batch.map((x: any) => x.id));
      const skip = new Set((already || []).map((a: any) => a.contact_id));
      const todo = batch.filter((x: any) => !skip.has(x.id) && !(tpl.category === "MARKETING" && !x.opted));
      let sent = 0, failed = 0;
      for (let i = 0; i < todo.length; i += 8) {
        await Promise.all(todo.slice(i, i + 8).map(async (ct: any) => {
          const comps = buildComponents(tpl, cp!.var_map, ct, cp!.header_media);
          const body = renderTemplateText(tpl, comps);
          try {
            const wamid = await sendRaw(c, ct.phone, { type: "template", template: { name: tpl.name, language: { code: tpl.language }, ...(comps.length ? { components: comps } : {}) } });
            await admin.from("wa_messages").insert({ contact_id: ct.id, direction: "out", type: "template", body, payload: { category: tpl.category }, wamid, status: "sent", template_name: tpl.name, campaign_id: id, status_at: now() });
            await admin.from("wa_contacts").update({ last_msg_at: now(), last_preview: "📣 " + body.slice(0, 120), updated_at: now() }).eq("id", ct.id);
            sent++;
          } catch (e) {
            await admin.from("wa_messages").insert({ contact_id: ct.id, direction: "out", type: "template", body, payload: { category: tpl.category }, status: "failed", error: String((e as Error).message).slice(0, 300), template_name: tpl.name, campaign_id: id, status_at: now() });
            failed++;
            if ((e as any).code === 190) throw e;
          }
        }));
        await sleep(150);
      }
      cursor = batch[batch.length - 1].id; done += todo.length;
      await admin.rpc("wa_campaign_bump", { cid: id, d_att: todo.length, d_sent: sent, d_del: 0, d_read: 0, d_fail: failed, d_rep: 0 });
      await admin.from("wa_campaigns").update({ cursor }).eq("id", id);
      await put(lockKey, String(Date.now()));
      const { data: st } = await admin.from("wa_campaigns").select("status").eq("id", id).single();
      if (st?.status !== "sending") break; // paused by a manager
    }
    return { done, cursor };
  } catch (e) {
    await admin.from("wa_campaigns").update({ status: "failed", error: String((e as Error).message).slice(0, 300), updated_at: now() }).eq("id", id);
    throw e;
  } finally { await admin.from("app_settings").delete().eq("key", lockKey); }
}
async function tick() {
  await admin.from("wa_campaigns").update({ status: "sending", started_at: now() }).eq("status", "scheduled").lte("scheduled_at", now());
  const { data } = await admin.from("wa_campaigns").select("id").eq("status", "sending").order("id").limit(3);
  const deadline = Date.now() + 50000;
  for (const c of data || []) { try { await campaignRun(c.id, deadline); } catch (e) { console.error("camp", e); } }
}

// ---------- Shopify contact import ----------
async function shopToken(shop: string): Promise<string> {
  const fixed = await secret("shopify_token"); if (fixed) return fixed;
  const cached = await secret("shopify_access");
  if (cached) { try { const c = JSON.parse(cached); if (c.t && c.exp > Date.now() + 10 * 60000) return c.t; } catch (_) { /* */ } }
  const id = await secret("shopify_client_id"), sec = await secret("shopify_client_secret");
  if (!id || !sec) throw new Error("Shopify not connected");
  const r = await fetch(`https://${shop}/admin/oauth/access_token`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "client_credentials", client_id: id, client_secret: sec }) });
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error("Shopify login failed (" + r.status + ")");
  await admin.from("app_secrets").upsert({ key: "shopify_access", value: JSON.stringify({ t: j.access_token, exp: Date.now() + (Number(j.expires_in) || 86399) * 1000 }) });
  return String(j.access_token);
}
async function gql(shop: string, token: string, query: string, variables: Record<string, unknown>) {
  for (let a = 0; a < 6; a++) {
    const r = await fetch(`https://${shop}/admin/api/2026-07/graphql.json`, { method: "POST", headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": token }, body: JSON.stringify({ query, variables }) });
    if (r.status === 429) { await sleep(1500); continue; }
    const j: any = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error("Shopify API " + r.status);
    if (j.errors) { const s = JSON.stringify(j.errors); if (/THROTTLED/i.test(s)) { await sleep(2000); continue; } throw new Error("Shopify: " + s.slice(0, 300)); }
    const th = j.extensions?.cost?.throttleStatus;
    if (th && th.currentlyAvailable < 400) await sleep(Math.ceil((400 - th.currentlyAvailable) / (th.restoreRate || 50)) * 1000);
    return j.data;
  }
  throw new Error("Shopify throttled, try again");
}
const QO = `query($c:String){ orders(first:100, after:$c, sortKey:CREATED_AT){ pageInfo{hasNextPage endCursor} nodes{ id name createdAt cancelledAt test currentTotalPriceSet{shopMoney{amount}} CUST shippingAddress{ name phone city } billingAddress{ name phone city } } } }`;
const QO_FULL = QO.replace("CUST", "email customer{ firstName lastName email phone }");
const QO_MIN = QO.replace("CUST ", "");
async function importShopify(cursor: string | null, chain: number) {
  const shop = await setting("shopify_domain"); if (!shop) throw new Error("Shopify not connected");
  const token = await shopToken(shop);
  if (!cursor) { await admin.from("wa_import_tmp").delete().neq("phone", ""); }
  let minimal = (await setting("wa_import_min")) === "1";
  const deadline = Date.now() + 110000; let pages = 0, orders = Number(chain ? (await setting("wa_import_orders", "0")) : 0);
  do {
    let data: any;
    try { data = await gql(shop, token, minimal ? QO_MIN : QO_FULL, { c: cursor }); }
    catch (e) { if (!minimal && /access|customer|email|denied/i.test(String((e as Error).message))) { minimal = true; await put("wa_import_min", "1"); data = await gql(shop, token, QO_MIN, { c: cursor }); } else throw e; }
    const agg = new Map<string, any>();
    for (const o of data.orders.nodes) {
      if (o.test || o.cancelledAt) continue;
      const cu = o.customer || {}, sh = o.shippingAddress || {}, bi = o.billingAddress || {};
      const phone = normPhone(sh.phone || cu.phone || bi.phone); if (!phone) continue;
      orders++;
      const name = [cu.firstName, cu.lastName].filter(Boolean).join(" ") || sh.name || bi.name || null;
      const a = agg.get(phone) || { phone, name, email: o.email || cu.email || null, city: sh.city || bi.city || null, orders: 0, spent: 0, last_name: null, last_id: null, last_at: null };
      a.orders++; a.spent += Number(o.currentTotalPriceSet?.shopMoney?.amount || 0);
      if (!a.last_at || o.createdAt > a.last_at) { a.last_at = o.createdAt; a.last_name = o.name; a.last_id = String(o.id).split("/").pop(); if (sh.city) a.city = sh.city; }
      agg.set(phone, a);
    }
    if (agg.size) { const r = await admin.rpc("wa_import_add", { rows: [...agg.values()] }); if (r.error) throw new Error(r.error.message); }
    cursor = data.orders.pageInfo.hasNextPage ? data.orders.pageInfo.endCursor : null; pages++;
    await put("wa_import_status", JSON.stringify({ state: "running", orders, at: now() }));
  } while (cursor && Date.now() < deadline);
  await put("wa_import_orders", String(orders));
  if (cursor && chain < 40) { await selfCall({ action: "import_contacts", cursor, chain: chain + 1 }); return; }
  const { data: merged } = await admin.rpc("wa_import_merge");
  const { data: local } = await admin.rpc("wa_import_local");
  await put("wa_import_status", JSON.stringify({ state: "done", orders, shopify: merged, ...(local || {}), no_customer_scope: minimal, at: now() }));
}
async function selfCall(body: any) {
  const k = await secret("cron_key");
  try { await fetch(`${URL0}/functions/v1/wa-hub`, { method: "POST", headers: { "Content-Type": "application/json", "x-cron-key": k || "" }, body: JSON.stringify(body), signal: AbortSignal.timeout(8000) }); } catch (_) { /* fire and forget */ }
}

// ---------- server ----------
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const u = new URL(req.url);
  // Meta webhook verification
  if (req.method === "GET") {
    if (u.searchParams.get("hub.mode") === "subscribe") {
      const want = await secret("wa_verify_token");
      if (want && u.searchParams.get("hub.verify_token") === want) return new Response(u.searchParams.get("hub.challenge") || "", { status: 200 });
      return new Response("forbidden", { status: 403 });
    }
    return new Response("Putchi WhatsApp hub", { status: 200 });
  }
  const raw = await req.text();
  let b: any = {}; try { b = JSON.parse(raw || "{}"); } catch (_) { /* */ }
  // Meta webhook events
  if (b.object === "whatsapp_business_account") {
    if (!(await verifySig(raw, req.headers.get("x-hub-signature-256")))) return new Response("bad signature", { status: 401 });
    bg(handleWebhook(b));
    return new Response("ok", { status: 200 });
  }
  try {
    let uid: string | null = null, mgr = false;
    const cron = req.headers.get("x-cron-key");
    if (cron) { if (cron !== await secret("cron_key")) return J({ error: "bad key" }, 401); mgr = true; }
    else {
      const tok = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
      const { data: ud } = await admin.auth.getUser(tok); if (!ud?.user) return J({ error: "Please sign in again" }, 401);
      const { data: me } = await admin.from("profiles").select("role,active,modules").eq("id", ud.user.id).single();
      mgr = !!me?.active && (me.role === "admin" || me.role === "founder");
      const ok = mgr || (!!me?.active && ((me.modules || []).includes("whatsapp") || (me.modules || []).includes("support")));
      if (!ok) return J({ error: "Not allowed" }, 403);
      uid = ud.user.id;
    }
    const act = String(b.action || "");
    const needMgr = () => { if (!mgr) throw new Error("Only founders and admins can do this"); };

    if (act === "tick") { if (!cron) return J({ error: "cron only" }, 403); await tick(); return J({ ok: true }); }
    if (act === "status") {
      const c = await cfg();
      const ph = await graph(`${c.phone}?fields=display_phone_number,verified_name,quality_rating,messaging_limit_tier,code_verification_status,name_status,throughput,platform_type`, c.token);
      let waba: any = null; if (c.waba) { try { waba = await graph(`${c.waba}?fields=name,account_review_status,business_verification_status`, c.token); } catch (e) { waba = { error: String((e as Error).message) }; } }
      return J({ ok: true, phone: ph, waba, webhook: `${URL0}/functions/v1/wa-hub` });
    }
    if (act === "subscribe") { needMgr(); const c = await cfg(); if (!c.waba) throw new Error("Add the WhatsApp Business Account ID first"); await graph(`${c.waba}/subscribed_apps`, c.token, { method: "POST" }); return J({ ok: true }); }
    if (act === "send_text") return J({ ok: true, message: await sendToContact(Number(b.contact_id), "text", b, uid) });
    if (act === "send_media") return J({ ok: true, message: await sendToContact(Number(b.contact_id), "media", b, uid) });
    if (act === "send_template") return J({ ok: true, message: await sendToContact(Number(b.contact_id), "template", b, uid) });
    if (act === "start_chat") { // new number → contact (+ optional template)
      const phone = normPhone(b.phone); if (!phone) throw new Error("Enter a valid phone number");
      const { data: ex } = await admin.from("wa_contacts").select("id").eq("phone", phone).maybeSingle();
      const id = ex?.id || (await admin.from("wa_contacts").insert({ phone, name: b.name || null, source: "manual", tags: [] }).select("id").single()).data?.id;
      if (b.template) await sendToContact(id, "template", { name: b.template, lang: b.lang, var_map: b.var_map, header_media: b.header_media }, uid);
      return J({ ok: true, id });
    }
    if (act === "mark_read") {
      const cid = Number(b.contact_id);
      await admin.from("wa_contacts").update({ unread: 0 }).eq("id", cid);
      try { const { data: li } = await admin.from("wa_messages").select("wamid,created_at").eq("contact_id", cid).eq("direction", "in").order("id", { ascending: false }).limit(1); const w = li?.[0];
        if (w?.wamid && Date.now() - new Date(w.created_at).getTime() < 30 * 864e5) { const c = await cfg(); await graph(`${c.phone}/messages`, c.token, { method: "POST", body: JSON.stringify({ messaging_product: "whatsapp", status: "read", message_id: w.wamid }) }); } } catch (_) { /* blue ticks are best-effort */ }
      return J({ ok: true });
    }
    if (act === "sync_templates") return J({ ok: true, count: await syncTemplates() });
    if (act === "create_template") { needMgr(); return J({ ok: true, template: await createTemplate(b) }); }
    if (act === "delete_template") { needMgr(); const c = await cfg(); await graph(`${c.waba}/message_templates?name=${encodeURIComponent(String(b.name || ""))}`, c.token, { method: "DELETE" }); await admin.from("wa_templates").delete().eq("name", String(b.name || "")); return J({ ok: true }); }
    if (act === "campaign_start") {
      needMgr(); const id = Number(b.id);
      const { data: cp } = await admin.from("wa_campaigns").select("*").eq("id", id).single(); if (!cp) throw new Error("Campaign not found");
      const tpl = await getTemplate(cp.template_name, cp.template_lang); if (!tpl || tpl.status !== "APPROVED") throw new Error("Pick an approved template");
      if (b.at) { await admin.from("wa_campaigns").update({ status: "scheduled", scheduled_at: b.at, error: null }).eq("id", id); return J({ ok: true, scheduled: b.at }); }
      await admin.from("wa_campaigns").update({ status: "sending", started_at: cp.started_at || now(), error: null }).eq("id", id);
      bg(campaignRun(id, Date.now() + 120000));
      return J({ ok: true });
    }
    if (act === "campaign_test") { // send the campaign template to one number (e.g. your own)
      needMgr(); const { data: cp } = await admin.from("wa_campaigns").select("*").eq("id", Number(b.id)).single(); if (!cp) throw new Error("Campaign not found");
      const phone = normPhone(b.phone); if (!phone) throw new Error("Enter a valid phone number");
      const { data: ex } = await admin.from("wa_contacts").select("id").eq("phone", phone).maybeSingle();
      const id = ex?.id || (await admin.from("wa_contacts").insert({ phone, source: "manual", tags: ["test"] }).select("id").single()).data?.id;
      return J({ ok: true, message: await sendToContact(id, "template", { name: cp.template_name, lang: cp.template_lang, var_map: cp.var_map, header_media: cp.header_media }, uid) });
    }
    if (act === "import_contacts") {
      needMgr();
      if (!cron) { await put("wa_import_status", JSON.stringify({ state: "running", orders: 0, at: now() })); await admin.from("app_settings").delete().eq("key", "wa_import_min"); }
      bg(importShopify(b.cursor || null, Number(b.chain) || 0).catch(async (e) => { await put("wa_import_status", JSON.stringify({ state: "error", error: String((e as Error).message).slice(0, 300), at: now() })); }));
      return J({ ok: true, background: true });
    }
    if (act === "import_local") { needMgr(); const { data, error } = await admin.rpc("wa_import_local"); if (error) throw new Error(error.message); return J({ ok: true, ...data }); }
    return J({ error: "unknown action" }, 400);
  } catch (e) {
    return J({ error: String((e as Error).message || e) }, 400);
  }
});
