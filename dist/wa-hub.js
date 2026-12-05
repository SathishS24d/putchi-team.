var __defProp = Object.defineProperty;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __esm = (fn, res, err) => function __init() {
  if (err) throw err[0];
  try {
    return fn && (res = (0, fn[__getOwnPropNames(fn)[0]])(fn = 0)), res;
  } catch (e) {
    throw err = [e], e;
  }
};
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};

// supabase/functions/wa-hub/core.ts
var core_exports = {};
__export(core_exports, {
  G: () => G,
  HUB: () => HUB,
  SIM_PHONE: () => SIM_PHONE,
  URL0: () => URL0,
  addEvent: () => addEvent,
  admin: () => admin,
  ai: () => ai,
  bg: () => bg,
  buildComponents: () => buildComponents,
  bump: () => bump,
  cfg: () => cfg,
  contactById: () => contactById,
  cosine: () => cosine,
  embed: () => embed,
  emit: () => emit,
  fill: () => fill,
  friendly: () => friendly,
  getTemplate: () => getTemplate,
  gid: () => gid,
  gql: () => gql,
  graph: () => graph,
  hmacHex: () => hmacHex,
  normPhone: () => normPhone,
  notify: () => notify,
  now: () => now,
  preview: () => preview,
  put: () => put,
  randId: () => randId,
  razorpayLink: () => razorpayLink,
  recordOut: () => recordOut,
  renderTemplateText: () => renderTemplateText,
  safeEq: () => safeEq,
  secret: () => secret,
  sendBot: () => sendBot,
  sendRaw: () => sendRaw,
  sendTemplateTo: () => sendTemplateTo,
  setting: () => setting,
  settingJ: () => settingJ,
  shop: () => shop,
  shopToken: () => shopToken,
  shopifyOrderAction: () => shopifyOrderAction,
  sleep: () => sleep,
  trackLink: () => trackLink,
  upsertContact: () => upsertContact,
  waUsers: () => waUsers
});
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
async function secret(k) {
  const { data } = await admin.from("app_secrets").select("value").eq("key", k).maybeSingle();
  return data?.value;
}
async function setting(k, d = "") {
  const { data } = await admin.from("app_settings").select("value").eq("key", k).maybeSingle();
  return data?.value ?? d;
}
async function settingJ(k, d = {}) {
  try {
    const v = await setting(k, "");
    return v ? { ...d, ...JSON.parse(v) } : d;
  } catch (_) {
    return d;
  }
}
async function put(k, v) {
  await admin.from("app_settings").upsert({ key: k, value: v, updated_at: now() });
}
async function bump(k, d = 1) {
  await admin.rpc("wa_bump", { k, d });
}
async function cfg(strict = false) {
  const [token, phone, waba] = await Promise.all([secret("wa_token"), secret("wa_phone_id"), secret("wa_waba_id")]);
  if (!token || !phone) {
    if (strict) throw new Error(NOT_CONNECTED);
    return { token: "", phone: "", waba: waba || "", missing: true };
  }
  return { token, phone, waba: waba || "", missing: false };
}
function friendly(e, status) {
  const code = e?.code;
  const m = e?.error_user_msg || e?.error_data?.details || e?.message || `Request failed (${status})`;
  const map = {
    131047: "24-hour window closed. Send an approved template instead.",
    131026: "This number is not on WhatsApp or can't receive messages.",
    131051: "Unsupported message type.",
    132001: "Template not found or not approved for this language.",
    132e3: "Template variables don't match. Check the number of {{1}} {{2}} values.",
    131049: "Meta held this marketing message to protect the customer's experience (too many marketing messages recently).",
    131050: "Customer has stopped marketing messages from you.",
    130472: "Number is part of a Meta experiment and didn't get marketing messages.",
    190: "WhatsApp token expired or wrong. Update it in WhatsApp \u2192 Settings.",
    131056: "Too many messages to this person too fast. Try again in a moment.",
    130429: "Rate limit hit. Slow down and try again.",
    80007: "Rate limit hit. Slow down and try again.",
    131042: "Payment issue on your Meta WhatsApp account. Add or fix the payment method in Meta Business Settings.",
    131031: "Your WhatsApp account is locked by Meta. Check Meta Business Manager."
  };
  return map[code] || String(m);
}
async function graph(path, token, init = {}) {
  const r = await fetch(path.startsWith("http") ? path : `${G}/${path}`, { ...init, headers: { Authorization: `Bearer ${token}`, ...init.body && typeof init.body === "string" ? { "Content-Type": "application/json" } : {}, ...init.headers || {} }, signal: AbortSignal.timeout(3e4) });
  const t = await r.text();
  let d = {};
  try {
    d = JSON.parse(t);
  } catch (_) {
    d = { raw: t };
  }
  if (!r.ok || d?.error) {
    const err = new Error(friendly(d?.error, r.status));
    err.code = d?.error?.code;
    throw err;
  }
  return d;
}
async function sendRaw(c, to, msg) {
  if (to === SIM_PHONE) return "sim." + randId(14);
  if (c.missing || !c.token) throw new Error(NOT_CONNECTED);
  const d = await graph(`${c.phone}/messages`, c.token, { method: "POST", body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", to: to.replace(/^\+/, ""), ...msg }) });
  return d?.messages?.[0]?.id;
}
function normPhone(p) {
  const d = String(p || "").replace(/[^0-9]/g, "");
  if (d.length < 10) return null;
  const last = d.slice(-10);
  return d.length === 10 || d.startsWith("91") || d.startsWith("091") ? "+91" + last : "+" + d;
}
function fill(s, ct, ctx = {}, fallback = "-") {
  const first = String(ct?.name || ct?.wa_name || "").trim().split(/\s+/)[0] || "";
  const out = String(s ?? "").replace(/\{(\w+)(?:\.([\w-]+))?(?:\|([^}]*))?\}/g, (_m, a, b, def) => {
    let v = "";
    if (a === "name") v = ct?.name || ct?.wa_name || (def ?? "there");
    else if (a === "first_name") v = first || (def ?? "there");
    else if (a === "phone") v = ct?.phone || "";
    else if (a === "email") v = ct?.email || "";
    else {
      const src = a === "trait" ? ct?.traits : a === "var" ? ctx.vars : a === "event" ? ctx.event : null;
      if (src && b) {
        const x = src[b];
        v = x == null ? "" : Array.isArray(x) ? x.join(", ") : typeof x === "object" ? JSON.stringify(x) : String(x);
      }
    }
    if ((v === "" || v == null) && def != null) v = def;
    return String(v);
  }).trim();
  return out || fallback;
}
function preview(type, body) {
  if (body) return body.slice(0, 160);
  return { image: "\u{1F4F7} Photo", video: "\u{1F3A5} Video", audio: "\u{1F3A4} Voice", document: "\u{1F4C4} Document", sticker: "Sticker", location: "\u{1F4CD} Location", contacts: "\u{1F464} Contact", template: "Template", order: "\u{1F6D2} Order", interactive: "Menu" }[type] || type;
}
function randId(n = 10) {
  const a = "abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let s = "";
  const b = crypto.getRandomValues(new Uint8Array(n));
  for (const x of b) s += a[x % a.length];
  return s;
}
async function trackLink(target, contactId, campaignId, button) {
  if (!target || target === "-") return target;
  const id = randId(9);
  await admin.from("wa_links").insert({ id, target: /^https?:\/\//.test(target) ? target : "https://" + target, contact_id: contactId, campaign_id: campaignId, button });
  return id;
}
async function buildComponents(tpl, vm, ct, headerMedia, ctx = {}, campaignId = null) {
  const comps = [];
  vm = vm || {};
  for (const c of tpl?.components || []) {
    if (c.type === "HEADER") {
      if (c.format === "TEXT" && /\{\{\d+\}\}/.test(c.text || "")) comps.push({ type: "header", parameters: (vm.header?.length ? vm.header : ["{first_name}"]).map((v) => ({ type: "text", text: fill(v, ct, ctx) })) });
      else if (["IMAGE", "VIDEO", "DOCUMENT"].includes(c.format)) {
        const link = headerMedia ? fill(headerMedia, ct, ctx, "") : c.example?.header_url?.[0] || c.example?.header_handle?.[0];
        if (link && /^https?:/.test(link)) {
          const k = c.format.toLowerCase();
          comps.push({ type: "header", parameters: [{ type: k, [k]: { link } }] });
        }
      }
    }
    if (c.type === "BODY") {
      const n = (String(c.text || "").match(/\{\{\d+\}\}/g) || []).length;
      if (n) {
        const arr = vm.body || [];
        comps.push({ type: "body", parameters: Array.from({ length: n }, (_, i) => ({ type: "text", text: fill(arr[i] ?? "{first_name}", ct, ctx) })) });
      }
    }
    if (c.type === "LIMITED_TIME_OFFER" && c.limited_time_offer?.has_expiration) {
      const hrs = Number(vm.lto_hours || 24);
      comps.push({ type: "limited_time_offer", parameters: [{ type: "limited_time_offer", limited_time_offer: { expiration_time_ms: Date.now() + hrs * 36e5 } }] });
    }
    if (c.type === "CAROUSEL") {
      const cards = [];
      for (let ci = 0; ci < (c.cards || []).length; ci++) {
        const card = c.cards[ci];
        const cv = (vm.cards || [])[ci] || {};
        const cc = [];
        for (const k of card.components || []) {
          if (k.type === "HEADER" && ["IMAGE", "VIDEO"].includes(k.format)) {
            const link = cv.media ? fill(cv.media, ct, ctx, "") : k.example?.header_url?.[0] || k.example?.header_handle?.[0];
            const t = k.format.toLowerCase();
            if (link) cc.push({ type: "header", parameters: [{ type: t, [t]: { link } }] });
          }
          if (k.type === "BODY") {
            const n = (String(k.text || "").match(/\{\{\d+\}\}/g) || []).length;
            if (n) cc.push({ type: "body", parameters: Array.from({ length: n }, (_, i) => ({ type: "text", text: fill((cv.body || [])[i] ?? "{first_name}", ct, ctx) })) });
          }
          if (k.type === "BUTTONS") (k.buttons || []).forEach((b, bi) => {
            if (b.type === "URL" && /\{\{1\}\}/.test(b.url || "")) cc.push({ type: "button", sub_type: "url", index: String(bi), parameters: [{ type: "text", text: fill(cv.button ?? "", ct, ctx, "-") }] });
            if (b.type === "QUICK_REPLY") cc.push({ type: "button", sub_type: "quick_reply", index: String(bi), parameters: [{ type: "payload", payload: b.text }] });
          });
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
          if (String(b.url).startsWith(HUB)) v = await trackLink(v || await setting("wa_store_url", "https://putchi.in"), ct?.id || null, campaignId, b.text);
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
function renderTemplateText(tpl, comps) {
  const body = (tpl?.components || []).find((c) => c.type === "BODY")?.text || tpl?.name || "";
  const p = comps.find((c) => c.type === "body")?.parameters || [];
  return String(body).replace(/\{\{(\d+)\}\}/g, (_m, i) => p[Number(i) - 1]?.text ?? "");
}
async function getTemplate(name, lang) {
  let q = admin.from("wa_templates").select("*").eq("name", name);
  if (lang) q = q.eq("language", lang);
  const { data } = await q.limit(1);
  return data?.[0];
}
async function waUsers() {
  const { data } = await admin.from("profiles").select("id,role,modules,active").eq("active", true);
  return (data || []).filter((p) => p.role === "admin" || p.role === "founder" || (p.modules || []).includes("whatsapp") || (p.modules || []).includes("support")).map((p) => p.id);
}
async function notify(uids, t, b, ref) {
  if (uids.length) await admin.rpc("notify_users", { uids, t, b, k: "wa", r: ref });
}
async function contactById(id) {
  const { data } = await admin.from("wa_contacts").select("*").eq("id", id).single();
  return data;
}
async function upsertContact(phone, fields = {}, tags = []) {
  const { data: ex } = await admin.from("wa_contacts").select("*").eq("phone", phone).maybeSingle();
  if (ex) {
    const up = { updated_at: now() };
    if (!ex.name && fields.name) up.name = fields.name;
    if (!ex.email && fields.email) up.email = fields.email;
    if (fields.traits) up.traits = { ...ex.traits || {}, ...fields.traits };
    if (tags.length) up.tags = [.../* @__PURE__ */ new Set([...ex.tags || [], ...tags])];
    if (fields.remove_tags?.length) up.tags = (up.tags || ex.tags || []).filter((t) => !fields.remove_tags.includes(t));
    await admin.from("wa_contacts").update(up).eq("id", ex.id);
    return { ...ex, ...up, _new: false };
  }
  const { data, error } = await admin.from("wa_contacts").insert({ phone, name: fields.name || null, email: fields.email || null, source: fields.source || "api", tags, traits: fields.traits || {} }).select("*").single();
  if (error) {
    const { data: d2 } = await admin.from("wa_contacts").select("*").eq("phone", phone).single();
    return { ...d2, _new: false };
  }
  return { ...data, _new: true };
}
async function addEvent(contactId, name, props = {}) {
  const { data } = await admin.from("wa_events").insert({ contact_id: contactId, name, props }).select("id").single();
  await emit(name, { contact_id: contactId, ...props });
  return data?.id;
}
async function recordOut(ct, row) {
  const { data } = await admin.from("wa_messages").insert({ contact_id: ct.id, direction: "out", status: "sent", status_at: now(), ...row }).select("*").single();
  await admin.from("wa_contacts").update({ last_msg_at: now(), last_preview: (row.sent_by ? "You: " : row.campaign_id ? "\u{1F4E3} " : "\u{1F916} ") + preview(row.type, row.body), updated_at: now() }).eq("id", ct.id);
  const { data: cv } = await admin.from("wa_convs").select("id,first_reply_at,msgs_out").eq("contact_id", ct.id).is("closed_at", null).order("id", { ascending: false }).limit(1);
  const c0 = cv?.[0];
  if (c0) await admin.from("wa_convs").update({ msgs_out: (c0.msgs_out || 0) + 1, ...row.sent_by && !c0.first_reply_at ? { first_reply_at: now(), first_reply_by: row.sent_by } : {}, ...!row.sent_by && !row.campaign_id ? { bot_handled: true } : {} }).eq("id", c0.id);
  return data;
}
async function sendBot(ct, msg, label, extra = {}) {
  if (ct?.channel && ct.channel !== "whatsapp") throw new Error("Automations send on WhatsApp only");
  const c = await cfg();
  const wamid = await sendRaw(c, ct.phone, msg);
  let body = "";
  const type = msg.type;
  if (msg.type === "text") body = msg.text.body;
  else if (msg.type === "interactive") {
    body = [msg.interactive.header?.text, msg.interactive.body?.text].filter(Boolean).join("\n");
  } else if (["image", "video", "document", "audio"].includes(msg.type)) body = msg[msg.type]?.caption || "";
  return await recordOut(ct, { type, body, wamid, payload: { bot: label, ...msg.type === "interactive" ? { interactive: msg.interactive } : {}, ...extra.payload || {} }, ...extra.row });
}
async function sendTemplateTo(ct, name, lang, vm, headerMedia, opts = {}) {
  if (ct?.channel && ct.channel !== "whatsapp") throw new Error("Templates are WhatsApp-only \u2014 this contact is on " + ct.channel);
  const c = await cfg();
  const tpl = await getTemplate(name, lang);
  if (!tpl) throw new Error("Template not found. Sync templates first.");
  if (tpl.status !== "APPROVED") throw new Error("Template is " + String(tpl.status).toLowerCase() + ", not approved yet.");
  if (!ct.opted && tpl.category === "MARKETING" && !opts.force) throw new Error("This contact opted out of marketing messages.");
  const comps = await buildComponents(tpl, vm, ct, headerMedia, opts.ctx || {}, opts.campaignId || null);
  const msg = { type: "template", template: { name: tpl.name, language: { code: tpl.language }, ...comps.length ? { components: comps } : {} } };
  const body = renderTemplateText(tpl, comps);
  const wamid = await sendRaw(c, ct.phone, msg);
  return await recordOut(ct, { type: "template", body, payload: { category: tpl.category, components: comps, ...opts.ctx?.bot ? { bot: opts.ctx.bot } : {} }, wamid, template_name: tpl.name, campaign_id: opts.campaignId || null, sent_by: opts.uid || null });
}
async function emit(event, data) {
  const { data: hooks } = await admin.from("wa_webhooks_out").select("id,events").eq("enabled", true);
  for (const h of hooks || []) if (!h.events?.length || h.events.includes(event)) await admin.from("wa_jobs").insert({ kind: "webhook_out", payload: { hook: h.id, event, data, at: now() } });
}
async function hmacHex(key, msg) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return Array.from(new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(msg)))).map((x) => x.toString(16).padStart(2, "0")).join("");
}
function safeEq(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
async function ai(instructions, input, maxTokens = 1500) {
  const key = await secret("openai_key");
  if (!key) throw new Error("OpenAI key missing (add it in AI Team settings)");
  const model = await setting("wa_ai_model", "") || await setting("aiteam_model", "") || "gpt-5-mini";
  const body = { model, instructions, input: "Reply in JSON.\n" + input, max_output_tokens: maxTokens, text: { format: { type: "json_object" } } };
  if (/^gpt-5|^o\d/.test(model)) body.reasoning = { effort: "low" };
  const r = await fetch("https://api.openai.com/v1/responses", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + key }, body: JSON.stringify(body), signal: AbortSignal.timeout(6e4) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error("OpenAI: " + (d?.error?.message || r.status));
  const txt = d.output_text || (d.output || []).flatMap((o) => o.content || []).map((c) => c.text || "").join("");
  try {
    return JSON.parse(txt);
  } catch (_) {
    const m = /\{[\s\S]*\}/.exec(txt);
    return m ? JSON.parse(m[0]) : {};
  }
}
async function embed(texts) {
  const key = await secret("openai_key");
  if (!key) throw new Error("OpenAI key missing");
  const r = await fetch("https://api.openai.com/v1/embeddings", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + key }, body: JSON.stringify({ model: "text-embedding-3-small", input: texts.map((t) => t.slice(0, 6e3)) }), signal: AbortSignal.timeout(6e4) });
  const d = await r.json();
  if (!r.ok) throw new Error("OpenAI: " + (d?.error?.message || r.status));
  return d.data.map((x) => x.embedding);
}
function cosine(a, b) {
  let s = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    s += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return s / (Math.sqrt(na * nb) || 1);
}
async function shopToken(shop2) {
  const fixed = await secret("shopify_token");
  if (fixed) return fixed;
  const cached = await secret("shopify_access");
  if (cached) {
    try {
      const c = JSON.parse(cached);
      if (c.t && c.exp > Date.now() + 10 * 6e4) return c.t;
    } catch (_) {
    }
  }
  const id = await secret("shopify_client_id"), sec = await secret("shopify_client_secret");
  if (!id || !sec) throw new Error("Shopify not connected");
  const r = await fetch(`https://${shop2}/admin/oauth/access_token`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "client_credentials", client_id: id, client_secret: sec }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error("Shopify login failed (" + r.status + ")");
  await admin.from("app_secrets").upsert({ key: "shopify_access", value: JSON.stringify({ t: j.access_token, exp: Date.now() + (Number(j.expires_in) || 86399) * 1e3 }) });
  return String(j.access_token);
}
async function gql(shop2, token, query, variables = {}) {
  for (let a = 0; a < 6; a++) {
    const r = await fetch(`https://${shop2}/admin/api/2026-07/graphql.json`, { method: "POST", headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": token }, body: JSON.stringify({ query, variables }) });
    if (r.status === 429) {
      await sleep(1500);
      continue;
    }
    const j = await r.text().then((t) => JSON.parse(t.replace(/\\u0000/g, ""))).catch(() => ({}));
    if (!r.ok) throw new Error("Shopify API " + r.status);
    if (j.errors) {
      const s = JSON.stringify(j.errors);
      if (/THROTTLED/i.test(s)) {
        await sleep(2e3);
        continue;
      }
      throw new Error("Shopify: " + s.slice(0, 300));
    }
    const th = j.extensions?.cost?.throttleStatus;
    if (th && th.currentlyAvailable < 400) await sleep(Math.ceil((400 - th.currentlyAvailable) / (th.restoreRate || 50)) * 1e3);
    return j.data;
  }
  throw new Error("Shopify throttled, try again");
}
async function shop() {
  const s = await setting("shopify_domain");
  if (!s) throw new Error("Shopify not connected");
  return { shop: s, token: await shopToken(s) };
}
async function shopifyOrderAction(orderId, action, tag, note, addr) {
  const { shop: s, token } = await shop();
  const id = gid("Order", orderId);
  if (action === "address") {
    if (!addr?.address1 || !addr?.zip) throw new Error("Address or pincode missing");
    const nm = String(addr.name || "").trim().split(/\s+/);
    const d2 = await gql(s, token, `mutation($i:OrderInput!){ orderUpdate(input:$i){ userErrors{ message } } }`, { i: { id, shippingAddress: { address1: addr.address1, address2: addr.address2 || null, city: addr.city || null, province: addr.province || null, zip: String(addr.zip), country: "India", phone: addr.phone || null, firstName: nm[0] || null, lastName: nm.slice(1).join(" ") || null } } });
    const e2 = d2.orderUpdate?.userErrors?.[0]?.message;
    if (e2) throw new Error(e2);
    return "address_updated";
  }
  if (action === "cancel") {
    const d2 = await gql(s, token, `mutation($id:ID!){ orderCancel(orderId:$id, reason:CUSTOMER, refund:false, restock:true, notifyCustomer:false){ job{ id } orderCancelUserErrors{ message } } }`, { id });
    const e2 = d2.orderCancel?.orderCancelUserErrors?.[0]?.message;
    if (e2) throw new Error(e2);
    await gql(s, token, `mutation($id:ID!,$t:[String!]!){ tagsAdd(id:$id, tags:$t){ userErrors{ message } } }`, { id, t: ["whatsapp_cancelled"] });
    return "cancelled";
  }
  if (action === "paid") {
    const d2 = await gql(s, token, `mutation($id:ID!){ orderMarkAsPaid(input:{id:$id}){ userErrors{ message } } }`, { id });
    const e2 = d2.orderMarkAsPaid?.userErrors?.[0]?.message;
    if (e2) throw new Error(e2);
  }
  const tags = [tag || (action === "confirm" ? "cod_confirmed" : action === "paid" ? "cod_converted" : "whatsapp")];
  const d = await gql(s, token, `mutation($id:ID!,$t:[String!]!){ tagsAdd(id:$id, tags:$t){ userErrors{ message } } }`, { id, t: tags });
  const e = d.tagsAdd?.userErrors?.[0]?.message;
  if (e) throw new Error(e);
  if (note) {
    try {
      await gql(s, token, `mutation($i:OrderInput!){ orderUpdate(input:$i){ userErrors{ message } } }`, { i: { id, note } });
    } catch (_) {
    }
  }
  return tags[0];
}
async function razorpayLink(amount, ref, desc, ct, expireHours = 24) {
  const id = await secret("razorpay_key_id"), sec = await secret("razorpay_key_secret");
  if (!id || !sec) throw new Error("Razorpay is not connected (WhatsApp \u2192 Commerce \u2192 Payments).");
  const r = await fetch("https://api.razorpay.com/v1/payment_links", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Basic " + btoa(id + ":" + sec) }, body: JSON.stringify({ amount: Math.round(amount * 100), currency: "INR", reference_id: ref, description: desc.slice(0, 2048), customer: { name: ct.name || void 0, contact: ct.phone }, notify: { sms: false, email: false }, reminder_enable: false, expire_by: Math.floor(Date.now() / 1e3) + Math.max(1, expireHours) * 3600 }) });
  const d = await r.json();
  if (!r.ok) throw new Error("Razorpay: " + (d?.error?.description || r.status));
  return { id: d.id, url: d.short_url };
}
var URL0, HUB, admin, G, now, sleep, bg, NOT_CONNECTED, SIM_PHONE, gid;
var init_core = __esm({
  "supabase/functions/wa-hub/core.ts"() {
    URL0 = Deno.env.get("SUPABASE_URL");
    HUB = `${URL0}/functions/v1/wa-hub`;
    admin = createClient(URL0, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });
    G = "https://graph.facebook.com/v25.0";
    now = () => (/* @__PURE__ */ new Date()).toISOString();
    sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    bg = (p) => EdgeRuntime.waitUntil(p.catch((e) => console.error("bg", e)));
    NOT_CONNECTED = "WhatsApp is not connected yet. Open WhatsApp \u2192 Settings and add the number.";
    SIM_PHONE = "+910000000001";
    gid = (kind, id) => String(id).startsWith("gid://") ? String(id) : `gid://shopify/${kind}/${id}`;
  }
});

// supabase/functions/wa-hub/shopify.ts
var shopify_exports = {};
__export(shopify_exports, {
  attribute: () => attribute,
  handleShopifyWebhook: () => handleShopifyWebhook,
  pixel: () => pixel,
  poll: () => poll,
  recompute: () => recompute,
  registerWebhooks: () => registerWebhooks,
  saveOrders: () => saveOrders,
  scopes: () => scopes,
  syncAll: () => syncAll,
  verifyShopify: () => verifyShopify
});
function fromGql(o) {
  const sh = o.shippingAddress || {};
  const cu = o.customer || {};
  const f = (o.fulfillments || []).slice().sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0];
  const ti = f?.trackingInfo?.[0] || {};
  const gws = o.paymentGatewayNames || [];
  return {
    row: {
      id: tail(o.id),
      name: o.name,
      customer_id: tail(cu.id),
      phone: normPhone(sh.phone || o.phone || cu.phone || o.billingAddress?.phone),
      email: o.email || cu.email || null,
      created_at: o.createdAt,
      processed_at: o.processedAt,
      updated_at: o.updatedAt,
      cancelled_at: o.cancelledAt,
      cancel_reason: o.cancelReason,
      closed_at: o.closedAt,
      financial_status: o.displayFinancialStatus,
      fulfillment_status: o.displayFulfillmentStatus,
      payment_mode: isCod(gws) ? "cod" : "prepaid",
      gateways: gws,
      total: num(o.currentTotalPriceSet),
      subtotal: num(o.subtotalPriceSet),
      discount: num(o.totalDiscountsSet),
      shipping: num(o.totalShippingPriceSet),
      tax: num(o.totalTaxSet),
      refunded: num(o.totalRefundedSet),
      discount_codes: o.discountCodes || [],
      currency: o.currencyCode,
      items_count: (o.lineItems?.nodes || []).reduce((a, l) => a + (Number(l.quantity) || 0), 0),
      tags: o.tags || [],
      source_name: o.sourceName,
      location: /pos/i.test(o.sourceName || "") ? "store" : "online",
      status_url: o.statusPageUrl,
      note: o.note,
      ship_name: sh.name,
      ship_address1: sh.address1,
      ship_address2: sh.address2,
      ship_city: sh.city,
      ship_state: sh.province,
      ship_zip: sh.zip,
      ship_country: sh.country,
      tracking_number: ti.number || null,
      tracking_url: ti.url || null,
      courier: ti.company || null,
      shipment_status: f ? String(f.displayStatus || f.status || "").toLowerCase() || null : null,
      delivered_at: f?.deliveredAt || null,
      accepts_marketing: o.customerAcceptsMarketing ?? null,
      synced_at: now()
    },
    lines: (o.lineItems?.nodes || []).map((l) => ({ id: tail(l.id), order_id: tail(o.id), product_id: tail(l.product?.id), variant_id: tail(l.variant?.id), sku: l.sku, title: l.title, variant: l.variantTitle && l.variantTitle !== "Default Title" ? l.variantTitle : null, qty: Number(l.quantity) || 0, price: num(l.originalUnitPriceSet), discount: num(l.totalDiscountSet), image: l.image?.url || null, product_type: l.product?.productType || null, vendor: l.product?.vendor || null })),
    customer: cu.id ? { id: tail(cu.id), first_name: cu.firstName, last_name: cu.lastName, email: cu.email, phone: cu.phone } : null
  };
}
function fromRest(o) {
  const sh = o.shipping_address || {};
  const cu = o.customer || {};
  const f = (o.fulfillments || []).slice().sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))[0];
  const gws = o.payment_gateway_names || [];
  const refunded = (o.refunds || []).reduce((a, r) => a + (r.transactions || []).reduce((x, t) => x + (t.kind === "refund" ? Number(t.amount) || 0 : 0), 0), 0);
  return {
    row: {
      id: String(o.id),
      name: o.name,
      customer_id: cu.id ? String(cu.id) : null,
      phone: normPhone(sh.phone || o.phone || cu.phone || o.billing_address?.phone),
      email: o.email || cu.email || null,
      created_at: o.created_at,
      processed_at: o.processed_at,
      updated_at: o.updated_at,
      cancelled_at: o.cancelled_at,
      cancel_reason: o.cancel_reason,
      closed_at: o.closed_at,
      financial_status: String(o.financial_status || "").toUpperCase(),
      fulfillment_status: String(o.fulfillment_status || "unfulfilled").toUpperCase(),
      payment_mode: isCod(gws) ? "cod" : "prepaid",
      gateways: gws,
      total: Number(o.current_total_price ?? o.total_price) || 0,
      subtotal: Number(o.subtotal_price) || 0,
      discount: Number(o.total_discounts) || 0,
      shipping: Number(o.total_shipping_price_set?.shop_money?.amount) || 0,
      tax: Number(o.total_tax) || 0,
      refunded,
      discount_codes: (o.discount_codes || []).map((d) => d.code),
      currency: o.currency,
      items_count: (o.line_items || []).reduce((a, l) => a + (Number(l.quantity) || 0), 0),
      tags: String(o.tags || "").split(",").map((s) => s.trim()).filter(Boolean),
      source_name: o.source_name,
      location: o.source_name === "pos" ? "store" : "online",
      status_url: o.order_status_url,
      note: o.note,
      ship_name: sh.name,
      ship_address1: sh.address1,
      ship_address2: sh.address2,
      ship_city: sh.city,
      ship_state: sh.province,
      ship_zip: sh.zip,
      ship_country: sh.country,
      tracking_number: f?.tracking_number || null,
      tracking_url: f?.tracking_url || null,
      courier: f?.tracking_company || null,
      shipment_status: f ? f.shipment_status || f.status || null : null,
      delivered_at: f?.shipment_status === "delivered" ? f.updated_at : null,
      accepts_marketing: o.buyer_accepts_marketing ?? null,
      synced_at: now()
    },
    lines: (o.line_items || []).map((l) => ({ id: String(l.id), order_id: String(o.id), product_id: l.product_id ? String(l.product_id) : null, variant_id: l.variant_id ? String(l.variant_id) : null, sku: l.sku, title: l.title, variant: l.variant_title || null, qty: Number(l.quantity) || 0, price: Number(l.price) || 0, discount: Number(l.total_discount) || 0, image: null, product_type: null, vendor: l.vendor })),
    customer: cu.id ? { id: String(cu.id), first_name: cu.first_name, last_name: cu.last_name, email: cu.email, phone: cu.phone } : null
  };
}
async function fillLineMeta(lines) {
  const pids = [...new Set(lines.filter((l) => l.product_id && (!l.image || !l.product_type)).map((l) => l.product_id))];
  if (!pids.length) return;
  const { data } = await admin.from("shop_products").select("product_id,image,ptype").in("product_id", pids);
  const m = new Map((data || []).map((p) => [p.product_id, p]));
  for (const l of lines) {
    const p = m.get(l.product_id);
    if (p) {
      l.image = l.image || p.image;
      l.product_type = l.product_type || p.ptype;
    }
  }
}
async function saveOrders(list) {
  const touched = /* @__PURE__ */ new Set();
  for (const o of list) {
    if (!o.row.phone && o.customer?.phone) o.row.phone = normPhone(o.customer.phone);
    if (o.row.phone) {
      const name = [o.customer?.first_name, o.customer?.last_name].filter(Boolean).join(" ") || o.row.ship_name || null;
      const tr = { first_name: o.customer?.first_name, last_name: o.customer?.last_name, shopify_customer_id: o.customer?.id || void 0, currency: o.row.currency };
      Object.keys(tr).forEach((k) => tr[k] == null && delete tr[k]);
      const ct = await upsertContact(o.row.phone, { name, email: o.row.email, source: "shopify", traits: tr }, ["shopify-customer"]);
      o.row.contact_id = ct.id;
      touched.add(ct.id);
      if (ct._new) await addEvent(ct.id, "new_customer_created", { source: "shopify", customer_id: o.customer?.id || null });
    }
  }
  const rows = list.map((o) => o.row);
  for (let i = 0; i < rows.length; i += 200) {
    const r = await admin.from("shop_orders").upsert(rows.slice(i, i + 200));
    if (r.error) throw new Error(r.error.message);
  }
  const lines = list.flatMap((o) => o.lines);
  await fillLineMeta(lines);
  for (let i = 0; i < lines.length; i += 400) {
    const r = await admin.from("shop_order_lines").upsert(lines.slice(i, i + 400));
    if (r.error) throw new Error(r.error.message);
  }
  return [...touched];
}
async function recompute(ids) {
  for (let i = 0; i < ids.length; i += 300) await admin.rpc("wa_recompute", { cids: ids.slice(i, i + 300) });
}
async function syncAll(step, cursor, chain, selfCall2, run = null) {
  const { shop: s, token } = await shop();
  const deadline = Date.now() + 4e4;
  const st = JSON.parse(await setting("wa_sync_status", "{}") || "{}");
  const stale = async () => {
    const c = JSON.parse(await setting("wa_sync_status", "{}") || "{}");
    return (c.run || null) !== (run || null) || c.state === "stopped";
  };
  if ((st.run || null) !== (run || null) || st.state === "stopped") return;
  st.run = run;
  if (step === "orders") {
    let custOk = await setting("wa_import_min") !== "1";
    do {
      let d;
      try {
        d = await gql(s, token, Q_ORDERS(custOk), { c: cursor, q: st.q || null });
      } catch (e) {
        if (custOk && /access|customer|email|phone|denied/i.test(String(e.message))) {
          custOk = false;
          await put("wa_import_min", "1");
          d = await gql(s, token, Q_ORDERS(false), { c: cursor, q: st.q || null });
        } else throw e;
      }
      const list = d.orders.nodes.filter((o) => !o.test).map(fromGql);
      const touched = await saveOrders(list);
      await recompute(touched);
      st.orders = (st.orders || 0) + list.length;
      st.state = "running";
      st.step = "orders";
      st.at = now();
      st.cursor = d.orders.pageInfo.hasNextPage ? d.orders.pageInfo.endCursor : null;
      if (await stale()) return;
      await put("wa_sync_status", JSON.stringify(st));
      cursor = d.orders.pageInfo.hasNextPage ? d.orders.pageInfo.endCursor : null;
    } while (cursor && Date.now() < deadline);
    if (cursor && chain < 300) {
      await selfCall2({ action: "shop_sync", step: "orders", cursor, chain: chain + 1 });
      return;
    }
    await selfCall2({ action: "shop_sync", step: "customers", cursor: null, chain: chain + 1 });
    return;
  }
  if (step === "customers") {
    try {
      do {
        const d = await gql(s, token, Q_CUST, { c: cursor });
        for (const c of d.customers.nodes) {
          const da = c.defaultAddress || {};
          const phone = normPhone(c.phone || da.phone);
          if (!phone) {
            st.no_phone = (st.no_phone || 0) + 1;
            continue;
          }
          const tr = { shopify_customer_id: tail(c.id), first_name: c.firstName, last_name: c.lastName, verified_email: c.verifiedEmail, tax_exempt: c.taxExempt, note: c.note || void 0, shopify_tags: c.tags?.length ? c.tags : void 0, accepts_email_marketing: c.emailMarketingConsent?.marketingState === "SUBSCRIBED", accepts_sms_marketing: c.smsMarketingConsent?.marketingState === "SUBSCRIBED", shopify_created_at: c.createdAt, shopify_updated_at: c.updatedAt, currency: c.amountSpent?.currencyCode, country_code: da.countryCodeV2, admin_graphql_api_id: c.id, is_deleted: false, shopify_state: c.state };
          if (!Number(c.numberOfOrders)) Object.assign(tr, { address1: da.address1, address2: da.address2, city: da.city, state: da.province, zip_code: da.zip, country: da.country, total_orders_count: 0, total_spent: 0 });
          Object.keys(tr).forEach((k) => (tr[k] == null || tr[k] === "") && delete tr[k]);
          const name = [c.firstName, c.lastName].filter(Boolean).join(" ") || null;
          const ct = await upsertContact(phone, { name, email: c.email, source: "shopify", traits: tr }, []);
          if (c.smsMarketingConsent?.marketingState === "UNSUBSCRIBED" && ct._new) await admin.from("wa_contacts").update({ opted: true }).eq("id", ct.id);
          st.customers = (st.customers || 0) + 1;
        }
        cursor = d.customers.pageInfo.hasNextPage ? d.customers.pageInfo.endCursor : null;
        if (await stale()) return;
        await put("wa_sync_status", JSON.stringify({ ...st, state: "running", step: "customers", cursor, at: now() }));
      } while (cursor && Date.now() < deadline);
    } catch (e) {
      st.customers_error = String(e.message).slice(0, 200);
      cursor = null;
    }
    if (cursor && chain < 300) {
      await selfCall2({ action: "shop_sync", step: "customers", cursor, chain: chain + 1 });
      return;
    }
    try {
      await admin.rpc("wa_import_local");
    } catch (_) {
    }
    await admin.rpc("wa_recompute_all");
    try {
      await admin.rpc("wa_backfill_events");
    } catch (_) {
    }
    const { count: oc } = await admin.from("shop_orders").select("id", { count: "exact", head: true });
    const { count: cc } = await admin.from("wa_contacts").select("id", { count: "exact", head: true });
    await put("wa_sync_status", JSON.stringify({ ...st, state: "done", step: "done", orders_total: oc, contacts_total: cc, at: now() }));
    await put("wa_last_full_sync", now());
  }
}
async function registerWebhooks() {
  const { shop: s, token } = await shop();
  const url = HUB + "?shopify=1";
  const ex = await gql(s, token, `{ webhookSubscriptions(first:100){ nodes{ id topic endpoint{ __typename ... on WebhookHttpEndpoint{ callbackUrl } } } } }`);
  const have = new Set((ex.webhookSubscriptions?.nodes || []).filter((w) => w.endpoint?.callbackUrl === url).map((w) => w.topic));
  const out = [];
  for (const t of TOPICS) {
    if (have.has(t)) {
      out.push({ topic: t, ok: true, existing: true });
      continue;
    }
    try {
      const d = await gql(s, token, `mutation($t:WebhookSubscriptionTopic!,$u:URL!){ webhookSubscriptionCreate(topic:$t, webhookSubscription:{ callbackUrl:$u, format:JSON }){ webhookSubscription{ id } userErrors{ message } } }`, { t, u: url });
      const e = d.webhookSubscriptionCreate?.userErrors?.[0]?.message;
      out.push({ topic: t, ok: !e, error: e });
    } catch (e) {
      out.push({ topic: t, ok: false, error: String(e.message).slice(0, 160) });
    }
  }
  await put("wa_shop_webhooks", JSON.stringify({ at: now(), results: out }));
  return out;
}
async function verifyShopify(raw, hmac) {
  const sec = await secret("shopify_webhook_secret") || await secret("shopify_client_secret");
  if (!sec || !hmac) return false;
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(sec), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(raw)))));
  return sig.length === hmac.length && sig === hmac;
}
function orderProps(r, lines) {
  return {
    order_id: r.id,
    shopify_order_id: r.id,
    order_name: r.name,
    order_number: String(r.name || "").replace("#", ""),
    order_date: r.created_at,
    created_at_utc: r.created_at,
    payment_mode: r.payment_mode === "cod" ? "COD" : "Prepaid",
    cod: r.payment_mode === "cod",
    total: r.total,
    subtotal: r.subtotal,
    discount: r.discount,
    discount_codes: (r.discount_codes || []).join(", "),
    currency: r.currency,
    item_count: r.items_count,
    items: lines.map((l) => `${l.title}${l.variant ? " - " + l.variant : ""} (${l.qty})`).join(", ").slice(0, 500),
    product_image: lines.find((l) => l.image)?.image || null,
    product_title: lines[0]?.title || null,
    line_items: lines.slice(0, 20).map((l) => ({ product_id: l.product_id, variant_id: l.variant_id, sku: l.sku, title: l.title, variant: l.variant, qty: l.qty, price: l.price, image_url: l.image })),
    status_url: r.status_url,
    order_url: r.status_url,
    city: r.ship_city,
    zip: r.ship_zip,
    state: r.ship_state,
    country: r.ship_country,
    buyer_accepts_marketing: r.accepts_marketing,
    shipment_status: r.shipment_status,
    tracking_number: r.tracking_number,
    tracking_url: r.tracking_url,
    tracking_link: r.tracking_url,
    carrier: r.courier,
    courier: r.courier,
    platform: r.location,
    tags: (r.tags || []).join(", "),
    source_name: r.source_name,
    at: r.created_at
  };
}
async function fire(cid, name, props, dedupeKey) {
  if (dedupeKey) {
    const { data } = await admin.from("wa_events").select("id").eq("contact_id", cid).eq("name", name).eq("props->>_k", dedupeKey).limit(1);
    if (data?.length) return;
    props = { ...props, _k: dedupeKey };
  }
  const eid = await addEvent(cid, name, props);
  const { data: ct } = await admin.from("wa_contacts").select("*").eq("id", cid).single();
  if (ct) await triggerEvent(ct, name, props, eid);
}
async function attribute(contactId, orderId, total, eventName) {
  const { data: camps } = await admin.from("wa_campaigns").select("id,conv_days,conv_cfg").or("status.in.(live,sending,completed,paused)");
  const { data: msgs } = await admin.from("wa_messages").select("id,campaign_id,created_at,status,payload").eq("contact_id", contactId).not("campaign_id", "is", null).neq("status", "failed").order("id", { ascending: false }).limit(10);
  for (const m of msgs || []) {
    const c = (camps || []).find((x) => x.id === m.campaign_id);
    if (!c) continue;
    const cfg2 = c.conv_cfg || {};
    const days = Number(cfg2.days || c.conv_days || 3);
    if ((cfg2.events || ["order_placed", "cod_order_placed"]).indexOf(eventName) < 0 && !(eventName === "order_placed")) continue;
    if (Date.now() - new Date(m.created_at).getTime() > days * 864e5) continue;
    if (cfg2.attribute === "read" && !["read"].includes(m.status)) continue;
    if (cfg2.attribute === "clicked") {
      const { data: lk } = await admin.from("wa_links").select("id").eq("campaign_id", c.id).eq("contact_id", contactId).gt("clicks", 0).limit(1);
      if (!lk?.length) continue;
    }
    const ins = await admin.from("wa_conversions").insert({ campaign_id: c.id, contact_id: contactId, event: eventName, order_id: orderId, value: total, message_id: m.id });
    if (!ins.error) await admin.rpc("wa_campaign_conv", { cid: c.id, rev: total });
    return;
  }
}
async function newOrder(cid, r, p) {
  if (r.created_at && Date.now() - new Date(r.created_at).getTime() > 48 * 36e5) return;
  const { data: seenE } = await admin.from("wa_events").select("id").eq("contact_id", cid).eq("name", "order_placed").eq("props->>order_id", r.id).limit(1);
  if (seenE?.length) return;
  await fire(cid, "order_placed", p, "op:" + r.id);
  if (r.payment_mode === "cod") await fire(cid, "cod_order_placed", p, "cod:" + r.id);
  await attribute(cid, r.id, r.total, r.payment_mode === "cod" ? "cod_order_placed" : "order_placed");
  await admin.from("wa_contacts").select("id").eq("id", cid).then(async () => {
    const { data: c } = await admin.from("wa_contacts").select("tags").eq("id", cid).single();
    if (c && (c.tags || []).includes("abandoned-cart")) await admin.from("wa_contacts").update({ tags: c.tags.filter((t) => t !== "abandoned-cart") }).eq("id", cid);
  });
  if (r.payment_mode === "cod") {
    const { getCom: getCom2 } = await Promise.resolve().then(() => (init_commerce(), commerce_exports));
    const com = await getCom2();
    if (com.cod_prepaid?.on && r.total >= Number(com.cod_prepaid.min_order || 0)) await admin.from("wa_jobs").insert({ kind: "cod_prepaid", run_at: new Date(Date.now() + 2 * 6e4).toISOString(), payload: { contact_id: cid, order_id: r.id, order_name: r.name, total: r.total }, dedupe: "cod:" + r.id }).then(() => {
    }, () => {
    });
  }
}
async function poll() {
  const { shop: s, token } = await shop();
  const last = await setting("wa_poll_at", "");
  const since = new Date((last ? new Date(last).getTime() : Date.now() - 30 * 6e4) - 15 * 6e4).toISOString();
  let custOk = await setting("wa_import_min") !== "1";
  let d;
  try {
    d = await gql(s, token, Q_ORDERS(custOk), { c: null, q: `updated_at:>'${since}'` });
  } catch (_) {
    custOk = false;
    d = await gql(s, token, Q_ORDERS(false), { c: null, q: `updated_at:>'${since}'` });
  }
  let n = 0;
  for (const node of d.orders.nodes) {
    if (node.test) continue;
    const o = fromGql(node);
    const before = (await admin.from("shop_orders").select("cancelled_at,shipment_status,fulfillment_status").eq("id", o.row.id).maybeSingle()).data;
    const [cid] = await saveOrders([o]);
    if (!cid) continue;
    await recompute([cid]);
    n++;
    const p = orderProps(o.row, o.lines);
    if (!o.row.cancelled_at) await newOrder(cid, o.row, p);
    if (o.row.cancelled_at && !before?.cancelled_at) await fire(cid, "order_cancelled", { ...p, cancel_reason: o.row.cancel_reason }, "oc:" + o.row.id);
    if (/fulfilled/i.test(o.row.fulfillment_status || "") && !/unfulfilled/i.test(o.row.fulfillment_status || "")) await fire(cid, /partial/i.test(o.row.fulfillment_status) ? "order_partially_fulfilled" : "order_shipped", p, (/partial/i.test(o.row.fulfillment_status) ? "opf:" : "os:") + o.row.id);
    const ss = String(o.row.shipment_status || "").replace(/ /g, "_");
    if (SHIP_EVENT[ss]) await fire(cid, SHIP_EVENT[ss], p, ss + ":" + o.row.id);
  }
  return { orders: n };
}
async function handleShopifyWebhook(topic, b) {
  topic = topic.toLowerCase();
  if (topic.startsWith("orders/")) {
    const o = fromRest(b);
    const before = (await admin.from("shop_orders").select("id,cancelled_at,financial_status,fulfillment_status,shipment_status").eq("id", o.row.id).maybeSingle()).data;
    const [cid] = await saveOrders([o]);
    if (cid) await recompute([cid]);
    if (!cid) return;
    const p = orderProps(o.row, o.lines);
    if (topic === "orders/create" || !before && topic !== "orders/cancelled") await newOrder(cid, o.row, p);
    else if (topic === "orders/cancelled") await fire(cid, "order_cancelled", { ...p, cancel_reason: o.row.cancel_reason }, "oc:" + o.row.id);
    else if (topic === "orders/paid") await fire(cid, "order_paid", p, "paid:" + o.row.id);
    else if (topic === "orders/fulfilled") await fire(cid, "order_shipped", p, "os:" + o.row.id);
    else if (topic === "orders/partially_fulfilled") await fire(cid, "order_partially_fulfilled", p, "opf:" + o.row.id);
    else if (topic === "orders/updated") await fire(cid, "order_updated", p);
    return;
  }
  if (topic.startsWith("fulfillments/")) {
    const oid = String(b.order_id);
    const { data: o } = await admin.from("shop_orders").select("*").eq("id", oid).maybeSingle();
    if (!o) return;
    const ss = b.shipment_status || null;
    await admin.from("shop_orders").update({ tracking_number: b.tracking_number || o.tracking_number, tracking_url: b.tracking_url || o.tracking_url, courier: b.tracking_company || o.courier, shipment_status: ss || b.status || o.shipment_status, delivered_at: ss === "delivered" ? now() : o.delivered_at }).eq("id", oid);
    if (!o.contact_id) return;
    await recompute([o.contact_id]);
    const { data: lines } = await admin.from("shop_order_lines").select("*").eq("order_id", oid);
    const p = orderProps({ ...o, tracking_number: b.tracking_number || o.tracking_number, tracking_url: b.tracking_url || o.tracking_url, courier: b.tracking_company || o.courier, shipment_status: ss }, lines || []);
    if (topic === "fulfillments/create") await fire(o.contact_id, "order_shipped", p, "os:" + oid);
    if (ss && SHIP_EVENT[ss]) await fire(o.contact_id, SHIP_EVENT[ss], p, ss + ":" + oid);
    return;
  }
  if (topic === "refunds/create") {
    const oid = String(b.order_id);
    const amt = (b.transactions || []).reduce((a, t) => a + (Number(t.amount) || 0), 0);
    const { data: o } = await admin.from("shop_orders").select("contact_id,refunded,name").eq("id", oid).maybeSingle();
    if (!o) return;
    await admin.from("shop_orders").update({ refunded: Number(o.refunded || 0) + amt }).eq("id", oid);
    if (o.contact_id) {
      await recompute([o.contact_id]);
      await fire(o.contact_id, "refund_created", { order_id: oid, order_name: o.name, amount: amt, note: b.note || "" }, "rf:" + b.id);
    }
    return;
  }
  if (topic.startsWith("customers/")) {
    const da = b.default_address || {};
    const phone = normPhone(b.phone || da.phone);
    if (!phone) return;
    if (topic === "customers/delete") {
      const { data: c } = await admin.from("wa_contacts").select("id,traits").eq("phone", phone).maybeSingle();
      if (c) await admin.from("wa_contacts").update({ traits: { ...c.traits || {}, is_deleted: true } }).eq("id", c.id);
      return;
    }
    const { data: prev } = await admin.from("wa_contacts").select("id,phone").eq("traits->>shopify_customer_id", String(b.id)).maybeSingle();
    const tr = { shopify_customer_id: String(b.id), first_name: b.first_name, last_name: b.last_name, verified_email: b.verified_email, tax_exempt: b.tax_exempt, note: b.note || void 0, shopify_tags: b.tags ? String(b.tags).split(",").map((s) => s.trim()).filter(Boolean) : void 0, accepts_email_marketing: b.email_marketing_consent?.state === "subscribed", accepts_sms_marketing: b.sms_marketing_consent?.state === "subscribed", shopify_updated_at: b.updated_at, country_code: da.country_code };
    Object.keys(tr).forEach((k) => tr[k] == null && delete tr[k]);
    const ct = await upsertContact(phone, { name: [b.first_name, b.last_name].filter(Boolean).join(" ") || null, email: b.email, source: "shopify", traits: tr }, []);
    if (ct._new) await fire(ct.id, "new_customer_created", { source: "shopify", customer_id: String(b.id) });
    if (prev && prev.phone !== phone) await fire(ct.id, "phone_number_updated", { old_phone: prev.phone, new_phone: phone });
    return;
  }
  if (topic.startsWith("checkouts/")) {
    const phone = normPhone(b.shipping_address?.phone || b.phone || b.customer?.phone || b.billing_address?.phone);
    if (!phone) return;
    if (b.completed_at) return;
    const items = (b.line_items || []).map((l) => `${l.title}${l.variant_title ? " - " + l.variant_title : ""} (${l.quantity})`).join(", ").slice(0, 300);
    const value = Number(b.total_price) || 0;
    const ct = await upsertContact(phone, { name: b.shipping_address?.name || [b.customer?.first_name, b.customer?.last_name].filter(Boolean).join(" ") || null, email: b.email, source: "shopify", traits: { abandoned_cart_value: value, cart_value: value, abandoned_cart_items: items, cart_items: items, last_abandoned_checkout_url: b.abandoned_checkout_url, checkout_url: b.abandoned_checkout_url, cart_at: b.updated_at || b.created_at } }, ["abandoned-cart"]);
    const p = { checkout_id: String(b.id), checkout_url: b.abandoned_checkout_url, abandoned_checkout_url: b.abandoned_checkout_url, value, total: value, items, item_count: (b.line_items || []).length, product_image: null, at: b.created_at };
    if (topic === "checkouts/create") await fire(ct.id, "checkout_started", p, "cs:" + b.id);
    const { data: dup } = await admin.from("wa_events").select("id").eq("name", "checkout_abandoned").eq("props->>checkout_id", String(b.id)).limit(1);
    if (!dup?.length) await fire(ct.id, "checkout_abandoned", p);
    return;
  }
}
async function pixel(b) {
  const vid = String(b.vid || "").slice(0, 64);
  const ev = PIX_EVENTS[String(b.event || "")];
  if (!vid || !ev) return { ok: false };
  let cid = null;
  const phone = normPhone(b.phone);
  if (phone) cid = (await upsertContact(phone, { email: b.email || null, name: b.name || null, source: "widget" }, [])).id;
  else if (b.customer_id) {
    const { data } = await admin.from("wa_contacts").select("id").eq("traits->>shopify_customer_id", String(b.customer_id)).maybeSingle();
    cid = data?.id || null;
  } else if (b.email) {
    const { data } = await admin.from("wa_contacts").select("id").eq("email", String(b.email).toLowerCase()).limit(1);
    cid = data?.[0]?.id || null;
  }
  const { data: v } = await admin.from("wa_visitors").select("vid,contact_id").eq("vid", vid).maybeSingle();
  if (!v) await admin.from("wa_visitors").insert({ vid, contact_id: cid });
  else {
    if (!cid) cid = v.contact_id;
    await admin.from("wa_visitors").update({ last_seen: now(), ...cid && !v.contact_id ? { contact_id: cid } : {} }).eq("vid", vid);
  }
  if (cid && v && !v.contact_id) await admin.from("wa_events").update({ contact_id: cid }).is("contact_id", null).eq("props->>vid", vid);
  if (ev === "page_viewed") {
    if (cid) {
      const { data: c } = await admin.from("wa_contacts").select("traits").eq("id", cid).single();
      await admin.from("wa_contacts").update({ traits: { ...c?.traits || {}, last_seen_at: now() } }).eq("id", cid);
    }
    return { ok: true };
  }
  const props = { vid, url: String(b.url || "").slice(0, 300), product_id: b.product_id ? String(b.product_id) : void 0, product_title: b.product_title ? String(b.product_title).slice(0, 200) : void 0, product_image: b.product_image ? String(b.product_image).slice(0, 300) : void 0, price: b.price != null ? Number(b.price) : void 0, variant: b.variant ? String(b.variant).slice(0, 80) : void 0, query: b.query ? String(b.query).slice(0, 120) : void 0 };
  if (cid) await fire(cid, ev, props);
  else await admin.from("wa_events").insert({ contact_id: null, name: ev, props });
  return { ok: true };
}
async function scopes() {
  const { shop: s, token } = await shop();
  const d = await gql(s, token, `{ currentAppInstallation{ accessScopes{ handle } } }`);
  return (d.currentAppInstallation?.accessScopes || []).map((x) => x.handle);
}
var num, tail, isCod, ORDER_FIELDS, Q_ORDERS, Q_CUST, TOPICS, SHIP_EVENT, PIX_EVENTS;
var init_shopify = __esm({
  "supabase/functions/wa-hub/shopify.ts"() {
    init_core();
    init_engine();
    num = (x) => Number(x?.shopMoney?.amount ?? x?.amount ?? x ?? 0) || 0;
    tail = (g) => g == null ? null : String(g).split("/").pop();
    isCod = (gw) => (gw || []).some((g) => /cash on delivery|\bcod\b|cash_on_delivery|cash/i.test(g));
    ORDER_FIELDS = `id name createdAt processedAt updatedAt cancelledAt cancelReason closedAt test displayFinancialStatus displayFulfillmentStatus paymentGatewayNames
  currentTotalPriceSet{shopMoney{amount}} subtotalPriceSet{shopMoney{amount}} totalDiscountsSet{shopMoney{amount}} totalShippingPriceSet{shopMoney{amount}} totalTaxSet{shopMoney{amount}} totalRefundedSet{shopMoney{amount}}
  discountCodes currencyCode tags sourceName statusPageUrl note CUST
  shippingAddress{ name address1 address2 city province zip country phone } billingAddress{ phone }
  fulfillments(first:5){ createdAt status displayStatus deliveredAt trackingInfo(first:1){ number url company } }
  lineItems(first:50){ nodes{ id title variantTitle sku quantity originalUnitPriceSet{shopMoney{amount}} totalDiscountSet{shopMoney{amount}} image{url} product{ id productType vendor } variant{ id } } }`;
    Q_ORDERS = (cust) => `query($c:String,$q:String){ orders(first:50, after:$c, sortKey:CREATED_AT, query:$q){ pageInfo{hasNextPage endCursor} nodes{ ${ORDER_FIELDS.replace("CUST", cust ? "email phone customerAcceptsMarketing customer{ id firstName lastName email phone }" : "")} } } }`;
    Q_CUST = `query($c:String){ customers(first:100, after:$c){ pageInfo{hasNextPage endCursor} nodes{ id firstName lastName email phone createdAt updatedAt numberOfOrders amountSpent{amount currencyCode} note verifiedEmail taxExempt tags state
  defaultAddress{ address1 address2 city province zip country countryCodeV2 phone } emailMarketingConsent{ marketingState } smsMarketingConsent{ marketingState } lastOrder{ id name } } } }`;
    TOPICS = ["ORDERS_CREATE", "ORDERS_UPDATED", "ORDERS_PAID", "ORDERS_CANCELLED", "ORDERS_FULFILLED", "ORDERS_PARTIALLY_FULFILLED", "FULFILLMENTS_CREATE", "FULFILLMENTS_UPDATE", "REFUNDS_CREATE", "CUSTOMERS_CREATE", "CUSTOMERS_UPDATE", "CUSTOMERS_DELETE", "CHECKOUTS_CREATE", "CHECKOUTS_UPDATE"];
    SHIP_EVENT = { in_transit: "order_in_transit", out_for_delivery: "order_out_for_delivery", delivered: "order_delivered", failure: "order_delivery_failed", attempted_delivery: "order_delivery_attempted" };
    PIX_EVENTS = { product_viewed: "product_viewed", product_added_to_cart: "product_added_to_cart", checkout_started: "checkout_started", page_viewed: "page_viewed", search_submitted: "search_submitted", form_submitted: "popup_filled", popup_filled: "popup_filled", collection_viewed: "collection_viewed" };
  }
});

// supabase/functions/wa-hub/commerce.ts
var commerce_exports = {};
__export(commerce_exports, {
  codPrepaidSend: () => codPrepaidSend,
  getCom: () => getCom,
  handleCommerceInbound: () => handleCommerceInbound,
  razorpayWebhook: () => razorpayWebhook,
  sendMenu: () => sendMenu,
  shopPoll: () => shopPoll
});
async function seen(name, key, val) {
  const { data } = await admin.from("wa_events").select("id").eq("name", name).eq(`props->>${key}`, val).limit(1);
  return !!data?.length;
}
async function shopPoll() {
  const { shop: s, token } = await shop();
  const started = now();
  const out = { orders: 0, shipped: 0, abandoned: 0 };
  try {
    const sp = await Promise.resolve().then(() => (init_shopify(), shopify_exports));
    Object.assign(out, await sp.poll());
  } catch (e) {
    out.orders_error = String(e.message).slice(0, 160);
  }
  try {
    const d3 = await gql(s, token, QAC, { q: `created_at:>'${new Date(Date.now() - 6 * 36e5).toISOString()}'` });
    for (const c of d3.abandonedCheckouts.nodes) {
      if (c.completedAt) continue;
      const cid = String(c.id).split("/").pop();
      if (await seen("checkout_abandoned", "checkout_id", cid)) continue;
      const phone = normPhone(c.shippingAddress?.phone || c.billingAddress?.phone);
      if (!phone) continue;
      const value = Number(c.totalPriceSet?.shopMoney?.amount || 0);
      const items = (c.lineItems?.nodes || []).map((l) => l.quantity + "\xD7 " + l.title).join(", ").slice(0, 300);
      const ct = await upsertContact(phone, { name: c.shippingAddress?.name, source: "abandoned", traits: { cart_value: value, cart_items: items, checkout_url: c.abandonedCheckoutUrl, cart_at: c.createdAt, abandoned_cart_value: value, abandoned_cart_items: items, last_abandoned_checkout_url: c.abandonedCheckoutUrl } }, ["abandoned-cart"]);
      const props = { checkout_id: cid, checkout_url: c.abandonedCheckoutUrl, abandoned_checkout_url: c.abandonedCheckoutUrl, value, total: value, items, at: c.createdAt };
      const eid = await addEvent(ct.id, "checkout_abandoned", props);
      await triggerEvent(ct, "checkout_abandoned", props, eid);
      out.abandoned++;
    }
  } catch (e) {
    out.ac_error = String(e.message).slice(0, 120);
  }
  await put("wa_poll_at", started);
  await put("wa_poll_last", JSON.stringify({ ...out, at: started }));
  return out;
}
function retailerToVariant(rid) {
  const m = /(\d+)\D*$/.exec(String(rid));
  return m ? m[1] : null;
}
async function handleCommerceInbound(ct, x, m) {
  const com = await getCom();
  const text = String(x.body || "").trim().toLowerCase();
  const rid = m.interactive?.list_reply?.id || m.interactive?.button_reply?.id || "";
  if (com.menu_on && (com.collections || []).length && text && (com.menu_keywords || []).some((k) => k && text === k.toLowerCase())) {
    await sendMenu(ct, com);
    return true;
  }
  if (rid.startsWith("col:")) {
    await sendCollection(ct, com, Number(rid.slice(4)));
    return true;
  }
  if (x.type === "order" && com.cart_on !== false) {
    const items = (m.order?.product_items || []).map((p) => ({ retailer_id: p.product_retailer_id, quantity: Number(p.quantity) || 1, price: Number(p.item_price) || 0, currency: p.currency }));
    const total = items.reduce((a, b) => a + b.price * b.quantity, 0);
    const vids = items.map((i) => retailerToVariant(i.retailer_id)).filter(Boolean);
    if (vids.length) {
      const { data: ps } = await admin.from("shop_products").select("variant_id,title,variant").in("variant_id", vids);
      for (const i of items) {
        const p = (ps || []).find((q) => q.variant_id === retailerToVariant(i.retailer_id));
        if (p) i.title = p.title + (p.variant ? " (" + p.variant + ")" : "");
      }
    }
    const { data: o } = await admin.from("wa_orders").insert({ contact_id: ct.id, wamid: m.id, catalog_id: m.order?.catalog_id || null, items, total, status: "awaiting_address", note: m.order?.text || null }).select("id").single();
    await addEvent(ct.id, "cart_received", { order_id: o?.id, total, items: items.length });
    await sendBot(ct, { type: "text", text: { body: `Thanks ${fill("{first_name}", ct)}! \u{1F6D2} Got your cart of ${items.reduce((a, b) => a + b.quantity, 0)} item(s), total \u20B9${total.toLocaleString("en-IN")}.

Please reply with your full delivery address and pincode.` } }, "commerce");
    await notify(await waUsers(), "\u{1F6D2} New WhatsApp cart", (ct.name || ct.phone) + " \xB7 \u20B9" + total, "c" + ct.id);
    return true;
  }
  if (x.type === "text" && String(x.body || "").length >= 15) {
    const { data: o } = await admin.from("wa_orders").select("*").eq("contact_id", ct.id).eq("status", "awaiting_address").gte("created_at", new Date(Date.now() - 864e5).toISOString()).order("id", { ascending: false }).limit(1).maybeSingle();
    if (o) {
      const pin = /\b\d{6}\b/.exec(String(x.body))?.[0] || null;
      if (!pin) {
        await sendBot(ct, { type: "text", text: { body: "Please include your 6-digit pincode with the address \u{1F64F}" } }, "commerce");
        return true;
      }
      const address = { text: x.body, pincode: pin };
      try {
        const l = await razorpayLink(Number(o.total), "wao_" + o.id, "Putchi WhatsApp order #" + o.id, ct, 24);
        await admin.from("wa_orders").update({ address, status: "awaiting_payment", payment_link: l.url, payment_id: l.id, updated_at: now() }).eq("id", o.id);
        await sendBot(ct, { type: "interactive", interactive: { type: "cta_url", body: { text: `Address saved \u2705
Total: \u20B9${Number(o.total).toLocaleString("en-IN")}

Tap below to pay securely. Your order is confirmed as soon as payment is done.` }, action: { name: "cta_url", parameters: { display_text: "Pay now", url: l.url } } } }, "commerce");
      } catch (_) {
        await admin.from("wa_orders").update({ address, status: "placed", updated_at: now() }).eq("id", o.id);
        await sendBot(ct, { type: "text", text: { body: "Address saved \u2705 Our team will confirm your order and share payment details shortly." } }, "commerce");
        await notify(await waUsers(), "\u{1F6D2} WhatsApp order needs confirmation", (ct.name || ct.phone) + " \xB7 \u20B9" + o.total, "c" + ct.id);
      }
      return true;
    }
  }
  return false;
}
async function sendMenu(ct, com) {
  com = com || await getCom();
  const cols = (com.collections || []).slice(0, 10);
  await sendBot(ct, { type: "interactive", interactive: { type: "list", body: { text: fill(com.menu_text || "Pick a collection", ct) }, action: { button: String(com.menu_button || "Collections").slice(0, 20), sections: [{ title: "Collections", rows: cols.map((c, i) => ({ id: "col:" + i, title: String(c.title).slice(0, 24), ...c.desc ? { description: String(c.desc).slice(0, 72) } : {} })) }] } } }, "commerce_menu");
  await bump("commerce_menu");
}
async function sendCollection(ct, com, i) {
  const col = (com.collections || [])[i];
  if (!col) return;
  const { data: metas } = await admin.from("shop_product_meta").select("product_id").contains("collections", [col.title]).limit(60);
  const pids = (metas || []).map((x) => x.product_id);
  const { data: vars } = pids.length ? await admin.from("shop_products").select("product_id,variant_id,title,price,mrp,image,stock").eq("active", true).in("product_id", pids).limit(300) : { data: [] };
  const byP = /* @__PURE__ */ new Map();
  for (const v of vars || []) if (!byP.has(v.product_id) && (v.stock == null || v.stock > 0)) byP.set(v.product_id, v);
  const prods = [...byP.values()].slice(0, 30);
  const intro = fill(col.intro || "Checkout our " + col.title + " here \u{1F447}", ct);
  if (!prods.length) {
    await sendBot(ct, { type: "text", text: { body: intro + "\n" + await setting("wa_store_url", "https://putchi.in") } }, "commerce");
    return;
  }
  if (com.catalog_id) {
    const rid = (p) => String(com.retailer_format || "{variant_id}").replace("{variant_id}", p.variant_id).replace("{product_id}", p.product_id);
    try {
      await sendBot(ct, { type: "interactive", interactive: { type: "product_list", header: { type: "text", text: String(col.title).slice(0, 60) }, body: { text: intro.slice(0, 1024) }, action: { catalog_id: com.catalog_id, sections: [{ title: String(col.title).slice(0, 24), product_items: prods.map((p) => ({ product_retailer_id: rid(p) })) }] } } }, "commerce");
      return;
    } catch (e) {
      console.error("product_list", e);
    }
  }
  const store = await setting("wa_store_url", "https://putchi.in");
  await sendBot(ct, { type: "text", text: { body: intro } }, "commerce");
  for (const p of prods.slice(0, 5)) {
    const cap = `*${p.title}*
\u20B9${Number(p.price).toLocaleString("en-IN")}${p.mrp && p.mrp > p.price ? "  ~\u20B9" + Number(p.mrp).toLocaleString("en-IN") + "~" : ""}
${store}/search?q=${encodeURIComponent(p.title)}`;
    try {
      if (p.image) await sendBot(ct, { type: "image", image: { link: p.image, caption: cap } }, "commerce");
      else await sendBot(ct, { type: "text", text: { body: cap } }, "commerce");
    } catch (_) {
    }
  }
}
async function codPrepaidSend(p) {
  const com = await getCom();
  const cp = com.cod_prepaid || {};
  if (!cp.on) return "off";
  const ct = await contactById(p.contact_id);
  if (!ct) return "gone";
  const { data: ex } = await admin.from("wa_cod").select("id").eq("shopify_order_id", p.order_id).maybeSingle();
  if (ex) return "dup";
  const total = Number(p.total) || 0;
  const disc = Math.min(total - 1, Math.round(cp.discount_type === "percent" ? total * Number(cp.value || 0) / 100 : Number(cp.value || 0)));
  const pay = Math.max(1, total - Math.max(0, disc));
  const { data: row } = await admin.from("wa_cod").insert({ shopify_order_id: p.order_id, order_name: p.order_name, contact_id: ct.id, amount: pay, discount: disc }).select("id").single();
  const l = await razorpayLink(pay, "cod_" + row.id, `Putchi order ${p.order_name} \u2014 pay online & save \u20B9${disc}`, ct, Number(cp.expiry_hours) || 24);
  await admin.from("wa_cod").update({ payment_link: l.url, payment_id: l.id }).eq("id", row.id);
  await sendTemplateTo(ct, cp.template || "cod_to_prepaid", cp.lang || null, cp.var_map || { body: ["{first_name}", "{event.order_name}", "{event.discount}"], buttons: { "0": "{event.payment_link}" } }, null, { ctx: { event: { order_name: p.order_name, total, discount: disc, pay_amount: pay, payment_link: l.url }, bot: "cod_prepaid" }, force: true });
  await addEvent(ct.id, "cod_prepaid_offer", { order_id: p.order_id, order_name: p.order_name, discount: disc, pay });
  await bump("cod_prepaid_sent");
  return "sent";
}
async function razorpayWebhook(raw, sig) {
  const whs = await secret("razorpay_webhook_secret");
  if (!whs || !sig || !safeEq(await hmacHex(whs, raw), sig)) return { status: 401 };
  const b = JSON.parse(raw);
  if (b.event !== "payment_link.paid") return { status: 200 };
  const pl = b.payload?.payment_link?.entity || {};
  const pay = b.payload?.payment?.entity || {};
  const ref = String(pl.reference_id || "");
  if (ref.startsWith("cod_")) {
    const { data: r } = await admin.from("wa_cod").select("*").eq("id", Number(ref.slice(4))).single();
    if (!r || r.status === "paid") return { status: 200 };
    await admin.from("wa_cod").update({ status: "paid", payment_id: pay.id || r.payment_id, updated_at: now() }).eq("id", r.id);
    let note = `Paid online via WhatsApp COD\u2192Prepaid: \u20B9${r.amount} (discount \u20B9${r.discount}), Razorpay ${pay.id || ""}`;
    try {
      await shopifyOrderAction(r.shopify_order_id, "paid", "cod_converted", note);
    } catch (_) {
      try {
        await shopifyOrderAction(r.shopify_order_id, "tag", "cod_converted", note);
      } catch (e2) {
        note += " \xB7 Shopify update failed: " + e2.message;
      }
    }
    const ct = await contactById(r.contact_id);
    if (ct) {
      await addEvent(ct.id, "cod_converted", { order_id: r.shopify_order_id, order_name: r.order_name, amount: r.amount });
      try {
        await sendBot(ct, { type: "text", text: { body: `Payment received \u2705 Thank you! Your order ${r.order_name} is now prepaid. We'll ship it soon \u{1F49A}` } }, "cod_prepaid");
      } catch (_) {
      }
    }
    await bump("cod_prepaid_paid");
    return { status: 200 };
  }
  if (ref.startsWith("wao_")) {
    const { data: o } = await admin.from("wa_orders").select("*").eq("id", Number(ref.slice(4))).single();
    if (!o || o.payment_status === "paid") return { status: 200 };
    await admin.from("wa_orders").update({ payment_status: "paid", status: "paid", payment_id: pay.id || o.payment_id, updated_at: now() }).eq("id", o.id);
    const ct = await contactById(o.contact_id);
    let shopifyId = null;
    try {
      const { shop: s, token } = await shop();
      const lines = (o.items || []).map((i) => ({ variantId: gid("ProductVariant", retailerToVariant(i.retailer_id) || "0"), quantity: i.quantity }));
      const d = await gql(s, token, `mutation($o:OrderCreateOrderInput!){ orderCreate(order:$o){ order{ id name } userErrors{ message } } }`, { o: { lineItems: lines, phone: ct?.phone, financialStatus: "PAID", tags: ["whatsapp-order"], note: "WhatsApp order #" + o.id + " \xB7 Razorpay " + (pay.id || "") + "\n" + (o.address?.text || ""), shippingAddress: { address1: String(o.address?.text || "").slice(0, 250), zip: o.address?.pincode || "", countryCode: "IN", firstName: ct?.name || "Customer", phone: ct?.phone } } });
      const e = d.orderCreate?.userErrors?.[0]?.message;
      if (e) throw new Error(e);
      shopifyId = String(d.orderCreate.order.id).split("/").pop();
      await admin.from("wa_orders").update({ shopify_order_id: shopifyId, status: "placed" }).eq("id", o.id);
    } catch (e) {
      await admin.from("wa_orders").update({ note: ((o.note || "") + "\nShopify order not created: " + e.message).trim() }).eq("id", o.id);
      await notify(await waUsers(), "\u{1F6D2} Paid WhatsApp order \u2014 create in Shopify", (ct?.name || ct?.phone || "") + " \xB7 \u20B9" + o.total, "c" + o.contact_id);
    }
    if (ct) {
      await addEvent(ct.id, "wa_order_paid", { wa_order_id: o.id, total: o.total, shopify_order_id: shopifyId });
      try {
        await sendBot(ct, { type: "text", text: { body: `Payment received \u2705 Your order is confirmed! We'll share tracking once it ships. Thank you for shopping with Putchi \u{1F49A}` } }, "commerce");
      } catch (_) {
      }
    }
    return { status: 200 };
  }
  return { status: 200 };
}
var COM_DEF, getCom, QAC;
var init_commerce = __esm({
  "supabase/functions/wa-hub/commerce.ts"() {
    init_core();
    init_engine();
    COM_DEF = { menu_on: false, menu_keywords: ["shop", "menu", "catalog", "collections"], menu_text: "Hi {first_name}! \u{1F6CD}\uFE0F Pick a collection to browse:", menu_button: "Collections", collections: [], catalog_id: "", retailer_format: "{variant_id}", cart_on: true, cod_prepaid: { on: false, discount_type: "flat", value: 50, min_order: 0, expiry_hours: 24, template: "cod_to_prepaid", lang: "en" } };
    getCom = () => settingJ("wa_commerce", COM_DEF);
    QAC = `query($q:String!){ abandonedCheckouts(first:50, sortKey:CREATED_AT, reverse:true, query:$q){ nodes{ id createdAt completedAt abandonedCheckoutUrl totalPriceSet{ shopMoney{ amount } } shippingAddress{ name phone } billingAddress{ phone } lineItems(first:6){ nodes{ title quantity } } } } }`;
  }
});

// supabase/functions/wa-hub/pos.ts
var pos_exports = {};
__export(pos_exports, {
  sendPosBill: () => sendPosBill
});
async function sendPosBill(p) {
  const id = Number(p.invoice_id);
  if (!id) return "no_invoice";
  const { data: inv } = await admin.from("pos_invoices").select("*").eq("id", id).single();
  if (!inv) return "gone";
  const mark = async (s) => {
    await admin.from("pos_invoices").update({ wa_status: s, wa_at: now() }).eq("id", id);
    return s;
  };
  if (inv.status === "void") return await mark("void");
  const { data: st } = await admin.from("pos_settings").select("value").eq("key", "ebill_wa").maybeSingle();
  const c = st?.value || {};
  if (!c.on && !p.manual) return await mark("off");
  if (!c.template) return await mark("no_template");
  const conn = await cfg();
  if (conn.missing) return await mark("not_connected");
  const digits = String(inv.customer_phone || "").replace(/\D/g, "");
  if (digits.length < 10) return await mark("no_phone");
  const phone = "+91" + digits.slice(-10);
  const { data: loc } = await admin.from("pos_locations").select("name").eq("id", inv.location_id).maybeSingle();
  const base = await setting("ebill_url", "https://sathishs24d.github.io/putchi-team./bill.html?t=");
  const amount = "Rs." + Number(inv.total || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const ct = await upsertContact(phone, {
    name: inv.customer_name && inv.customer_name !== "Walk-in Customer" ? inv.customer_name : null,
    source: "pos",
    traits: { last_pos_bill: inv.number, last_pos_amount: Number(inv.total || 0), last_pos_store: loc?.name || "", last_pos_at: inv.created_at }
  }, ["pos-customer"]);
  const vars = { bill_no: inv.number, amount, store: loc?.name || "Putchi", token: inv.token, link: base + inv.token, date: inv.date, points: String(inv.pts_earned || 0), name: inv.customer_name || "" };
  try {
    await sendTemplateTo(ct, c.template, c.lang || null, c.vars || {}, null, { ctx: { vars, bot: "pos_ebill" }, force: true });
    return await mark("sent");
  } catch (e) {
    await mark("failed: " + String(e?.message || e).slice(0, 160));
    throw e;
  }
}
var init_pos = __esm({
  "supabase/functions/wa-hub/pos.ts"() {
    init_core();
  }
});

// supabase/functions/wa-hub/engine.ts
function inHours(auto, at = /* @__PURE__ */ new Date()) {
  const t = new Date(at.getTime() + (auto.tz_offset_min ?? 330) * 6e4);
  const day = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"][t.getUTCDay()];
  const h = auto.hours?.[day];
  if (!h || !h[0]) return false;
  const mins = t.getUTCHours() * 60 + t.getUTCMinutes();
  const p = (s) => {
    const [a, b] = String(s).split(":").map(Number);
    return a * 60 + (b || 0);
  };
  return mins >= p(h[0]) && mins < p(h[1]);
}
async function afterInbound(ct, x, m, flags) {
  const { data: cv } = await admin.from("wa_convs").select("id,msgs_in").eq("contact_id", ct.id).is("closed_at", null).order("id", { ascending: false }).limit(1);
  let conv = cv?.[0];
  const newConv = !conv;
  if (!conv) conv = (await admin.from("wa_convs").insert({ contact_id: ct.id, assignee: ct.assignee || null, msgs_in: 1 }).select("id,msgs_in").single()).data;
  else await admin.from("wa_convs").update({ msgs_in: (conv.msgs_in || 0) + 1 }).eq("id", conv.id);
  await emit("message_received", { contact_id: ct.id, phone: ct.phone, type: x.type, text: x.body, wamid: m.id });
  const rid = m.interactive?.button_reply?.id || m.interactive?.list_reply?.id || "";
  if (rid.startsWith("csat:")) {
    await addEvent(ct.id, "csat", { score: Number(rid.slice(5)) });
    await bump("csat_" + rid.slice(5));
    await sendBot(ct, { type: "text", text: { body: "Thank you for the feedback! \u{1F49A}" } }, "csat");
    return;
  }
  if ((newConv || flags.wasClosed) && !ct.assignee) await autoAssign(ct, x, conv.id);
  const auto = await getAuto();
  if (auto.delayed?.on && newConv) await admin.from("wa_jobs").insert({ kind: "delayed_reply", run_at: new Date(Date.now() + Math.max(1, Number(auto.delayed.minutes) || 15) * 6e4).toISOString(), payload: { contact_id: ct.id, conv_id: conv.id }, dedupe: "delay:" + conv.id });
  if (ct.bot_paused_until && new Date(ct.bot_paused_until) > /* @__PURE__ */ new Date()) return;
  const text = String(x.body || "").trim();
  try {
    if (await continueSession(ct, x, m)) return;
    const com = await Promise.resolve().then(() => (init_commerce(), commerce_exports));
    if (await com.handleCommerceInbound(ct, x, m)) return;
    if (text && await matchAutoReply(ct, text)) return;
    if (text && await matchWorkflowTrigger(ct, text)) return;
    if (x.type === "button" && await campaignButtonFlow(ct, text, m)) return;
    const aic = await getAI();
    if (text && aic.intent_on && await aiIntent(ct, text, aic)) return;
    if (text && aic.agent_on && await aiAgent(ct, text, aic)) return;
  } catch (e) {
    console.error("pipeline", e);
  }
  const open = inHours(auto);
  if (!open && auto.ooo?.on && (newConv || flags.wasClosed)) {
    await sendBot(ct, { type: "text", text: { body: fill(auto.ooo.text, ct) } }, "ooo");
    await bump("auto_ooo");
    return;
  }
  const returning = flags.prevInboundAt && Date.now() - new Date(flags.prevInboundAt).getTime() > 24 * 36e5;
  if (auto.welcome?.on && (flags.isNewContact || auto.welcome.mode === "new_or_return" && returning)) {
    await sendBot(ct, { type: "text", text: { body: fill(auto.welcome.text, ct) } }, "welcome");
    await bump("auto_welcome");
  }
}
async function autoAssign(ct, x, convId) {
  const text = String(x.body || "").toLowerCase();
  const { data: rules } = await admin.from("wa_assign_rules").select("*").eq("enabled", true).order("priority");
  let pick2 = null;
  const { data: lastCamp } = await admin.from("wa_messages").select("campaign_id").eq("contact_id", ct.id).not("campaign_id", "is", null).order("id", { ascending: false }).limit(1);
  for (const r of rules || []) {
    const c = r.cond || {};
    const v = String(c.value || "").toLowerCase();
    const ok = c.type === "tag" ? (ct.tags || []).map((t) => t.toLowerCase()).includes(v) : c.type === "keyword" ? v.split(",").map((s) => s.trim()).filter(Boolean).some((k) => text.includes(k)) : c.type === "source" ? String(ct.source || "").toLowerCase() === v : c.type === "campaign" ? String(lastCamp?.[0]?.campaign_id || "") === v : false;
    if (ok && r.assignee) {
      pick2 = r.assignee;
      break;
    }
  }
  if (!pick2) {
    const chat = await getChat();
    if (chat.assign_mode === "round_robin" || chat.assign_mode === "load") {
      const users = await waUsers();
      const { data: st } = await admin.from("wa_agent_status").select("user_id,online");
      const off = new Set((st || []).filter((s) => !s.online).map((s) => s.user_id));
      const online = users.filter((u) => !off.has(u) && (!chat.agents?.length || chat.agents.includes(u)));
      if (online.length) {
        if (chat.assign_mode === "load") {
          const { data: open } = await admin.from("wa_contacts").select("assignee").eq("status", "open").not("assignee", "is", null);
          const load = {};
          online.forEach((u) => load[u] = 0);
          (open || []).forEach((o) => {
            if (o.assignee in load) load[o.assignee]++;
          });
          pick2 = online.sort((a, b) => load[a] - load[b])[0];
        } else {
          const last = await setting("wa_rr_last", "");
          const i = online.indexOf(last);
          pick2 = online[(i + 1) % online.length];
          await put("wa_rr_last", pick2);
        }
      }
    }
  }
  if (pick2) {
    await admin.from("wa_contacts").update({ assignee: pick2 }).eq("id", ct.id);
    ct.assignee = pick2;
    await admin.from("wa_convs").update({ assignee: pick2 }).eq("id", convId);
    const { data: p } = await admin.from("profiles").select("name").eq("id", pick2).single();
    await admin.from("wa_messages").insert({ contact_id: ct.id, direction: "event", type: "event", body: "Auto-assigned to " + (p?.name || "agent") });
  }
}
function norm(s) {
  return s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
}
function lev(a, b) {
  const m = a.length, n = b.length;
  if (!m) return n;
  if (!n) return m;
  let p = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const c = [i];
    for (let j = 1; j <= n; j++) c[j] = Math.min(p[j] + 1, c[j - 1] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    p = c;
  }
  return p[n];
}
function kwMatch(text, kws, mode) {
  const t = norm(text);
  return kws.some((k0) => {
    const k = norm(k0);
    if (!k) return false;
    if (mode === "exact") return t === k;
    if (mode === "fuzzy") return t.includes(k) || t.length <= k.length + 4 && lev(t, k) <= Math.max(1, Math.floor(k.length / 5)) || t.split(" ").some((w) => w.length > 3 && lev(w, k) <= 1);
    return (" " + t + " ").includes(" " + k + " ") || k.includes(" ") && t.includes(k);
  });
}
async function matchAutoReply(ct, text) {
  const { data: rules } = await admin.from("wa_auto_replies").select("*").eq("enabled", true).order("id");
  if (await setting("wa_auto_replies_on", "1") === "0") return false;
  for (const r of rules || []) if (kwMatch(text, r.keywords || [], r.match)) {
    await runAutoReply(ct, r);
    return true;
  }
  return false;
}
async function runAutoReply(ct, r) {
  const p = r.payload || {};
  if (r.action === "text") await sendBot(ct, { type: "text", text: { body: fill(p.text || "", ct), preview_url: /https?:/.test(p.text || "") } }, "auto_reply:" + r.id);
  else if (r.action === "media") {
    const k = ["image", "video", "document", "audio"].includes(p.kind) ? p.kind : "image";
    await sendBot(ct, { type: k, [k]: { link: p.url, ...p.caption && k !== "audio" ? { caption: fill(p.caption, ct) } : {} } }, "auto_reply:" + r.id);
  } else if (r.action === "template") await sendTemplateTo(ct, p.template, p.lang || null, p.var_map || {}, p.header_media || null, { ctx: { bot: "auto_reply:" + r.id } });
  else if (r.action === "workflow") await startWorkflow(ct, Number(p.workflow_id), {});
  else if (r.action === "assign") {
    await assignTo(ct, p.assignee, "auto reply");
    if (p.text) await sendBot(ct, { type: "text", text: { body: fill(p.text, ct) } }, "auto_reply:" + r.id);
  }
  await admin.from("wa_auto_replies").update({ sent: (r.sent || 0) + 1 }).eq("id", r.id);
  await bump("auto_reply");
}
async function assignTo(ct, uid, why) {
  if (!uid) {
    const us = await waUsers();
    await notify(us, "\u{1F64B} Customer needs a person", (ct.name || ct.phone) + " \xB7 " + why, "c" + ct.id);
    return;
  }
  await admin.from("wa_contacts").update({ assignee: uid, bot_paused_until: new Date(Date.now() + 12 * 36e5).toISOString() }).eq("id", ct.id);
  const { data: p } = await admin.from("profiles").select("name").eq("id", uid).single();
  await admin.from("wa_messages").insert({ contact_id: ct.id, direction: "event", type: "event", body: "Assigned to " + (p?.name || "agent") + " (" + why + ")" });
  await notify([uid], "\u{1F4AC} WhatsApp chat for you", (ct.name || ct.phone) + " \xB7 " + why, "c" + ct.id);
}
function calcSafe(expr) {
  const t = String(expr || "").replace(/\s+/g, "").match(/\d+(?:\.\d+)?|[()+\-*/]/g);
  if (!t || !t.length) return null;
  let i = 0;
  const peek = () => t[i];
  const take = () => t[i++];
  const factor = () => {
    const x = take();
    if (x === "(") {
      const v = expr2();
      if (take() !== ")") throw new Error("bracket");
      return v;
    }
    if (x === "-") return -factor();
    if (x === "+") return factor();
    const n = Number(x);
    if (!isFinite(n)) throw new Error("num");
    return n;
  };
  const term = () => {
    let v = factor();
    while (peek() === "*" || peek() === "/") {
      const o = take();
      const r = factor();
      v = o === "*" ? v * r : r === 0 ? NaN : v / r;
    }
    return v;
  };
  const expr2 = () => {
    let v = term();
    while (peek() === "+" || peek() === "-") {
      const o = take();
      const r = term();
      v = o === "+" ? v + r : v - r;
    }
    return v;
  };
  try {
    const v = expr2();
    return i === t.length && isFinite(v) ? Math.round(v * 100) / 100 : null;
  } catch (_) {
    return null;
  }
}
function ruleCheck(r, t, x) {
  const ty = r.type || "text";
  let v = validate(ty === "time" ? "text" : ty, t, x);
  if (ty === "time") v = /^([01]?\d|2[0-3])[:.]?([0-5]\d)?\s*(am|pm)?$/i.test(t.trim()) ? t.trim() : null;
  if (ty === "document") v = ["document", "image"].includes(x.type) ? t || x.type : null;
  if (v === null) return null;
  const c = r.cond, w = r.value;
  if (!c || w === "" || w == null) return v;
  if (ty === "number") {
    const n = Number(v), m = Number(w);
    const ok = c === "gt" ? n > m : c === "lt" ? n < m : c === "gte" ? n >= m : c === "lte" ? n <= m : c === "eq" ? n === m : true;
    return ok ? v : null;
  }
  if (c === "min_len") return v.length >= Number(w) ? v : null;
  if (c === "max_len") return v.length <= Number(w) ? v : null;
  if (c === "contains") return v.toLowerCase().includes(String(w).toLowerCase()) ? v : null;
  return v;
}
async function saveAnswer(s, wf, ct, node, nodeId, value, save, vars) {
  if (save?.key) {
    if (save.target === "var") vars[save.key] = value;
    else if (["name", "email"].includes(save.key)) {
      await admin.from("wa_contacts").update({ [save.key]: value }).eq("id", ct.id);
      ct[save.key] = value;
      vars[save.key] = value;
    } else {
      ct.traits = { ...ct.traits || {}, [save.key]: value };
      await admin.from("wa_contacts").update({ traits: ct.traits }).eq("id", ct.id);
      vars[save.key] = value;
    }
  }
  try {
    await admin.from("wa_wf_answers").insert({ session_id: s.id, workflow_id: wf.id, contact_id: ct.id, node_id: nodeId, question: String(node.data?.text || node.type).slice(0, 500), answer: String(value).slice(0, 2e3) });
  } catch (_) {
  }
}
async function waitAt(s, nodeId, waiting, vars) {
  const ws = await getWfSettings();
  const up = { node_id: nodeId, waiting, vars, updated_at: now() };
  if (ws.idle_on) up.expires_at = new Date(Date.now() + Math.max(5, Number(ws.idle_min) || 1435) * 6e4).toISOString();
  await admin.from("wa_wf_sessions").update(up).eq("id", s.id);
  if (ws.followup_on && waiting !== "timer") await admin.from("wa_jobs").insert({ kind: "wf_followup", run_at: new Date(Date.now() + Math.max(1, Number(ws.followup_min) || 60) * 6e4).toISOString(), payload: { session_id: s.id, node: nodeId, at: now() } });
}
async function matchWorkflowTrigger(ct, text) {
  const { data: wfs } = await admin.from("wa_workflows").select("id,trigger").eq("status", "active");
  for (const w of wfs || []) {
    const t = w.trigger || {};
    if (t.type === "keyword" && (t.match === "any" || kwMatch(text, t.keywords || [], t.match || "contains"))) {
      const vars = {};
      if (t.save?.key) {
        if (t.save.target === "var") vars[t.save.key] = text;
        else {
          ct.traits = { ...ct.traits || {}, [t.save.key]: text };
          await admin.from("wa_contacts").update({ traits: ct.traits }).eq("id", ct.id);
        }
      }
      await startWorkflow(ct, w.id, vars);
      return true;
    }
  }
  return false;
}
async function campaignButtonFlow(ct, text, m) {
  const ctxId = m.context?.id;
  if (!ctxId) return false;
  const { data: om } = await admin.from("wa_messages").select("campaign_id").eq("wamid", ctxId).maybeSingle();
  if (!om?.campaign_id) return false;
  const { data: cp } = await admin.from("wa_campaigns").select("action").eq("id", om.campaign_id).single();
  const map = cp?.action?.reply_flows || {};
  const wf = map[text] || map[text.toLowerCase()];
  if (wf) {
    await startWorkflow(ct, Number(wf), {});
    return true;
  }
  const { data: wfs } = await admin.from("wa_workflows").select("id,trigger").eq("status", "active");
  const hit = (wfs || []).find((w) => w.trigger?.type === "campaign" && (w.trigger.campaigns || []).map(Number).includes(Number(om.campaign_id)));
  if (hit) {
    const vars = { button: text };
    const sv = hit.trigger.save;
    if (sv?.key) {
      if (sv.target === "var") vars[sv.key] = text;
      else {
        ct.traits = { ...ct.traits || {}, [sv.key]: text };
        await admin.from("wa_contacts").update({ traits: ct.traits }).eq("id", ct.id);
      }
    }
    await startWorkflow(ct, hit.id, vars);
    return true;
  }
  return false;
}
async function startWorkflow(ct, wfId, vars) {
  const { data: wf } = await admin.from("wa_workflows").select("*").eq("id", wfId).single();
  if (!wf) return false;
  await admin.from("wa_wf_sessions").update({ status: "stopped", updated_at: now() }).eq("contact_id", ct.id).eq("status", "active");
  const timeout = Number(wf.trigger?.timeout_hours) || 24;
  const { data: s } = await admin.from("wa_wf_sessions").insert({ contact_id: ct.id, workflow_id: wf.id, node_id: wf.graph?.start, vars: vars || {}, expires_at: new Date(Date.now() + timeout * 36e5).toISOString() }).select("*").single();
  await admin.from("wa_workflows").update({ runs: (wf.runs || 0) + 1 }).eq("id", wf.id);
  await bump("workflow_runs");
  if (!s) return false;
  await runFrom(ct, wf, s, wf.graph?.start);
  return true;
}
async function continueSession(ct, x, m) {
  const { data: s } = await admin.from("wa_wf_sessions").select("*").eq("contact_id", ct.id).eq("status", "active").maybeSingle();
  if (!s) return false;
  if (s.expires_at && new Date(s.expires_at) < /* @__PURE__ */ new Date()) {
    await admin.from("wa_wf_sessions").update({ status: "timed_out", updated_at: now() }).eq("id", s.id);
    return false;
  }
  if (!s.waiting) return false;
  const { data: wf } = await admin.from("wa_workflows").select("*").eq("id", s.workflow_id).single();
  if (!wf) return false;
  const node = wf.graph?.nodes?.[s.node_id];
  if (!node) return false;
  const text = String(x.body || "").trim();
  const replyId = m.interactive?.button_reply?.id || m.interactive?.list_reply?.id || "";
  const vars = { ...s.vars || {} };
  let next;
  if (s.waiting === "choice") {
    const opts = [...node.data?.buttons || [], ...node.data?.list?.rows || []];
    let hit = opts.find((o, i) => replyId === `${s.node_id}:${i}` || o.id && replyId === `${s.node_id}:${o.id}`);
    if (!hit && node.type === "carousel") {
      const all = (node.data?.cards || []).flatMap((c, ci) => (c.buttons || []).filter((b) => b.title).map((b, bi) => ({ id: `c${ci}b${bi}`, title: b.title, next: b.next || node.next })));
      hit = all.find((o) => replyId === `${s.node_id}:${o.id}`) || all.find((o) => norm(o.title) === norm(text));
    }
    if (!hit && text) hit = opts.find((o) => norm(o.title || "") === norm(text)) || opts.find((_o, i) => norm(text) === String(i + 1));
    if (!hit) {
      const tries = Number(vars._tries || 0) + 1;
      if (tries > 2) {
        await endSession(s, wf, ct, vars, "stopped");
        return false;
      }
      vars._tries = tries;
      await admin.from("wa_wf_sessions").update({ vars, updated_at: now() }).eq("id", s.id);
      await sendBot(ct, { type: "text", text: { body: node.data?.retry || "Please choose one of the options above \u{1F64F}" } }, "workflow:" + wf.id);
      return true;
    }
    delete vars._tries;
    if (node.data?.var) vars[node.data.var] = hit.title;
    if (node.data?.save?.key || node.type === "carousel") await saveAnswer(s, wf, ct, node, s.node_id, hit.title, node.data?.save, vars);
    next = hit.next || node.next;
  } else if (s.waiting === "form") {
    if (x.type !== "form") {
      await sendBot(ct, { type: "text", text: { body: "Please fill the form above to continue \u{1F64F}" } }, "workflow:" + wf.id);
      return true;
    }
    const resp = x.payload?.form || {};
    for (const mp of node.data?.map || []) {
      const v = resp[mp.field];
      if (v == null || !mp.key) continue;
      await saveAnswer(s, wf, ct, node, s.node_id, String(v), { target: mp.target || "trait", key: mp.key }, vars);
    }
    for (const [k, v] of Object.entries(resp)) if (k !== "flow_token") vars["form_" + k] = v;
    await addEvent(ct.id, "flow_completed", { workflow_id: wf.id, form: node.data?.flow_id || null });
    next = node.next;
  } else if (s.waiting === "input" && node.type === "message") {
    const rules = (node.data?.validation || []).filter((r) => r && r.type);
    let val = text || (x.type !== "text" ? x.type : null);
    let err = "";
    for (const r of rules) {
      const ok = ruleCheck(r, text, x);
      if (ok === null) {
        val = null;
        err = r.error || "Enter a valid Response";
        break;
      }
      val = ok;
    }
    if (val === null) {
      const tries = Number(vars._tries || 0) + 1;
      if (tries > 3) {
        await endSession(s, wf, ct, vars, "stopped");
        return false;
      }
      vars._tries = tries;
      await admin.from("wa_wf_sessions").update({ vars, updated_at: now() }).eq("id", s.id);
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
      if (tries > 2) {
        await endSession(s, wf, ct, vars, "stopped");
        return false;
      }
      vars._tries = tries;
      await admin.from("wa_wf_sessions").update({ vars, updated_at: now() }).eq("id", s.id);
      await sendBot(ct, { type: "text", text: { body: node.data?.error || "That doesn't look right, please try again." } }, "workflow:" + wf.id);
      return true;
    }
    delete vars._tries;
    vars[node.data?.var || "answer"] = v;
    try {
      await admin.from("wa_wf_answers").insert({ session_id: s.id, workflow_id: wf.id, contact_id: ct.id, node_id: s.node_id, question: String(node.data?.text || "").slice(0, 500), answer: String(v).slice(0, 2e3) });
    } catch (_) {
    }
    if (node.data?.save_trait) await admin.from("wa_contacts").update({ traits: { ...ct.traits || {}, [node.data.save_trait]: v } }).eq("id", ct.id).then(() => {
      ct.traits = { ...ct.traits || {}, [node.data.save_trait]: v };
    });
    if (node.data?.save_trait === "email" || node.data?.var === "email") await admin.from("wa_contacts").update({ email: v }).eq("id", ct.id);
    if (node.data?.var === "name" && !ct.name) await admin.from("wa_contacts").update({ name: v }).eq("id", ct.id);
    next = node.next;
  } else return false;
  s.vars = vars;
  await admin.from("wa_wf_sessions").update({ vars, waiting: null, updated_at: now() }).eq("id", s.id);
  await runFrom(ct, wf, s, next || null);
  return true;
}
function validate(kind, t, x) {
  if (kind === "location" && x.type === "location") return t;
  if (!t) return null;
  if (kind === "email") return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t) ? t.toLowerCase() : null;
  if (kind === "phone") {
    const d = t.replace(/\D/g, "");
    return d.length >= 10 ? d.slice(-10) : null;
  }
  if (kind === "number") {
    const n = Number(t.replace(/[,₹\s]/g, ""));
    return isFinite(n) ? String(n) : null;
  }
  if (kind === "pincode") {
    const d = t.replace(/\D/g, "");
    return d.length === 6 ? d : null;
  }
  if (kind === "date") {
    const d = new Date(t);
    return isNaN(d.getTime()) ? /\d{1,2}[\/\-.]\d{1,2}/.test(t) ? t : null : d.toISOString().slice(0, 10);
  }
  return t.slice(0, 1e3);
}
function getPath(o, p) {
  return String(p || "").split(".").filter(Boolean).reduce((a, k) => a == null ? a : a[k], o);
}
async function endSession(s, wf, ct, vars, status = "done") {
  await admin.from("wa_wf_sessions").update({ status, waiting: null, vars, updated_at: now() }).eq("id", s.id);
  if (status === "done") {
    await admin.from("wa_workflows").update({ completed: (wf.completed || 0) + 1 }).eq("id", wf.id);
    const clean = Object.fromEntries(Object.entries(vars || {}).filter(([k]) => !k.startsWith("_")));
    if (Object.keys(clean).length) await admin.from("wa_wf_responses").insert({ workflow_id: wf.id, contact_id: ct.id, vars: clean });
    await addEvent(ct.id, "workflow_completed", { workflow_id: wf.id, workflow: wf.name, ...clean });
  }
}
async function runFrom(ct, wf, s, nodeId) {
  const nodes = wf.graph?.nodes || {};
  const vars = { ...s.vars || {} };
  const F = (t) => fill(t || "", ct, { vars, event: vars._event || {} }, "");
  for (let step = 0; step < 30 && nodeId; step++) {
    const n = nodes[nodeId];
    if (!n) break;
    const d = n.data || {};
    const lbl = "workflow:" + wf.id;
    try {
      switch (n.type) {
        case "message": {
          const btns = (d.buttons || []).filter((b) => b.title).slice(0, 3);
          const rows = (d.list?.rows || []).filter((r) => r.title).slice(0, 10);
          let msg;
          if (btns.length) msg = { type: "interactive", interactive: { type: "button", ...d.media_url ? { header: { type: d.media_kind || "image", [d.media_kind || "image"]: { link: d.media_url } } } : {}, body: { text: F(d.text) || "Choose an option" }, ...d.footer ? { footer: { text: d.footer } } : {}, action: { buttons: btns.map((b, i) => ({ type: "reply", reply: { id: `${nodeId}:${i}`, title: String(b.title).slice(0, 20) } })) } } };
          else if (rows.length) msg = { type: "interactive", interactive: { type: "list", body: { text: F(d.text) || "Choose an option" }, ...d.footer ? { footer: { text: d.footer } } : {}, action: { button: String(d.list.button || "Options").slice(0, 20), sections: [{ title: String(d.list.title || "Options").slice(0, 24), rows: rows.map((r, i) => ({ id: `${nodeId}:${i}`, title: String(r.title).slice(0, 24), ...r.desc ? { description: String(r.desc).slice(0, 72) } : {} })) }] } } };
          else if (d.url?.link && d.url?.text) msg = { type: "interactive", interactive: { type: "cta_url", ...d.media_url && d.media_kind !== "document" ? { header: { type: d.media_kind || "image", [d.media_kind || "image"]: { link: d.media_url } } } : {}, body: { text: F(d.text) || "\u2026" }, action: { name: "cta_url", parameters: { display_text: String(F(d.url.text)).slice(0, 20), url: F(d.url.link) } } } };
          else if (d.media_url) {
            const k = d.media_kind || "image";
            msg = { type: k, [k]: { link: d.media_url, ...d.text && k !== "audio" ? { caption: F(d.text) } : {} } };
          } else msg = { type: "text", text: { body: F(d.text) || "\u2026", preview_url: /https?:/.test(d.text || "") } };
          await sendBot(ct, msg, lbl);
          if (btns.length || rows.length) {
            await waitAt(s, nodeId, "choice", vars);
            return;
          }
          if (d.save?.key || (d.validation || []).length) {
            await waitAt(s, nodeId, "input", vars);
            return;
          }
          nodeId = n.next;
          break;
        }
        case "ask": {
          await sendBot(ct, { type: "text", text: { body: F(d.text) || "Please reply" } }, lbl);
          await waitAt(s, nodeId, "input", vars);
          return;
        }
        case "template": {
          await sendTemplateTo(ct, d.name, d.lang || null, d.var_map || {}, d.header_media || null, { ctx: { vars, event: vars._event || {}, bot: lbl }, force: true });
          if ((d.buttons || []).length) {
            await waitAt(s, nodeId, "choice", vars);
            return;
          }
          nodeId = n.next;
          break;
        }
        case "condition": {
          const left = d.left === "tag" ? null : F(d.left || "");
          const v = F(d.value || "");
          let ok = false;
          if (d.op === "has_tag") ok = (ct.tags || []).includes(v);
          else if (d.op === "not_tag") ok = !(ct.tags || []).includes(v);
          else if (d.op === "exists") ok = !!left;
          else if (d.op === "contains") ok = String(left).toLowerCase().includes(v.toLowerCase());
          else if (d.op === "more_than") ok = Number(left) > Number(v);
          else if (d.op === "less_than") ok = Number(left) < Number(v);
          else if (d.op === "is_not") ok = String(left).toLowerCase() !== v.toLowerCase();
          else if (d.op === "in_hours") ok = inHours(await getAuto());
          else ok = String(left).toLowerCase() === v.toLowerCase();
          nodeId = ok ? d.yes : d.no;
          break;
        }
        case "tag": {
          const add = (d.add || []).map(F).filter(Boolean), rem = (d.remove || []).map(F).filter(Boolean);
          const tags = [.../* @__PURE__ */ new Set([...ct.tags || [], ...add])].filter((t) => !rem.includes(t));
          await admin.from("wa_contacts").update({ tags }).eq("id", ct.id);
          ct.tags = tags;
          nodeId = n.next;
          break;
        }
        case "field": {
          const v = F(d.value);
          if (d.target === "var") vars[d.key] = v;
          else if (["name", "email"].includes(d.key)) {
            await admin.from("wa_contacts").update({ [d.key]: v }).eq("id", ct.id);
            ct[d.key] = v;
          } else {
            ct.traits = { ...ct.traits || {}, [d.key]: v };
            await admin.from("wa_contacts").update({ traits: ct.traits }).eq("id", ct.id);
          }
          nodeId = n.next;
          break;
        }
        case "calc": {
          const expr = F(d.expr || "").replace(/[^0-9+\-*/().\s]/g, "");
          const v = calcSafe(expr);
          const out = v == null ? "" : v;
          if (d.save?.target === "trait" && d.save.key) {
            ct.traits = { ...ct.traits || {}, [d.save.key]: out };
            await admin.from("wa_contacts").update({ traits: ct.traits }).eq("id", ct.id);
          }
          vars[d.save?.target === "var" && d.save.key || d.var || "result"] = out;
          nodeId = n.next;
          break;
        }
        case "clear": {
          if (d.mode === "field" && d.value) {
            const tr = { ...ct.traits || {} };
            delete tr[d.value];
            ct.traits = tr;
            await admin.from("wa_contacts").update({ traits: tr, ...["email"].includes(d.value) ? { email: null } : {} }).eq("id", ct.id);
          } else if (d.mode === "tag" && d.value) {
            const tags = (ct.tags || []).filter((t) => t !== d.value);
            await admin.from("wa_contacts").update({ tags }).eq("id", ct.id);
            ct.tags = tags;
          } else for (const k of d.vars || (d.value ? [d.value] : [])) delete vars[k];
          nodeId = n.next;
          break;
        }
        case "fieldtag": {
          const tr = { ...ct.traits || {} };
          const up = {};
          for (const f of d.fields || []) {
            if (!f.key) continue;
            const v = F(f.value || "");
            if (["name", "email"].includes(f.key)) {
              up[f.key] = v;
              ct[f.key] = v;
            } else tr[f.key] = v;
          }
          up.traits = tr;
          ct.traits = tr;
          const add = (d.tags || []).map(F).filter(Boolean);
          if (add.length) {
            up.tags = [.../* @__PURE__ */ new Set([...ct.tags || [], ...add])];
            ct.tags = up.tags;
          }
          await admin.from("wa_contacts").update(up).eq("id", ct.id);
          for (const v of d.vars || []) if (v.key) vars[v.key] = F(v.value || "");
          nodeId = n.next;
          break;
        }
        case "form": {
          if (!d.flow_id) throw new Error("No WhatsApp form selected");
          await sendBot(ct, { type: "interactive", interactive: { type: "flow", body: { text: F(d.text) || "Please fill this form" }, action: { name: "flow", parameters: { flow_message_version: "3", flow_token: "wf_" + s.id, flow_id: String(d.flow_id), flow_cta: String(d.button || "Open form").slice(0, 20), flow_action: d.nav === "data_exchange" ? "data_exchange" : "navigate", ...d.nav !== "data_exchange" && d.screen ? { flow_action_payload: { screen: d.screen } } : {} } } } }, lbl);
          await waitAt(s, nodeId, "form", vars);
          return;
        }
        case "carousel": {
          const cards = (d.cards || []).filter((c) => c.image_url || c.body).slice(0, 10);
          if (d.text) await sendBot(ct, { type: "text", text: { body: F(d.text) } }, lbl);
          let anyBtn = false;
          for (let ci = 0; ci < cards.length; ci++) {
            const c = cards[ci];
            const bs = (c.buttons || []).filter((b) => b.title).slice(0, 3);
            if (bs.length) {
              anyBtn = true;
              await sendBot(ct, { type: "interactive", interactive: { type: "button", ...c.image_url ? { header: { type: "image", image: { link: c.image_url } } } : {}, body: { text: F(c.body) || "\u2026" }, action: { buttons: bs.map((b, bi) => ({ type: "reply", reply: { id: `${nodeId}:c${ci}b${bi}`, title: String(b.title).slice(0, 20) } })) } } }, lbl);
            } else if (c.image_url) await sendBot(ct, { type: "image", image: { link: c.image_url, ...c.body ? { caption: F(c.body) } : {} } }, lbl);
            else await sendBot(ct, { type: "text", text: { body: F(c.body) } }, lbl);
          }
          if (anyBtn) {
            n.data.buttons = cards.flatMap((c, ci) => (c.buttons || []).filter((b) => b.title).slice(0, 3).map((b, bi) => ({ id: `c${ci}b${bi}`, title: b.title, next: b.next || n.next })));
            await waitAt(s, nodeId, "choice", vars);
            return;
          }
          nodeId = n.next;
          break;
        }
        case "webhook": {
          try {
            const body = d.body ? F(d.body) : JSON.stringify({ contact: { id: ct.id, phone: ct.phone, name: ct.name, traits: ct.traits }, vars });
            const r = await fetch(F(d.url), { method: d.method || "POST", headers: { "Content-Type": "application/json", ...d.headers || {} }, body: (d.method || "POST") === "GET" ? void 0 : body, signal: AbortSignal.timeout(15e3) });
            const j = await r.json().catch(() => ({}));
            for (const sv of d.save || []) if (sv.var) vars[sv.var] = getPath(j, sv.path);
            vars._webhook_status = r.status;
            nodeId = r.ok ? n.next : d.on_error || n.next;
          } catch (_) {
            vars._webhook_status = 0;
            nodeId = d.on_error || n.next;
          }
          break;
        }
        case "assign": {
          await assignTo(ct, d.user || null, "workflow " + wf.name);
          if (d.text) await sendBot(ct, { type: "text", text: { body: F(d.text) } }, lbl);
          nodeId = n.next;
          break;
        }
        case "wait": {
          const mins = Math.max(1, Number(d.minutes) || 1);
          await admin.from("wa_wf_sessions").update({ node_id: n.next, waiting: "timer", vars, updated_at: now() }).eq("id", s.id);
          await admin.from("wa_jobs").insert({ kind: "wf_resume", run_at: new Date(Date.now() + mins * 6e4).toISOString(), payload: { session_id: s.id, node: n.next } });
          return;
        }
        case "event": {
          const tr = {};
          for (const t of d.traits || []) if (t.key) tr[t.key] = F(t.value || "");
          await addEvent(ct.id, F(d.name || "custom"), { workflow_id: wf.id, ...Object.keys(tr).length ? tr : Object.fromEntries(Object.entries(vars).filter(([k]) => !k.startsWith("_"))) });
          nodeId = n.next;
          break;
        }
        case "shopify": {
          const oid = F(d.order_id || "{var.order_id}");
          try {
            if (!oid || oid.includes("{")) throw new Error("order_id is missing");
            if (d.action === "address") vars._shopify = await shopifyOrderAction(oid, "address", void 0, void 0, { address1: F(d.address1 || "{var.address1}"), address2: F(d.address2 || ""), city: F(d.city || "{var.city}"), province: F(d.province || "{var.state}"), zip: F(d.zip || "{var.pincode}"), phone: F(d.phone || "") || ct.phone, name: F(d.ship_name || "") || ct.name || "" });
            else vars._shopify = await shopifyOrderAction(oid, d.action || "confirm", d.tag ? F(d.tag) : void 0, d.note ? F(d.note) : void 0);
            if (d.action === "confirm") await addEvent(ct.id, "CoD Order Confirmed", { order_id: oid });
            nodeId = n.next;
          } catch (e) {
            vars._shopify_error = String(e.message).slice(0, 200);
            if (d.error_text) await sendBot(ct, { type: "text", text: { body: F(d.error_text) } }, lbl);
            nodeId = d.on_error || null;
          }
          break;
        }
        case "payment": {
          try {
            const amt = Number(F(d.amount));
            if (!(amt > 0)) throw new Error("Payment amount is empty");
            const l = await razorpayLink(amt, "wf_" + s.id + "_" + Date.now(), F(d.desc || "Putchi order"), ct, Number(d.expiry_hours) || 24);
            vars.payment_link = l.url;
            vars.payment_link_id = l.id;
            const txt = String(d.text || "Tap below to pay").includes("{{Payment_Link}}") ? F(String(d.text).replace(/\{\{Payment_Link\}\}/g, l.url)) : F(d.text || "Tap below to pay {var.amount}");
            if (String(d.text || "").includes("{{Payment_Link}}")) await sendBot(ct, { type: "text", text: { body: txt, preview_url: true } }, lbl);
            else await sendBot(ct, { type: "interactive", interactive: { type: "cta_url", body: { text: txt }, action: { name: "cta_url", parameters: { display_text: String(d.button || "Pay now").slice(0, 20), url: l.url } } } }, lbl);
            nodeId = n.next;
          } catch (e) {
            vars._payment_error = String(e.message);
            nodeId = d.on_error || n.next;
          }
          break;
        }
        case "end": {
          if (d.text) await sendBot(ct, { type: "text", text: { body: F(d.text) } }, lbl);
          nodeId = null;
          break;
        }
        default:
          nodeId = n.next;
      }
    } catch (e) {
      console.error("wf node", nodeId, e);
      vars._error = String(e.message).slice(0, 200);
      if (d.error_text) {
        try {
          await sendBot(ct, { type: "text", text: { body: F(d.error_text) } }, "workflow:" + wf.id);
        } catch (_) {
        }
      }
      nodeId = d.on_error || null;
    }
  }
  await endSession({ ...s }, wf, ct, vars, "done");
}
async function aiIntent(ct, text, aic) {
  const [{ data: ars }, { data: wfs }] = await Promise.all([admin.from("wa_auto_replies").select("id,name,keywords,action,payload").eq("enabled", true), admin.from("wa_workflows").select("id,name,trigger").eq("status", "active")]);
  const cands = [...(ars || []).map((a) => ({ id: "a" + a.id, title: a.name || a.keywords?.[0], examples: a.keywords })), ...(wfs || []).filter((w) => w.trigger?.keywords?.length || w.trigger?.intent).map((w) => ({ id: "w" + w.id, title: w.name, examples: [...w.trigger.keywords || [], w.trigger.intent].filter(Boolean) }))];
  if (!cands.length) return false;
  const r = await ai(`You map a customer's WhatsApp message to one of the business's existing automated replies. Return JSON {"match":"<id or none>","confidence":0-1}. Only match when the customer's intent clearly equals the option's purpose.`, JSON.stringify({ message: text, options: cands }), 300).catch(() => null);
  if (!r || !r.match || r.match === "none" || Number(r.confidence) < Number(aic.intent_threshold || 0.75)) return false;
  await admin.from("wa_ai_logs").insert({ contact_id: ct.id, kind: "intent", input: text, output: JSON.stringify(r) });
  await bump("ai_intent");
  if (String(r.match).startsWith("a")) {
    const a = (ars || []).find((x) => "a" + x.id === r.match);
    if (a) {
      await runAutoReply(ct, { ...a, sent: void 0 });
      return true;
    }
  }
  if (String(r.match).startsWith("w")) {
    await startWorkflow(ct, Number(String(r.match).slice(1)), {});
    return true;
  }
  return false;
}
async function kbSearch(q, k = 5) {
  const { data } = await admin.from("wa_kb").select("id,title,url,content,embedding").not("embedding", "is", null).limit(2e3);
  if (!data?.length) return [];
  const [qe] = await embed([q]);
  return data.map((d) => ({ ...d, score: cosine(qe, d.embedding) })).sort((a, b) => b.score - a.score).slice(0, k).filter((d) => d.score > 0.25);
}
async function productSearch(q) {
  const words = norm(q).split(" ").filter((w) => w.length > 2).slice(0, 5);
  if (!words.length) return [];
  const { data } = await admin.from("shop_products").select("product_id,variant_id,title,variant,price,mrp,stock,image,tags,ptype").eq("active", true).or(words.map((w) => `title.ilike.%${w}%,tags.ilike.%${w}%,ptype.ilike.%${w}%`).join(",")).limit(40);
  const seen2 = /* @__PURE__ */ new Set();
  const out = [];
  for (const p of data || []) {
    if (seen2.has(p.product_id)) continue;
    seen2.add(p.product_id);
    out.push(p);
    if (out.length >= 6) break;
  }
  return out;
}
async function aiAgent(ct, text, aic) {
  const low = text.toLowerCase();
  if ((aic.handoff_keywords || []).some((k) => k && low.includes(k.toLowerCase()))) {
    await sendBot(ct, { type: "text", text: { body: "Sure! Connecting you to our team now \u{1F64F}" } }, "ai_agent");
    await assignTo(ct, null, "asked for a person");
    await admin.from("wa_contacts").update({ bot_paused_until: new Date(Date.now() + 12 * 36e5).toISOString() }).eq("id", ct.id);
    return true;
  }
  const { data: hist } = await admin.from("wa_messages").select("direction,body,type").eq("contact_id", ct.id).in("direction", ["in", "out"]).order("id", { ascending: false }).limit(aic.max_turns || 12);
  const kb = await kbSearch(text).catch(() => []);
  const prods = aic.agent_type === "sales" || /price|size|stock|kurti|dress|feeding|maternity|nighty|top|available|colour|color|buy|cost|₹|rs/i.test(text) ? await productSearch(text) : [];
  const store = await setting("wa_store_url", "https://putchi.in");
  const leadFields = (aic.lead_fields || []).filter((f) => f.key);
  const sys = [
    aic.persona,
    aic.instructions,
    "Reply on WhatsApp: short, warm, simple English (or the customer's language), max ~70 words, no markdown headings. Use only the knowledge and product data given; never invent prices, policies or stock. If unsure or the customer is upset, wants a refund/complaint handled, or asks for a person, set handoff=true.",
    aic.agent_type === "leads" && leadFields.length ? "You are qualifying a lead. Naturally ask for any missing fields: " + leadFields.map((f) => f.label + " (" + f.key + ")").join(", ") + ". Put captured values in lead{}." : "",
    aic.agent_type === "sales" || prods.length ? "When products fit, recommend up to 3 with price and a link like " + store + "/search?q=<product name>." : "",
    'Return JSON {"reply":"...","handoff":false,"confidence":0-1,"lead":{},"tags":[],"sources":[ids]}'
  ].filter(Boolean).join("\n");
  const input = JSON.stringify({ customer: { name: ct.name, traits: ct.traits, tags: ct.tags }, conversation: (hist || []).reverse().map((h) => (h.direction === "in" ? "Customer: " : "Us: ") + (h.body || "[" + h.type + "]")), knowledge: kb.map((k) => ({ id: k.id, title: k.title, text: k.content.slice(0, 1500) })), products: prods.map((p) => ({ title: p.title, variant: p.variant, price: p.price, mrp: p.mrp, in_stock: p.stock == null ? null : p.stock > 0 })) });
  const r = await ai(sys, input, 900).catch((e) => {
    console.error("agent", e);
    return null;
  });
  if (!r?.reply) return false;
  await sendBot(ct, { type: "text", text: { body: String(r.reply).slice(0, 4e3), preview_url: /https?:/.test(r.reply) } }, "ai_agent");
  await admin.from("wa_ai_logs").insert({ contact_id: ct.id, kind: "agent", input: text, output: r.reply, sources: { kb: kb.map((k) => ({ id: k.id, title: k.title, url: k.url })), products: prods.map((p) => p.title), confidence: r.confidence } });
  await bump("ai_agent");
  const up = {};
  if (r.lead && Object.keys(r.lead).length) up.traits = { ...ct.traits || {}, ...r.lead };
  const tags = [...r.tags || [], ...aic.agent_type === "leads" && r.lead && Object.keys(r.lead).length ? ["lead"] : []].filter(Boolean);
  if (tags.length) up.tags = [.../* @__PURE__ */ new Set([...ct.tags || [], ...tags])];
  if (Object.keys(up).length) await admin.from("wa_contacts").update(up).eq("id", ct.id);
  if (r.handoff || Number(r.confidence) < 0.35) {
    await assignTo(ct, null, "AI handed over");
    await admin.from("wa_contacts").update({ bot_paused_until: new Date(Date.now() + 12 * 36e5).toISOString() }).eq("id", ct.id);
  }
  return true;
}
async function kbIngest(items) {
  const chunks = [];
  for (const it of items) {
    const t = it.content.replace(/\s+/g, " ").trim();
    if (t.length < 40) continue;
    for (let i = 0; i < t.length && chunks.length < 400; i += 1100) chunks.push({ title: it.title, url: it.url || null, source: it.source, content: t.slice(Math.max(0, i - 100), i + 1100) });
  }
  for (let i = 0; i < chunks.length; i += 64) {
    const part = chunks.slice(i, i + 64);
    const em = await embed(part.map((c) => c.title + "\n" + c.content));
    await admin.from("wa_kb").insert(part.map((c, j) => ({ ...c, embedding: em[j] })));
  }
  return chunks.length;
}
function htmlText(h) {
  return h.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<noscript[\s\S]*?<\/noscript>|<svg[\s\S]*?<\/svg>|<nav[\s\S]*?<\/nav>|<footer[\s\S]*?<\/footer>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#39;|&rsquo;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, " ").trim();
}
async function kbCrawl(start, max = 25) {
  const base = new URL(start.startsWith("http") ? start : "https://" + start);
  let urls = [base.href];
  try {
    const sm = await (await fetch(base.origin + "/sitemap_pages_1.xml", { signal: AbortSignal.timeout(15e3) })).text();
    urls.push(...[...sm.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]));
  } catch (_) {
  }
  for (const p of ["/pages/faq", "/pages/faqs", "/pages/about-us", "/pages/contact", "/policies/shipping-policy", "/policies/refund-policy", "/policies/privacy-policy", "/pages/size-chart", "/pages/exchange-policy"]) urls.push(base.origin + p);
  urls = [...new Set(urls)].slice(0, max);
  const items = [];
  for (const u of urls) {
    try {
      const r = await fetch(u, { signal: AbortSignal.timeout(15e3), headers: { "User-Agent": "PutchiBot/1.0" } });
      if (!r.ok) continue;
      const h = await r.text();
      const title = (/<title>([^<]+)<\/title>/i.exec(h)?.[1] || u).trim();
      const t = htmlText(h);
      if (t.length > 200) items.push({ title, url: u, content: t.slice(0, 12e3), source: "website" });
    } catch (_) {
    }
  }
  await admin.from("wa_kb").delete().eq("source", "website");
  return { pages: items.length, chunks: await kbIngest(items) };
}
function propMatch(v, op, want) {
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
function istMinutes(d = /* @__PURE__ */ new Date()) {
  const t = new Date(d.getTime() + 330 * 6e4);
  return t.getUTCHours() * 60 + t.getUTCMinutes();
}
function hm(s) {
  const [a, b] = String(s || "0:0").split(":").map(Number);
  return a * 60 + (b || 0);
}
function outOfQuiet(at, q) {
  if (!q?.on || !q.from || !q.to) return at;
  const f = hm(q.from), t = hm(q.to), m = istMinutes(at);
  const inQ = f > t ? m >= f || m < t : m >= f && m < t;
  if (!inQ) return at;
  let wait = t - m;
  if (wait <= 0) wait += 1440;
  return new Date(at.getTime() + wait * 6e4);
}
async function triggerEvent(ct, name, props, eventId) {
  const { data: camps } = await admin.from("wa_campaigns").select("*").in("kind", ["ongoing", "api"]).eq("status", "live");
  for (const c of camps || []) {
    const t = c.trig || {};
    if ((t.type || "event") === "event" && t.event !== name) continue;
    if (t.type === "field_updated" && !(name === "field_updated" && (!t.field || props.field === t.field))) continue;
    if (t.type === "date_field") continue;
    if (t.cod_only && !props.cod) continue;
    if (t.min_total && Number(props.total || 0) < Number(t.min_total)) continue;
    if ((t.filters || []).some((f) => f.prop && !propMatch(props?.[f.prop], f.op || "is", f.value))) continue;
    const delay = Math.max(0, Number(t.delay_minutes) || 0, Number(t.not_within?.minutes) || 0);
    const at = outOfQuiet(new Date(Date.now() + delay * 6e4), c.sched?.quiet);
    await admin.from("wa_jobs").insert({ kind: "ongoing", run_at: at.toISOString(), payload: { campaign_id: c.id, contact_id: ct.id, event_id: eventId, event: { ...props, at: props.at || now() }, name, first_at: now() }, dedupe: `camp:${c.id}:${eventId || props.order_id || props.checkout_id || Date.now()}` }).then(() => {
    }, () => {
    });
  }
}
async function runOngoing(p) {
  const { data: c } = await admin.from("wa_campaigns").select("*").eq("id", p.campaign_id).single();
  if (!c || c.status !== "live") return "skip:status";
  const ct = await contactById(p.contact_id);
  if (!ct) return "skip:contact";
  const t = c.trig || {};
  const sc = c.sched || {};
  if (sc.only_opted !== false && !ct.opted) return "skip:opted_out";
  const nw = t.not_within || (p.name === "checkout_abandoned" ? { events: ["order_placed", "cod_order_placed"] } : null);
  if (nw) {
    const evs = nw.events || (nw.event ? [nw.event] : []);
    if (evs.length) {
      const { data: done } = await admin.from("wa_events").select("id").eq("contact_id", ct.id).in("name", evs).gte("created_at", p.event?.at || p.first_at || new Date(Date.now() - 864e5).toISOString()).limit(1);
      if (done?.length) return "skip:did_event";
    }
  }
  if (c.qualifiers?.conds?.length) {
    const { data: ok } = await admin.rpc("wa_contact_matches", { cid: ct.id, rules: c.qualifiers });
    if (!ok) return "skip:qualifier";
  }
  const capDays = Number(sc.cap_days || t.once_per_days || 0), capMax = Number(sc.cap_max || 1);
  if (capDays) {
    const { count } = await admin.from("wa_messages").select("id", { count: "exact", head: true }).eq("contact_id", ct.id).eq("campaign_id", c.id).gte("created_at", new Date(Date.now() - capDays * 864e5).toISOString());
    if ((count || 0) >= capMax) return "skip:cap";
  }
  const q = outOfQuiet(/* @__PURE__ */ new Date(), sc.quiet);
  if (q.getTime() - Date.now() > 6e4) {
    await admin.from("wa_jobs").insert({ kind: "ongoing", run_at: q.toISOString(), payload: p });
    return "deferred:quiet";
  }
  await admin.rpc("wa_campaign_bump", { cid: c.id, d_att: 1, d_sent: 0, d_del: 0, d_read: 0, d_fail: 0, d_rep: 0 });
  try {
    if (c.action?.workflow_id) {
      await startWorkflow(ct, Number(c.action.workflow_id), { _event: p.event, ...p.event?.order_id ? { order_id: p.event.order_id, order_name: p.event.order_name } : {} });
      await admin.rpc("wa_campaign_bump", { cid: c.id, d_att: 0, d_sent: 1, d_del: 0, d_read: 0, d_fail: 0, d_rep: 0 });
      return "workflow";
    }
    await sendTemplateTo(ct, c.template_name, c.template_lang, c.var_map, c.header_media, { campaignId: c.id, ctx: { event: p.event } });
    await admin.rpc("wa_campaign_bump", { cid: c.id, d_att: 0, d_sent: 1, d_del: 0, d_read: 0, d_fail: 0, d_rep: 0 });
    await admin.from("wa_events").insert({ contact_id: ct.id, name: "notification_sent", props: { campaign_id: c.id, campaign: c.name, template: c.template_name } });
    return "sent";
  } catch (e) {
    const code = e.code || null;
    const { data: fm } = await admin.from("wa_messages").insert({ contact_id: ct.id, direction: "out", type: "template", body: c.template_name, status: "failed", error: String(e.message).slice(0, 300), error_code: code, template_name: c.template_name, campaign_id: c.id, payload: { event: p.event } }).select("id").single();
    await admin.rpc("wa_campaign_bump", { cid: c.id, d_att: 0, d_sent: 0, d_del: 0, d_read: 0, d_fail: 1, d_rep: 0 });
    if (fm) await scheduleRetry(c, fm.id, code, 0);
    return "failed";
  }
}
async function scheduleRetry(c, messageId, code, attempt) {
  const r = c.retry_cfg || (c.retry ? { on: true, after_hours: 0.5, times: 1, codes: [] } : null);
  if (!r?.on || attempt >= Number(r.times || 1)) return;
  const codes = (r.codes || []).map(Number);
  const tempCodes = [131049, 130429, 80007, 131056, 131e3, 131016, 1, 2];
  if (codes.length ? !codes.includes(Number(code)) : code != null && !tempCodes.includes(Number(code))) return;
  await admin.from("wa_jobs").insert({ kind: "retry_msg", run_at: new Date(Date.now() + Math.max(0.1, Number(r.after_hours) || 24) * 36e5).toISOString(), payload: { campaign_id: c.id, message_id: messageId, attempt: attempt + 1 } });
}
async function retryMsg(p) {
  const { data: m } = await admin.from("wa_messages").select("*").eq("id", p.message_id).single();
  if (!m || m.status !== "failed") return "skip";
  const { data: c } = await admin.from("wa_campaigns").select("*").eq("id", p.campaign_id).single();
  if (!c) return "skip";
  const ct = await contactById(m.contact_id);
  if (!ct) return "skip";
  try {
    await sendTemplateTo(ct, c.template_name, c.template_lang, c.var_map, c.header_media, { campaignId: c.id, ctx: { event: m.payload?.event || {} } });
    await admin.from("wa_messages").update({ payload: { ...m.payload || {}, retried: true, retry_ok: true } }).eq("id", m.id);
    await admin.rpc("wa_campaign_bump", { cid: c.id, d_att: 0, d_sent: 1, d_del: 0, d_read: 0, d_fail: -1, d_rep: 0 });
    return "sent";
  } catch (e) {
    await admin.from("wa_messages").update({ payload: { ...m.payload || {}, retried: true }, error: String(e.message).slice(0, 300), error_code: e.code || m.error_code }).eq("id", m.id);
    await scheduleRetry(c, m.id, e.code || null, Number(p.attempt) || 1);
    return "failed";
  }
}
async function dailyDateCampaigns() {
  const { data: camps } = await admin.from("wa_campaigns").select("*").eq("kind", "ongoing").eq("status", "live");
  let n = 0;
  for (const c of camps || []) {
    const t = c.trig || {};
    if (t.type !== "date_field" || !/^[a-z0-9_]+$/.test(t.field || "")) continue;
    const off = Number(t.offset_days || 0);
    const target = new Date(Date.now() + 330 * 6e4 - off * 864e5).toISOString().slice(0, 10);
    const yearly = !!t.yearly;
    const { data: cs } = await admin.from("wa_contacts").select("id,traits").not(`traits->>${t.field}`, "is", null).limit(2e4);
    for (const ct of cs || []) {
      const v = String(ct.traits?.[t.field] || "").slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) continue;
      if (yearly ? v.slice(5) !== target.slice(5) : v !== target) continue;
      const at = /* @__PURE__ */ new Date();
      const [hh, mm] = String(t.at || "10:00").split(":").map(Number);
      const ist = new Date(Date.now() + 330 * 6e4);
      ist.setUTCHours(hh || 10, mm || 0, 0, 0);
      const runAt = new Date(Math.max(at.getTime(), ist.getTime() - 330 * 6e4));
      await admin.from("wa_jobs").insert({ kind: "ongoing", run_at: runAt.toISOString(), payload: { campaign_id: c.id, contact_id: ct.id, event: { field: t.field, date: v }, name: "date_field", first_at: now() }, dedupe: `date:${c.id}:${ct.id}:${target}` }).then(() => {
        n++;
      }, () => {
      });
    }
  }
  return n;
}
async function campaignRun(id, deadline) {
  const lockKey = "wa_run_" + id;
  const lk = await setting(lockKey);
  if (lk && Date.now() - Number(lk) < 9e4) return { skipped: "running" };
  await put(lockKey, String(Date.now()));
  try {
    const c = await cfg(true);
    const { data: cp } = await admin.from("wa_campaigns").select("*").eq("id", id).single();
    if (!cp || cp.status !== "sending") return { skipped: cp?.status };
    const tpl = await getTemplate(cp.template_name, cp.template_lang);
    if (!tpl || tpl.status !== "APPROVED") {
      await admin.from("wa_campaigns").update({ status: "failed", error: "Template missing or not approved", finished_at: now() }).eq("id", id);
      return { error: "template" };
    }
    let cursor = Number(cp.cursor || 0), done = 0;
    const per = Math.max(1, Math.min(40, Number(cp.throttle) || 40));
    while (Date.now() < deadline) {
      const { data: batch, error } = await admin.rpc("wa_audience", { aud: cp.audience || {}, after_id: cursor, lim: per });
      if (error) throw new Error(error.message);
      if (!batch?.length) {
        await admin.from("wa_campaigns").update({ status: "completed", finished_at: now(), cursor, updated_at: now() }).eq("id", id);
        if (cp.retry && !cp.retry_cfg) await admin.from("wa_jobs").insert({ kind: "campaign_retry", run_at: new Date(Date.now() + 30 * 6e4).toISOString(), payload: { campaign_id: id }, dedupe: "retry:" + id }).then(() => {
        }, () => {
        });
        break;
      }
      const { data: already } = await admin.from("wa_messages").select("contact_id").eq("campaign_id", id).in("contact_id", batch.map((x) => x.id));
      const skip = new Set((already || []).map((a) => a.contact_id));
      const todo = batch.filter((x) => !skip.has(x.id) && !(tpl.category === "MARKETING" && !x.opted));
      let sent = 0, failed = 0;
      for (let i = 0; i < todo.length; i += 8) {
        await Promise.all(todo.slice(i, i + 8).map(async (ct) => {
          const comps = await buildComponents(tpl, cp.var_map, ct, cp.header_media, {}, id);
          const body = renderTemplateText(tpl, comps);
          try {
            const wamid = await sendRaw(c, ct.phone, { type: "template", template: { name: tpl.name, language: { code: tpl.language }, ...comps.length ? { components: comps } : {} } });
            await admin.from("wa_messages").insert({ contact_id: ct.id, direction: "out", type: "template", body, payload: { category: tpl.category }, wamid, status: "sent", template_name: tpl.name, campaign_id: id, status_at: now() });
            await admin.from("wa_contacts").update({ last_msg_at: now(), last_preview: "\u{1F4E3} " + body.slice(0, 120), updated_at: now() }).eq("id", ct.id);
            await admin.from("wa_events").insert({ contact_id: ct.id, name: "notification_sent", props: { campaign_id: id, campaign: cp.name, template: tpl.name } });
            sent++;
          } catch (e) {
            const { data: fm } = await admin.from("wa_messages").insert({ contact_id: ct.id, direction: "out", type: "template", body, payload: { category: tpl.category, code: e.code || null }, status: "failed", error: String(e.message).slice(0, 300), error_code: e.code || null, template_name: tpl.name, campaign_id: id, status_at: now() }).select("id").single();
            if (fm) await scheduleRetry(cp, fm.id, e.code || null, 0);
            failed++;
            if (e.code === 190 || e.code === 131042) throw e;
          }
        }));
        await sleep(cp.throttle ? 1e3 : 150);
      }
      cursor = batch[batch.length - 1].id;
      done += todo.length;
      await admin.rpc("wa_campaign_bump", { cid: id, d_att: todo.length, d_sent: sent, d_del: 0, d_read: 0, d_fail: failed, d_rep: 0 });
      await admin.from("wa_campaigns").update({ cursor }).eq("id", id);
      await put(lockKey, String(Date.now()));
      const { data: st } = await admin.from("wa_campaigns").select("status").eq("id", id).single();
      if (st?.status !== "sending") break;
    }
    return { done, cursor };
  } catch (e) {
    await admin.from("wa_campaigns").update({ status: "failed", error: String(e.message).slice(0, 300), updated_at: now() }).eq("id", id);
    throw e;
  } finally {
    await admin.from("app_settings").delete().eq("key", lockKey);
  }
}
async function campaignRetry(id) {
  const { data: cp } = await admin.from("wa_campaigns").select("*").eq("id", id).single();
  if (!cp) return;
  const { data: f } = await admin.from("wa_messages").select("id,contact_id,error,payload").eq("campaign_id", id).eq("status", "failed").limit(500);
  const temp = (f || []).filter((m) => !m.payload?.retried && /rate limit|too many|try again|held this marketing|timeout|busy/i.test(m.error || ""));
  let ok = 0, bad = 0;
  for (const m of temp) {
    const ct = await contactById(m.contact_id);
    if (!ct) continue;
    try {
      await sendTemplateTo(ct, cp.template_name, cp.template_lang, cp.var_map, cp.header_media, { campaignId: id });
      ok++;
    } catch (_) {
      bad++;
    }
    await admin.from("wa_messages").update({ payload: { ...m.payload || {}, retried: true } }).eq("id", m.id);
    await sleep(200);
  }
  if (ok) await admin.rpc("wa_campaign_bump", { cid: id, d_att: 0, d_sent: ok, d_del: 0, d_read: 0, d_fail: -ok, d_rep: 0 });
  return { ok, bad };
}
async function runJob(j) {
  const p = j.payload || {};
  if (j.kind === "delayed_reply") {
    const auto = await getAuto();
    if (!auto.delayed?.on) return "off";
    const { data: cv } = await admin.from("wa_convs").select("first_reply_at,closed_at").eq("id", p.conv_id).single();
    if (!cv || cv.first_reply_at || cv.closed_at) return "replied";
    const ct = await contactById(p.contact_id);
    if (!ct) return "gone";
    if (ct.last_inbound_at && Date.now() - new Date(ct.last_inbound_at).getTime() > 23.5 * 36e5) return "window";
    await sendBot(ct, { type: "text", text: { body: fill(auto.delayed.text, ct) } }, "delayed");
    await bump("auto_delayed");
    return "sent";
  }
  if (j.kind === "wf_resume") {
    const { data: s } = await admin.from("wa_wf_sessions").select("*").eq("id", p.session_id).single();
    if (!s || s.status !== "active" || s.waiting !== "timer") return "skip";
    const { data: wf } = await admin.from("wa_workflows").select("*").eq("id", s.workflow_id).single();
    const ct = await contactById(s.contact_id);
    if (!wf || !ct) return "skip";
    await admin.from("wa_wf_sessions").update({ waiting: null }).eq("id", s.id);
    await runFrom(ct, wf, s, p.node || null);
    return "resumed";
  }
  if (j.kind === "wf_followup") {
    const { data: s } = await admin.from("wa_wf_sessions").select("*").eq("id", p.session_id).single();
    if (!s || s.status !== "active" || !s.waiting || s.node_id !== p.node || new Date(s.updated_at) > new Date(new Date(p.at).getTime() + 5e3)) return "skip";
    const ct = await contactById(s.contact_id);
    if (!ct) return "gone";
    if (ct.last_inbound_at && new Date(ct.last_inbound_at) > new Date(p.at)) return "replied";
    const ws = await getWfSettings();
    if (!ws.followup_on) return "off";
    await sendBot(ct, { type: "text", text: { body: fill(ws.followup_text || WFS_DEF.followup_text, ct) } }, "workflow:" + s.workflow_id);
    return "sent";
  }
  if (j.kind === "ongoing") return await runOngoing(p);
  if (j.kind === "retry_msg") return await retryMsg(p);
  if (j.kind === "campaign_retry") return JSON.stringify(await campaignRetry(p.campaign_id));
  if (j.kind === "webhook_out") {
    const { data: h } = await admin.from("wa_webhooks_out").select("*").eq("id", p.hook).single();
    if (!h || !h.enabled) return "off";
    const body = JSON.stringify({ event: p.event, data: p.data, at: p.at });
    const sig = await hmacHex(h.secret, body);
    const r = await fetch(h.url, { method: "POST", headers: { "Content-Type": "application/json", "X-Putchi-Event": p.event, "X-Putchi-Signature": "sha256=" + sig }, body, signal: AbortSignal.timeout(1e4) }).catch(() => null);
    await admin.from("wa_webhooks_out").update({ last_status: r?.status || 0, last_at: now() }).eq("id", h.id);
    if (!r || !r.ok) throw new Error("HTTP " + (r?.status || "error"));
    return "ok";
  }
  if (j.kind === "pos_ebill") {
    const pos = await Promise.resolve().then(() => (init_pos(), pos_exports));
    return await pos.sendPosBill(p);
  }
  if (j.kind === "cod_prepaid") {
    const com = await Promise.resolve().then(() => (init_commerce(), commerce_exports));
    return await com.codPrepaidSend(p);
  }
  return "unknown";
}
async function tick() {
  await admin.from("wa_campaigns").update({ status: "sending", started_at: now() }).eq("status", "scheduled").eq("kind", "one_time").lte("scheduled_at", now());
  const deadline = Date.now() + 45e3;
  const { data: due } = await admin.from("wa_jobs").select("id").eq("status", "pending").lte("run_at", now()).order("run_at").limit(60);
  for (const d of due || []) {
    if (Date.now() > deadline - 15e3) break;
    const { data: j } = await admin.from("wa_jobs").update({ status: "running" }).eq("id", d.id).eq("status", "pending").select("*").maybeSingle();
    if (!j) continue;
    try {
      const r = await runJob(j);
      await admin.from("wa_jobs").update({ status: "done", error: String(r || "").slice(0, 200) }).eq("id", j.id);
    } catch (e) {
      const tries = (j.tries || 0) + 1;
      await admin.from("wa_jobs").update({ status: tries < 5 ? "pending" : "failed", tries, error: String(e.message).slice(0, 300), run_at: new Date(Date.now() + Math.pow(2, tries) * 6e4).toISOString() }).eq("id", j.id);
    }
  }
  const chat = await getChat();
  if (Number(chat.auto_close_hours) > 0) {
    const cut = new Date(Date.now() - Number(chat.auto_close_hours) * 36e5).toISOString();
    const { data: idle } = await admin.from("wa_contacts").select("id,phone,name,last_inbound_at").eq("status", "open").not("last_msg_at", "is", null).lt("last_msg_at", cut).limit(100);
    for (const ct of idle || []) {
      await admin.from("wa_contacts").update({ status: "closed" }).eq("id", ct.id);
      await admin.from("wa_convs").update({ closed_at: now() }).eq("contact_id", ct.id).is("closed_at", null);
      await admin.from("wa_messages").insert({ contact_id: ct.id, direction: "event", type: "event", body: "Auto-closed after " + chat.auto_close_hours + "h of no activity" });
    }
  }
  await admin.from("wa_wf_sessions").update({ status: "timed_out" }).eq("status", "active").lt("expires_at", now());
  await admin.from("wa_jobs").delete().in("status", ["done"]).lt("created_at", new Date(Date.now() - 7 * 864e5).toISOString());
  const { data } = await admin.from("wa_campaigns").select("id").eq("status", "sending").order("id").limit(3);
  for (const c of data || []) {
    if (Date.now() > deadline) break;
    try {
      await campaignRun(c.id, deadline);
    } catch (e) {
      console.error("camp", e);
    }
  }
}
async function sendCsat(ct) {
  const chat = await getChat();
  if (!chat.csat_on) return;
  if (!ct.last_inbound_at || Date.now() - new Date(ct.last_inbound_at).getTime() > 23 * 36e5) return;
  await sendBot(ct, { type: "interactive", interactive: { type: "button", body: { text: chat.csat_text || "How was your chat with us?" }, action: { buttons: [{ type: "reply", reply: { id: "csat:3", title: "\u{1F600} Great" } }, { type: "reply", reply: { id: "csat:2", title: "\u{1F642} Okay" } }, { type: "reply", reply: { id: "csat:1", title: "\u{1F641} Not good" } }] } } }, "csat");
}
var AUTO_DEF, CHAT_DEF, AI_DEF, getAuto, getChat, getAI, WFS_DEF, getWfSettings;
var init_engine = __esm({
  "supabase/functions/wa-hub/engine.ts"() {
    init_core();
    AUTO_DEF = { tz_offset_min: 330, hours: { mon: ["10:00", "20:00"], tue: ["10:00", "20:00"], wed: ["10:00", "20:00"], thu: ["10:00", "20:00"], fri: ["10:00", "20:00"], sat: ["10:00", "20:00"], sun: null }, welcome: { on: false, text: "Hi {first_name}! \u{1F44B} Welcome to Putchi. How can we help you today?", mode: "new" }, ooo: { on: false, text: "Hi {first_name}, thanks for your message! We're closed right now and will reply as soon as we're back." }, delayed: { on: false, minutes: 15, text: "Sorry for the wait, {first_name}! Our team will be with you shortly." } };
    CHAT_DEF = { auto_close_hours: 24, bot_pause_hours: 12, assign_mode: "off", csat_on: false, csat_text: "How was your chat with us today?" };
    AI_DEF = { intent_on: false, intent_threshold: 0.75, agent_on: false, agent_type: "support", persona: "You are Putchi's friendly WhatsApp assistant. Putchi sells maternity, feeding and baby wear in India.", instructions: "", lead_fields: [], handoff_keywords: ["agent", "human", "call me", "talk to someone"], max_turns: 12 };
    getAuto = () => settingJ("wa_auto", AUTO_DEF);
    getChat = () => settingJ("wa_chat", CHAT_DEF);
    getAI = () => settingJ("wa_ai", AI_DEF);
    WFS_DEF = { followup_on: false, followup_text: "Hey, it seems like you are busy at the moment, just a friendly reminder to get back to us whenever you are ready. We're here to assist you!", followup_min: 60, idle_on: true, idle_min: 1435 };
    getWfSettings = () => settingJ("wa_wf_settings", WFS_DEF);
  }
});

// supabase/functions/wa-hub/index.ts
init_core();
init_engine();
init_commerce();

// supabase/functions/wa-hub/importer.ts
init_core();
var QO = `query($c:String){ orders(first:100, after:$c, sortKey:CREATED_AT){ pageInfo{hasNextPage endCursor} nodes{ id name createdAt cancelledAt test currentTotalPriceSet{shopMoney{amount}} CUST shippingAddress{ name phone city } billingAddress{ name phone city } } } }`;
var QO_FULL = QO.replace("CUST", "email customer{ firstName lastName email phone }");
var QO_MIN = QO.replace("CUST ", "");
async function importShopify(cursor, chain) {
  const shop2 = await setting("shopify_domain");
  if (!shop2) throw new Error("Shopify not connected");
  const token = await shopToken(shop2);
  if (!cursor) {
    await admin.from("wa_import_tmp").delete().neq("phone", "");
  }
  let minimal = await setting("wa_import_min") === "1";
  const deadline = Date.now() + 11e4;
  let pages = 0, orders = Number(chain ? await setting("wa_import_orders", "0") : 0);
  do {
    let data;
    try {
      data = await gql(shop2, token, minimal ? QO_MIN : QO_FULL, { c: cursor });
    } catch (e) {
      if (!minimal && /access|customer|email|denied/i.test(String(e.message))) {
        minimal = true;
        await put("wa_import_min", "1");
        data = await gql(shop2, token, QO_MIN, { c: cursor });
      } else throw e;
    }
    const agg = /* @__PURE__ */ new Map();
    for (const o of data.orders.nodes) {
      if (o.test || o.cancelledAt) continue;
      const cu = o.customer || {}, sh = o.shippingAddress || {}, bi = o.billingAddress || {};
      const phone = normPhone(sh.phone || cu.phone || bi.phone);
      if (!phone) continue;
      orders++;
      const name = [cu.firstName, cu.lastName].filter(Boolean).join(" ") || sh.name || bi.name || null;
      const a = agg.get(phone) || { phone, name, email: o.email || cu.email || null, city: sh.city || bi.city || null, orders: 0, spent: 0, last_name: null, last_id: null, last_at: null };
      a.orders++;
      a.spent += Number(o.currentTotalPriceSet?.shopMoney?.amount || 0);
      if (!a.last_at || o.createdAt > a.last_at) {
        a.last_at = o.createdAt;
        a.last_name = o.name;
        a.last_id = String(o.id).split("/").pop();
        if (sh.city) a.city = sh.city;
      }
      agg.set(phone, a);
    }
    if (agg.size) {
      const r = await admin.rpc("wa_import_add", { rows: [...agg.values()] });
      if (r.error) throw new Error(r.error.message);
    }
    cursor = data.orders.pageInfo.hasNextPage ? data.orders.pageInfo.endCursor : null;
    pages++;
    await put("wa_import_status", JSON.stringify({ state: "running", orders, at: now() }));
  } while (cursor && Date.now() < deadline);
  await put("wa_import_orders", String(orders));
  if (cursor && chain < 40) {
    await selfCall({ action: "import_contacts", cursor, chain: chain + 1 });
    return;
  }
  const { data: merged } = await admin.rpc("wa_import_merge");
  const { data: local } = await admin.rpc("wa_import_local");
  await put("wa_import_status", JSON.stringify({ state: "done", orders, shopify: merged, ...local || {}, no_customer_scope: minimal, at: now() }));
}
async function selfCall(body) {
  const k = await secret("cron_key");
  try {
    await fetch(`${URL0}/functions/v1/wa-hub`, { method: "POST", headers: { "Content-Type": "application/json", "x-cron-key": k || "" }, body: JSON.stringify(body), signal: AbortSignal.timeout(8e3) });
  } catch (_) {
  }
}

// supabase/functions/wa-hub/index.ts
init_shopify();
init_engine();

// supabase/functions/wa-hub/social.ts
init_core();
var KEY = { instagram: "ig_id", facebook: "fb_psid" };
var tokCache = {};
async function socialTok(ch) {
  const c = tokCache[ch];
  if (c && Date.now() - c.at < 5 * 6e4) return c.v;
  const { data: acc } = await admin.from("social_accounts").select("id,external_id,status").eq("platform", ch).order("id", { ascending: false }).limit(1).maybeSingle();
  if (!acc) throw new Error(ch === "instagram" ? "Instagram isn't connected. Connect it in Social \u2192 Accounts first." : "Facebook page isn't connected. Connect it in Social \u2192 Accounts first.");
  const { data: t } = await admin.from("social_tokens").select("data").eq("account_id", acc.id).maybeSingle();
  let token = t?.data?.token;
  let page_id = t?.data?.page_id;
  if (!token) {
    const { data: s } = await admin.from("social_secrets").select("secret").eq("account_id", acc.id).maybeSingle();
    token = s?.secret;
  }
  if (!token) throw new Error("No access token saved for " + ch + ". Reconnect it in Social \u2192 Accounts.");
  if (!page_id) page_id = ch === "facebook" ? String(acc.external_id) : void 0;
  if (!page_id) throw new Error("The Facebook Page linked to Instagram is missing. Reconnect Instagram in Social \u2192 Accounts.");
  const v = { token, page_id, own_id: String(acc.external_id), user_token: t?.data?.user_token };
  tokCache[ch] = { at: Date.now(), v };
  return v;
}
async function contactFor(ch, uid, hint = {}) {
  const col = KEY[ch];
  const { data: ex } = await admin.from("wa_contacts").select("*").eq(col, uid).maybeSingle();
  if (ex) {
    if (hint.username && !ex.ig_username && ch === "instagram") await admin.from("wa_contacts").update({ ig_username: hint.username }).eq("id", ex.id);
    return { ct: ex, isNew: false };
  }
  let prof = {};
  if (!uid.startsWith("u:")) {
    try {
      const t = await socialTok(ch);
      prof = await graph(`${uid}?fields=${ch === "instagram" ? "name,username,profile_pic" : "first_name,last_name,profile_pic"}`, t.token);
    } catch (_) {
    }
  }
  const name = ch === "instagram" ? prof.name || prof.username || hint.username || hint.name || null : [prof.first_name, prof.last_name].filter(Boolean).join(" ") || hint.name || null;
  const row = { channel: ch, [col]: uid, name, wa_name: name, source: ch, tags: [ch], opted: false, traits: {}, avatar_url: prof.profile_pic || null };
  if (ch === "instagram") row.ig_username = prof.username || hint.username || null;
  const ins = await admin.from("wa_contacts").insert(row).select("*").single();
  if (ins.error) {
    const { data } = await admin.from("wa_contacts").select("*").eq(col, uid).maybeSingle();
    return { ct: data, isNew: false };
  }
  return { ct: ins.data, isNew: true };
}
var ICON = { instagram: "\u{1F4F8} ", facebook: "\u{1F499} " };
async function pingTeam(ct, ch, text) {
  const { data: fresh } = await admin.from("wa_contacts").select("assignee").eq("id", ct.id).single();
  const who = fresh?.assignee ? [fresh.assignee] : await waUsers();
  await notify(who, ICON[ch] + (ct.name || ct.ig_username || "New message"), text.slice(0, 120), "c" + ct.id);
}
async function handleSocialWebhook(b) {
  const ch = b.object === "instagram" ? "instagram" : "facebook";
  for (const e of b.entry || []) {
    const own = String(e.id || "");
    for (const m of e.messaging || []) {
      try {
        await onMessaging(ch, own, m);
      } catch (er) {
        console.error("social msg", er);
      }
    }
    for (const m of e.standby || []) {
      try {
        await onMessaging(ch, own, m);
      } catch (er) {
        console.error("social standby", er);
      }
    }
    for (const c of e.changes || []) {
      try {
        if (ch === "instagram" && c.field === "comments") await onComment(ch, own, c.value || {});
        else if (ch === "instagram" && c.field === "messages" && c.value) await onMessaging(ch, own, c.value);
        else if (ch === "facebook" && c.field === "feed" && c.value?.item === "comment" && c.value?.verb === "add") await onComment(ch, own, c.value);
      } catch (er) {
        console.error("social change", er);
      }
    }
  }
}
function attType(t) {
  if (["image", "video", "audio"].includes(t)) return t;
  if (t === "file") return "document";
  if (t === "story_mention") return "story_mention";
  if (["share", "ig_reel", "reel", "ig_post", "template", "fallback"].includes(t)) return "share";
  return "document";
}
async function onMessaging(ch, own, m) {
  if (m.read || m.delivery || m.message_edit) return;
  const msg = m.message || {};
  const pb = m.postback;
  const echo = !!msg.is_echo || own && String(m.sender?.id) === own;
  const other = String((echo ? m.recipient?.id : m.sender?.id) || "");
  if (!other) return;
  if (m.reaction) {
    const { data: tm } = await admin.from("wa_messages").select("id,payload").eq("wamid", m.reaction.mid).maybeSingle();
    if (tm) await admin.from("wa_messages").update({ payload: { ...tm.payload || {}, reaction: m.reaction.action === "unreact" ? null : m.reaction.emoji || "\u2764\uFE0F" } }).eq("id", tm.id);
    return;
  }
  if (!msg.mid && !pb) return;
  if (msg.is_deleted) {
    await admin.from("wa_messages").update({ body: "(message deleted)", payload: { deleted: true } }).eq("wamid", msg.mid);
    return;
  }
  const { ct, isNew } = await contactFor(ch, other);
  if (!ct) return;
  let type = "text", body = String(msg.text || pb?.title || "");
  const payload = {};
  const att = (msg.attachments || [])[0];
  if (att) {
    type = attType(String(att.type || ""));
    payload.url = att.payload?.url || null;
    payload.attachments = msg.attachments;
    if (!body) body = att.type === "story_mention" ? "Mentioned you in their story" : att.payload?.title || "";
  }
  if (msg.reply_to?.story) payload.story = msg.reply_to.story;
  if (msg.reply_to?.mid) payload.context = { id: msg.reply_to.mid };
  if (pb) payload.postback = pb.payload || null;
  if (m.referral || msg.referral) payload.referral = m.referral || msg.referral;
  const wamid = msg.mid || `pb.${m.timestamp}.${other}`;
  const at = new Date(Number(m.timestamp) || Date.now()).toISOString();
  if (echo) {
    await sleep(2500);
    const { data: ex } = await admin.from("wa_messages").select("id").eq("wamid", wamid).maybeSingle();
    if (ex) return;
    await admin.from("wa_messages").insert({ contact_id: ct.id, direction: "out", type, body, payload: { ...payload, from_app: true }, wamid, status: "sent", channel: ch, created_at: at });
    await admin.from("wa_contacts").update({ last_msg_at: now(), last_preview: "You: " + preview(type, body), updated_at: now() }).eq("id", ct.id);
    return;
  }
  const ins = await admin.from("wa_messages").insert({ contact_id: ct.id, direction: "in", type, body, payload, wamid, status: "received", channel: ch, created_at: at }).select("id").single();
  if (ins.error) return;
  const { data: unread } = await admin.rpc("wa_touch_in", { cid: ct.id, preview: preview(type, body) });
  if (isNew) await addEvent(ct.id, ch + "_conversation_started", {});
  if (Number(unread) === 1) await pingTeam(ct, ch, preview(type, body));
}
async function mediaInfo(ch, id) {
  try {
    const t = await socialTok(ch);
    if (ch === "instagram") {
      const d2 = await graph(`${id}?fields=permalink,thumbnail_url,media_url,caption,media_type`, t.token);
      return { permalink: d2.permalink || null, thumb: d2.thumbnail_url || (d2.media_type === "VIDEO" ? null : d2.media_url) || null, caption: String(d2.caption || "").slice(0, 140) };
    }
    const d = await graph(`${id}?fields=permalink_url,full_picture,message`, t.token);
    return { permalink: d.permalink_url || null, thumb: d.full_picture || null, caption: String(d.message || "").slice(0, 140) };
  } catch (_) {
    return {};
  }
}
async function onComment(ch, own, v, mi0 = null) {
  const cid = String((ch === "instagram" ? v.id : v.comment_id) || "");
  if (!cid) return;
  const text = String((ch === "instagram" ? v.text : v.message) || "");
  const from = v.from || {};
  if (!from.id) return;
  const parent = v.parent_id ? String(v.parent_id) : null;
  const mediaId = ch === "instagram" ? String(v.media?.id || "") : String(v.post_id || "");
  const wamid = "c." + cid;
  const { data: dup } = await admin.from("wa_messages").select("id").eq("wamid", wamid).maybeSingle();
  if (dup) return;
  if (String(from.id) === own) {
    await sleep(2500);
    const { data: again } = await admin.from("wa_messages").select("id").eq("wamid", wamid).maybeSingle();
    if (again) return;
    if (!parent) return;
    const { data: pm } = await admin.from("wa_messages").select("contact_id").eq("wamid", "c." + parent).maybeSingle();
    if (!pm) return;
    await admin.from("wa_messages").insert({ contact_id: pm.contact_id, direction: "out", type: "comment_reply", body: text, payload: { comment_id: parent, public: true, from_app: true }, wamid, status: "sent", channel: ch, ...v._at ? { created_at: v._at } : {} });
    return;
  }
  const uid = ch === "instagram" ? String(from.id) : "u:" + String(from.id);
  const { ct, isNew } = await contactFor(ch, uid, { name: from.name, username: from.username });
  if (!ct) return;
  const mi = mi0 || (mediaId ? await mediaInfo(ch, mediaId) : {});
  const payload = { comment_id: cid, parent_id: parent, media_id: mediaId || null, permalink: mi.permalink || null, thumb: mi.thumb || null, caption: mi.caption || null, product: v.media?.media_product_type || null };
  const ins = await admin.from("wa_messages").insert({ contact_id: ct.id, direction: "in", type: "comment", body: text, payload, wamid, status: "received", channel: ch, ...v._at ? { created_at: v._at } : {} }).select("id").single();
  if (ins.error) return;
  const { data: unread } = await admin.rpc("wa_touch_in", { cid: ct.id, preview: "\u{1F4AC} " + text });
  if (v._at) {
    const { data: lm } = await admin.from("wa_messages").select("created_at,direction").eq("contact_id", ct.id).order("created_at", { ascending: false }).limit(20);
    const lastAny = lm?.[0]?.created_at;
    const lastIn = (lm || []).find((x) => x.direction === "in")?.created_at;
    if (lastAny) await admin.from("wa_contacts").update({ last_msg_at: lastAny, ...lastIn ? { last_inbound_at: lastIn } : {} }).eq("id", ct.id);
  }
  if (isNew) await addEvent(ct.id, ch + "_comment", { text: text.slice(0, 200), permalink: payload.permalink });
  const atMs = v._at ? new Date(v._at).getTime() : Date.now();
  if (Date.now() - atMs < 2 * 36e5) {
    try {
      await runCommentRules(ch, ct, cid, text, mediaId, from.username || from.name || "", parent);
    } catch (e) {
      console.error("comment rules", e);
    }
  }
  if (Number(unread) === 1) await pingTeam(ct, ch, "\u{1F4AC} " + text);
}
async function sendSocial(ct, kind, b, uid) {
  const ch = ct.channel;
  if (kind === "template") throw new Error("Templates are WhatsApp-only. Type a normal message instead.");
  const t = await socialTok(ch);
  const text = String(b.text || b.caption || "").trim();
  let target = null;
  if (b.reply_to) {
    const { data } = await admin.from("wa_messages").select("*").eq("wamid", String(b.reply_to)).maybeSingle();
    target = data;
  }
  const isComment = target?.type === "comment";
  if (isComment && b.mode !== "dm") {
    if (kind !== "text" || !text) throw new Error("Public replies can only be text.");
    const path = ch === "instagram" ? `${target.payload.comment_id}/replies` : `${target.payload.comment_id}/comments`;
    const d2 = await graph(path, t.token, { method: "POST", body: JSON.stringify({ message: text.slice(0, 2200) }) });
    return await recordOut(ct, { type: "comment_reply", body: text, wamid: "c." + d2.id, payload: { comment_id: target.payload.comment_id, public: true }, sent_by: uid, channel: ch });
  }
  let recipient = null;
  if (isComment) recipient = { comment_id: target.payload.comment_id };
  else if (ch === "instagram" && ct.ig_id && !String(ct.ig_id).startsWith("u:")) recipient = { id: ct.ig_id };
  else if (ct.fb_psid && !String(ct.fb_psid).startsWith("u:")) recipient = { id: ct.fb_psid };
  else {
    const { data: lc } = await admin.from("wa_messages").select("payload").eq("contact_id", ct.id).eq("type", "comment").order("id", { ascending: false }).limit(1).maybeSingle();
    if (!lc) throw new Error("This person hasn't messaged you yet, so a direct message isn't allowed. Reply to their comment instead.");
    recipient = { comment_id: lc.payload.comment_id };
  }
  const last = ct.last_inbound_at ? Date.now() - new Date(ct.last_inbound_at).getTime() : Infinity;
  if (last > 7 * 864e5) throw new Error((ch === "instagram" ? "Instagram" : "Facebook") + " only allows replies within 7 days of the customer's last message.");
  let message;
  if (kind === "text") {
    if (!text) throw new Error("Type a message");
    message = { text: text.slice(0, 1e3) };
  } else {
    const path = String(b.path || "");
    if (!path) throw new Error("No file");
    const { data: su, error } = await admin.storage.from("wa-media").createSignedUrl(path, 3600);
    if (error) throw new Error(error.message);
    const mk = b.media === "image" || b.media === "video" || b.media === "audio" ? b.media : "file";
    message = { attachment: { type: mk, payload: { url: su.signedUrl, is_reusable: false } } };
  }
  const body = { recipient, message, messaging_type: last > 24 * 36e5 ? "MESSAGE_TAG" : "RESPONSE" };
  if (last > 24 * 36e5) body.tag = "HUMAN_AGENT";
  const d = await graph(`${t.page_id}/messages`, t.token, { method: "POST", body: JSON.stringify(body) });
  const row = await recordOut(ct, { type: kind === "text" ? "text" : b.media || "document", body: kind === "text" ? text : String(b.caption || ""), wamid: d.message_id || null, payload: isComment ? { private_reply: target.payload.comment_id } : {}, sent_by: uid, media_path: kind === "media" ? b.path : null, channel: ch });
  if (uid) await admin.from("wa_contacts").update({ unread: 0 }).eq("id", ct.id);
  return row;
}
var NEED = ["instagram_basic", "instagram_manage_messages", "instagram_manage_comments", "pages_show_list", "pages_messaging", "pages_manage_metadata", "pages_read_engagement"];
async function socialSetup() {
  const out = { steps: [], missing: [] };
  const step = (name, ok, info = "") => out.steps.push({ name, ok, info });
  let ig = null, fb = null;
  try {
    ig = await socialTok("instagram");
    step("Instagram account", true, "@" + ig.own_id);
  } catch (e) {
    step("Instagram account", false, String(e.message));
  }
  try {
    fb = await socialTok("facebook");
    step("Facebook page", true, fb.page_id);
  } catch (e) {
    step("Facebook page", false, String(e.message));
  }
  const t = ig || fb;
  if (!t) return out;
  try {
    const p = await graph(`me/permissions`, t.user_token || t.token);
    const have = (p.data || []).filter((x) => x.status === "granted").map((x) => x.permission);
    out.missing = NEED.filter((x) => !have.includes(x));
    step("Permissions", !out.missing.length, out.missing.length ? "Missing: " + out.missing.join(", ") : "All granted");
  } catch (e) {
    step("Permissions", false, "Could not read: " + String(e.message));
  }
  let tokApp = "";
  try {
    const a = await graph(`app`, t.token);
    tokApp = String(a.id || "");
    out.token_app = { id: a.id, name: a.name };
  } catch (_) {
  }
  const waApp = await secret("wa_app_id") || "";
  if (tokApp && waApp && tokApp !== waApp) step("Same Meta app", false, `Instagram/Facebook were connected with app ${out.token_app?.name || tokApp}, WhatsApp uses app ${waApp}. Use one app for both (reconnect Social with a token from the WhatsApp app).`);
  else if (tokApp) step("Same Meta app", true, out.token_app?.name || tokApp);
  const pages = [...new Set([ig?.page_id, fb?.page_id].filter(Boolean))];
  for (const pid of pages) {
    const tok = fb && fb.page_id === pid ? fb.token : ig?.token;
    try {
      await graph(`${pid}/subscribed_apps`, tok, { method: "POST", body: JSON.stringify({ subscribed_fields: ["messages", "messaging_postbacks", "message_echoes", "message_reactions", "feed"] }) });
      step("Page " + pid + " subscribed", true);
    } catch (e) {
      step("Page " + pid + " subscribed", false, String(e.message));
    }
  }
  const appSecret = await secret("wa_app_secret");
  const vt = await secret("wa_verify_token");
  if (waApp && appSecret && vt && (!tokApp || tokApp === waApp)) {
    const appTok = `${waApp}|${appSecret}`;
    for (const [object, fields] of [["instagram", "messages,messaging_postbacks,message_reactions,comments"], ["page", "messages,messaging_postbacks,message_echoes,message_reactions,feed"]]) {
      try {
        const u = `${waApp}/subscriptions?object=${object}&callback_url=${encodeURIComponent(HUB)}&fields=${fields}&verify_token=${encodeURIComponent(vt)}&include_values=true`;
        await graph(u, appTok, { method: "POST" });
        step("Webhook: " + object, true, fields);
      } catch (e) {
        step("Webhook: " + object, false, String(e.message));
      }
    }
  } else step("Webhooks", false, "Save the Meta App ID and App secret in WhatsApp \u2192 Settings first (same app as Instagram), then tap this again.");
  out.ok = out.steps.every((s) => s.ok);
  return out;
}
async function pollSocial(force = false) {
  const last = Number(await setting("social_poll_at", "0") || 0);
  if (!force && Date.now() - last < 12e4) return { skipped: true };
  await put("social_poll_at", String(Date.now()));
  const out = { instagram: 0, facebook: 0, errors: [] };
  try {
    const t = await socialTok("instagram");
    const since = Number(await setting("social_ig_since", "0") || 0) || Date.now() - 3 * 864e5;
    let maxTs = since;
    const md = await graph(`${t.own_id}/media?fields=id,permalink,caption,media_product_type,media_type,thumbnail_url,media_url,timestamp,comments_count&limit=25`, t.token);
    for (const m of md.data || []) {
      if (!m.comments_count) continue;
      const mi = { permalink: m.permalink || null, thumb: m.thumbnail_url || (m.media_type === "VIDEO" ? null : m.media_url) || null, caption: String(m.caption || "").slice(0, 140) };
      const cm = await graph(`${m.id}/comments?fields=id,text,timestamp,username,from{id,username},replies{id,text,timestamp,username,from{id,username}}&limit=50`, t.token);
      for (const c of cm.data || []) {
        const items = [{ ...c, parent_id: null }, ...(c.replies?.data || []).map((r) => ({ ...r, parent_id: c.id }))];
        for (const it of items) {
          const ts = new Date(it.timestamp).getTime();
          if (!(ts > since)) continue;
          if (ts > maxTs) maxTs = ts;
          const mine = !!it.username && it.username === await igHandle();
          const from = mine ? { id: t.own_id, username: it.username } : it.from?.id ? it.from : it.username ? { id: "u:" + it.username, username: it.username } : null;
          if (!from) continue;
          await onComment("instagram", t.own_id, { id: it.id, text: it.text, from, parent_id: it.parent_id, media: { id: m.id, media_product_type: m.media_product_type }, _at: new Date(ts).toISOString() }, mi);
          out.instagram++;
        }
      }
    }
    await put("social_ig_since", String(maxTs));
  } catch (e) {
    out.errors.push("instagram: " + String(e.message).slice(0, 200));
  }
  try {
    const t = await socialTok("facebook");
    const since = Number(await setting("social_fb_since", "0") || 0) || Date.now() - 3 * 864e5;
    let maxTs = since;
    const ps = await graph(`${t.page_id}/posts?fields=id,permalink_url,full_picture,message,comments.limit(50).filter(stream){id,message,created_time,from,parent{id}}&limit=15`, t.token);
    for (const p of ps.data || []) {
      const mi = { permalink: p.permalink_url || null, thumb: p.full_picture || null, caption: String(p.message || "").slice(0, 140) };
      for (const c of p.comments?.data || []) {
        const ts = new Date(c.created_time).getTime();
        if (!(ts > since)) continue;
        if (ts > maxTs) maxTs = ts;
        if (!c.from?.id) continue;
        await onComment("facebook", t.page_id, { comment_id: c.id, message: c.message, from: c.from, parent_id: c.parent?.id || null, post_id: p.id, _at: new Date(ts).toISOString() }, mi);
        out.facebook++;
      }
    }
    await put("social_fb_since", String(maxTs));
  } catch (e) {
    out.errors.push("facebook: " + String(e.message).slice(0, 200));
  }
  return out;
}
var igH = null;
async function igHandle() {
  if (igH !== null) return igH;
  const { data } = await admin.from("social_accounts").select("handle").eq("platform", "instagram").order("id", { ascending: false }).limit(1).maybeSingle();
  igH = data?.handle || "";
  return igH;
}
function pick(a) {
  const L = (a || []).map((x) => String(x || "").trim()).filter(Boolean);
  return L.length ? L[Math.floor(Math.random() * L.length)] : "";
}
function personal(t, ct, username) {
  const first = String(ct?.name || username || "").trim().split(/\s+/)[0] || "";
  return t.replace(/\{first_name\}/g, first).replace(/\{name\}/g, ct?.name || username || "").replace(/\{username\}/g, username ? "@" + username : "");
}
async function runCommentRules(ch, ct, cid, text, mediaId, username, parent) {
  if (parent) return;
  const { data: rules } = await admin.from("social_comment_rules").select("*").eq("active", true).eq("channel", ch).order("id");
  const low = String(text || "").toLowerCase().trim();
  for (const r of rules || []) {
    if ((r.post_ids || []).length && !(r.post_ids || []).includes(mediaId)) continue;
    const kws = (r.keywords || []).map((k) => String(k).toLowerCase().trim()).filter(Boolean);
    const hit = r.match === "any" || !kws.length ? true : r.match === "exact" ? kws.includes(low) : kws.some((k) => low.includes(k));
    if (!hit) continue;
    const key = ch === "instagram" ? String(ct.ig_id || username) : String(ct.fb_psid || username);
    if (r.once_per_user) {
      const ins = await admin.from("social_rule_hits").insert({ rule_id: r.id, user_key: key, comment_id: cid });
      if (ins.error) continue;
    }
    const t = await socialTok(ch);
    let err = null;
    let dmOk = false;
    const pub = pick(r.public_replies);
    if (pub) {
      try {
        const msg = (r.mention !== false && username && ch === "instagram" ? "@" + username + " " : "") + personal(pub, ct, username);
        const path = ch === "instagram" ? `${cid}/replies` : `${cid}/comments`;
        const d = await graph(path, t.token, { method: "POST", body: JSON.stringify({ message: msg.slice(0, 2200) }) });
        await admin.from("wa_messages").insert({ contact_id: ct.id, direction: "out", type: "comment_reply", body: msg, payload: { comment_id: cid, public: true, bot: "comment_rule", rule_id: r.id }, wamid: "c." + d.id, status: "sent", channel: ch });
      } catch (e) {
        err = "Public reply: " + String(e.message).slice(0, 200);
      }
    }
    if (r.dm_text) {
      try {
        const body = personal(String(r.dm_text), ct, username) + (r.dm_link ? "\n" + r.dm_link : "");
        const d = await graph(`${t.page_id}/messages`, t.token, { method: "POST", body: JSON.stringify({ recipient: { comment_id: cid }, message: { text: body.slice(0, 1e3) } }) });
        await admin.from("wa_messages").insert({ contact_id: ct.id, direction: "out", type: "text", body, payload: { private_reply: cid, bot: "comment_rule", rule_id: r.id }, wamid: d.message_id || null, status: "sent", channel: ch });
        dmOk = true;
      } catch (e) {
        err = (err ? err + " \xB7 " : "") + "DM: " + String(e.message).slice(0, 200);
      }
    }
    await admin.from("wa_contacts").update({ last_msg_at: now(), last_preview: "\u{1F916} " + (pub ? "Auto-replied to comment" : "Sent DM"), updated_at: now() }).eq("id", ct.id);
    await admin.from("social_comment_rules").update({ runs: (r.runs || 0) + 1, dms: (r.dms || 0) + (dmOk ? 1 : 0), last_run_at: now(), last_error: err }).eq("id", r.id);
    break;
  }
}
async function socialMedia(ch) {
  const t = await socialTok(ch);
  if (ch === "instagram") {
    const d2 = await graph(`${t.own_id}/media?fields=id,permalink,caption,media_product_type,media_type,thumbnail_url,media_url,timestamp,comments_count&limit=40`, t.token);
    return (d2.data || []).map((m) => ({ id: m.id, permalink: m.permalink, caption: String(m.caption || "").slice(0, 120), thumb: m.thumbnail_url || (m.media_type === "VIDEO" ? null : m.media_url) || null, type: m.media_product_type === "REELS" ? "Reel" : m.media_type === "CAROUSEL_ALBUM" ? "Carousel" : "Post", at: m.timestamp, comments: m.comments_count || 0 }));
  }
  const d = await graph(`${t.page_id}/posts?fields=id,permalink_url,full_picture,message,created_time&limit=30`, t.token);
  return (d.data || []).map((m) => ({ id: m.id, permalink: m.permalink_url, caption: String(m.message || "").slice(0, 120), thumb: m.full_picture || null, type: "Post", at: m.created_time }));
}

// supabase/functions/wa-hub/index.ts
var cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-key, x-api-key, x-shopify-hmac-sha256, x-shopify-topic", "Access-Control-Allow-Methods": "GET, POST, OPTIONS" };
var J = (b, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
async function sendFromApp(contactId, kind, b, uid) {
  const c = await cfg();
  const ct = await contactById(contactId);
  if (!ct) throw new Error("Contact not found");
  if (ct.channel && ct.channel !== "whatsapp") return await sendSocial(ct, kind, b, uid);
  if (kind === "template") return await sendTemplateTo(ct, String(b.name || ""), b.lang || null, b.var_map, b.header_media, { uid, campaignId: b.campaign_id || null });
  if (!ct.last_inbound_at || Date.now() - new Date(ct.last_inbound_at).getTime() > 24 * 36e5) throw new Error("24-hour window closed. Send an approved template instead.");
  let msg, body = "", type = kind, payload = {};
  if (kind === "text") {
    body = String(b.text || "").trim();
    if (!body) throw new Error("Type a message");
    msg = { type: "text", text: { body: body.slice(0, 4096), preview_url: /https?:\/\//.test(body) } };
    if (b.reply_to) msg.context = { message_id: b.reply_to };
  } else {
    const path = String(b.path || "");
    if (!path) throw new Error("No file");
    const { data: su, error } = await admin.storage.from("wa-media").createSignedUrl(path, 3600);
    if (error) throw new Error(error.message);
    const mk = ["image", "video", "audio", "document"].includes(b.media) ? b.media : "document";
    type = mk;
    body = String(b.caption || "");
    msg = { type: mk, [mk]: { link: su.signedUrl, ...body && mk !== "audio" ? { caption: body } : {}, ...mk === "document" ? { filename: b.filename || path.split("/").pop() } : {} } };
    payload = { filename: b.filename || null };
  }
  const wamid = await sendRaw(c, ct.phone, msg);
  const row = await recordOut(ct, { type, body, payload, wamid, sent_by: uid, media_path: kind === "media" ? b.path : null });
  if (uid) {
    const chat = await getChat();
    await admin.from("wa_contacts").update({ unread: 0, bot_paused_until: new Date(Date.now() + (Number(chat.bot_pause_hours) || 12) * 36e5).toISOString() }).eq("id", ct.id);
    await admin.from("wa_wf_sessions").update({ status: "stopped", updated_at: now() }).eq("contact_id", ct.id).eq("status", "active");
  }
  return row;
}
async function verifySig(raw, sig) {
  const appSecret = await secret("wa_app_secret");
  if (!appSecret) return true;
  if (!sig?.startsWith("sha256=")) return false;
  return safeEq(await hmacHex(appSecret, raw), sig.slice(7));
}
var RANK = { sent: 1, delivered: 2, read: 3, failed: 9 };
async function handleStatus(s) {
  const { data: m } = await admin.from("wa_messages").select("id,status,campaign_id,contact_id").eq("wamid", s.id).maybeSingle();
  if (!m) return;
  const old = m.status || "sent", nw = String(s.status || "");
  if (!(nw in RANK) || RANK[nw] <= (RANK[old] || 0) || old === "failed") return;
  const err = s.errors?.[0] ? friendly({ code: s.errors[0].code, message: s.errors[0].error_data?.details || s.errors[0].title || s.errors[0].message }, 400) : null;
  const ecode = s.errors?.[0]?.code ? Number(s.errors[0].code) : null;
  await admin.from("wa_messages").update({ status: nw, status_at: new Date(Number(s.timestamp) * 1e3 || Date.now()).toISOString(), ...err ? { error: err, error_code: ecode } : {} }).eq("id", m.id);
  if (nw === "failed" && m.campaign_id) {
    const { data: cp } = await admin.from("wa_campaigns").select("*").eq("id", m.campaign_id).single();
    if (cp) await scheduleRetry(cp, m.id, ecode, 0);
  }
  await emit("message_status", { wamid: s.id, status: nw, contact_id: m.contact_id, campaign_id: m.campaign_id, error: err });
  if (m.campaign_id) {
    const dDel = (nw === "delivered" || nw === "read") && RANK[old] < 2 ? 1 : 0;
    await admin.rpc("wa_campaign_bump", { cid: m.campaign_id, d_att: 0, d_sent: nw === "failed" ? -1 : 0, d_del: dDel, d_read: nw === "read" ? 1 : 0, d_fail: nw === "failed" ? 1 : 0, d_rep: 0 });
  }
}
function extract(m) {
  const t = m.type;
  if (t === "text") return { type: t, body: m.text?.body || "", payload: {} };
  if (["image", "video", "audio", "document", "sticker"].includes(t)) return { type: t, body: m[t]?.caption || (t === "document" ? m[t]?.filename : null) || null, payload: { mime: m[t]?.mime_type, filename: m[t]?.filename, voice: m[t]?.voice }, media: m[t]?.id };
  if (t === "location") return { type: t, body: [m.location?.name, m.location?.address].filter(Boolean).join(", ") || `${m.location?.latitude},${m.location?.longitude}`, payload: m.location };
  if (t === "button") return { type: t, body: m.button?.text || "", payload: m.button };
  if (t === "interactive") {
    if (m.interactive?.type === "nfm_reply") {
      let resp = {};
      try {
        resp = JSON.parse(m.interactive.nfm_reply.response_json || "{}");
      } catch (_) {
      }
      return { type: "form", body: Object.entries(resp).filter(([k]) => k !== "flow_token").map(([k, v]) => k + ": " + v).join("\n").slice(0, 1e3), payload: { form: resp } };
    }
    const r = m.interactive?.button_reply || m.interactive?.list_reply || {};
    return { type: t, body: r.title || "", payload: m.interactive };
  }
  if (t === "reaction") return { type: t, body: m.reaction?.emoji || "", payload: m.reaction };
  if (t === "contacts") return { type: t, body: (m.contacts || []).map((c) => c.name?.formatted_name).join(", "), payload: { contacts: m.contacts } };
  if (t === "order") return { type: t, body: "\u{1F6D2} Cart \xB7 " + (m.order?.product_items || []).length + " item(s)", payload: m.order };
  return { type: t || "unknown", body: m.errors?.[0]?.title || null, payload: m };
}
async function saveMedia(token, mediaId, contactId, wamid, mime) {
  try {
    const meta = await graph(mediaId, token);
    const r = await fetch(meta.url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(6e4) });
    if (!r.ok) return;
    const buf = new Uint8Array(await r.arrayBuffer());
    const ext = (String(mime || meta.mime_type || "").split("/")[1] || "bin").split(";")[0].replace("mpeg", "mp3");
    const path = `in/${contactId}/${wamid.replace(/[^A-Za-z0-9]/g, "").slice(-24)}.${ext}`;
    const up = await admin.storage.from("wa-media").upload(path, buf, { contentType: mime || meta.mime_type || "application/octet-stream", upsert: true });
    if (!up.error) await admin.from("wa_messages").update({ media_path: path }).eq("wamid", wamid);
  } catch (e) {
    console.error("media", e);
  }
}
async function handleInbound(m, contacts) {
  const phone = normPhone(m.from);
  if (!phone) return;
  const prof = contacts.find((c) => c.wa_id === m.from)?.profile?.name || null;
  let { data: ct } = await admin.from("wa_contacts").select("*").eq("phone", phone).maybeSingle();
  let isNew = false;
  if (!ct) {
    const ins2 = await admin.from("wa_contacts").insert({ phone, name: prof, wa_name: prof, source: "whatsapp", tags: [] }).select("*").single();
    ct = ins2.data || (await admin.from("wa_contacts").select("*").eq("phone", phone).single()).data;
    isNew = !!ins2.data;
  } else if (prof && (ct.wa_name !== prof || !ct.name)) {
    await admin.from("wa_contacts").update({ wa_name: prof, ...ct.name ? {} : { name: prof } }).eq("id", ct.id);
    if (!ct.name) ct.name = prof;
  }
  if (!ct) return;
  const x = extract(m);
  if (x.type === "reaction") {
    if (m.reaction?.message_id) {
      const { data: tm } = await admin.from("wa_messages").select("id,payload").eq("wamid", m.reaction.message_id).maybeSingle();
      if (tm) await admin.from("wa_messages").update({ payload: { ...tm.payload || {}, reaction: m.reaction.emoji || null } }).eq("id", tm.id);
    }
    return;
  }
  const flags = { isNewContact: isNew, wasClosed: ct.status === "closed", prevInboundAt: ct.last_inbound_at };
  const ins = await admin.from("wa_messages").insert({ contact_id: ct.id, direction: "in", type: x.type, body: x.body, payload: { ...x.payload, context: m.context || void 0, referral: m.referral || void 0 }, wamid: m.id, status: "received", created_at: new Date(Number(m.timestamp) * 1e3 || Date.now()).toISOString() }).select("id").single();
  if (ins.error) return;
  const { data: unread } = await admin.rpc("wa_touch_in", { cid: ct.id, preview: preview(x.type, x.body) });
  ct.last_inbound_at = now();
  ct.status = "open";
  const txt = String(x.body || "").trim().toUpperCase();
  if (["STOP", "UNSUBSCRIBE", "STOP ALL", "OPT OUT"].includes(txt)) {
    await admin.from("wa_contacts").update({ opted: false, opted_out_at: now() }).eq("id", ct.id);
    await addEvent(ct.id, "opted_out", {});
  } else if (["START", "SUBSCRIBE", "UNSTOP"].includes(txt) && !ct.opted) {
    await admin.from("wa_contacts").update({ opted: true, opted_out_at: null }).eq("id", ct.id);
    await addEvent(ct.id, "opted_in", {});
  }
  if (m.referral) {
    const r = m.referral;
    await admin.from("wa_contacts").update({ traits: { ...ct.traits || {}, ctwa_clid: r.ctwa_clid || null, source_id: r.source_id || null, source_url: r.source_url || null, ctwa_headline: r.headline || null, ctwa_at: now() }, ...isNew ? { source: "ctwa" } : {}, tags: [.../* @__PURE__ */ new Set([...ct.tags || [], "ctwa"])] }).eq("id", ct.id);
    await addEvent(ct.id, "ctwa_notification", { source_url: r.source_url, headline: r.headline, body: r.body, ad_id: r.source_id, source_type: r.source_type, ctwa_clid: r.ctwa_clid, media_type: r.media_type });
  }
  if (x.type === "form") await addEvent(ct.id, "form_submitted", x.payload.form || {});
  const { data: lastOut } = await admin.from("wa_messages").select("id,campaign_id,payload").eq("contact_id", ct.id).eq("direction", "out").not("campaign_id", "is", null).gte("created_at", new Date(Date.now() - 3 * 864e5).toISOString()).order("id", { ascending: false }).limit(1);
  const lo = lastOut?.[0];
  if (lo && !lo.payload?.replied) {
    await admin.from("wa_messages").update({ payload: { ...lo.payload || {}, replied: true } }).eq("id", lo.id);
    await admin.rpc("wa_campaign_bump", { cid: lo.campaign_id, d_att: 0, d_sent: 0, d_del: 0, d_read: 0, d_fail: 0, d_rep: 1 });
    await admin.from("wa_events").insert({ contact_id: ct.id, name: "notification_replied", props: { campaign_id: lo.campaign_id, reply: String(x.body || "").slice(0, 200) } });
  }
  if (x.media) {
    const tok = await secret("wa_token");
    if (tok) bg(saveMedia(tok, x.media, ct.id, m.id, x.payload?.mime));
  }
  try {
    await afterInbound(ct, x, m, flags);
  } catch (e) {
    console.error("afterInbound", e);
  }
  if (Number(unread) === 1 && !(ct.tags || []).includes("test")) {
    const { data: fresh } = await admin.from("wa_contacts").select("assignee").eq("id", ct.id).single();
    const who = fresh?.assignee ? [fresh.assignee] : await waUsers();
    await notify(who, "\u{1F4AC} " + (ct.name || prof || phone), preview(x.type, x.body), "c" + ct.id);
  }
}
async function handleWebhook(body) {
  for (const e of body.entry || []) for (const ch of e.changes || []) {
    const v = ch.value || {};
    if (ch.field === "message_template_status_update") {
      await admin.from("wa_templates").update({ status: v.event, updated_at: now() }).eq("id", String(v.message_template_id));
      continue;
    }
    if (ch.field === "message_template_quality_update") {
      await admin.from("wa_templates").update({ quality: v.new_quality_score, updated_at: now() }).eq("id", String(v.message_template_id));
      continue;
    }
    if (ch.field === "phone_number_quality_update" || ch.field === "account_update") {
      await put("wa_quality_event", JSON.stringify({ field: ch.field, ...v, at: now() }));
      continue;
    }
    for (const m of v.messages || []) {
      try {
        await handleInbound(m, v.contacts || []);
      } catch (er) {
        console.error("in", er);
      }
    }
    for (const s of v.statuses || []) {
      try {
        await handleStatus(s);
      } catch (er) {
        console.error("st", er);
      }
    }
  }
}
async function syncTemplates() {
  const c = await cfg(true);
  if (!c.waba) throw new Error("Add the WhatsApp Business Account ID in Settings.");
  let url = `${c.waba}/message_templates?fields=id,name,language,status,category,components,quality_score,rejected_reason&limit=100`;
  const seen2 = [];
  let n = 0;
  while (url) {
    const d = await graph(url, c.token);
    const rows = (d.data || []).map((t) => ({ id: String(t.id), name: t.name, language: t.language, category: t.category, status: t.status, components: t.components || [], quality: t.quality_score?.score || (t.rejected_reason && t.rejected_reason !== "NONE" ? "REJECTED: " + t.rejected_reason : null), updated_at: now() }));
    if (rows.length) {
      const r = await admin.from("wa_templates").upsert(rows);
      if (r.error) throw new Error(r.error.message);
    }
    rows.forEach((r) => seen2.push(r.id));
    n += rows.length;
    url = d.paging?.next || null;
  }
  if (seen2.length) await admin.from("wa_templates").update({ status: "DELETED", deleted_at: now() }).is("deleted_at", null).not("id", "in", `(${seen2.map((s) => `"${s}"`).join(",")})`);
  await put("wa_templates_sync", now());
  return n;
}
async function metaUpload(path) {
  const appId = await secret("wa_app_id");
  const c = await cfg(true);
  if (!appId) throw new Error("Add your Meta App ID in WhatsApp \u2192 Settings to upload media.");
  const { data: f, error } = await admin.storage.from("wa-media").download(path);
  if (error || !f) throw new Error("File not found");
  const buf = new Uint8Array(await f.arrayBuffer());
  const s = await graph(`${appId}/uploads?file_length=${buf.length}&file_type=${encodeURIComponent(f.type || "image/jpeg")}`, c.token, { method: "POST" });
  const r = await fetch(`https://graph.facebook.com/v25.0/${s.id}`, { method: "POST", headers: { Authorization: `OAuth ${c.token}`, file_offset: "0" }, body: buf });
  const d = await r.json();
  if (!r.ok || !d.h) throw new Error(friendly(d?.error, r.status));
  return d.h;
}
async function createTemplate(b) {
  const langs = (b.languages && b.languages.length ? b.languages : [b.language || "en"]).slice(0, 10);
  if (langs.length > 1) {
    let last = null;
    for (const l of langs) {
      const tr = (b.translations || {})[l] || {};
      last = await createTemplate1({ ...b, language: l, body: tr.body || b.body, footer: tr.footer ?? b.footer, header_text: tr.header_text ?? b.header_text, languages: null });
    }
    return last;
  }
  return await createTemplate1({ ...b, language: langs[0] });
}
async function createTemplate1(b) {
  const c = await cfg(true);
  if (!c.waba) throw new Error("Add the WhatsApp Business Account ID in Settings.");
  const name = String(b.name || "").toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 512);
  if (!name) throw new Error("Give the template a name");
  const body = String(b.body || "").trim();
  if (!body) throw new Error("Write the message body");
  const comps = [];
  const hk = String(b.header_kind || (b.header_text ? "TEXT" : "")).toUpperCase();
  if (hk === "TEXT" && b.header_text) comps.push({ type: "HEADER", format: "TEXT", text: String(b.header_text).slice(0, 60), .../\{\{1\}\}/.test(b.header_text) ? { example: { header_text: [b.header_example || "Priya"] } } : {} });
  if (["IMAGE", "VIDEO", "DOCUMENT"].includes(hk)) {
    if (!b.header_path) throw new Error("Upload a sample " + hk.toLowerCase() + " for the header");
    comps.push({ type: "HEADER", format: hk, example: { header_handle: [await metaUpload(b.header_path)] } });
  }
  const nv = (body.match(/\{\{\d+\}\}/g) || []).length;
  comps.push({ type: "BODY", text: body, ...nv ? { example: { body_text: [Array.from({ length: nv }, (_, i) => (b.examples || [])[i] || ["Priya", "#1042", "\u20B91,499", "tomorrow", "50"][i] || "sample")] } } : {} });
  if (b.footer) comps.push({ type: "FOOTER", text: String(b.footer).slice(0, 60) });
  const btns = [];
  for (const x of (b.buttons || []).slice(0, 10)) {
    if (x.type === "QUICK_REPLY" && x.text) btns.push({ type: "QUICK_REPLY", text: String(x.text).slice(0, 25) });
    if (x.type === "URL" && x.text && (x.url || x.track)) {
      const url = x.track ? HUB + "?l={{1}}" : x.url;
      btns.push({ type: "URL", text: String(x.text).slice(0, 25), url, .../\{\{1\}\}/.test(url) ? { example: [url.replace("{{1}}", x.track ? "demo" : "sample")] } : {} });
    }
    if (x.type === "PHONE_NUMBER" && x.text && x.phone) btns.push({ type: "PHONE_NUMBER", text: String(x.text).slice(0, 25), phone_number: x.phone });
    if (x.type === "COPY_CODE" && x.example) btns.push({ type: "COPY_CODE", example: String(x.example).slice(0, 15) });
  }
  if (b.type === "catalog") btns.splice(0, btns.length, { type: "CATALOG", text: "View catalog" });
  if (b.type === "flow") {
    if (!b.flow_id) throw new Error("Enter the WhatsApp Flow ID");
    btns.splice(0, btns.length, { type: "FLOW", text: String(b.flow_text || "Open form").slice(0, 25), flow_id: String(b.flow_id), flow_action: "navigate", ...b.flow_screen ? { navigate_screen: b.flow_screen } : {} });
  }
  if (b.type === "simple") btns.splice(0, btns.length);
  if (btns.length) comps.push({ type: "BUTTONS", buttons: btns });
  if (b.type === "lto") {
    const bi = comps.findIndex((x) => x.type === "BODY");
    comps.splice(bi, 0, { type: "LIMITED_TIME_OFFER", limited_time_offer: { text: String(b.lto_text || "Limited time offer").slice(0, 16), has_expiration: !!b.lto_expiry } });
    const fi = comps.findIndex((x) => x.type === "FOOTER");
    if (fi >= 0) comps.splice(fi, 1);
  }
  if (b.type === "carousel") {
    const hi = comps.findIndex((x) => x.type === "HEADER");
    if (hi >= 0) comps.splice(hi, 1);
    const bi2 = comps.findIndex((x) => x.type === "BUTTONS");
    if (bi2 >= 0) comps.splice(bi2, 1);
    const fi2 = comps.findIndex((x) => x.type === "FOOTER");
    if (fi2 >= 0) comps.splice(fi2, 1);
    const cards = [];
    for (const cd of (b.cards || []).slice(0, 10)) {
      if (!cd.header_path) throw new Error("Each carousel card needs an image or video");
      const cc = [{ type: "HEADER", format: cd.kind === "VIDEO" ? "VIDEO" : "IMAGE", example: { header_handle: [await metaUpload(cd.header_path)] } }];
      const nvc = (String(cd.body || "").match(/\{\{\d+\}\}/g) || []).length;
      cc.push({ type: "BODY", text: String(cd.body || "").slice(0, 160), ...nvc ? { example: { body_text: [Array.from({ length: nvc }, (_, i) => (cd.examples || [])[i] || "sample")] } } : {} });
      const cb = [];
      for (const x of (cd.buttons || []).slice(0, 2)) {
        if (x.type === "QUICK_REPLY" && x.text) cb.push({ type: "QUICK_REPLY", text: String(x.text).slice(0, 25) });
        if (x.type === "URL" && x.text) {
          const url = x.track ? HUB + "?l={{1}}" : x.url;
          cb.push({ type: "URL", text: String(x.text).slice(0, 25), url, .../\{\{1\}\}/.test(url) ? { example: [url.replace("{{1}}", "demo")] } : {} });
        }
      }
      if (!cb.length) throw new Error("Each carousel card needs at least one button");
      cc.push({ type: "BUTTONS", buttons: cb });
      cards.push({ components: cc });
    }
    if (cards.length < 2) throw new Error("A carousel needs at least 2 cards");
    comps.push({ type: "CAROUSEL", cards });
  }
  const d = await graph(`${c.waba}/message_templates`, c.token, { method: "POST", body: JSON.stringify({ name, language: b.language || "en", category: ["MARKETING", "UTILITY", "AUTHENTICATION"].includes(b.category) ? b.category : "MARKETING", allow_category_change: true, components: comps }) });
  await admin.from("wa_templates").upsert({ id: String(d.id), name, language: b.language || "en", category: d.category || b.category || "MARKETING", status: d.status || "PENDING", components: comps, display_name: b.display_name || null, updated_at: now() });
  return d;
}
var STARTER = [
  { name: "cod_confirmation", category: "UTILITY", body: "Hi {{1}}, thank you for your order {{2}} of {{3}} at Putchi! \u{1F49A}\n\nPlease confirm your Cash on Delivery order so we can ship it.", buttons: [{ type: "QUICK_REPLY", text: "Confirm order" }, { type: "QUICK_REPLY", text: "Cancel order" }], examples: ["Priya", "#1042", "\u20B91,499"] },
  { name: "cod_to_prepaid", category: "MARKETING", body: "Hi {{1}}, pay online for your order {{2}} and save \u20B9{{3}}! \u{1F389}\n\nOffer valid for 24 hours. Prepaid orders are dispatched faster.", footer: "Ignore if you prefer Cash on Delivery", buttons: [{ type: "URL", text: "Pay now & save", track: true }], examples: ["Priya", "#1042", "50"] },
  { name: "abandoned_cart_reminder", category: "MARKETING", body: "Hi {{1}}, you left something in your cart \u{1F6CD}\uFE0F\n\n{{2}}\n\nComplete your order before it sells out!", footer: "Reply STOP to unsubscribe", buttons: [{ type: "URL", text: "Complete order", track: true }], examples: ["Priya", "1\xD7 Feeding Kurti"] },
  { name: "order_confirmed", category: "UTILITY", body: "Hi {{1}}, your Putchi order {{2}} is confirmed \u2705\nTotal: {{3}}\n\nWe'll message you when it ships.", buttons: [{ type: "URL", text: "View order", track: true }], examples: ["Priya", "#1042", "\u20B91,499"] },
  { name: "order_shipped", category: "UTILITY", body: "Good news {{1}}! Your order {{2}} has shipped \u{1F69A}\nCourier: {{3}}\nTracking no: {{4}}", buttons: [{ type: "URL", text: "Track order", track: true }], examples: ["Priya", "#1042", "Delhivery", "123456789"] }
];
async function aiTemplate(desc, category) {
  return await ai('You write WhatsApp Business message templates for Putchi (Indian maternity, feeding & baby wear brand). Follow Meta rules: no variable at the very start or end of the body, variables as {{1}} {{2}} in order, body under 600 chars, friendly, 1\u20133 emojis, clear call to action. Marketing needs an opt-out footer. Return JSON {name (snake_case), category (MARKETING|UTILITY), header_text (optional, max 60), body, footer (optional), buttons:[{type:QUICK_REPLY|URL, text, track?:true}], examples:[sample value per variable], variable_map:[e.g. "{first_name}","{trait.last_order_name}"]}.', JSON.stringify({ description: desc, preferred_category: category || "auto" }), 1200);
}
async function aiFaq() {
  const { data: kb } = await admin.from("wa_kb").select("title,content").limit(40);
  if (!kb?.length) throw new Error("Train the AI on your website first (Automation \u2192 AI Agent \u2192 Train).");
  const r = await ai("From this store knowledge, write 8 common customer FAQ auto-replies for WhatsApp. Return JSON {faqs:[{name, keywords:[3-6 short phrases customers type], reply (<= 400 chars, warm)}]}.", JSON.stringify(kb.map((k) => ({ t: k.title, c: k.content.slice(0, 1200) }))), 2500);
  const rows = (r.faqs || []).slice(0, 10).map((f) => ({ name: f.name, keywords: (f.keywords || []).slice(0, 8), match: "contains", action: "text", payload: { text: f.reply }, enabled: false }));
  if (rows.length) await admin.from("wa_auto_replies").insert(rows);
  return rows.length;
}
async function publicApi(path, b) {
  if (path.endsWith("/track/users")) {
    const phone = normPhone(b.phone || b.phoneNumber);
    if (!phone) throw new Error("phone required");
    const ct = await upsertContact(phone, { name: b.name || b.traits?.name, email: b.email || b.traits?.email, traits: b.traits || {}, source: "api" }, b.tags || []);
    return { ok: true, contact_id: ct.id, created: ct._new };
  }
  if (path.endsWith("/track/events")) {
    const phone = normPhone(b.phone || b.phoneNumber);
    if (!phone) throw new Error("phone required");
    const ev = String(b.event || "").trim();
    if (!ev) throw new Error("event required");
    const ct = await upsertContact(phone, { source: "api", traits: b.traits }, []);
    const props = b.props || {};
    const eid = await addEvent(ct.id, ev, props);
    await triggerEvent(ct, ev, props, eid);
    return { ok: true, event_id: eid };
  }
  if (path.endsWith("/message")) {
    const phone = normPhone(b.phone || b.phoneNumber);
    if (!phone) throw new Error("phone required");
    const ct = await upsertContact(phone, { name: b.name, source: "api" }, []);
    if ((b.type || "template") === "template") {
      const t = b.template || {};
      const vm = { header: t.header_values || [], body: t.body_values || t.bodyValues || [], buttons: t.button_values || t.buttonValues || {} };
      const row2 = await sendTemplateTo(ct, t.name, t.language || t.languageCode || null, vm, t.header_media || null, { campaignId: b.campaign_id ? Number(b.campaign_id) : null });
      if (b.campaign_id) await admin.rpc("wa_campaign_bump", { cid: Number(b.campaign_id), d_att: 1, d_sent: 1, d_del: 0, d_read: 0, d_fail: 0, d_rep: 0 });
      return { ok: true, message_id: row2?.id, wamid: row2?.wamid };
    }
    const row = await sendFromApp(ct.id, "text", { text: b.text }, null);
    return { ok: true, message_id: row?.id, wamid: row?.wamid };
  }
  throw new Error("Unknown endpoint. Use /track/users, /track/events or /message");
}
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const u = new URL(req.url);
  const path = u.pathname.replace(/\/+$/, "");
  if (req.method === "GET") {
    const lid = u.searchParams.get("l") || (/\/l\/([A-Za-z0-9]+)$/.exec(path)?.[1] ?? null);
    if (lid) {
      const { data: l } = await admin.from("wa_links").select("*").eq("id", lid).maybeSingle();
      if (!l) return new Response("Link expired", { status: 404 });
      const first = !l.clicks;
      await admin.from("wa_links").update({ clicks: (l.clicks || 0) + 1, ...first ? { first_click_at: now() } : {} }).eq("id", lid);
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
  if (u.searchParams.get("shopify")) {
    if (!await verifyShopify(raw, req.headers.get("x-shopify-hmac-sha256"))) return new Response("bad hmac", { status: 401 });
    const topic = req.headers.get("x-shopify-topic") || "";
    let pb = {};
    try {
      pb = JSON.parse(raw.replace(/\\u0000/g, ""));
    } catch (_) {
    }
    bg(handleShopifyWebhook(topic, pb).catch((e) => console.error("shopify wh", topic, e)));
    return new Response("ok", { status: 200 });
  }
  if (u.searchParams.get("px")) {
    let pb = {};
    try {
      pb = JSON.parse(raw);
    } catch (_) {
    }
    if (raw.length > 4e3) return J({ ok: false }, 413);
    try {
      return J(await pixel(pb));
    } catch (_) {
      return J({ ok: false });
    }
  }
  if (u.searchParams.get("razorpay") || path.endsWith("/razorpay")) {
    const r = await razorpayWebhook(raw, req.headers.get("x-razorpay-signature"));
    return new Response(r.status === 200 ? "ok" : "bad", { status: r.status });
  }
  let b = {};
  try {
    b = JSON.parse(raw || "{}");
  } catch (_) {
  }
  if (b.object === "instagram" || b.object === "page") {
    if (!await verifySig(raw, req.headers.get("x-hub-signature-256"))) return new Response("bad signature", { status: 401 });
    bg(handleSocialWebhook(b).catch((e) => console.error("social wh", e)));
    return new Response("ok", { status: 200 });
  }
  if (b.object === "whatsapp_business_account") {
    if (!await verifySig(raw, req.headers.get("x-hub-signature-256"))) return new Response("bad signature", { status: 401 });
    bg(handleWebhook(b));
    return new Response("ok", { status: 200 });
  }
  if (/\/(track\/users|track\/events|message)$/.test(path)) {
    const apiKey = req.headers.get("x-api-key") || "";
    const want = await secret("wa_api_key");
    if (!want || !apiKey || !safeEq(apiKey, want)) return J({ error: "Invalid API key" }, 401);
    try {
      return J(await publicApi(path, b));
    } catch (e) {
      return J({ error: String(e.message) }, 400);
    }
  }
  try {
    let uid = null, mgr = false;
    const cron = req.headers.get("x-cron-key");
    if (cron) {
      if (cron !== await secret("cron_key")) return J({ error: "bad key" }, 401);
      mgr = true;
    } else {
      const tok = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
      const { data: ud } = await admin.auth.getUser(tok);
      if (!ud?.user) return J({ error: "Please sign in again" }, 401);
      const { data: me } = await admin.from("profiles").select("role,active,modules").eq("id", ud.user.id).single();
      mgr = !!me?.active && (me.role === "admin" || me.role === "founder");
      const ok = mgr || !!me?.active && ((me.modules || []).includes("whatsapp") || (me.modules || []).includes("support"));
      if (!ok) return J({ error: "Not allowed" }, 403);
      uid = ud.user.id;
    }
    const act = String(b.action || "");
    const needMgr = () => {
      if (!mgr) throw new Error("Only founders and admins can do this");
    };
    if (act === "simulate") {
      needMgr();
      const { SIM_PHONE: SIM_PHONE2 } = await Promise.resolve().then(() => (init_core(), core_exports));
      const { data: ex } = await admin.from("wa_contacts").select("id").eq("phone", SIM_PHONE2).maybeSingle();
      if (b.reset && ex) {
        await admin.from("wa_contacts").delete().eq("id", ex.id);
      }
      if (b.reset) return J({ ok: true });
      if (!ex) await admin.from("wa_contacts").insert({ phone: SIM_PHONE2, name: "Simulator", tags: ["test"], source: "manual" });
      if (b.start_workflow) {
        const { data: sc } = await admin.from("wa_contacts").select("*").eq("phone", SIM_PHONE2).single();
        await admin.from("wa_contacts").update({ bot_paused_until: null, last_inbound_at: now() }).eq("id", sc.id);
        await startWorkflow({ ...sc, bot_paused_until: null }, Number(b.start_workflow), { order_id: "TEST1042", order_name: "#1042", _event: { order_name: "#1042", total: 1499, items: "1\xD7 Feeding Kurti", cod: true } });
        return J({ ok: true, contact_id: sc.id });
      }
      const m = { from: SIM_PHONE2.replace("+", ""), id: "sim.in." + randId(12), timestamp: String(Math.floor(Date.now() / 1e3)) };
      if (b.reply_id) {
        m.type = "interactive";
        m.interactive = { type: String(b.reply_id).includes(":") && b.list ? "list_reply" : "button_reply", [b.list ? "list_reply" : "button_reply"]: { id: b.reply_id, title: b.text || "" } };
      } else if (b.button) {
        m.type = "button";
        m.button = { text: b.text, payload: b.text };
        if (b.context) m.context = { id: b.context };
      } else {
        m.type = "text";
        m.text = { body: String(b.text || "") };
      }
      await handleInbound(m, [{ wa_id: m.from, profile: { name: "Simulator" } }]);
      const { data: ct } = await admin.from("wa_contacts").select("id").eq("phone", SIM_PHONE2).single();
      return J({ ok: true, contact_id: ct?.id });
    }
    if (act === "tick") {
      if (!cron) return J({ error: "cron only" }, 403);
      await tick();
      bg(pollSocial().catch((e) => console.error("social poll", e)));
      return J({ ok: true });
    }
    if (act === "social_media") {
      return J({ ok: true, items: await socialMedia(b.channel === "facebook" ? "facebook" : "instagram") });
    }
    if (act === "social_poll") {
      needMgr();
      return J({ ok: true, ...await pollSocial(true) });
    }
    if (act === "shop_poll") {
      needMgr();
      return J({ ok: true, ...await shopPoll() });
    }
    if (act === "shop_sync") {
      needMgr();
      const self = async (body) => {
        const k = await secret("cron_key");
        try {
          await fetch(HUB, { method: "POST", headers: { "Content-Type": "application/json", "x-cron-key": k || "" }, body: JSON.stringify(body), signal: AbortSignal.timeout(8e3) });
        } catch (_) {
        }
      };
      const cur0 = JSON.parse(await setting("wa_sync_status", "{}") || "{}");
      if (b.resume) {
        b.step = cur0.step === "orders" ? "orders" : "customers";
        b.cursor = cur0.cursor || null;
        b.chain = 1;
        b.run = cur0.run || null;
      }
      if (!b.step) {
        if (cur0.state === "running" && Date.now() - new Date(cur0.at || 0).getTime() < 5 * 6e4 && !b.force) return J({ ok: true, already: true, status: cur0 });
        b.run = crypto.randomUUID();
        await put("wa_sync_status", JSON.stringify({ state: "running", step: b.from_step === "customers" ? "customers" : "orders", orders: 0, customers: 0, at: now(), run: b.run, q: b.q ? String(b.q).slice(0, 200) : void 0 }));
        await admin.from("app_settings").delete().eq("key", "wa_import_min");
      }
      const run = b.run || null;
      const selfR = (body) => self({ ...body, run });
      bg(syncAll(String(b.step || (b.from_step === "customers" ? "customers" : "orders")), b.cursor || null, Number(b.chain) || 0, selfR, run).catch(async (e) => {
        const c = JSON.parse(await setting("wa_sync_status", "{}") || "{}");
        await put("wa_sync_status", JSON.stringify({ ...c, state: "error", error: String(e.message).slice(0, 300), at: now() }));
      }));
      return J({ ok: true, background: true });
    }
    if (act === "social_setup") {
      needMgr();
      return J({ ok: true, ...await socialSetup() });
    }
    if (act === "shop_webhooks") {
      needMgr();
      return J({ ok: true, results: await registerWebhooks() });
    }
    if (act === "shop_scopes") {
      return J({ ok: true, scopes: await scopes() });
    }
    if (act === "daily") {
      if (!cron) return J({ error: "cron only" }, 403);
      return J({ ok: true, date_jobs: await dailyDateCampaigns() });
    }
    if (act === "recompute") {
      needMgr();
      const ids = (b.ids || []).map(Number);
      if (ids.length) await recompute(ids);
      else await admin.rpc("wa_recompute_all");
      return J({ ok: true });
    }
    if (act === "set_field") {
      const cid = Number(b.contact_id);
      const key = String(b.key || "").toLowerCase().replace(/[^a-z0-9_]/g, "_");
      if (!cid || !key) throw new Error("Missing field");
      const ct = await contactById(cid);
      const old = ct?.traits?.[key];
      const val = b.value === "" ? null : b.value;
      const traits = { ...ct?.traits || {} };
      if (val == null) delete traits[key];
      else traits[key] = val;
      await admin.from("wa_contacts").update({ traits, updated_at: now() }).eq("id", cid);
      if (String(old ?? "") !== String(val ?? "")) {
        const eid = await addEvent(cid, "field_updated", { field: key, old_value: old ?? null, new_value: val });
        await triggerEvent({ ...ct, traits }, "field_updated", { field: key, old_value: old ?? null, new_value: val }, eid);
      }
      return J({ ok: true });
    }
    if (act === "report") {
      const kind = String(b.kind || "summary");
      const from = b.from || new Date(Date.now() - 30 * 864e5).toISOString();
      const to = b.to || now();
      const { data: rep } = await admin.from("wa_reports").insert({ kind, params: { from, to, filters: b.filters || {} }, created_by: uid }).select("id").single();
      bg((async () => {
        try {
          const esc2 = (v) => {
            const x = v == null ? "" : String(v);
            return /[",\n]/.test(x) ? '"' + x.replace(/"/g, '""') + '"' : x;
          };
          const rows = [];
          const f = b.filters || {};
          let cq = admin.from("wa_campaigns").select("*").gte("created_at", from).lte("created_at", to);
          if (f.campaign_id) cq = cq.eq("id", Number(f.campaign_id));
          if (f.status) cq = cq.eq("status", f.status);
          if (f.kind) cq = cq.eq("kind", f.kind);
          if (f.created_by) cq = cq.eq("created_by", f.created_by);
          const { data: camps } = await cq;
          const { data: ppl } = await admin.from("profiles").select("id,name");
          const pn = (id) => (ppl || []).find((p) => p.id === id)?.name || "";
          if (kind === "summary") {
            rows.push(["Campaign", "Type", "Template", "Status", "Created by", "Set live", "Attempted", "Sent", "Delivered", "Delivered %", "Read", "Read %", "Replied", "Replied %", "Failed", "Clicks", "Orders", "Revenue"]);
            for (const c of camps || []) rows.push([c.name, c.kind, c.template_name, c.status, pn(c.created_by), c.started_at, c.attempted, c.sent, c.delivered, c.sent ? Math.round(c.delivered * 100 / c.sent) : "", c.read, c.delivered ? Math.round(c.read * 100 / c.delivered) : "", c.replied, c.delivered ? Math.round(c.replied * 100 / c.delivered) : "", c.failed, c.clicks, c.orders, c.revenue]);
          } else if (kind === "detailed") {
            rows.push(["Campaign", "Phone", "Name", "Template", "Status", "Error code", "Error", "Sent at", "Status at", "Replied", "Clicked", "Converted"]);
            const ids = (camps || []).map((c) => c.id);
            for (let i = 0; i < ids.length; i++) {
              let off = 0;
              while (true) {
                const { data: ms } = await admin.from("wa_messages").select("contact_id,template_name,status,error,error_code,created_at,status_at,payload").eq("campaign_id", ids[i]).order("id").range(off, off + 999);
                if (!ms?.length) break;
                const { data: cs } = await admin.from("wa_contacts").select("id,phone,name").in("id", [...new Set(ms.map((m) => m.contact_id))]);
                const cm = new Map((cs || []).map((c) => [c.id, c]));
                for (const m of ms) {
                  const c = cm.get(m.contact_id) || {};
                  rows.push([(camps || [])[i].name, c.phone, c.name, m.template_name, m.status, m.error_code, m.error, m.created_at, m.status_at, m.payload?.replied ? "yes" : "", "", m.payload?.converted ? "yes" : ""]);
                }
                off += 1e3;
                if (ms.length < 1e3 || rows.length > 2e5) break;
              }
            }
          } else {
            rows.push(["Date", "Phone", "Name", "Ad headline", "Ad ID", "Source URL", "CTWA clid", "Ordered after (7d)", "Order value"]);
            const { data: ev } = await admin.from("wa_events").select("contact_id,props,created_at").eq("name", "ctwa_notification").gte("created_at", from).lte("created_at", to).limit(2e4);
            const cids = [...new Set((ev || []).map((e) => e.contact_id))];
            const { data: cs } = cids.length ? await admin.from("wa_contacts").select("id,phone,name").in("id", cids) : { data: [] };
            const { data: os } = cids.length ? await admin.from("shop_orders").select("contact_id,total,created_at").in("contact_id", cids).is("cancelled_at", null) : { data: [] };
            for (const e of ev || []) {
              const c = (cs || []).find((x) => x.id === e.contact_id) || {};
              const od = (os || []).filter((o) => o.contact_id === e.contact_id && o.created_at >= e.created_at && new Date(o.created_at).getTime() - new Date(e.created_at).getTime() < 7 * 864e5);
              rows.push([e.created_at, c.phone, c.name, e.props?.headline, e.props?.ad_id, e.props?.source_url, e.props?.ctwa_clid, od.length ? "yes" : "", od.reduce((a, o) => a + Number(o.total || 0), 0) || ""]);
            }
          }
          const csv = "\uFEFF" + rows.map((r) => r.map(esc2).join(",")).join("\n");
          const path2 = `reports/${rep.id}-${kind}.csv`;
          await admin.storage.from("wa-media").upload(path2, new TextEncoder().encode(csv), { contentType: "text/csv", upsert: true });
          await admin.from("wa_reports").update({ status: "done", path: path2, rows: rows.length - 1 }).eq("id", rep.id);
        } catch (e) {
          await admin.from("wa_reports").update({ status: "error", error: String(e.message).slice(0, 300) }).eq("id", rep.id);
        }
      })());
      return J({ ok: true, id: rep.id });
    }
    if (act === "status") {
      const c = await cfg(true);
      const ph = await graph(`${c.phone}?fields=display_phone_number,verified_name,quality_rating,messaging_limit_tier,code_verification_status,name_status,throughput,platform_type`, c.token);
      let waba = null;
      if (c.waba) {
        try {
          waba = await graph(`${c.waba}?fields=name,account_review_status,business_verification_status`, c.token);
        } catch (e) {
          waba = { error: String(e.message) };
        }
      }
      return J({ ok: true, phone: ph, waba, webhook: HUB });
    }
    if (act === "subscribe") {
      needMgr();
      const c = await cfg(true);
      if (!c.waba) throw new Error("Add the WhatsApp Business Account ID first");
      await graph(`${c.waba}/subscribed_apps`, c.token, { method: "POST" });
      return J({ ok: true });
    }
    if (act === "send_text") return J({ ok: true, message: await sendFromApp(Number(b.contact_id), "text", b, uid) });
    if (act === "send_media") return J({ ok: true, message: await sendFromApp(Number(b.contact_id), "media", b, uid) });
    if (act === "send_template") return J({ ok: true, message: await sendFromApp(Number(b.contact_id), "template", b, uid) });
    if (act === "send_menu") {
      const ct = await contactById(Number(b.contact_id));
      await sendMenu(ct);
      return J({ ok: true });
    }
    if (act === "start_workflow") {
      const ct = await contactById(Number(b.contact_id));
      if (!ct) throw new Error("Contact not found");
      await admin.from("wa_contacts").update({ bot_paused_until: null }).eq("id", ct.id);
      ct.bot_paused_until = null;
      await startWorkflow(ct, Number(b.workflow_id), b.vars || {});
      return J({ ok: true });
    }
    if (act === "resume_bot") {
      await admin.from("wa_contacts").update({ bot_paused_until: null }).eq("id", Number(b.contact_id));
      return J({ ok: true });
    }
    if (act === "start_chat") {
      const phone = normPhone(b.phone);
      if (!phone) throw new Error("Enter a valid phone number");
      const ct = await upsertContact(phone, { name: b.name || null, source: "manual" }, []);
      if (b.template) await sendTemplateTo(ct, b.template, b.lang, b.var_map, b.header_media, { uid });
      return J({ ok: true, id: ct.id });
    }
    if (act === "close_chat") {
      const cid = Number(b.contact_id);
      const ct = await contactById(cid);
      const reopen = !!b.reopen;
      await admin.from("wa_contacts").update({ status: reopen ? "open" : "closed" }).eq("id", cid);
      if (!reopen) {
        await admin.from("wa_convs").update({ closed_at: now(), closed_by: uid }).eq("contact_id", cid).is("closed_at", null);
        try {
          await sendCsat(ct);
        } catch (_) {
        }
      }
      return J({ ok: true });
    }
    if (act === "mark_read") {
      const cid = Number(b.contact_id);
      await admin.from("wa_contacts").update({ unread: 0 }).eq("id", cid);
      try {
        const { data: li } = await admin.from("wa_messages").select("wamid,created_at").eq("contact_id", cid).eq("direction", "in").order("id", { ascending: false }).limit(1);
        const w = li?.[0];
        if (w?.wamid && Date.now() - new Date(w.created_at).getTime() < 30 * 864e5) {
          const c = await cfg(true);
          await graph(`${c.phone}/messages`, c.token, { method: "POST", body: JSON.stringify({ messaging_product: "whatsapp", status: "read", message_id: w.wamid }) });
        }
      } catch (_) {
      }
      return J({ ok: true });
    }
    if (act === "sync_templates") return J({ ok: true, count: await syncTemplates() });
    if (act === "create_template") {
      needMgr();
      return J({ ok: true, template: await createTemplate(b) });
    }
    if (act === "seed_templates") {
      needMgr();
      const out = [];
      for (const t of STARTER) {
        try {
          await createTemplate({ ...t, language: "en" });
          out.push({ name: t.name, ok: true });
        } catch (e) {
          out.push({ name: t.name, error: String(e.message) });
        }
      }
      return J({ ok: true, results: out });
    }
    if (act === "delete_template") {
      needMgr();
      const c = await cfg(true);
      try {
        await graph(`${c.waba}/message_templates?name=${encodeURIComponent(String(b.name || ""))}`, c.token, { method: "DELETE" });
      } catch (e) {
        if (!/not found|does not exist/i.test(String(e.message))) throw e;
      }
      await admin.from("wa_templates").update({ status: "DELETED", deleted_at: now() }).eq("name", String(b.name || ""));
      return J({ ok: true });
    }
    if (act === "restore_template") {
      needMgr();
      const { data: t } = await admin.from("wa_templates").select("*").eq("id", String(b.id)).single();
      if (!t) throw new Error("Not found");
      const nm = String(b.name || t.name + "_v2");
      const c = await cfg(true);
      const comps = (t.components || []).map((x) => x.type === "HEADER" && ["IMAGE", "VIDEO", "DOCUMENT"].includes(x.format) ? { ...x } : x);
      const d = await graph(`${c.waba}/message_templates`, c.token, { method: "POST", body: JSON.stringify({ name: nm, language: t.language, category: t.category, allow_category_change: true, components: comps }) });
      await admin.from("wa_templates").upsert({ id: String(d.id), name: nm, language: t.language, category: d.category || t.category, status: d.status || "PENDING", components: comps, created_by: uid, updated_at: now() });
      return J({ ok: true });
    }
    if (act === "meta_upload") {
      needMgr();
      return J({ ok: true, handle: await metaUpload(String(b.path || "")) });
    }
    if (act === "ai_template") {
      return J({ ok: true, draft: await aiTemplate(String(b.description || ""), String(b.category || "")) });
    }
    if (act === "ai_faq") {
      needMgr();
      return J({ ok: true, count: await aiFaq() });
    }
    if (act === "kb_crawl") {
      needMgr();
      const url = String(b.url || await setting("wa_store_url", "https://putchi.in"));
      bg((async () => {
        await put("wa_kb_status", JSON.stringify({ state: "running", at: now() }));
        try {
          const r = await kbCrawl(url, Number(b.max) || 25);
          await put("wa_kb_status", JSON.stringify({ state: "done", ...r, at: now() }));
        } catch (e) {
          await put("wa_kb_status", JSON.stringify({ state: "error", error: String(e.message), at: now() }));
        }
      })());
      return J({ ok: true, background: true });
    }
    if (act === "kb_add") {
      needMgr();
      const n = await kbIngest([{ title: String(b.title || "Note"), content: String(b.content || ""), source: "doc" }]);
      return J({ ok: true, chunks: n });
    }
    if (act === "kb_products") {
      needMgr();
      const { data: ps } = await admin.from("shop_products").select("title,variant,price,mrp,ptype,tags,stock").eq("active", true).limit(3e3);
      const by = /* @__PURE__ */ new Map();
      for (const p of ps || []) {
        const e = by.get(p.title) || { title: p.title, type: p.ptype, tags: p.tags, prices: /* @__PURE__ */ new Set(), sizes: /* @__PURE__ */ new Set(), stock: 0 };
        e.prices.add(p.price);
        if (p.variant) e.sizes.add(p.variant);
        e.stock += Math.max(0, Number(p.stock || 0));
        by.set(p.title, e);
      }
      const items = [...by.values()].map((e) => ({ title: "Product: " + e.title, content: `${e.title}. Type: ${e.type || ""}. Price: \u20B9${[...e.prices].join("/\u20B9")}. Options: ${[...e.sizes].slice(0, 15).join(", ")}. ${e.stock > 0 ? "In stock" : "Check stock"}. Tags: ${e.tags || ""}`, source: "products" }));
      await admin.from("wa_kb").delete().eq("source", "products");
      return J({ ok: true, chunks: await kbIngest(items.slice(0, 380)) });
    }
    if (act === "csv_import") {
      needMgr();
      const rows = (b.rows || []).slice(0, 5e3);
      const tag = String(b.tag || "").trim();
      let added = 0, updated = 0, bad = 0;
      for (const r of rows) {
        const phone = normPhone(r.phone);
        if (!phone) {
          bad++;
          continue;
        }
        const tr = {};
        for (const [k, v] of Object.entries(r.traits || {})) if (v !== "" && v != null) tr[String(k).toLowerCase().replace(/[^a-z0-9_]+/g, "_")] = v;
        const ct = await upsertContact(phone, { name: r.name || null, email: r.email || null, traits: tr, source: "csv" }, [...r.tags || [], ...tag ? [tag] : []]);
        if (ct._new) added++;
        else updated++;
        if (b.opted === false) await admin.from("wa_contacts").update({ opted: false }).eq("id", ct.id);
      }
      return J({ ok: true, added, updated, bad });
    }
    if (act === "bulk") {
      const ids = (b.ids || []).map(Number).filter(Boolean).slice(0, 1e4);
      if (!ids.length) throw new Error("Nothing selected");
      if (b.op === "delete") {
        needMgr();
        for (let i = 0; i < ids.length; i += 500) await admin.from("wa_contacts").delete().in("id", ids.slice(i, i + 500));
        return J({ ok: true, n: ids.length });
      }
      if (b.op === "opt_out" || b.op === "opt_in") {
        for (let i = 0; i < ids.length; i += 500) await admin.from("wa_contacts").update({ opted: b.op === "opt_in", opted_out_at: b.op === "opt_out" ? now() : null }).in("id", ids.slice(i, i + 500));
        return J({ ok: true });
      }
      if (b.op === "assign") {
        for (let i = 0; i < ids.length; i += 500) await admin.from("wa_contacts").update({ assignee: b.user || null }).in("id", ids.slice(i, i + 500));
        return J({ ok: true });
      }
      const tag = String(b.tag || "").trim();
      if (!tag) throw new Error("Enter a tag");
      let n = 0;
      for (let i = 0; i < ids.length; i += 500) {
        const { data: cs } = await admin.from("wa_contacts").select("id,tags").in("id", ids.slice(i, i + 500));
        for (const c of cs || []) {
          const tags = b.op === "remove_tag" ? (c.tags || []).filter((t) => t !== tag) : [.../* @__PURE__ */ new Set([...c.tags || [], tag])];
          await admin.from("wa_contacts").update({ tags }).eq("id", c.id);
          n++;
        }
      }
      return J({ ok: true, n });
    }
    if (act === "profile_get") {
      const c = await cfg(true);
      const d = await graph(`${c.phone}/whatsapp_business_profile?fields=about,address,description,email,profile_picture_url,websites,vertical`, c.token);
      return J({ ok: true, profile: d.data?.[0] || {} });
    }
    if (act === "profile_set") {
      needMgr();
      const c = await cfg(true);
      const p = { messaging_product: "whatsapp" };
      for (const k of ["about", "address", "description", "email", "vertical"]) if (b[k] != null) p[k] = String(b[k]);
      if (b.websites) p.websites = b.websites.filter(Boolean).slice(0, 2);
      if (b.photo_path) p.profile_picture_handle = await metaUpload(String(b.photo_path));
      await graph(`${c.phone}/whatsapp_business_profile`, c.token, { method: "POST", body: JSON.stringify(p) });
      return J({ ok: true });
    }
    if (act === "api_key") {
      needMgr();
      let k = await secret("wa_api_key");
      if (!k || b.rotate) {
        k = "pk_" + randId(32);
        await admin.from("app_secrets").upsert({ key: "wa_api_key", value: k });
      }
      return J({ ok: true, key: k, base: HUB });
    }
    if (act === "test_webhook") {
      needMgr();
      await emit("test", { hello: "from Putchi", at: now() });
      return J({ ok: true });
    }
    if (act === "set_payments") {
      needMgr();
      for (const k of ["razorpay_key_id", "razorpay_key_secret", "razorpay_webhook_secret", "wa_app_id"]) if (b[k] != null) {
        const v = String(b[k]).trim();
        if (v) await admin.from("app_secrets").upsert({ key: k, value: v });
      }
      return J({ ok: true });
    }
    if (act === "payments_status") {
      return J({ ok: true, razorpay: !!await secret("razorpay_key_id") && !!await secret("razorpay_key_secret"), webhook: !!await secret("razorpay_webhook_secret"), app_id: !!await secret("wa_app_id"), hook_url: HUB + "?razorpay=1" });
    }
    if (act === "shopify_collections") {
      const { data } = await admin.from("shop_product_meta").select("collections");
      const m = {};
      (data || []).forEach((r) => (r.collections || []).forEach((c) => m[c] = (m[c] || 0) + 1));
      return J({ ok: true, collections: Object.entries(m).sort((a, b2) => b2[1] - a[1]).map(([title, n]) => ({ title, n })) });
    }
    if (act === "campaign_start") {
      needMgr();
      const id = Number(b.id);
      const { data: cp } = await admin.from("wa_campaigns").select("*").eq("id", id).single();
      if (!cp) throw new Error("Campaign not found");
      if (cp.kind !== "one_time") {
        if (!cp.template_name && !cp.action?.workflow_id) throw new Error("Pick a template or workflow");
        await admin.from("wa_campaigns").update({ status: "live", started_at: cp.started_at || now(), error: null }).eq("id", id);
        if (cp.kind === "ongoing") await put("wa_events_on", "1");
        return J({ ok: true });
      }
      const { data: tpl } = await admin.from("wa_templates").select("status").eq("name", cp.template_name).limit(1);
      if (!tpl?.[0] || tpl[0].status !== "APPROVED") throw new Error("Pick an approved template");
      if (b.at) {
        await admin.from("wa_campaigns").update({ status: "scheduled", scheduled_at: b.at, error: null }).eq("id", id);
        return J({ ok: true, scheduled: b.at });
      }
      await admin.from("wa_campaigns").update({ status: "sending", started_at: cp.started_at || now(), error: null }).eq("id", id);
      bg(campaignRun(id, Date.now() + 12e4));
      return J({ ok: true });
    }
    if (act === "campaign_test") {
      needMgr();
      const { data: cp } = await admin.from("wa_campaigns").select("*").eq("id", Number(b.id)).single();
      if (!cp) throw new Error("Campaign not found");
      const phone = normPhone(b.phone);
      if (!phone) throw new Error("Enter a valid phone number");
      const ct = await upsertContact(phone, { source: "manual" }, ["test"]);
      const store = await setting("wa_store_url", "https://putchi.in");
      const ev = { order_name: "#1042", order_id: "1042", total: 1499, items: "1\xD7 Feeding Kurti", checkout_url: store, status_url: store, tracking_url: store, tracking_number: "TEST123", carrier: "Delhivery", discount: 50, payment_link: store, value: 1499 };
      if (!cp.template_name) throw new Error("This campaign runs a workflow; test it from the workflow screen");
      return J({ ok: true, message: await sendTemplateTo(ct, cp.template_name, cp.template_lang, cp.var_map, cp.header_media, { uid, ctx: { event: ev }, force: true }) });
    }
    if (act === "import_contacts") {
      needMgr();
      if (!cron) {
        await put("wa_import_status", JSON.stringify({ state: "running", orders: 0, at: now() }));
        await admin.from("app_settings").delete().eq("key", "wa_import_min");
      }
      bg(importShopify(b.cursor || null, Number(b.chain) || 0).catch(async (e) => {
        await put("wa_import_status", JSON.stringify({ state: "error", error: String(e.message).slice(0, 300), at: now() }));
      }));
      return J({ ok: true, background: true });
    }
    if (act === "import_local") {
      needMgr();
      const { data, error } = await admin.rpc("wa_import_local");
      if (error) throw new Error(error.message);
      return J({ ok: true, ...data });
    }
    return J({ error: "unknown action" }, 400);
  } catch (e) {
    return J({ error: String(e.message || e) }, 400);
  }
});
