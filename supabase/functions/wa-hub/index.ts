// deno-lint-ignore-file no-explicit-any
// Putchi WhatsApp CRM hub: Meta Cloud API webhook, sending, templates, campaigns, automations, commerce, public API.
import { admin, ai, addEvent, bg, cfg, contactById, emit, friendly, graph, hmacHex, HUB, normPhone, notify, now, preview, put, randId, recordOut, safeEq, secret, sendRaw, sendTemplateTo, setting, upsertContact, waUsers } from "./core.ts";
import { afterInbound, campaignRun, getChat, kbCrawl, kbIngest, sendCsat, startWorkflow, tick, triggerEvent } from "./engine.ts";
import { razorpayWebhook, sendMenu, shopPoll } from "./commerce.ts";
import { importShopify } from "./importer.ts";

const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-key, x-api-key", "Access-Control-Allow-Methods": "GET, POST, OPTIONS" };
const J = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });

// ---------- outbound from the app ----------
async function sendFromApp(contactId: number, kind: "text" | "template" | "media", b: any, uid: string | null) {
  const c = await cfg();
  const ct = await contactById(contactId); if (!ct) throw new Error("Contact not found");
  if (kind === "template") return await sendTemplateTo(ct, String(b.name || ""), b.lang || null, b.var_map, b.header_media, { uid, campaignId: b.campaign_id || null });
  if (!ct.last_inbound_at || Date.now() - new Date(ct.last_inbound_at).getTime() > 24 * 3600e3) throw new Error("24-hour window closed. Send an approved template instead.");
  let msg: any, body = "", type: string = kind, payload: any = {};
  if (kind === "text") { body = String(b.text || "").trim(); if (!body) throw new Error("Type a message"); msg = { type: "text", text: { body: body.slice(0, 4096), preview_url: /https?:\/\//.test(body) } }; if (b.reply_to) msg.context = { message_id: b.reply_to }; }
  else {
    const path = String(b.path || ""); if (!path) throw new Error("No file");
    const { data: su, error } = await admin.storage.from("wa-media").createSignedUrl(path, 3600); if (error) throw new Error(error.message);
    const mk = ["image", "video", "audio", "document"].includes(b.media) ? b.media : "document";
    type = mk; body = String(b.caption || "");
    msg = { type: mk, [mk]: { link: su.signedUrl, ...(body && mk !== "audio" ? { caption: body } : {}), ...(mk === "document" ? { filename: b.filename || path.split("/").pop() } : {}) } };
    payload = { filename: b.filename || null };
  }
  const wamid = await sendRaw(c, ct.phone, msg);
  const row = await recordOut(ct, { type, body, payload, wamid, sent_by: uid, media_path: kind === "media" ? b.path : null });
  if (uid) { // a person replied: pause the bot and stop any running workflow
    const chat = await getChat();
    await admin.from("wa_contacts").update({ unread: 0, bot_paused_until: new Date(Date.now() + (Number(chat.bot_pause_hours) || 12) * 3600e3).toISOString() }).eq("id", ct.id);
    await admin.from("wa_wf_sessions").update({ status: "stopped", updated_at: now() }).eq("contact_id", ct.id).eq("status", "active");
  }
  return row;
}

// ---------- webhook ----------
async function verifySig(raw: string, sig: string | null) {
  const appSecret = await secret("wa_app_secret");
  if (!appSecret) return true;
  if (!sig?.startsWith("sha256=")) return false;
  return safeEq(await hmacHex(appSecret, raw), sig.slice(7));
}
const RANK: Record<string, number> = { sent: 1, delivered: 2, read: 3, failed: 9 };
async function handleStatus(s: any) {
  const { data: m } = await admin.from("wa_messages").select("id,status,campaign_id,contact_id").eq("wamid", s.id).maybeSingle();
  if (!m) return;
  const old = m.status || "sent", nw = String(s.status || "");
  if (!(nw in RANK) || RANK[nw] <= (RANK[old] || 0) || old === "failed") return;
  const err = s.errors?.[0] ? friendly({ code: s.errors[0].code, message: s.errors[0].error_data?.details || s.errors[0].title || s.errors[0].message }, 400) : null;
  await admin.from("wa_messages").update({ status: nw, status_at: new Date(Number(s.timestamp) * 1000 || Date.now()).toISOString(), ...(err ? { error: err } : {}) }).eq("id", m.id);
  await emit("message_status", { wamid: s.id, status: nw, contact_id: m.contact_id, campaign_id: m.campaign_id, error: err });
  if (m.campaign_id) {
    const dDel = (nw === "delivered" || nw === "read") && RANK[old] < 2 ? 1 : 0;
    await admin.rpc("wa_campaign_bump", { cid: m.campaign_id, d_att: 0, d_sent: nw === "failed" ? -1 : 0, d_del: dDel, d_read: nw === "read" ? 1 : 0, d_fail: nw === "failed" ? 1 : 0, d_rep: 0 });
  }
}
function extract(m: any): { type: string; body: string | null; payload: any; media?: string } {
  const t = m.type;
  if (t === "text") return { type: t, body: m.text?.body || "", payload: {} };
  if (["image", "video", "audio", "document", "sticker"].includes(t)) return { type: t, body: m[t]?.caption || (t === "document" ? m[t]?.filename : null) || null, payload: { mime: m[t]?.mime_type, filename: m[t]?.filename, voice: m[t]?.voice }, media: m[t]?.id };
  if (t === "location") return { type: t, body: [m.location?.name, m.location?.address].filter(Boolean).join(", ") || `${m.location?.latitude},${m.location?.longitude}`, payload: m.location };
  if (t === "button") return { type: t, body: m.button?.text || "", payload: m.button };
  if (t === "interactive") {
    if (m.interactive?.type === "nfm_reply") { let resp: any = {}; try { resp = JSON.parse(m.interactive.nfm_reply.response_json || "{}"); } catch (_) { /* */ } return { type: "form", body: Object.entries(resp).filter(([k]) => k !== "flow_token").map(([k, v]) => k + ": " + v).join("\n").slice(0, 1000), payload: { form: resp } }; }
    const r = m.interactive?.button_reply || m.interactive?.list_reply || {}; return { type: t, body: r.title || "", payload: m.interactive };
  }
  if (t === "reaction") return { type: t, body: m.reaction?.emoji || "", payload: m.reaction };
  if (t === "contacts") return { type: t, body: (m.contacts || []).map((c: any) => c.name?.formatted_name).join(", "), payload: { contacts: m.contacts } };
  if (t === "order") return { type: t, body: "🛒 Cart · " + (m.order?.product_items || []).length + " item(s)", payload: m.order };
  return { type: t || "unknown", body: m.errors?.[0]?.title || null, payload: m };
}
async function saveMedia(token: string, mediaId: string, contactId: number, wamid: string, mime?: string) {
  try {
    const meta = await graph(mediaId, token);
    const r = await fetch(meta.url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(60000) });
    if (!r.ok) return;
    const buf = new Uint8Array(await r.arrayBuffer());
    const ext = (String(mime || meta.mime_type || "").split("/")[1] || "bin").split(";")[0].replace("mpeg", "mp3");
    const path = `in/${contactId}/${wamid.replace(/[^A-Za-z0-9]/g, "").slice(-24)}.${ext}`;
    const up = await admin.storage.from("wa-media").upload(path, buf, { contentType: mime || meta.mime_type || "application/octet-stream", upsert: true });
    if (!up.error) await admin.from("wa_messages").update({ media_path: path }).eq("wamid", wamid);
  } catch (e) { console.error("media", e); }
}
async function handleInbound(m: any, contacts: any[]) {
  const phone = normPhone(m.from); if (!phone) return;
  const prof = contacts.find((c: any) => c.wa_id === m.from)?.profile?.name || null;
  let { data: ct } = await admin.from("wa_contacts").select("*").eq("phone", phone).maybeSingle();
  let isNew = false;
  if (!ct) {
    const ins = await admin.from("wa_contacts").insert({ phone, name: prof, wa_name: prof, source: "whatsapp", tags: [] }).select("*").single();
    ct = ins.data || (await admin.from("wa_contacts").select("*").eq("phone", phone).single()).data; isNew = !!ins.data;
  } else if (prof && (ct.wa_name !== prof || !ct.name)) { await admin.from("wa_contacts").update({ wa_name: prof, ...(ct.name ? {} : { name: prof }) }).eq("id", ct.id); if (!ct.name) ct.name = prof; }
  if (!ct) return;
  const x = extract(m);
  if (x.type === "reaction") {
    if (m.reaction?.message_id) { const { data: tm } = await admin.from("wa_messages").select("id,payload").eq("wamid", m.reaction.message_id).maybeSingle(); if (tm) await admin.from("wa_messages").update({ payload: { ...(tm.payload || {}), reaction: m.reaction.emoji || null } }).eq("id", tm.id); }
    return;
  }
  const flags = { isNewContact: isNew, wasClosed: ct.status === "closed", prevInboundAt: ct.last_inbound_at };
  const ins = await admin.from("wa_messages").insert({ contact_id: ct.id, direction: "in", type: x.type, body: x.body, payload: { ...x.payload, context: m.context || undefined, referral: m.referral || undefined }, wamid: m.id, status: "received", created_at: new Date(Number(m.timestamp) * 1000 || Date.now()).toISOString() }).select("id").single();
  if (ins.error) return; // duplicate delivery
  const { data: unread } = await admin.rpc("wa_touch_in", { cid: ct.id, preview: preview(x.type, x.body) });
  ct.last_inbound_at = now(); ct.status = "open";
  const txt = String(x.body || "").trim().toUpperCase();
  if (["STOP", "UNSUBSCRIBE", "STOP ALL", "OPT OUT"].includes(txt)) { await admin.from("wa_contacts").update({ opted: false, opted_out_at: now() }).eq("id", ct.id); await addEvent(ct.id, "opted_out", {}); }
  else if (["START", "SUBSCRIBE", "UNSTOP"].includes(txt) && !ct.opted) { await admin.from("wa_contacts").update({ opted: true, opted_out_at: null }).eq("id", ct.id); await addEvent(ct.id, "opted_in", {}); }
  if (m.referral) await addEvent(ct.id, "ad_click", { source_url: m.referral.source_url, headline: m.referral.headline, ad_id: m.referral.source_id });
  if (x.type === "form") await addEvent(ct.id, "form_submitted", x.payload.form || {});
  // campaign reply attribution
  const { data: lastOut } = await admin.from("wa_messages").select("id,campaign_id,payload").eq("contact_id", ct.id).eq("direction", "out").not("campaign_id", "is", null).gte("created_at", new Date(Date.now() - 3 * 864e5).toISOString()).order("id", { ascending: false }).limit(1);
  const lo = lastOut?.[0];
  if (lo && !lo.payload?.replied) {
    await admin.from("wa_messages").update({ payload: { ...(lo.payload || {}), replied: true } }).eq("id", lo.id);
    await admin.rpc("wa_campaign_bump", { cid: lo.campaign_id, d_att: 0, d_sent: 0, d_del: 0, d_read: 0, d_fail: 0, d_rep: 1 });
  }
  if (x.media) { const tok = await secret("wa_token"); if (tok) bg(saveMedia(tok, x.media, ct.id, m.id, x.payload?.mime)); }
  try { await afterInbound(ct, x, m, flags); } catch (e) { console.error("afterInbound", e); }
  if (Number(unread) === 1 && !(ct.tags || []).includes("test")) { // first unread of a burst (test contacts stay quiet)
    const { data: fresh } = await admin.from("wa_contacts").select("assignee").eq("id", ct.id).single();
    const who = fresh?.assignee ? [fresh.assignee] : await waUsers();
    await notify(who, "💬 " + (ct.name || prof || phone), preview(x.type, x.body), "c" + ct.id);
  }
}
async function handleWebhook(body: any) {
  for (const e of body.entry || []) for (const ch of e.changes || []) {
    const v = ch.value || {};
    if (ch.field === "message_template_status_update") { await admin.from("wa_templates").update({ status: v.event, updated_at: now() }).eq("id", String(v.message_template_id)); continue; }
    if (ch.field === "message_template_quality_update") { await admin.from("wa_templates").update({ quality: v.new_quality_score, updated_at: now() }).eq("id", String(v.message_template_id)); continue; }
    if (ch.field === "phone_number_quality_update" || ch.field === "account_update") { await put("wa_quality_event", JSON.stringify({ field: ch.field, ...v, at: now() })); continue; }
    for (const m of v.messages || []) { try { await handleInbound(m, v.contacts || []); } catch (er) { console.error("in", er); } }
    for (const s of v.statuses || []) { try { await handleStatus(s); } catch (er) { console.error("st", er); } }
  }
}

// ---------- templates ----------
async function syncTemplates() {
  const c = await cfg(true); if (!c.waba) throw new Error("Add the WhatsApp Business Account ID in Settings.");
  let url: string | null = `${c.waba}/message_templates?fields=id,name,language,status,category,components,quality_score,rejected_reason&limit=100`;
  const seen: string[] = []; let n = 0;
  while (url) {
    const d: any = await graph(url, c.token);
    const rows = (d.data || []).map((t: any) => ({ id: String(t.id), name: t.name, language: t.language, category: t.category, status: t.status, components: t.components || [], quality: t.quality_score?.score || (t.rejected_reason && t.rejected_reason !== "NONE" ? "REJECTED: " + t.rejected_reason : null), updated_at: now() }));
    if (rows.length) { const r = await admin.from("wa_templates").upsert(rows); if (r.error) throw new Error(r.error.message); }
    rows.forEach((r: any) => seen.push(r.id)); n += rows.length;
    url = d.paging?.next || null;
  }
  if (seen.length) await admin.from("wa_templates").delete().not("id", "in", `(${seen.map((s) => `"${s}"`).join(",")})`);
  else await admin.from("wa_templates").delete().neq("id", "");
  await put("wa_templates_sync", now());
  return n;
}
async function metaUpload(path: string) {
  const appId = await secret("wa_app_id"); const c = await cfg(true);
  if (!appId) throw new Error("Add your Meta App ID in WhatsApp → Settings to upload media.");
  const { data: f, error } = await admin.storage.from("wa-media").download(path); if (error || !f) throw new Error("File not found");
  const buf = new Uint8Array(await f.arrayBuffer());
  const s = await graph(`${appId}/uploads?file_length=${buf.length}&file_type=${encodeURIComponent(f.type || "image/jpeg")}`, c.token, { method: "POST" });
  const r = await fetch(`https://graph.facebook.com/v25.0/${s.id}`, { method: "POST", headers: { Authorization: `OAuth ${c.token}`, file_offset: "0" }, body: buf });
  const d: any = await r.json(); if (!r.ok || !d.h) throw new Error(friendly(d?.error, r.status));
  return d.h as string;
}
async function createTemplate(b: any) {
  const c = await cfg(true); if (!c.waba) throw new Error("Add the WhatsApp Business Account ID in Settings.");
  const name = String(b.name || "").toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 512);
  if (!name) throw new Error("Give the template a name");
  const body = String(b.body || "").trim(); if (!body) throw new Error("Write the message body");
  const comps: any[] = [];
  const hk = String(b.header_kind || (b.header_text ? "TEXT" : "")).toUpperCase();
  if (hk === "TEXT" && b.header_text) comps.push({ type: "HEADER", format: "TEXT", text: String(b.header_text).slice(0, 60), ...(/\{\{1\}\}/.test(b.header_text) ? { example: { header_text: [b.header_example || "Priya"] } } : {}) });
  if (["IMAGE", "VIDEO", "DOCUMENT"].includes(hk)) { if (!b.header_path) throw new Error("Upload a sample " + hk.toLowerCase() + " for the header"); comps.push({ type: "HEADER", format: hk, example: { header_handle: [await metaUpload(b.header_path)] } }); }
  const nv = (body.match(/\{\{\d+\}\}/g) || []).length;
  comps.push({ type: "BODY", text: body, ...(nv ? { example: { body_text: [Array.from({ length: nv }, (_, i) => (b.examples || [])[i] || ["Priya", "#1042", "₹1,499", "tomorrow", "50"][i] || "sample")] } } : {}) });
  if (b.footer) comps.push({ type: "FOOTER", text: String(b.footer).slice(0, 60) });
  const btns: any[] = [];
  for (const x of (b.buttons || []).slice(0, 10)) {
    if (x.type === "QUICK_REPLY" && x.text) btns.push({ type: "QUICK_REPLY", text: String(x.text).slice(0, 25) });
    if (x.type === "URL" && x.text && (x.url || x.track)) { const url = x.track ? HUB + "?l={{1}}" : x.url; btns.push({ type: "URL", text: String(x.text).slice(0, 25), url, ...(/\{\{1\}\}/.test(url) ? { example: [url.replace("{{1}}", x.track ? "demo" : "sample")] } : {}) }); }
    if (x.type === "PHONE_NUMBER" && x.text && x.phone) btns.push({ type: "PHONE_NUMBER", text: String(x.text).slice(0, 25), phone_number: x.phone });
    if (x.type === "COPY_CODE" && x.example) btns.push({ type: "COPY_CODE", example: String(x.example).slice(0, 15) });
  }
  if (btns.length) comps.push({ type: "BUTTONS", buttons: btns });
  const d = await graph(`${c.waba}/message_templates`, c.token, { method: "POST", body: JSON.stringify({ name, language: b.language || "en", category: ["MARKETING", "UTILITY", "AUTHENTICATION"].includes(b.category) ? b.category : "MARKETING", allow_category_change: true, components: comps }) });
  await admin.from("wa_templates").upsert({ id: String(d.id), name, language: b.language || "en", category: d.category || b.category || "MARKETING", status: d.status || "PENDING", components: comps, updated_at: now() });
  return d;
}
const STARTER = [
  { name: "cod_confirmation", category: "UTILITY", body: "Hi {{1}}, thank you for your order {{2}} of {{3}} at Putchi! 💚\n\nPlease confirm your Cash on Delivery order so we can ship it.", buttons: [{ type: "QUICK_REPLY", text: "Confirm order" }, { type: "QUICK_REPLY", text: "Cancel order" }], examples: ["Priya", "#1042", "₹1,499"] },
  { name: "cod_to_prepaid", category: "MARKETING", body: "Hi {{1}}, pay online for your order {{2}} and save ₹{{3}}! 🎉\n\nOffer valid for 24 hours. Prepaid orders are dispatched faster.", footer: "Ignore if you prefer Cash on Delivery", buttons: [{ type: "URL", text: "Pay now & save", track: true }], examples: ["Priya", "#1042", "50"] },
  { name: "abandoned_cart_reminder", category: "MARKETING", body: "Hi {{1}}, you left something in your cart 🛍️\n\n{{2}}\n\nComplete your order before it sells out!", footer: "Reply STOP to unsubscribe", buttons: [{ type: "URL", text: "Complete order", track: true }], examples: ["Priya", "1× Feeding Kurti"] },
  { name: "order_confirmed", category: "UTILITY", body: "Hi {{1}}, your Putchi order {{2}} is confirmed ✅\nTotal: {{3}}\n\nWe'll message you when it ships.", buttons: [{ type: "URL", text: "View order", track: true }], examples: ["Priya", "#1042", "₹1,499"] },
  { name: "order_shipped", category: "UTILITY", body: "Good news {{1}}! Your order {{2}} has shipped 🚚\nCourier: {{3}}\nTracking no: {{4}}", buttons: [{ type: "URL", text: "Track order", track: true }], examples: ["Priya", "#1042", "Delhivery", "123456789"] },
];

// ---------- AI helpers ----------
async function aiTemplate(desc: string, category: string) {
  return await ai("You write WhatsApp Business message templates for Putchi (Indian maternity, feeding & baby wear brand). Follow Meta rules: no variable at the very start or end of the body, variables as {{1}} {{2}} in order, body under 600 chars, friendly, 1–3 emojis, clear call to action. Marketing needs an opt-out footer. Return JSON {name (snake_case), category (MARKETING|UTILITY), header_text (optional, max 60), body, footer (optional), buttons:[{type:QUICK_REPLY|URL, text, track?:true}], examples:[sample value per variable], variable_map:[e.g. \"{first_name}\",\"{trait.last_order_name}\"]}.", JSON.stringify({ description: desc, preferred_category: category || "auto" }), 1200);
}
async function aiFaq() {
  const { data: kb } = await admin.from("wa_kb").select("title,content").limit(40);
  if (!kb?.length) throw new Error("Train the AI on your website first (Automation → AI Agent → Train).");
  const r = await ai("From this store knowledge, write 8 common customer FAQ auto-replies for WhatsApp. Return JSON {faqs:[{name, keywords:[3-6 short phrases customers type], reply (<= 400 chars, warm)}]}.", JSON.stringify(kb.map((k: any) => ({ t: k.title, c: k.content.slice(0, 1200) }))), 2500);
  const rows = (r.faqs || []).slice(0, 10).map((f: any) => ({ name: f.name, keywords: (f.keywords || []).slice(0, 8), match: "contains", action: "text", payload: { text: f.reply }, enabled: false }));
  if (rows.length) await admin.from("wa_auto_replies").insert(rows);
  return rows.length;
}

// ---------- public API ----------
async function publicApi(path: string, b: any) {
  if (path.endsWith("/track/users")) {
    const phone = normPhone(b.phone || b.phoneNumber); if (!phone) throw new Error("phone required");
    const ct = await upsertContact(phone, { name: b.name || b.traits?.name, email: b.email || b.traits?.email, traits: b.traits || {}, source: "api" }, b.tags || []);
    return { ok: true, contact_id: ct.id, created: ct._new };
  }
  if (path.endsWith("/track/events")) {
    const phone = normPhone(b.phone || b.phoneNumber); if (!phone) throw new Error("phone required");
    const ev = String(b.event || "").trim(); if (!ev) throw new Error("event required");
    const ct = await upsertContact(phone, { source: "api", traits: b.traits }, []);
    const props = b.props || {};
    const eid = await addEvent(ct.id, ev, props);
    await triggerEvent(ct, ev, props, eid);
    return { ok: true, event_id: eid };
  }
  if (path.endsWith("/message")) {
    const phone = normPhone(b.phone || b.phoneNumber); if (!phone) throw new Error("phone required");
    const ct = await upsertContact(phone, { name: b.name, source: "api" }, []);
    if ((b.type || "template") === "template") {
      const t = b.template || {};
      const vm = { header: t.header_values || [], body: t.body_values || t.bodyValues || [], buttons: t.button_values || t.buttonValues || {} };
      const row = await sendTemplateTo(ct, t.name, t.language || t.languageCode || null, vm, t.header_media || null, { campaignId: b.campaign_id ? Number(b.campaign_id) : null });
      if (b.campaign_id) await admin.rpc("wa_campaign_bump", { cid: Number(b.campaign_id), d_att: 1, d_sent: 1, d_del: 0, d_read: 0, d_fail: 0, d_rep: 0 });
      return { ok: true, message_id: row?.id, wamid: row?.wamid };
    }
    const row = await sendFromApp(ct.id, "text", { text: b.text }, null);
    return { ok: true, message_id: row?.id, wamid: row?.wamid };
  }
  throw new Error("Unknown endpoint. Use /track/users, /track/events or /message");
}

// ---------- server ----------
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const u = new URL(req.url);
  const path = u.pathname.replace(/\/+$/, "");
  if (req.method === "GET") {
    const lid = u.searchParams.get("l") || (/\/l\/([A-Za-z0-9]+)$/.exec(path)?.[1] ?? null);
    if (lid) { // tracked link redirect
      const { data: l } = await admin.from("wa_links").select("*").eq("id", lid).maybeSingle();
      if (!l) return new Response("Link expired", { status: 404 });
      const first = !l.clicks;
      await admin.from("wa_links").update({ clicks: (l.clicks || 0) + 1, ...(first ? { first_click_at: now() } : {}) }).eq("id", lid);
      if (first) {
        if (l.campaign_id) await admin.rpc("wa_campaign_click", { cid: l.campaign_id });
        if (l.contact_id) bg(addEvent(l.contact_id, "link_clicked", { url: l.target, button: l.button, campaign_id: l.campaign_id }));
      }
      return new Response(null, { status: 302, headers: { Location: l.target } });
    }
    if (u.searchParams.get("hub.mode") === "subscribe") {
      const want = await secret("wa_verify_token");
      if (want && u.searchParams.get("hub.verify_token") === want) return new Response(u.searchParams.get("hub.challenge") || "", { status: 200 });
      return new Response("forbidden", { status: 403 });
    }
    return new Response("Putchi WhatsApp hub", { status: 200 });
  }
  const raw = await req.text();
  if (u.searchParams.get("razorpay") || path.endsWith("/razorpay")) { const r = await razorpayWebhook(raw, req.headers.get("x-razorpay-signature")); return new Response(r.status === 200 ? "ok" : "bad", { status: r.status }); }
  let b: any = {}; try { b = JSON.parse(raw || "{}"); } catch (_) { /* */ }
  if (b.object === "whatsapp_business_account") {
    if (!(await verifySig(raw, req.headers.get("x-hub-signature-256")))) return new Response("bad signature", { status: 401 });
    bg(handleWebhook(b));
    return new Response("ok", { status: 200 });
  }
  if (/\/(track\/users|track\/events|message)$/.test(path)) { // public API
    const apiKey = req.headers.get("x-api-key") || "";
    const want = await secret("wa_api_key");
    if (!want || !apiKey || !safeEq(apiKey, want)) return J({ error: "Invalid API key" }, 401);
    try { return J(await publicApi(path, b)); } catch (e) { return J({ error: String((e as Error).message) }, 400); }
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

    if (act === "simulate") {
      needMgr();
      const { SIM_PHONE } = await import("./core.ts");
      const { data: ex } = await admin.from("wa_contacts").select("id").eq("phone", SIM_PHONE).maybeSingle();
      if (b.reset && ex) { await admin.from("wa_contacts").delete().eq("id", ex.id); }
      if (b.reset) return J({ ok: true });
      if (!ex) await admin.from("wa_contacts").insert({ phone: SIM_PHONE, name: "Simulator", tags: ["test"], source: "manual" });
      if (b.start_workflow) {
        const { data: sc } = await admin.from("wa_contacts").select("*").eq("phone", SIM_PHONE).single();
        await admin.from("wa_contacts").update({ bot_paused_until: null, last_inbound_at: now() }).eq("id", sc.id);
        await startWorkflow({ ...sc, bot_paused_until: null }, Number(b.start_workflow), { order_id: "TEST1042", order_name: "#1042", _event: { order_name: "#1042", total: 1499, items: "1× Feeding Kurti", cod: true } });
        return J({ ok: true, contact_id: sc.id });
      }
      const m: any = { from: SIM_PHONE.replace("+", ""), id: "sim.in." + randId(12), timestamp: String(Math.floor(Date.now() / 1000)) };
      if (b.reply_id) { m.type = "interactive"; m.interactive = { type: String(b.reply_id).includes(":") && b.list ? "list_reply" : "button_reply", [b.list ? "list_reply" : "button_reply"]: { id: b.reply_id, title: b.text || "" } }; }
      else if (b.button) { m.type = "button"; m.button = { text: b.text, payload: b.text }; if (b.context) m.context = { id: b.context }; }
      else { m.type = "text"; m.text = { body: String(b.text || "") }; }
      await handleInbound(m, [{ wa_id: m.from, profile: { name: "Simulator" } }]);
      const { data: ct } = await admin.from("wa_contacts").select("id").eq("phone", SIM_PHONE).single();
      return J({ ok: true, contact_id: ct?.id });
    }
    if (act === "tick") { if (!cron) return J({ error: "cron only" }, 403); await tick(); return J({ ok: true }); }
    if (act === "shop_poll") { needMgr(); return J({ ok: true, ...(await shopPoll()) }); }
    if (act === "status") {
      const c = await cfg(true);
      const ph = await graph(`${c.phone}?fields=display_phone_number,verified_name,quality_rating,messaging_limit_tier,code_verification_status,name_status,throughput,platform_type`, c.token);
      let waba: any = null; if (c.waba) { try { waba = await graph(`${c.waba}?fields=name,account_review_status,business_verification_status`, c.token); } catch (e) { waba = { error: String((e as Error).message) }; } }
      return J({ ok: true, phone: ph, waba, webhook: HUB });
    }
    if (act === "subscribe") { needMgr(); const c = await cfg(true); if (!c.waba) throw new Error("Add the WhatsApp Business Account ID first"); await graph(`${c.waba}/subscribed_apps`, c.token, { method: "POST" }); return J({ ok: true }); }
    if (act === "send_text") return J({ ok: true, message: await sendFromApp(Number(b.contact_id), "text", b, uid) });
    if (act === "send_media") return J({ ok: true, message: await sendFromApp(Number(b.contact_id), "media", b, uid) });
    if (act === "send_template") return J({ ok: true, message: await sendFromApp(Number(b.contact_id), "template", b, uid) });
    if (act === "send_menu") { const ct = await contactById(Number(b.contact_id)); await sendMenu(ct); return J({ ok: true }); }
    if (act === "start_workflow") { const ct = await contactById(Number(b.contact_id)); if (!ct) throw new Error("Contact not found"); await admin.from("wa_contacts").update({ bot_paused_until: null }).eq("id", ct.id); ct.bot_paused_until = null; await startWorkflow(ct, Number(b.workflow_id), b.vars || {}); return J({ ok: true }); }
    if (act === "resume_bot") { await admin.from("wa_contacts").update({ bot_paused_until: null }).eq("id", Number(b.contact_id)); return J({ ok: true }); }
    if (act === "start_chat") {
      const phone = normPhone(b.phone); if (!phone) throw new Error("Enter a valid phone number");
      const ct = await upsertContact(phone, { name: b.name || null, source: "manual" }, []);
      if (b.template) await sendTemplateTo(ct, b.template, b.lang, b.var_map, b.header_media, { uid });
      return J({ ok: true, id: ct.id });
    }
    if (act === "close_chat") {
      const cid = Number(b.contact_id); const ct = await contactById(cid);
      const reopen = !!b.reopen;
      await admin.from("wa_contacts").update({ status: reopen ? "open" : "closed" }).eq("id", cid);
      if (!reopen) { await admin.from("wa_convs").update({ closed_at: now(), closed_by: uid }).eq("contact_id", cid).is("closed_at", null); try { await sendCsat(ct); } catch (_) { /* */ } }
      return J({ ok: true });
    }
    if (act === "mark_read") {
      const cid = Number(b.contact_id);
      await admin.from("wa_contacts").update({ unread: 0 }).eq("id", cid);
      try { const { data: li } = await admin.from("wa_messages").select("wamid,created_at").eq("contact_id", cid).eq("direction", "in").order("id", { ascending: false }).limit(1); const w = li?.[0];
        if (w?.wamid && Date.now() - new Date(w.created_at).getTime() < 30 * 864e5) { const c = await cfg(true); await graph(`${c.phone}/messages`, c.token, { method: "POST", body: JSON.stringify({ messaging_product: "whatsapp", status: "read", message_id: w.wamid }) }); } } catch (_) { /* best effort */ }
      return J({ ok: true });
    }
    if (act === "sync_templates") return J({ ok: true, count: await syncTemplates() });
    if (act === "create_template") { needMgr(); return J({ ok: true, template: await createTemplate(b) }); }
    if (act === "seed_templates") { needMgr(); const out: any[] = []; for (const t of STARTER) { try { await createTemplate({ ...t, language: "en" }); out.push({ name: t.name, ok: true }); } catch (e) { out.push({ name: t.name, error: String((e as Error).message) }); } } return J({ ok: true, results: out }); }
    if (act === "delete_template") { needMgr(); const c = await cfg(true); await graph(`${c.waba}/message_templates?name=${encodeURIComponent(String(b.name || ""))}`, c.token, { method: "DELETE" }); await admin.from("wa_templates").delete().eq("name", String(b.name || "")); return J({ ok: true }); }
    if (act === "meta_upload") { needMgr(); return J({ ok: true, handle: await metaUpload(String(b.path || "")) }); }
    if (act === "ai_template") { return J({ ok: true, draft: await aiTemplate(String(b.description || ""), String(b.category || "")) }); }
    if (act === "ai_faq") { needMgr(); return J({ ok: true, count: await aiFaq() }); }
    if (act === "kb_crawl") { needMgr(); const url = String(b.url || (await setting("wa_store_url", "https://putchi.in"))); bg((async () => { await put("wa_kb_status", JSON.stringify({ state: "running", at: now() })); try { const r = await kbCrawl(url, Number(b.max) || 25); await put("wa_kb_status", JSON.stringify({ state: "done", ...r, at: now() })); } catch (e) { await put("wa_kb_status", JSON.stringify({ state: "error", error: String((e as Error).message), at: now() })); } })()); return J({ ok: true, background: true }); }
    if (act === "kb_add") { needMgr(); const n = await kbIngest([{ title: String(b.title || "Note"), content: String(b.content || ""), source: "doc" }]); return J({ ok: true, chunks: n }); }
    if (act === "kb_products") {
      needMgr(); const { data: ps } = await admin.from("shop_products").select("title,variant,price,mrp,ptype,tags,stock").eq("active", true).limit(3000);
      const by = new Map<string, any>(); for (const p of ps || []) { const e = by.get(p.title) || { title: p.title, type: p.ptype, tags: p.tags, prices: new Set(), sizes: new Set(), stock: 0 }; e.prices.add(p.price); if (p.variant) e.sizes.add(p.variant); e.stock += Math.max(0, Number(p.stock || 0)); by.set(p.title, e); }
      const items = [...by.values()].map((e) => ({ title: "Product: " + e.title, content: `${e.title}. Type: ${e.type || ""}. Price: ₹${[...e.prices].join("/₹")}. Options: ${[...e.sizes].slice(0, 15).join(", ")}. ${e.stock > 0 ? "In stock" : "Check stock"}. Tags: ${e.tags || ""}`, source: "products" }));
      await admin.from("wa_kb").delete().eq("source", "products");
      return J({ ok: true, chunks: await kbIngest(items.slice(0, 380)) });
    }
    if (act === "csv_import") {
      needMgr(); const rows = (b.rows || []).slice(0, 5000); const tag = String(b.tag || "").trim(); let added = 0, updated = 0, bad = 0;
      for (const r of rows) { const phone = normPhone(r.phone); if (!phone) { bad++; continue; }
        const tr: any = {}; for (const [k, v] of Object.entries(r.traits || {})) if (v !== "" && v != null) tr[String(k).toLowerCase().replace(/[^a-z0-9_]+/g, "_")] = v;
        const ct = await upsertContact(phone, { name: r.name || null, email: r.email || null, traits: tr, source: "csv" }, [...(r.tags || []), ...(tag ? [tag] : [])]); if (ct._new) added++; else updated++; if (b.opted === false) await admin.from("wa_contacts").update({ opted: false }).eq("id", ct.id); }
      return J({ ok: true, added, updated, bad });
    }
    if (act === "bulk") {
      const ids = (b.ids || []).map(Number).filter(Boolean).slice(0, 10000); if (!ids.length) throw new Error("Nothing selected");
      if (b.op === "delete") { needMgr(); for (let i = 0; i < ids.length; i += 500) await admin.from("wa_contacts").delete().in("id", ids.slice(i, i + 500)); return J({ ok: true, n: ids.length }); }
      if (b.op === "opt_out" || b.op === "opt_in") { for (let i = 0; i < ids.length; i += 500) await admin.from("wa_contacts").update({ opted: b.op === "opt_in", opted_out_at: b.op === "opt_out" ? now() : null }).in("id", ids.slice(i, i + 500)); return J({ ok: true }); }
      if (b.op === "assign") { for (let i = 0; i < ids.length; i += 500) await admin.from("wa_contacts").update({ assignee: b.user || null }).in("id", ids.slice(i, i + 500)); return J({ ok: true }); }
      const tag = String(b.tag || "").trim(); if (!tag) throw new Error("Enter a tag");
      let n = 0;
      for (let i = 0; i < ids.length; i += 500) { const { data: cs } = await admin.from("wa_contacts").select("id,tags").in("id", ids.slice(i, i + 500));
        for (const c of cs || []) { const tags = b.op === "remove_tag" ? (c.tags || []).filter((t: string) => t !== tag) : [...new Set([...(c.tags || []), tag])]; await admin.from("wa_contacts").update({ tags }).eq("id", c.id); n++; } }
      return J({ ok: true, n });
    }
    if (act === "profile_get") { const c = await cfg(true); const d = await graph(`${c.phone}/whatsapp_business_profile?fields=about,address,description,email,profile_picture_url,websites,vertical`, c.token); return J({ ok: true, profile: d.data?.[0] || {} }); }
    if (act === "profile_set") {
      needMgr(); const c = await cfg(true); const p: any = { messaging_product: "whatsapp" };
      for (const k of ["about", "address", "description", "email", "vertical"]) if (b[k] != null) p[k] = String(b[k]);
      if (b.websites) p.websites = (b.websites as string[]).filter(Boolean).slice(0, 2);
      if (b.photo_path) p.profile_picture_handle = await metaUpload(String(b.photo_path));
      await graph(`${c.phone}/whatsapp_business_profile`, c.token, { method: "POST", body: JSON.stringify(p) }); return J({ ok: true });
    }
    if (act === "api_key") { needMgr(); let k = await secret("wa_api_key"); if (!k || b.rotate) { k = "pk_" + randId(32); await admin.from("app_secrets").upsert({ key: "wa_api_key", value: k }); } return J({ ok: true, key: k, base: HUB }); }
    if (act === "test_webhook") { needMgr(); await emit("test", { hello: "from Putchi", at: now() }); return J({ ok: true }); }
    if (act === "set_payments") { needMgr(); for (const k of ["razorpay_key_id", "razorpay_key_secret", "razorpay_webhook_secret", "wa_app_id"]) if (b[k] != null) { const v = String(b[k]).trim(); if (v) await admin.from("app_secrets").upsert({ key: k, value: v }); } return J({ ok: true }); }
    if (act === "payments_status") { return J({ ok: true, razorpay: !!(await secret("razorpay_key_id")) && !!(await secret("razorpay_key_secret")), webhook: !!(await secret("razorpay_webhook_secret")), app_id: !!(await secret("wa_app_id")), hook_url: HUB + "?razorpay=1" }); }
    if (act === "shopify_collections") { const { data } = await admin.from("shop_product_meta").select("collections"); const m: Record<string, number> = {}; (data || []).forEach((r: any) => (r.collections || []).forEach((c: string) => m[c] = (m[c] || 0) + 1)); return J({ ok: true, collections: Object.entries(m).sort((a, b) => b[1] - a[1]).map(([title, n]) => ({ title, n })) }); }
    if (act === "campaign_start") {
      needMgr(); const id = Number(b.id);
      const { data: cp } = await admin.from("wa_campaigns").select("*").eq("id", id).single(); if (!cp) throw new Error("Campaign not found");
      if (cp.kind !== "one_time") { if (!cp.template_name && !cp.action?.workflow_id) throw new Error("Pick a template or workflow"); await admin.from("wa_campaigns").update({ status: "live", started_at: cp.started_at || now(), error: null }).eq("id", id); if (cp.kind === "ongoing") await put("wa_events_on", "1"); return J({ ok: true }); }
      const { data: tpl } = await admin.from("wa_templates").select("status").eq("name", cp.template_name).limit(1); if (!tpl?.[0] || tpl[0].status !== "APPROVED") throw new Error("Pick an approved template");
      if (b.at) { await admin.from("wa_campaigns").update({ status: "scheduled", scheduled_at: b.at, error: null }).eq("id", id); return J({ ok: true, scheduled: b.at }); }
      await admin.from("wa_campaigns").update({ status: "sending", started_at: cp.started_at || now(), error: null }).eq("id", id);
      bg(campaignRun(id, Date.now() + 120000));
      return J({ ok: true });
    }
    if (act === "campaign_test") {
      needMgr(); const { data: cp } = await admin.from("wa_campaigns").select("*").eq("id", Number(b.id)).single(); if (!cp) throw new Error("Campaign not found");
      const phone = normPhone(b.phone); if (!phone) throw new Error("Enter a valid phone number");
      const ct = await upsertContact(phone, { source: "manual" }, ["test"]);
      const store = await setting("wa_store_url", "https://putchi.in");
      const ev = { order_name: "#1042", order_id: "1042", total: 1499, items: "1× Feeding Kurti", checkout_url: store, status_url: store, tracking_url: store, tracking_number: "TEST123", carrier: "Delhivery", discount: 50, payment_link: store, value: 1499 };
      if (!cp.template_name) throw new Error("This campaign runs a workflow; test it from the workflow screen");
      return J({ ok: true, message: await sendTemplateTo(ct, cp.template_name, cp.template_lang, cp.var_map, cp.header_media, { uid, ctx: { event: ev }, force: true }) });
    }
    if (act === "import_contacts") {
      needMgr();
      if (!cron) { await put("wa_import_status", JSON.stringify({ state: "running", orders: 0, at: now() })); await admin.from("app_settings").delete().eq("key", "wa_import_min"); }
      bg(importShopify(b.cursor || null, Number(b.chain) || 0).catch(async (e: Error) => { await put("wa_import_status", JSON.stringify({ state: "error", error: String(e.message).slice(0, 300), at: now() })); }));
      return J({ ok: true, background: true });
    }
    if (act === "import_local") { needMgr(); const { data, error } = await admin.rpc("wa_import_local"); if (error) throw new Error(error.message); return J({ ok: true, ...data }); }
    return J({ error: "unknown action" }, 400);
  } catch (e) {
    return J({ error: String((e as Error).message || e) }, 400);
  }
});
