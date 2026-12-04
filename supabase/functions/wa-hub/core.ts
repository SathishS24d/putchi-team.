// deno-lint-ignore-file no-explicit-any
// Shared helpers for the WhatsApp hub.
import { createClient } from "jsr:@supabase/supabase-js@2";
declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void };

export const URL0 = Deno.env.get("SUPABASE_URL")!;
export const HUB = `${URL0}/functions/v1/wa-hub`;
export const admin = createClient(URL0, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
export const G = "https://graph.facebook.com/v25.0";
export const now = () => new Date().toISOString();
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const bg = (p: Promise<unknown>) => EdgeRuntime.waitUntil(p.catch((e) => console.error("bg", e)));

export async function secret(k: string) { const { data } = await admin.from("app_secrets").select("value").eq("key", k).maybeSingle(); return data?.value as string | undefined; }
export async function setting(k: string, d = "") { const { data } = await admin.from("app_settings").select("value").eq("key", k).maybeSingle(); return (data?.value as string | undefined) ?? d; }
export async function settingJ(k: string, d: any = {}) { try { const v = await setting(k, ""); return v ? { ...d, ...JSON.parse(v) } : d; } catch (_) { return d; } }
export async function put(k: string, v: string) { await admin.from("app_settings").upsert({ key: k, value: v, updated_at: now() }); }
export async function bump(k: string, d = 1) { await admin.rpc("wa_bump", { k, d }); }
const NOT_CONNECTED = "WhatsApp is not connected yet. Open WhatsApp → Settings and add the number.";
export const SIM_PHONE = "+910000000001";
// strict=false lets simulator traffic run before a number is connected
export async function cfg(strict = false) {
  const [token, phone, waba] = await Promise.all([secret("wa_token"), secret("wa_phone_id"), secret("wa_waba_id")]);
  if (!token || !phone) { if (strict) throw new Error(NOT_CONNECTED); return { token: "", phone: "", waba: waba || "", missing: true }; }
  return { token, phone, waba: waba || "", missing: false };
}

// ---------- Meta Graph ----------
export function friendly(e: any, status: number) {
  const code = e?.code; const m = e?.error_user_msg || e?.error_data?.details || e?.message || `Request failed (${status})`;
  const map: Record<number, string> = {
    131047: "24-hour window closed. Send an approved template instead.",
    131026: "This number is not on WhatsApp or can't receive messages.",
    131051: "Unsupported message type.",
    132001: "Template not found or not approved for this language.",
    132000: "Template variables don't match. Check the number of {{1}} {{2}} values.",
    131049: "Meta held this marketing message to protect the customer's experience (too many marketing messages recently).",
    131050: "Customer has stopped marketing messages from you.",
    130472: "Number is part of a Meta experiment and didn't get marketing messages.",
    190: "WhatsApp token expired or wrong. Update it in WhatsApp → Settings.",
    131056: "Too many messages to this person too fast. Try again in a moment.",
    130429: "Rate limit hit. Slow down and try again.", 80007: "Rate limit hit. Slow down and try again.",
    131042: "Payment issue on your Meta WhatsApp account. Add or fix the payment method in Meta Business Settings.",
    131031: "Your WhatsApp account is locked by Meta. Check Meta Business Manager.",
  };
  return map[code] || String(m);
}
export async function graph(path: string, token: string, init: RequestInit = {}) {
  const r = await fetch(path.startsWith("http") ? path : `${G}/${path}`, { ...init, headers: { Authorization: `Bearer ${token}`, ...(init.body && typeof init.body === "string" ? { "Content-Type": "application/json" } : {}), ...(init.headers || {}) }, signal: AbortSignal.timeout(30000) });
  const t = await r.text(); let d: any = {}; try { d = JSON.parse(t); } catch (_) { d = { raw: t }; }
  if (!r.ok || d?.error) { const err: any = new Error(friendly(d?.error, r.status)); err.code = d?.error?.code; throw err; }
  return d;
}
export async function sendRaw(c: { token: string; phone: string; missing?: boolean }, to: string, msg: any) {
  if (to === SIM_PHONE) return "sim." + randId(14); // simulator: never leaves the app
  if (c.missing || !c.token) throw new Error(NOT_CONNECTED);
  const d = await graph(`${c.phone}/messages`, c.token, { method: "POST", body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", to: to.replace(/^\+/, ""), ...msg }) });
  return d?.messages?.[0]?.id as string;
}

// ---------- helpers ----------
export function normPhone(p: string | null | undefined) {
  const d = String(p || "").replace(/[^0-9]/g, "");
  if (d.length < 10) return null;
  const last = d.slice(-10);
  return d.length === 10 || d.startsWith("91") || d.startsWith("091") ? "+91" + last : "+" + d;
}
// {name} {first_name} {phone} {email} {trait.x} {var.x} {event.x}
export function fill(s: string, ct: any, ctx: { vars?: any; event?: any } = {}, fallback = "-") {
  const first = String(ct?.name || ct?.wa_name || "").trim().split(/\s+/)[0] || "";
  const out = String(s ?? "").replace(/\{(\w+)(?:\.([\w-]+))?(?:\|([^}]*))?\}/g, (_m, a, b, def) => {
    let v: any = "";
    if (a === "name") v = ct?.name || ct?.wa_name || (def ?? "there");
    else if (a === "first_name") v = first || (def ?? "there");
    else if (a === "phone") v = ct?.phone || "";
    else if (a === "email") v = ct?.email || "";
    else { const src = a === "trait" ? ct?.traits : a === "var" ? ctx.vars : a === "event" ? ctx.event : null;
      if (src && b) { const x = src[b]; v = x == null ? "" : Array.isArray(x) ? x.join(", ") : typeof x === "object" ? JSON.stringify(x) : String(x); } }
    if ((v === "" || v == null) && def != null) v = def;
    return String(v);
  }).trim();
  return out || fallback;
}
export function preview(type: string, body: string | null) {
  if (body) return body.slice(0, 160);
  return ({ image: "📷 Photo", video: "🎥 Video", audio: "🎤 Voice", document: "📄 Document", sticker: "Sticker", location: "📍 Location", contacts: "👤 Contact", template: "Template", order: "🛒 Order", interactive: "Menu" } as any)[type] || type;
}
export function randId(n = 10) { const a = "abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789"; let s = ""; const b = crypto.getRandomValues(new Uint8Array(n)); for (const x of b) s += a[x % a.length]; return s; }

// Tracked link: returns token for {{1}} in a hub-tracked URL button, or the target unchanged.
export async function trackLink(target: string, contactId: number | null, campaignId: number | null, button: string | null) {
  if (!target || target === "-") return target;
  const id = randId(9);
  await admin.from("wa_links").insert({ id, target: /^https?:\/\//.test(target) ? target : "https://" + target, contact_id: contactId, campaign_id: campaignId, button });
  return id;
}
// Build template components from the template definition + var map.
// var_map: { header: ["{name}"], body: ["{first_name}", "{trait.last_order_name}"], buttons: { "0": "{trait.checkout_url}" } }
export async function buildComponents(tpl: any, vm: any, ct: any, headerMedia?: string | null, ctx: any = {}, campaignId: number | null = null) {
  const comps: any[] = []; vm = vm || {};
  for (const c of (tpl?.components || [])) {
    if (c.type === "HEADER") {
      if (c.format === "TEXT" && /\{\{\d+\}\}/.test(c.text || "")) comps.push({ type: "header", parameters: (vm.header?.length ? vm.header : ["{first_name}"]).map((v: string) => ({ type: "text", text: fill(v, ct, ctx) })) });
      else if (["IMAGE", "VIDEO", "DOCUMENT"].includes(c.format)) {
        const link = headerMedia ? fill(headerMedia, ct, ctx, "") : (c.example?.header_url?.[0] || c.example?.header_handle?.[0]);
        if (link && /^https?:/.test(link)) { const k = c.format.toLowerCase(); comps.push({ type: "header", parameters: [{ type: k, [k]: { link } }] }); }
      }
    }
    if (c.type === "BODY") {
      const n = (String(c.text || "").match(/\{\{\d+\}\}/g) || []).length;
      if (n) { const arr = vm.body || []; comps.push({ type: "body", parameters: Array.from({ length: n }, (_, i) => ({ type: "text", text: fill(arr[i] ?? "{first_name}", ct, ctx) })) }); }
    }
    if (c.type === "LIMITED_TIME_OFFER" && c.limited_time_offer?.has_expiration) {
      const hrs = Number(vm.lto_hours || 24);
      comps.push({ type: "limited_time_offer", parameters: [{ type: "limited_time_offer", limited_time_offer: { expiration_time_ms: Date.now() + hrs * 3600e3 } }] });
    }
    if (c.type === "CAROUSEL") {
      const cards: any[] = [];
      for (let ci = 0; ci < (c.cards || []).length; ci++) {
        const card = c.cards[ci]; const cv = (vm.cards || [])[ci] || {}; const cc: any[] = [];
        for (const k of card.components || []) {
          if (k.type === "HEADER" && ["IMAGE", "VIDEO"].includes(k.format)) { const link = cv.media ? fill(cv.media, ct, ctx, "") : k.example?.header_url?.[0] || k.example?.header_handle?.[0]; const t = k.format.toLowerCase(); if (link) cc.push({ type: "header", parameters: [{ type: t, [t]: { link } }] }); }
          if (k.type === "BODY") { const n = (String(k.text || "").match(/\{\{\d+\}\}/g) || []).length; if (n) cc.push({ type: "body", parameters: Array.from({ length: n }, (_, i) => ({ type: "text", text: fill((cv.body || [])[i] ?? "{first_name}", ct, ctx) })) }); }
          if (k.type === "BUTTONS") (k.buttons || []).forEach((b: any, bi: number) => { if (b.type === "URL" && /\{\{1\}\}/.test(b.url || "")) cc.push({ type: "button", sub_type: "url", index: String(bi), parameters: [{ type: "text", text: fill(cv.button ?? "", ct, ctx, "-") }] }); if (b.type === "QUICK_REPLY") cc.push({ type: "button", sub_type: "quick_reply", index: String(bi), parameters: [{ type: "payload", payload: b.text }] }); });
        }
        cards.push({ card_index: ci, components: cc });
      }
      comps.push({ type: "carousel", cards });
    }
    if (c.type === "BUTTONS") {
      for (let i = 0; i < (c.buttons || []).length; i++) {
        const b = c.buttons[i];
        if (b.type === "URL" && /\{\{1\}\}/.test(b.url || "")) {
          let v = fill(vm.buttons?.[String(i)] ?? "", ct, ctx, "");
          if (String(b.url).startsWith(HUB)) v = await trackLink(v || (await setting("wa_store_url", "https://putchi.in")), ct?.id || null, campaignId, b.text);
          comps.push({ type: "button", sub_type: "url", index: String(i), parameters: [{ type: "text", text: v || "-" }] });
        }
        if (b.type === "COPY_CODE") comps.push({ type: "button", sub_type: "copy_code", index: String(i), parameters: [{ type: "coupon_code", coupon_code: fill(vm.buttons?.[String(i)] ?? "", ct, ctx) }] });
        if (b.type === "FLOW") comps.push({ type: "button", sub_type: "flow", index: String(i), parameters: [{ type: "action", action: { flow_token: "putchi-" + (ct?.id || "x") + "-" + Date.now() } }] });
        if (b.type === "CATALOG" && vm.catalog_thumb) comps.push({ type: "button", sub_type: "CATALOG", index: String(i), parameters: [{ type: "action", action: { thumbnail_product_retailer_id: fill(vm.catalog_thumb, ct, ctx) } }] });
      }
    }
  }
  return comps;
}
export function renderTemplateText(tpl: any, comps: any[]) {
  const body = (tpl?.components || []).find((c: any) => c.type === "BODY")?.text || tpl?.name || "";
  const p = comps.find((c) => c.type === "body")?.parameters || [];
  return String(body).replace(/\{\{(\d+)\}\}/g, (_m, i) => p[Number(i) - 1]?.text ?? "");
}
export async function getTemplate(name: string, lang?: string | null) {
  let q = admin.from("wa_templates").select("*").eq("name", name);
  if (lang) q = q.eq("language", lang);
  const { data } = await q.limit(1);
  return data?.[0];
}
export async function waUsers(): Promise<string[]> {
  const { data } = await admin.from("profiles").select("id,role,modules,active").eq("active", true);
  return (data || []).filter((p: any) => p.role === "admin" || p.role === "founder" || (p.modules || []).includes("whatsapp") || (p.modules || []).includes("support")).map((p: any) => p.id);
}
export async function notify(uids: string[], t: string, b: string, ref: string) { if (uids.length) await admin.rpc("notify_users", { uids, t, b, k: "wa", r: ref }); }
export async function contactById(id: number) { const { data } = await admin.from("wa_contacts").select("*").eq("id", id).single(); return data; }
export async function upsertContact(phone: string, fields: any = {}, tags: string[] = []) {
  const { data: ex } = await admin.from("wa_contacts").select("*").eq("phone", phone).maybeSingle();
  if (ex) {
    const up: any = { updated_at: now() };
    if (!ex.name && fields.name) up.name = fields.name; if (!ex.email && fields.email) up.email = fields.email;
    if (fields.traits) up.traits = { ...(ex.traits || {}), ...fields.traits };
    if (tags.length) up.tags = [...new Set([...(ex.tags || []), ...tags])];
    if (fields.remove_tags?.length) up.tags = (up.tags || ex.tags || []).filter((t: string) => !fields.remove_tags.includes(t));
    await admin.from("wa_contacts").update(up).eq("id", ex.id);
    return { ...ex, ...up, _new: false };
  }
  const { data, error } = await admin.from("wa_contacts").insert({ phone, name: fields.name || null, email: fields.email || null, source: fields.source || "api", tags, traits: fields.traits || {} }).select("*").single();
  if (error) { const { data: d2 } = await admin.from("wa_contacts").select("*").eq("phone", phone).single(); return { ...d2, _new: false }; }
  return { ...data, _new: true };
}
export async function addEvent(contactId: number | null, name: string, props: any = {}) {
  const { data } = await admin.from("wa_events").insert({ contact_id: contactId, name, props }).select("id").single();
  await emit(name, { contact_id: contactId, ...props });
  return data?.id as number;
}

// ---------- outbound ----------
// Records an outbound message row. sent_by null = automation/bot.
export async function recordOut(ct: any, row: any) {
  const { data } = await admin.from("wa_messages").insert({ contact_id: ct.id, direction: "out", status: "sent", status_at: now(), ...row }).select("*").single();
  await admin.from("wa_contacts").update({ last_msg_at: now(), last_preview: (row.sent_by ? "You: " : row.campaign_id ? "📣 " : "🤖 ") + preview(row.type, row.body), updated_at: now() }).eq("id", ct.id);
  // conversation stats
  const { data: cv } = await admin.from("wa_convs").select("id,first_reply_at,msgs_out").eq("contact_id", ct.id).is("closed_at", null).order("id", { ascending: false }).limit(1);
  const c0 = cv?.[0];
  if (c0) await admin.from("wa_convs").update({ msgs_out: (c0.msgs_out || 0) + 1, ...(row.sent_by && !c0.first_reply_at ? { first_reply_at: now(), first_reply_by: row.sent_by } : {}), ...(!row.sent_by && !row.campaign_id ? { bot_handled: true } : {}) }).eq("id", c0.id);
  return data;
}
// Session (24h) message from automation. msg = Cloud API message object (type + body).
export async function sendBot(ct: any, msg: any, label: string, extra: any = {}) {
  if (ct?.channel && ct.channel !== "whatsapp") throw new Error("Automations send on WhatsApp only");
  const c = await cfg();
  const wamid = await sendRaw(c, ct.phone, msg);
  let body = "";
  const type = msg.type;
  if (msg.type === "text") body = msg.text.body;
  else if (msg.type === "interactive") { body = [msg.interactive.header?.text, msg.interactive.body?.text].filter(Boolean).join("\n"); }
  else if (["image", "video", "document", "audio"].includes(msg.type)) body = msg[msg.type]?.caption || "";
  return await recordOut(ct, { type, body, wamid, payload: { bot: label, ...(msg.type === "interactive" ? { interactive: msg.interactive } : {}), ...(extra.payload || {}) }, ...extra.row });
}
export async function sendTemplateTo(ct: any, name: string, lang: string | null, vm: any, headerMedia: string | null, opts: { uid?: string | null; campaignId?: number | null; ctx?: any; force?: boolean } = {}) {
  if (ct?.channel && ct.channel !== "whatsapp") throw new Error("Templates are WhatsApp-only — this contact is on " + ct.channel);
  const c = await cfg();
  const tpl = await getTemplate(name, lang); if (!tpl) throw new Error("Template not found. Sync templates first.");
  if (tpl.status !== "APPROVED") throw new Error("Template is " + String(tpl.status).toLowerCase() + ", not approved yet.");
  if (!ct.opted && tpl.category === "MARKETING" && !opts.force) throw new Error("This contact opted out of marketing messages.");
  const comps = await buildComponents(tpl, vm, ct, headerMedia, opts.ctx || {}, opts.campaignId || null);
  const msg = { type: "template", template: { name: tpl.name, language: { code: tpl.language }, ...(comps.length ? { components: comps } : {}) } };
  const body = renderTemplateText(tpl, comps);
  const wamid = await sendRaw(c, ct.phone, msg);
  return await recordOut(ct, { type: "template", body, payload: { category: tpl.category, components: comps, ...(opts.ctx?.bot ? { bot: opts.ctx.bot } : {}) }, wamid, template_name: tpl.name, campaign_id: opts.campaignId || null, sent_by: opts.uid || null });
}

// ---------- outgoing webhooks ----------
export async function emit(event: string, data: any) {
  const { data: hooks } = await admin.from("wa_webhooks_out").select("id,events").eq("enabled", true);
  for (const h of hooks || []) if (!h.events?.length || h.events.includes(event)) await admin.from("wa_jobs").insert({ kind: "webhook_out", payload: { hook: h.id, event, data, at: now() } });
}
export async function hmacHex(key: string, msg: string) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return Array.from(new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(msg)))).map((x) => x.toString(16).padStart(2, "0")).join("");
}
export function safeEq(a: string, b: string) { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; }

// ---------- OpenAI ----------
export async function ai(instructions: string, input: string, maxTokens = 1500): Promise<any> {
  const key = await secret("openai_key"); if (!key) throw new Error("OpenAI key missing (add it in AI Team settings)");
  const model = (await setting("wa_ai_model", "")) || (await setting("aiteam_model", "")) || "gpt-5-mini";
  const body: any = { model, instructions, input: "Reply in JSON.\n" + input, max_output_tokens: maxTokens, text: { format: { type: "json_object" } } };
  if (/^gpt-5|^o\d/.test(model)) body.reasoning = { effort: "low" };
  const r = await fetch("https://api.openai.com/v1/responses", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + key }, body: JSON.stringify(body), signal: AbortSignal.timeout(60000) });
  const d: any = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error("OpenAI: " + (d?.error?.message || r.status));
  const txt = d.output_text || (d.output || []).flatMap((o: any) => o.content || []).map((c: any) => c.text || "").join("");
  try { return JSON.parse(txt); } catch (_) { const m = /\{[\s\S]*\}/.exec(txt); return m ? JSON.parse(m[0]) : {}; }
}
export async function embed(texts: string[]): Promise<number[][]> {
  const key = await secret("openai_key"); if (!key) throw new Error("OpenAI key missing");
  const r = await fetch("https://api.openai.com/v1/embeddings", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + key }, body: JSON.stringify({ model: "text-embedding-3-small", input: texts.map((t) => t.slice(0, 6000)) }), signal: AbortSignal.timeout(60000) });
  const d: any = await r.json(); if (!r.ok) throw new Error("OpenAI: " + (d?.error?.message || r.status));
  return d.data.map((x: any) => x.embedding);
}
export function cosine(a: number[], b: number[]) { let s = 0, na = 0, nb = 0; for (let i = 0; i < a.length; i++) { s += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; } return s / (Math.sqrt(na * nb) || 1); }

// ---------- Shopify ----------
export async function shopToken(shop: string): Promise<string> {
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
export async function gql(shop: string, token: string, query: string, variables: Record<string, unknown> = {}) {
  for (let a = 0; a < 6; a++) {
    const r = await fetch(`https://${shop}/admin/api/2026-07/graphql.json`, { method: "POST", headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": token }, body: JSON.stringify({ query, variables }) });
    if (r.status === 429) { await sleep(1500); continue; }
    const j: any = await r.text().then((t) => JSON.parse(t.replace(/\\u0000/g, ""))).catch(() => ({})); // Postgres can't store NUL characters
    if (!r.ok) throw new Error("Shopify API " + r.status);
    if (j.errors) { const s = JSON.stringify(j.errors); if (/THROTTLED/i.test(s)) { await sleep(2000); continue; } throw new Error("Shopify: " + s.slice(0, 300)); }
    const th = j.extensions?.cost?.throttleStatus;
    if (th && th.currentlyAvailable < 400) await sleep(Math.ceil((400 - th.currentlyAvailable) / (th.restoreRate || 50)) * 1000);
    return j.data;
  }
  throw new Error("Shopify throttled, try again");
}
export async function shop() { const s = await setting("shopify_domain"); if (!s) throw new Error("Shopify not connected"); return { shop: s, token: await shopToken(s) }; }
export const gid = (kind: string, id: string | number) => String(id).startsWith("gid://") ? String(id) : `gid://shopify/${kind}/${id}`;
export async function shopifyOrderAction(orderId: string, action: string, tag?: string, note?: string, addr?: any) {
  const { shop: s, token } = await shop(); const id = gid("Order", orderId);
  if (action === "address") {
    if (!addr?.address1 || !addr?.zip) throw new Error("Address or pincode missing");
    const nm = String(addr.name || "").trim().split(/\s+/);
    const d = await gql(s, token, `mutation($i:OrderInput!){ orderUpdate(input:$i){ userErrors{ message } } }`, { i: { id, shippingAddress: { address1: addr.address1, address2: addr.address2 || null, city: addr.city || null, province: addr.province || null, zip: String(addr.zip), country: "India", phone: addr.phone || null, firstName: nm[0] || null, lastName: nm.slice(1).join(" ") || null } } });
    const e = d.orderUpdate?.userErrors?.[0]?.message; if (e) throw new Error(e);
    return "address_updated";
  }
  if (action === "cancel") {
    const d = await gql(s, token, `mutation($id:ID!){ orderCancel(orderId:$id, reason:CUSTOMER, refund:false, restock:true, notifyCustomer:false){ job{ id } orderCancelUserErrors{ message } } }`, { id });
    const e = d.orderCancel?.orderCancelUserErrors?.[0]?.message; if (e) throw new Error(e);
    await gql(s, token, `mutation($id:ID!,$t:[String!]!){ tagsAdd(id:$id, tags:$t){ userErrors{ message } } }`, { id, t: ["whatsapp_cancelled"] });
    return "cancelled";
  }
  if (action === "paid") {
    const d = await gql(s, token, `mutation($id:ID!){ orderMarkAsPaid(input:{id:$id}){ userErrors{ message } } }`, { id });
    const e = d.orderMarkAsPaid?.userErrors?.[0]?.message; if (e) throw new Error(e);
  }
  const tags = [tag || (action === "confirm" ? "cod_confirmed" : action === "paid" ? "cod_converted" : "whatsapp")];
  const d = await gql(s, token, `mutation($id:ID!,$t:[String!]!){ tagsAdd(id:$id, tags:$t){ userErrors{ message } } }`, { id, t: tags });
  const e = d.tagsAdd?.userErrors?.[0]?.message; if (e) throw new Error(e);
  if (note) { try { await gql(s, token, `mutation($i:OrderInput!){ orderUpdate(input:$i){ userErrors{ message } } }`, { i: { id, note } }); } catch (_) { /* optional */ } }
  return tags[0];
}

// ---------- Razorpay ----------
export async function razorpayLink(amount: number, ref: string, desc: string, ct: any, expireHours = 24) {
  const id = await secret("razorpay_key_id"), sec = await secret("razorpay_key_secret");
  if (!id || !sec) throw new Error("Razorpay is not connected (WhatsApp → Commerce → Payments).");
  const r = await fetch("https://api.razorpay.com/v1/payment_links", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Basic " + btoa(id + ":" + sec) }, body: JSON.stringify({ amount: Math.round(amount * 100), currency: "INR", reference_id: ref, description: desc.slice(0, 2048), customer: { name: ct.name || undefined, contact: ct.phone }, notify: { sms: false, email: false }, reminder_enable: false, expire_by: Math.floor(Date.now() / 1000) + Math.max(1, expireHours) * 3600 }) });
  const d: any = await r.json(); if (!r.ok) throw new Error("Razorpay: " + (d?.error?.description || r.status));
  return { id: d.id as string, url: d.short_url as string };
}
