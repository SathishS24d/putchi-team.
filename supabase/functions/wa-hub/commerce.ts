// deno-lint-ignore-file no-explicit-any
// Commerce: Shopify event polling, collection menus, WhatsApp carts, Razorpay, COD → prepaid.
import { admin, addEvent, bump, contactById, fill, gql, hmacHex, normPhone, notify, now, put, razorpayLink, safeEq, secret, sendBot, sendTemplateTo, setting, settingJ, shop, shopifyOrderAction, upsertContact, waUsers, gid } from "./core.ts";
import { triggerEvent } from "./engine.ts";

const COM_DEF = { menu_on: false, menu_keywords: ["shop", "menu", "catalog", "collections"], menu_text: "Hi {first_name}! 🛍️ Pick a collection to browse:", menu_button: "Collections", collections: [], catalog_id: "", retailer_format: "{variant_id}", cart_on: true, cod_prepaid: { on: false, discount_type: "flat", value: 50, min_order: 0, expiry_hours: 24, template: "cod_to_prepaid", lang: "en" } };
export const getCom = () => settingJ("wa_commerce", COM_DEF);

// ---------------- Shopify polling → events ----------------
const QORD = `query($q:String!){ orders(first:50, sortKey:CREATED_AT, query:$q){ nodes{ id name createdAt test cancelledAt displayFinancialStatus paymentGatewayNames statusPageUrl currentTotalPriceSet{shopMoney{amount}} CUST shippingAddress{ name phone city } billingAddress{ phone } lineItems(first:10){ nodes{ title quantity } } } } }`;
const QORD_FULL = QORD.replace("CUST", "email customer{ firstName lastName email phone }");
const QORD_MIN = QORD.replace("CUST ", "");
const QSHIP = `query($q:String!){ orders(first:50, sortKey:UPDATED_AT, reverse:true, query:$q){ nodes{ id name shippingAddress{ name phone } billingAddress{ phone } fulfillments(first:5){ createdAt status trackingInfo(first:1){ number url company } } } } }`;
const QAC = `query($q:String!){ abandonedCheckouts(first:50, sortKey:CREATED_AT, reverse:true, query:$q){ nodes{ id createdAt completedAt abandonedCheckoutUrl totalPriceSet{ shopMoney{ amount } } shippingAddress{ name phone } billingAddress{ phone } lineItems(first:6){ nodes{ title quantity } } } } }`;
async function seen(name: string, key: string, val: string) { const { data } = await admin.from("wa_events").select("id").eq("name", name).eq(`props->>${key}`, val).limit(1); return !!data?.length; }
export async function shopPoll() {
  const { shop: s, token } = await shop();
  const last = await setting("wa_poll_at", "");
  const since = new Date((last ? new Date(last).getTime() : Date.now() - 30 * 60000) - 15 * 60000).toISOString();
  const started = now(); const out: any = { orders: 0, shipped: 0, abandoned: 0 };
  // orders
  let data: any; const minimal = (await setting("wa_import_min")) === "1";
  try { data = await gql(s, token, minimal ? QORD_MIN : QORD_FULL, { q: `created_at:>'${since}'` }); }
  catch (_) { data = await gql(s, token, QORD_MIN, { q: `created_at:>'${since}'` }); }
  for (const o of data.orders.nodes) {
    if (o.test || o.cancelledAt) continue;
    const oid = String(o.id).split("/").pop()!; if (await seen("order_placed", "order_id", oid)) continue;
    const cu = o.customer || {}, sh = o.shippingAddress || {};
    const phone = normPhone(sh.phone || cu.phone || o.billingAddress?.phone); if (!phone) continue;
    const total = Number(o.currentTotalPriceSet?.shopMoney?.amount || 0);
    const cod = (o.paymentGatewayNames || []).some((g: string) => /cash on delivery|\bcod\b|cash_on_delivery/i.test(g));
    const name = [cu.firstName, cu.lastName].filter(Boolean).join(" ") || sh.name || null;
    const { data: ex } = await admin.from("wa_contacts").select("traits").eq("phone", phone).maybeSingle();
    const tr = ex?.traits || {};
    const ct = await upsertContact(phone, { name, email: o.email || cu.email, source: "shopify", traits: { total_orders_count: Number(tr.total_orders_count || 0) + 1, total_spent: Math.round((Number(tr.total_spent || 0) + total) * 100) / 100, last_order_name: o.name, last_order_id: oid, last_order_at: o.createdAt, city: sh.city || tr.city || null }, remove_tags: ["abandoned-cart"] }, ["shopify-customer"]);
    const props = { order_id: oid, order_name: o.name, total, cod, payment: o.displayFinancialStatus, items: (o.lineItems?.nodes || []).map((l: any) => l.quantity + "× " + l.title).join(", ").slice(0, 300), status_url: o.statusPageUrl, at: o.createdAt };
    const eid = await addEvent(ct.id, "order_placed", props);
    await attribute(ct.id, total);
    await triggerEvent(ct, "order_placed", props, eid);
    if (cod) {
      const e2 = await addEvent(ct.id, "cod_order_placed", props);
      await triggerEvent(ct, "cod_order_placed", props, e2);
      const com = await getCom();
      if (com.cod_prepaid?.on && total >= Number(com.cod_prepaid.min_order || 0)) await admin.from("wa_jobs").insert({ kind: "cod_prepaid", run_at: new Date(Date.now() + 2 * 60000).toISOString(), payload: { contact_id: ct.id, order_id: oid, order_name: o.name, total }, dedupe: "cod:" + oid }).then(() => {}, () => {});
    }
    out.orders++;
  }
  // shipped
  try {
    const d2 = await gql(s, token, QSHIP, { q: `updated_at:>'${since}' fulfillment_status:shipped` });
    for (const o of d2.orders.nodes) {
      const f = (o.fulfillments || []).filter((x: any) => x.createdAt >= since).sort((a: any, b: any) => b.createdAt.localeCompare(a.createdAt))[0]; if (!f) continue;
      const oid = String(o.id).split("/").pop()!; if (await seen("order_shipped", "order_id", oid)) continue;
      const phone = normPhone(o.shippingAddress?.phone || o.billingAddress?.phone); if (!phone) continue;
      const ct = await upsertContact(phone, { name: o.shippingAddress?.name, source: "shopify" }, ["shopify-customer"]);
      const ti = f.trackingInfo?.[0] || {};
      const props = { order_id: oid, order_name: o.name, tracking_number: ti.number || "", tracking_url: ti.url || "", carrier: ti.company || "", at: f.createdAt };
      const eid = await addEvent(ct.id, "order_shipped", props); await triggerEvent(ct, "order_shipped", props, eid); out.shipped++;
    }
  } catch (e) { out.ship_error = String((e as Error).message).slice(0, 120); }
  // abandoned checkouts
  try {
    const d3 = await gql(s, token, QAC, { q: `created_at:>'${new Date(Date.now() - 6 * 3600e3).toISOString()}'` });
    for (const c of d3.abandonedCheckouts.nodes) {
      if (c.completedAt) continue;
      const cid = String(c.id).split("/").pop()!; if (await seen("checkout_abandoned", "checkout_id", cid)) continue;
      const phone = normPhone(c.shippingAddress?.phone || c.billingAddress?.phone); if (!phone) continue;
      const value = Number(c.totalPriceSet?.shopMoney?.amount || 0);
      const items = (c.lineItems?.nodes || []).map((l: any) => l.quantity + "× " + l.title).join(", ").slice(0, 300);
      const ct = await upsertContact(phone, { name: c.shippingAddress?.name, source: "abandoned", traits: { cart_value: value, cart_items: items, checkout_url: c.abandonedCheckoutUrl, cart_at: c.createdAt } }, ["abandoned-cart"]);
      const props = { checkout_id: cid, checkout_url: c.abandonedCheckoutUrl, value, items, at: c.createdAt };
      const eid = await addEvent(ct.id, "checkout_abandoned", props); await triggerEvent(ct, "checkout_abandoned", props, eid); out.abandoned++;
    }
  } catch (e) { out.ac_error = String((e as Error).message).slice(0, 120); }
  await put("wa_poll_at", started); await put("wa_poll_last", JSON.stringify({ ...out, at: started }));
  return out;
}
// attribute an order to the latest campaign message (within that campaign's window)
async function attribute(contactId: number, total: number) {
  const { data: m } = await admin.from("wa_messages").select("id,campaign_id,created_at,payload,status").eq("contact_id", contactId).not("campaign_id", "is", null).neq("status", "failed").order("id", { ascending: false }).limit(1);
  const msg = m?.[0]; if (!msg) return;
  const { data: c } = await admin.from("wa_campaigns").select("conv_days").eq("id", msg.campaign_id).single();
  if (Date.now() - new Date(msg.created_at).getTime() > (Number(c?.conv_days) || 3) * 864e5) return;
  await admin.rpc("wa_campaign_conv", { cid: msg.campaign_id, rev: total });
  await admin.from("wa_messages").update({ payload: { ...(msg.payload || {}), converted: (msg.payload?.converted || 0) + 1 } }).eq("id", msg.id);
}

// ---------------- inbound commerce ----------------
function retailerToVariant(rid: string) { const m = /(\d+)\D*$/.exec(String(rid)); return m ? m[1] : null; }
export async function handleCommerceInbound(ct: any, x: any, m: any): Promise<boolean> {
  const com = await getCom();
  const text = String(x.body || "").trim().toLowerCase();
  const rid = m.interactive?.list_reply?.id || m.interactive?.button_reply?.id || "";
  // collections menu
  if (com.menu_on && (com.collections || []).length && text && (com.menu_keywords || []).some((k: string) => k && text === k.toLowerCase())) { await sendMenu(ct, com); return true; }
  if (rid.startsWith("col:")) { await sendCollection(ct, com, Number(rid.slice(4))); return true; }
  // cart from catalog
  if (x.type === "order" && com.cart_on !== false) {
    const items = (m.order?.product_items || []).map((p: any) => ({ retailer_id: p.product_retailer_id, quantity: Number(p.quantity) || 1, price: Number(p.item_price) || 0, currency: p.currency }));
    const total = items.reduce((a: number, b: any) => a + b.price * b.quantity, 0);
    // fill product titles
    const vids = items.map((i: any) => retailerToVariant(i.retailer_id)).filter(Boolean);
    if (vids.length) { const { data: ps } = await admin.from("shop_products").select("variant_id,title,variant").in("variant_id", vids); for (const i of items) { const p = (ps || []).find((q: any) => q.variant_id === retailerToVariant(i.retailer_id)); if (p) i.title = p.title + (p.variant ? " (" + p.variant + ")" : ""); } }
    const { data: o } = await admin.from("wa_orders").insert({ contact_id: ct.id, wamid: m.id, catalog_id: m.order?.catalog_id || null, items, total, status: "awaiting_address", note: m.order?.text || null }).select("id").single();
    await addEvent(ct.id, "cart_received", { order_id: o?.id, total, items: items.length });
    await sendBot(ct, { type: "text", text: { body: `Thanks ${fill("{first_name}", ct)}! 🛒 Got your cart of ${items.reduce((a: number, b: any) => a + b.quantity, 0)} item(s), total ₹${total.toLocaleString("en-IN")}.\n\nPlease reply with your full delivery address and pincode.` } }, "commerce");
    await notify(await waUsers(), "🛒 New WhatsApp cart", (ct.name || ct.phone) + " · ₹" + total, "c" + ct.id);
    return true;
  }
  // address capture for an open cart
  if (x.type === "text" && String(x.body || "").length >= 15) {
    const { data: o } = await admin.from("wa_orders").select("*").eq("contact_id", ct.id).eq("status", "awaiting_address").gte("created_at", new Date(Date.now() - 864e5).toISOString()).order("id", { ascending: false }).limit(1).maybeSingle();
    if (o) {
      const pin = /\b\d{6}\b/.exec(String(x.body))?.[0] || null;
      if (!pin) { await sendBot(ct, { type: "text", text: { body: "Please include your 6-digit pincode with the address 🙏" } }, "commerce"); return true; }
      const address = { text: x.body, pincode: pin };
      try {
        const l = await razorpayLink(Number(o.total), "wao_" + o.id, "Putchi WhatsApp order #" + o.id, ct, 24);
        await admin.from("wa_orders").update({ address, status: "awaiting_payment", payment_link: l.url, payment_id: l.id, updated_at: now() }).eq("id", o.id);
        await sendBot(ct, { type: "interactive", interactive: { type: "cta_url", body: { text: `Address saved ✅\nTotal: ₹${Number(o.total).toLocaleString("en-IN")}\n\nTap below to pay securely. Your order is confirmed as soon as payment is done.` }, action: { name: "cta_url", parameters: { display_text: "Pay now", url: l.url } } } }, "commerce");
      } catch (_) {
        await admin.from("wa_orders").update({ address, status: "placed", updated_at: now() }).eq("id", o.id);
        await sendBot(ct, { type: "text", text: { body: "Address saved ✅ Our team will confirm your order and share payment details shortly." } }, "commerce");
        await notify(await waUsers(), "🛒 WhatsApp order needs confirmation", (ct.name || ct.phone) + " · ₹" + o.total, "c" + ct.id);
      }
      return true;
    }
  }
  return false;
}
export async function sendMenu(ct: any, com?: any) {
  com = com || await getCom();
  const cols = (com.collections || []).slice(0, 10);
  await sendBot(ct, { type: "interactive", interactive: { type: "list", body: { text: fill(com.menu_text || "Pick a collection", ct) }, action: { button: String(com.menu_button || "Collections").slice(0, 20), sections: [{ title: "Collections", rows: cols.map((c: any, i: number) => ({ id: "col:" + i, title: String(c.title).slice(0, 24), ...(c.desc ? { description: String(c.desc).slice(0, 72) } : {}) })) }] } } }, "commerce_menu");
  await bump("commerce_menu");
}
async function sendCollection(ct: any, com: any, i: number) {
  const col = (com.collections || [])[i]; if (!col) return;
  const { data: metas } = await admin.from("shop_product_meta").select("product_id").contains("collections", [col.title]).limit(60);
  const pids = (metas || []).map((x: any) => x.product_id);
  const { data: vars } = pids.length ? await admin.from("shop_products").select("product_id,variant_id,title,price,mrp,image,stock").eq("active", true).in("product_id", pids).limit(300) : { data: [] as any[] };
  const byP = new Map<string, any>(); for (const v of vars || []) if (!byP.has(v.product_id) && (v.stock == null || v.stock > 0)) byP.set(v.product_id, v);
  const prods = [...byP.values()].slice(0, 30);
  const intro = fill(col.intro || ("Checkout our " + col.title + " here 👇"), ct);
  if (!prods.length) { await sendBot(ct, { type: "text", text: { body: intro + "\n" + (await setting("wa_store_url", "https://putchi.in")) } }, "commerce"); return; }
  if (com.catalog_id) {
    const rid = (p: any) => String(com.retailer_format || "{variant_id}").replace("{variant_id}", p.variant_id).replace("{product_id}", p.product_id);
    try {
      await sendBot(ct, { type: "interactive", interactive: { type: "product_list", header: { type: "text", text: String(col.title).slice(0, 60) }, body: { text: intro.slice(0, 1024) }, action: { catalog_id: com.catalog_id, sections: [{ title: String(col.title).slice(0, 24), product_items: prods.map((p) => ({ product_retailer_id: rid(p) })) }] } } }, "commerce");
      return;
    } catch (e) { console.error("product_list", e); }
  }
  const store = await setting("wa_store_url", "https://putchi.in");
  await sendBot(ct, { type: "text", text: { body: intro } }, "commerce");
  for (const p of prods.slice(0, 5)) {
    const cap = `*${p.title}*\n₹${Number(p.price).toLocaleString("en-IN")}${p.mrp && p.mrp > p.price ? "  ~₹" + Number(p.mrp).toLocaleString("en-IN") + "~" : ""}\n${store}/search?q=${encodeURIComponent(p.title)}`;
    try { if (p.image) await sendBot(ct, { type: "image", image: { link: p.image, caption: cap } }, "commerce"); else await sendBot(ct, { type: "text", text: { body: cap } }, "commerce"); } catch (_) { /* skip */ }
  }
}

// ---------------- COD → prepaid ----------------
export async function codPrepaidSend(p: any) {
  const com = await getCom(); const cp = com.cod_prepaid || {};
  if (!cp.on) return "off";
  const ct = await contactById(p.contact_id); if (!ct) return "gone";
  const { data: ex } = await admin.from("wa_cod").select("id").eq("shopify_order_id", p.order_id).maybeSingle(); if (ex) return "dup";
  const total = Number(p.total) || 0;
  const disc = Math.min(total - 1, Math.round(cp.discount_type === "percent" ? total * Number(cp.value || 0) / 100 : Number(cp.value || 0)));
  const pay = Math.max(1, total - Math.max(0, disc));
  const { data: row } = await admin.from("wa_cod").insert({ shopify_order_id: p.order_id, order_name: p.order_name, contact_id: ct.id, amount: pay, discount: disc }).select("id").single();
  const l = await razorpayLink(pay, "cod_" + row!.id, `Putchi order ${p.order_name} — pay online & save ₹${disc}`, ct, Number(cp.expiry_hours) || 24);
  await admin.from("wa_cod").update({ payment_link: l.url, payment_id: l.id }).eq("id", row!.id);
  await sendTemplateTo(ct, cp.template || "cod_to_prepaid", cp.lang || null, cp.var_map || { body: ["{first_name}", "{event.order_name}", "{event.discount}"], buttons: { "0": "{event.payment_link}" } }, null, { ctx: { event: { order_name: p.order_name, total, discount: disc, pay_amount: pay, payment_link: l.url }, bot: "cod_prepaid" }, force: true });
  await addEvent(ct.id, "cod_prepaid_offer", { order_id: p.order_id, order_name: p.order_name, discount: disc, pay });
  await bump("cod_prepaid_sent");
  return "sent";
}

// ---------------- Razorpay webhook ----------------
export async function razorpayWebhook(raw: string, sig: string | null) {
  const whs = await secret("razorpay_webhook_secret");
  if (!whs || !sig || !safeEq(await hmacHex(whs, raw), sig)) return { status: 401 };
  const b = JSON.parse(raw);
  if (b.event !== "payment_link.paid") return { status: 200 };
  const pl = b.payload?.payment_link?.entity || {}; const pay = b.payload?.payment?.entity || {};
  const ref = String(pl.reference_id || "");
  if (ref.startsWith("cod_")) {
    const { data: r } = await admin.from("wa_cod").select("*").eq("id", Number(ref.slice(4))).single(); if (!r || r.status === "paid") return { status: 200 };
    await admin.from("wa_cod").update({ status: "paid", payment_id: pay.id || r.payment_id, updated_at: now() }).eq("id", r.id);
    let note = `Paid online via WhatsApp COD→Prepaid: ₹${r.amount} (discount ₹${r.discount}), Razorpay ${pay.id || ""}`;
    try { await shopifyOrderAction(r.shopify_order_id, "paid", "cod_converted", note); } catch (_) { try { await shopifyOrderAction(r.shopify_order_id, "tag", "cod_converted", note); } catch (e2) { note += " · Shopify update failed: " + (e2 as Error).message; } }
    const ct = await contactById(r.contact_id);
    if (ct) { await addEvent(ct.id, "cod_converted", { order_id: r.shopify_order_id, order_name: r.order_name, amount: r.amount }); try { await sendBot(ct, { type: "text", text: { body: `Payment received ✅ Thank you! Your order ${r.order_name} is now prepaid. We'll ship it soon 💚` } }, "cod_prepaid"); } catch (_) { /* outside window */ } }
    await bump("cod_prepaid_paid");
    return { status: 200 };
  }
  if (ref.startsWith("wao_")) {
    const { data: o } = await admin.from("wa_orders").select("*").eq("id", Number(ref.slice(4))).single(); if (!o || o.payment_status === "paid") return { status: 200 };
    await admin.from("wa_orders").update({ payment_status: "paid", status: "paid", payment_id: pay.id || o.payment_id, updated_at: now() }).eq("id", o.id);
    const ct = await contactById(o.contact_id);
    let shopifyId: string | null = null;
    try {
      const { shop: s, token } = await shop();
      const lines = (o.items || []).map((i: any) => ({ variantId: gid("ProductVariant", retailerToVariant(i.retailer_id) || "0"), quantity: i.quantity }));
      const d = await gql(s, token, `mutation($o:OrderCreateOrderInput!){ orderCreate(order:$o){ order{ id name } userErrors{ message } } }`, { o: { lineItems: lines, phone: ct?.phone, financialStatus: "PAID", tags: ["whatsapp-order"], note: "WhatsApp order #" + o.id + " · Razorpay " + (pay.id || "") + "\n" + (o.address?.text || ""), shippingAddress: { address1: String(o.address?.text || "").slice(0, 250), zip: o.address?.pincode || "", countryCode: "IN", firstName: ct?.name || "Customer", phone: ct?.phone } } });
      const e = d.orderCreate?.userErrors?.[0]?.message; if (e) throw new Error(e);
      shopifyId = String(d.orderCreate.order.id).split("/").pop()!;
      await admin.from("wa_orders").update({ shopify_order_id: shopifyId, status: "placed" }).eq("id", o.id);
    } catch (e) { await admin.from("wa_orders").update({ note: ((o.note || "") + "\nShopify order not created: " + (e as Error).message).trim() }).eq("id", o.id); await notify(await waUsers(), "🛒 Paid WhatsApp order — create in Shopify", (ct?.name || ct?.phone || "") + " · ₹" + o.total, "c" + o.contact_id); }
    if (ct) { await addEvent(ct.id, "wa_order_paid", { wa_order_id: o.id, total: o.total, shopify_order_id: shopifyId }); try { await sendBot(ct, { type: "text", text: { body: `Payment received ✅ Your order is confirmed! We'll share tracking once it ships. Thank you for shopping with Putchi 💚` } }, "commerce"); } catch (_) { /* */ } }
    return { status: 200 };
  }
  return { status: 200 };
}
