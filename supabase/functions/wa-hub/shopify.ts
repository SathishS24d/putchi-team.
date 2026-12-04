// deno-lint-ignore-file no-explicit-any
// Shopify customer data engine: full order + customer sync, webhooks, storefront pixel, computed customer fields.
import { admin, addEvent, gql, HUB, normPhone, now, put, secret, setting, shop, upsertContact } from "./core.ts";
import { triggerEvent } from "./engine.ts";

const num = (x: any) => Number(x?.shopMoney?.amount ?? x?.amount ?? x ?? 0) || 0;
const tail = (g: any) => (g == null ? null : String(g).split("/").pop()!);
const isCod = (gw: string[]) => (gw || []).some((g) => /cash on delivery|\bcod\b|cash_on_delivery|cash/i.test(g));

const ORDER_FIELDS = `id name createdAt processedAt updatedAt cancelledAt cancelReason closedAt test displayFinancialStatus displayFulfillmentStatus paymentGatewayNames
  currentTotalPriceSet{shopMoney{amount}} subtotalPriceSet{shopMoney{amount}} totalDiscountsSet{shopMoney{amount}} totalShippingPriceSet{shopMoney{amount}} totalTaxSet{shopMoney{amount}} totalRefundedSet{shopMoney{amount}}
  discountCodes currencyCode tags sourceName statusPageUrl note CUST
  shippingAddress{ name address1 address2 city province zip country phone } billingAddress{ phone }
  fulfillments(first:5){ createdAt status displayStatus deliveredAt trackingInfo(first:1){ number url company } }
  lineItems(first:50){ nodes{ id title variantTitle sku quantity originalUnitPriceSet{shopMoney{amount}} totalDiscountSet{shopMoney{amount}} image{url} product{ id productType vendor } variant{ id } } }`;
const Q_ORDERS = (cust: boolean) => `query($c:String,$q:String){ orders(first:50, after:$c, sortKey:CREATED_AT, query:$q){ pageInfo{hasNextPage endCursor} nodes{ ${ORDER_FIELDS.replace("CUST", cust ? "email phone customerAcceptsMarketing customer{ id firstName lastName email phone }" : "")} } } }`;
const Q_CUST = `query($c:String){ customers(first:100, after:$c){ pageInfo{hasNextPage endCursor} nodes{ id firstName lastName email phone createdAt updatedAt numberOfOrders amountSpent{amount currencyCode} note verifiedEmail taxExempt tags state
  defaultAddress{ address1 address2 city province zip country countryCodeV2 phone } emailMarketingConsent{ marketingState } smsMarketingConsent{ marketingState } lastOrder{ id name } } } }`;

// normalise a GraphQL or REST order to our row
function fromGql(o: any) {
  const sh = o.shippingAddress || {}; const cu = o.customer || {};
  const f = (o.fulfillments || []).slice().sort((a: any, b: any) => String(b.createdAt).localeCompare(String(a.createdAt)))[0];
  const ti = f?.trackingInfo?.[0] || {};
  const gws = o.paymentGatewayNames || [];
  return {
    row: { id: tail(o.id)!, name: o.name, customer_id: tail(cu.id), phone: normPhone(sh.phone || o.phone || cu.phone || o.billingAddress?.phone), email: o.email || cu.email || null,
      created_at: o.createdAt, processed_at: o.processedAt, updated_at: o.updatedAt, cancelled_at: o.cancelledAt, cancel_reason: o.cancelReason, closed_at: o.closedAt,
      financial_status: o.displayFinancialStatus, fulfillment_status: o.displayFulfillmentStatus, payment_mode: isCod(gws) ? "cod" : "prepaid", gateways: gws,
      total: num(o.currentTotalPriceSet), subtotal: num(o.subtotalPriceSet), discount: num(o.totalDiscountsSet), shipping: num(o.totalShippingPriceSet), tax: num(o.totalTaxSet), refunded: num(o.totalRefundedSet),
      discount_codes: o.discountCodes || [], currency: o.currencyCode, items_count: (o.lineItems?.nodes || []).reduce((a: number, l: any) => a + (Number(l.quantity) || 0), 0), tags: o.tags || [], source_name: o.sourceName, location: /pos/i.test(o.sourceName || "") ? "store" : "online", status_url: o.statusPageUrl, note: o.note,
      ship_name: sh.name, ship_address1: sh.address1, ship_address2: sh.address2, ship_city: sh.city, ship_state: sh.province, ship_zip: sh.zip, ship_country: sh.country,
      tracking_number: ti.number || null, tracking_url: ti.url || null, courier: ti.company || null, shipment_status: f ? String(f.displayStatus || f.status || "").toLowerCase() || null : null, delivered_at: f?.deliveredAt || null, accepts_marketing: o.customerAcceptsMarketing ?? null, synced_at: now() },
    lines: (o.lineItems?.nodes || []).map((l: any) => ({ id: tail(l.id)!, order_id: tail(o.id)!, product_id: tail(l.product?.id), variant_id: tail(l.variant?.id), sku: l.sku, title: l.title, variant: l.variantTitle && l.variantTitle !== "Default Title" ? l.variantTitle : null, qty: Number(l.quantity) || 0, price: num(l.originalUnitPriceSet), discount: num(l.totalDiscountSet), image: l.image?.url || null, product_type: l.product?.productType || null, vendor: l.product?.vendor || null })),
    customer: cu.id ? { id: tail(cu.id), first_name: cu.firstName, last_name: cu.lastName, email: cu.email, phone: cu.phone } : null,
  };
}
function fromRest(o: any) {
  const sh = o.shipping_address || {}; const cu = o.customer || {};
  const f = (o.fulfillments || []).slice().sort((a: any, b: any) => String(b.created_at).localeCompare(String(a.created_at)))[0];
  const gws = o.payment_gateway_names || [];
  const refunded = (o.refunds || []).reduce((a: number, r: any) => a + (r.transactions || []).reduce((x: number, t: any) => x + (t.kind === "refund" ? Number(t.amount) || 0 : 0), 0), 0);
  return {
    row: { id: String(o.id), name: o.name, customer_id: cu.id ? String(cu.id) : null, phone: normPhone(sh.phone || o.phone || cu.phone || o.billing_address?.phone), email: o.email || cu.email || null,
      created_at: o.created_at, processed_at: o.processed_at, updated_at: o.updated_at, cancelled_at: o.cancelled_at, cancel_reason: o.cancel_reason, closed_at: o.closed_at,
      financial_status: String(o.financial_status || "").toUpperCase(), fulfillment_status: String(o.fulfillment_status || "unfulfilled").toUpperCase(), payment_mode: isCod(gws) ? "cod" : "prepaid", gateways: gws,
      total: Number(o.current_total_price ?? o.total_price) || 0, subtotal: Number(o.subtotal_price) || 0, discount: Number(o.total_discounts) || 0, shipping: Number(o.total_shipping_price_set?.shop_money?.amount) || 0, tax: Number(o.total_tax) || 0, refunded,
      discount_codes: (o.discount_codes || []).map((d: any) => d.code), currency: o.currency, items_count: (o.line_items || []).reduce((a: number, l: any) => a + (Number(l.quantity) || 0), 0), tags: String(o.tags || "").split(",").map((s) => s.trim()).filter(Boolean), source_name: o.source_name, location: o.source_name === "pos" ? "store" : "online", status_url: o.order_status_url, note: o.note,
      ship_name: sh.name, ship_address1: sh.address1, ship_address2: sh.address2, ship_city: sh.city, ship_state: sh.province, ship_zip: sh.zip, ship_country: sh.country,
      tracking_number: f?.tracking_number || null, tracking_url: f?.tracking_url || null, courier: f?.tracking_company || null, shipment_status: f ? (f.shipment_status || f.status || null) : null, delivered_at: f?.shipment_status === "delivered" ? f.updated_at : null, accepts_marketing: o.buyer_accepts_marketing ?? null, synced_at: now() },
    lines: (o.line_items || []).map((l: any) => ({ id: String(l.id), order_id: String(o.id), product_id: l.product_id ? String(l.product_id) : null, variant_id: l.variant_id ? String(l.variant_id) : null, sku: l.sku, title: l.title, variant: l.variant_title || null, qty: Number(l.quantity) || 0, price: Number(l.price) || 0, discount: Number(l.total_discount) || 0, image: null, product_type: null, vendor: l.vendor })),
    customer: cu.id ? { id: String(cu.id), first_name: cu.first_name, last_name: cu.last_name, email: cu.email, phone: cu.phone } : null,
  };
}
async function fillLineMeta(lines: any[]) {
  const pids = [...new Set(lines.filter((l) => l.product_id && (!l.image || !l.product_type)).map((l) => l.product_id))];
  if (!pids.length) return;
  const { data } = await admin.from("shop_products").select("product_id,image,ptype").in("product_id", pids);
  const m = new Map((data || []).map((p: any) => [p.product_id, p]));
  for (const l of lines) { const p: any = m.get(l.product_id); if (p) { l.image = l.image || p.image; l.product_type = l.product_type || p.ptype; } }
}
// save orders, link contacts, return contact ids touched
export async function saveOrders(list: { row: any; lines: any[]; customer: any }[]) {
  const touched = new Set<number>();
  for (const o of list) {
    if (!o.row.phone && o.customer?.phone) o.row.phone = normPhone(o.customer.phone);
    if (o.row.phone) {
      const name = [o.customer?.first_name, o.customer?.last_name].filter(Boolean).join(" ") || o.row.ship_name || null;
      const tr: any = { first_name: o.customer?.first_name, last_name: o.customer?.last_name, shopify_customer_id: o.customer?.id || undefined, currency: o.row.currency };
      Object.keys(tr).forEach((k) => tr[k] == null && delete tr[k]);
      const ct = await upsertContact(o.row.phone, { name, email: o.row.email, source: "shopify", traits: tr }, ["shopify-customer"]);
      o.row.contact_id = ct.id; touched.add(ct.id);
      if (ct._new) await addEvent(ct.id, "new_customer_created", { source: "shopify", customer_id: o.customer?.id || null });
    }
  }
  const rows = list.map((o) => o.row);
  for (let i = 0; i < rows.length; i += 200) { const r = await admin.from("shop_orders").upsert(rows.slice(i, i + 200)); if (r.error) throw new Error(r.error.message); }
  const lines = list.flatMap((o) => o.lines); await fillLineMeta(lines);
  for (let i = 0; i < lines.length; i += 400) { const r = await admin.from("shop_order_lines").upsert(lines.slice(i, i + 400)); if (r.error) throw new Error(r.error.message); }
  return [...touched];
}
export async function recompute(ids: number[]) { for (let i = 0; i < ids.length; i += 300) await admin.rpc("wa_recompute", { cids: ids.slice(i, i + 300) }); }

// ---------- full backfill (chained) ----------
export async function syncAll(step: string, cursor: string | null, chain: number, selfCall: (b: any) => Promise<void>, run: string | null = null) {
  const { shop: s, token } = await shop();
  const deadline = Date.now() + 40000; // short slices: background work dies when the worker is recycled
  const st: any = JSON.parse((await setting("wa_sync_status", "{}")) || "{}");
  const stale = async () => { const c = JSON.parse((await setting("wa_sync_status", "{}")) || "{}"); return (c.run || null) !== (run || null) || c.state === "stopped"; };
  if ((st.run || null) !== (run || null) || st.state === "stopped") return; // replaced or stopped — end this chain
  st.run = run;
  if (step === "orders") {
    let custOk = (await setting("wa_import_min")) !== "1";
    do {
      let d: any;
      try { d = await gql(s, token, Q_ORDERS(custOk), { c: cursor, q: st.q || null }); }
      catch (e) { if (custOk && /access|customer|email|phone|denied/i.test(String((e as Error).message))) { custOk = false; await put("wa_import_min", "1"); d = await gql(s, token, Q_ORDERS(false), { c: cursor, q: st.q || null }); } else throw e; }
      const list = d.orders.nodes.filter((o: any) => !o.test).map(fromGql);
      const touched = await saveOrders(list); await recompute(touched);
      st.orders = (st.orders || 0) + list.length; st.state = "running"; st.step = "orders"; st.at = now(); st.cursor = d.orders.pageInfo.hasNextPage ? d.orders.pageInfo.endCursor : null; if (await stale()) return; await put("wa_sync_status", JSON.stringify(st));
      cursor = d.orders.pageInfo.hasNextPage ? d.orders.pageInfo.endCursor : null;
    } while (cursor && Date.now() < deadline);
    if (cursor && chain < 300) { await selfCall({ action: "shop_sync", step: "orders", cursor, chain: chain + 1 }); return; }
    await selfCall({ action: "shop_sync", step: "customers", cursor: null, chain: chain + 1 }); return;
  }
  if (step === "customers") {
    try {
      do {
        const d = await gql(s, token, Q_CUST, { c: cursor });
        for (const c of d.customers.nodes) {
          const da = c.defaultAddress || {};
          const phone = normPhone(c.phone || da.phone); if (!phone) { st.no_phone = (st.no_phone || 0) + 1; continue; }
          const tr: any = { shopify_customer_id: tail(c.id), first_name: c.firstName, last_name: c.lastName, verified_email: c.verifiedEmail, tax_exempt: c.taxExempt, note: c.note || undefined, shopify_tags: c.tags?.length ? c.tags : undefined, accepts_email_marketing: c.emailMarketingConsent?.marketingState === "SUBSCRIBED", accepts_sms_marketing: c.smsMarketingConsent?.marketingState === "SUBSCRIBED", shopify_created_at: c.createdAt, shopify_updated_at: c.updatedAt, currency: c.amountSpent?.currencyCode, country_code: da.countryCodeV2, admin_graphql_api_id: c.id, is_deleted: false, shopify_state: c.state };
          if (!Number(c.numberOfOrders)) Object.assign(tr, { address1: da.address1, address2: da.address2, city: da.city, state: da.province, zip_code: da.zip, country: da.country, total_orders_count: 0, total_spent: 0 });
          Object.keys(tr).forEach((k) => (tr[k] == null || tr[k] === "") && delete tr[k]);
          const name = [c.firstName, c.lastName].filter(Boolean).join(" ") || null;
          const ct = await upsertContact(phone, { name, email: c.email, source: "shopify", traits: tr }, []);
          if (c.smsMarketingConsent?.marketingState === "UNSUBSCRIBED" && ct._new) await admin.from("wa_contacts").update({ opted: true }).eq("id", ct.id); // WhatsApp opt-in is separate from SMS
          st.customers = (st.customers || 0) + 1;
        }
        cursor = d.customers.pageInfo.hasNextPage ? d.customers.pageInfo.endCursor : null;
        if (await stale()) return; await put("wa_sync_status", JSON.stringify({ ...st, state: "running", step: "customers", cursor, at: now() }));
      } while (cursor && Date.now() < deadline);
    } catch (e) { st.customers_error = String((e as Error).message).slice(0, 200); cursor = null; }
    if (cursor && chain < 300) { await selfCall({ action: "shop_sync", step: "customers", cursor, chain: chain + 1 }); return; }
    // abandoned checkouts + store customers + recompute everybody
    try { await admin.rpc("wa_import_local"); } catch (_) { /* */ }
    await admin.rpc("wa_recompute_all");
    try { await admin.rpc("wa_backfill_events"); } catch (_) { /* */ }
    const { count: oc } = await admin.from("shop_orders").select("id", { count: "exact", head: true });
    const { count: cc } = await admin.from("wa_contacts").select("id", { count: "exact", head: true });
    await put("wa_sync_status", JSON.stringify({ ...st, state: "done", step: "done", orders_total: oc, contacts_total: cc, at: now() }));
    await put("wa_last_full_sync", now());
  }
}

// ---------- webhooks ----------
const TOPICS = ["ORDERS_CREATE", "ORDERS_UPDATED", "ORDERS_PAID", "ORDERS_CANCELLED", "ORDERS_FULFILLED", "ORDERS_PARTIALLY_FULFILLED", "FULFILLMENTS_CREATE", "FULFILLMENTS_UPDATE", "REFUNDS_CREATE", "CUSTOMERS_CREATE", "CUSTOMERS_UPDATE", "CUSTOMERS_DELETE", "CHECKOUTS_CREATE", "CHECKOUTS_UPDATE"];
export async function registerWebhooks() {
  const { shop: s, token } = await shop();
  const url = HUB + "?shopify=1";
  const ex = await gql(s, token, `{ webhookSubscriptions(first:100){ nodes{ id topic endpoint{ __typename ... on WebhookHttpEndpoint{ callbackUrl } } } } }`);
  const have = new Set((ex.webhookSubscriptions?.nodes || []).filter((w: any) => w.endpoint?.callbackUrl === url).map((w: any) => w.topic));
  const out: any[] = [];
  for (const t of TOPICS) {
    if (have.has(t)) { out.push({ topic: t, ok: true, existing: true }); continue; }
    try {
      const d = await gql(s, token, `mutation($t:WebhookSubscriptionTopic!,$u:URL!){ webhookSubscriptionCreate(topic:$t, webhookSubscription:{ callbackUrl:$u, format:JSON }){ webhookSubscription{ id } userErrors{ message } } }`, { t, u: url });
      const e = d.webhookSubscriptionCreate?.userErrors?.[0]?.message; out.push({ topic: t, ok: !e, error: e });
    } catch (e) { out.push({ topic: t, ok: false, error: String((e as Error).message).slice(0, 160) }); }
  }
  await put("wa_shop_webhooks", JSON.stringify({ at: now(), results: out }));
  return out;
}
export async function verifyShopify(raw: string, hmac: string | null) {
  const sec = (await secret("shopify_webhook_secret")) || (await secret("shopify_client_secret"));
  if (!sec || !hmac) return false;
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(sec), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(raw)))));
  return sig.length === hmac.length && sig === hmac;
}
const SHIP_EVENT: Record<string, string> = { in_transit: "order_in_transit", out_for_delivery: "order_out_for_delivery", delivered: "order_delivered", failure: "order_delivery_failed", attempted_delivery: "order_delivery_attempted" };
function orderProps(r: any, lines: any[]) {
  return { order_id: r.id, shopify_order_id: r.id, order_name: r.name, order_number: String(r.name || "").replace("#", ""), order_date: r.created_at, created_at_utc: r.created_at, payment_mode: r.payment_mode === "cod" ? "COD" : "Prepaid", cod: r.payment_mode === "cod", total: r.total, subtotal: r.subtotal, discount: r.discount, discount_codes: (r.discount_codes || []).join(", "), currency: r.currency, item_count: r.items_count,
    items: lines.map((l) => `${l.title}${l.variant ? " - " + l.variant : ""} (${l.qty})`).join(", ").slice(0, 500), product_image: lines.find((l) => l.image)?.image || null, product_title: lines[0]?.title || null,
    line_items: lines.slice(0, 20).map((l) => ({ product_id: l.product_id, variant_id: l.variant_id, sku: l.sku, title: l.title, variant: l.variant, qty: l.qty, price: l.price, image_url: l.image })),
    status_url: r.status_url, order_url: r.status_url, city: r.ship_city, zip: r.ship_zip, state: r.ship_state, country: r.ship_country, buyer_accepts_marketing: r.accepts_marketing, shipment_status: r.shipment_status, tracking_number: r.tracking_number, tracking_url: r.tracking_url, tracking_link: r.tracking_url, carrier: r.courier, courier: r.courier, platform: r.location, tags: (r.tags || []).join(", "), source_name: r.source_name, at: r.created_at };
}
async function fire(cid: number, name: string, props: any, dedupeKey?: string) {
  if (dedupeKey) { const { data } = await admin.from("wa_events").select("id").eq("contact_id", cid).eq("name", name).eq("props->>_k", dedupeKey).limit(1); if (data?.length) return; props = { ...props, _k: dedupeKey }; }
  const eid = await addEvent(cid, name, props);
  const { data: ct } = await admin.from("wa_contacts").select("*").eq("id", cid).single();
  if (ct) await triggerEvent(ct, name, props, eid);
}
export async function attribute(contactId: number, orderId: string, total: number, eventName: string) {
  const { data: camps } = await admin.from("wa_campaigns").select("id,conv_days,conv_cfg").or("status.in.(live,sending,completed,paused)");
  const { data: msgs } = await admin.from("wa_messages").select("id,campaign_id,created_at,status,payload").eq("contact_id", contactId).not("campaign_id", "is", null).neq("status", "failed").order("id", { ascending: false }).limit(10);
  for (const m of msgs || []) {
    const c = (camps || []).find((x: any) => x.id === m.campaign_id); if (!c) continue;
    const cfg = c.conv_cfg || {}; const days = Number(cfg.days || c.conv_days || 3);
    if ((cfg.events || ["order_placed", "cod_order_placed"]).indexOf(eventName) < 0 && !(eventName === "order_placed")) continue;
    if (Date.now() - new Date(m.created_at).getTime() > days * 864e5) continue;
    if (cfg.attribute === "read" && !["read"].includes(m.status)) continue;
    if (cfg.attribute === "clicked") { const { data: lk } = await admin.from("wa_links").select("id").eq("campaign_id", c.id).eq("contact_id", contactId).gt("clicks", 0).limit(1); if (!lk?.length) continue; }
    const ins = await admin.from("wa_conversions").insert({ campaign_id: c.id, contact_id: contactId, event: eventName, order_id: orderId, value: total, message_id: m.id });
    if (!ins.error) await admin.rpc("wa_campaign_conv", { cid: c.id, rev: total });
    return;
  }
}
async function newOrder(cid: number, r: any, p: any) {
  if (r.created_at && Date.now() - new Date(r.created_at).getTime() > 48 * 3600e3) return; // old order seen during sync: history only, no live triggers
  const { data: seenE } = await admin.from("wa_events").select("id").eq("contact_id", cid).eq("name", "order_placed").eq("props->>order_id", r.id).limit(1);
  if (seenE?.length) return;
  await fire(cid, "order_placed", p, "op:" + r.id);
  if (r.payment_mode === "cod") await fire(cid, "cod_order_placed", p, "cod:" + r.id);
  await attribute(cid, r.id, r.total, r.payment_mode === "cod" ? "cod_order_placed" : "order_placed");
  await admin.from("wa_contacts").select("id").eq("id", cid).then(async () => { const { data: c } = await admin.from("wa_contacts").select("tags").eq("id", cid).single(); if (c && (c.tags || []).includes("abandoned-cart")) await admin.from("wa_contacts").update({ tags: c.tags.filter((t: string) => t !== "abandoned-cart") }).eq("id", cid); });
  if (r.payment_mode === "cod") { const { getCom } = await import("./commerce.ts"); const com = await getCom(); if (com.cod_prepaid?.on && r.total >= Number(com.cod_prepaid.min_order || 0)) await admin.from("wa_jobs").insert({ kind: "cod_prepaid", run_at: new Date(Date.now() + 2 * 60000).toISOString(), payload: { contact_id: cid, order_id: r.id, order_name: r.name, total: r.total }, dedupe: "cod:" + r.id }).then(() => {}, () => {}); }
}
// polling fallback (every 5 min) — same events as webhooks, deduped
export async function poll() {
  const { shop: s, token } = await shop();
  const last = await setting("wa_poll_at", "");
  const since = new Date((last ? new Date(last).getTime() : Date.now() - 30 * 60000) - 15 * 60000).toISOString();
  let custOk = (await setting("wa_import_min")) !== "1"; let d: any;
  try { d = await gql(s, token, Q_ORDERS(custOk), { c: null, q: `updated_at:>'${since}'` }); }
  catch (_) { custOk = false; d = await gql(s, token, Q_ORDERS(false), { c: null, q: `updated_at:>'${since}'` }); }
  let n = 0;
  for (const node of d.orders.nodes) {
    if (node.test) continue;
    const o = fromGql(node);
    const before = (await admin.from("shop_orders").select("cancelled_at,shipment_status,fulfillment_status").eq("id", o.row.id).maybeSingle()).data;
    const [cid] = await saveOrders([o]); if (!cid) continue; await recompute([cid]); n++;
    const p = orderProps(o.row, o.lines);
    if (!o.row.cancelled_at) await newOrder(cid, o.row, p);
    if (o.row.cancelled_at && !before?.cancelled_at) await fire(cid, "order_cancelled", { ...p, cancel_reason: o.row.cancel_reason }, "oc:" + o.row.id);
    if (/fulfilled/i.test(o.row.fulfillment_status || "") && !/unfulfilled/i.test(o.row.fulfillment_status || "")) await fire(cid, /partial/i.test(o.row.fulfillment_status) ? "order_partially_fulfilled" : "order_shipped", p, (/partial/i.test(o.row.fulfillment_status) ? "opf:" : "os:") + o.row.id);
    const ss = String(o.row.shipment_status || "").replace(/ /g, "_");
    if (SHIP_EVENT[ss]) await fire(cid, SHIP_EVENT[ss], p, ss + ":" + o.row.id);
  }
  return { orders: n };
}
export async function handleShopifyWebhook(topic: string, b: any) {
  topic = topic.toLowerCase();
  if (topic.startsWith("orders/")) {
    const o = fromRest(b); const before = (await admin.from("shop_orders").select("id,cancelled_at,financial_status,fulfillment_status,shipment_status").eq("id", o.row.id).maybeSingle()).data;
    const [cid] = await saveOrders([o]); if (cid) await recompute([cid]);
    if (!cid) return;
    const p = orderProps(o.row, o.lines);
    if (topic === "orders/create" || (!before && topic !== "orders/cancelled")) await newOrder(cid, o.row, p);
    else if (topic === "orders/cancelled") await fire(cid, "order_cancelled", { ...p, cancel_reason: o.row.cancel_reason }, "oc:" + o.row.id);
    else if (topic === "orders/paid") await fire(cid, "order_paid", p, "paid:" + o.row.id);
    else if (topic === "orders/fulfilled") await fire(cid, "order_shipped", p, "os:" + o.row.id);
    else if (topic === "orders/partially_fulfilled") await fire(cid, "order_partially_fulfilled", p, "opf:" + o.row.id);
    else if (topic === "orders/updated") await fire(cid, "order_updated", p);
    return;
  }
  if (topic.startsWith("fulfillments/")) {
    const oid = String(b.order_id); const { data: o } = await admin.from("shop_orders").select("*").eq("id", oid).maybeSingle();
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
    const oid = String(b.order_id); const amt = (b.transactions || []).reduce((a: number, t: any) => a + (Number(t.amount) || 0), 0);
    const { data: o } = await admin.from("shop_orders").select("contact_id,refunded,name").eq("id", oid).maybeSingle(); if (!o) return;
    await admin.from("shop_orders").update({ refunded: Number(o.refunded || 0) + amt }).eq("id", oid);
    if (o.contact_id) { await recompute([o.contact_id]); await fire(o.contact_id, "refund_created", { order_id: oid, order_name: o.name, amount: amt, note: b.note || "" }, "rf:" + b.id); }
    return;
  }
  if (topic.startsWith("customers/")) {
    const da = b.default_address || {}; const phone = normPhone(b.phone || da.phone); if (!phone) return;
    if (topic === "customers/delete") { const { data: c } = await admin.from("wa_contacts").select("id,traits").eq("phone", phone).maybeSingle(); if (c) await admin.from("wa_contacts").update({ traits: { ...(c.traits || {}), is_deleted: true } }).eq("id", c.id); return; }
    const { data: prev } = await admin.from("wa_contacts").select("id,phone").eq("traits->>shopify_customer_id", String(b.id)).maybeSingle();
    const tr: any = { shopify_customer_id: String(b.id), first_name: b.first_name, last_name: b.last_name, verified_email: b.verified_email, tax_exempt: b.tax_exempt, note: b.note || undefined, shopify_tags: b.tags ? String(b.tags).split(",").map((s: string) => s.trim()).filter(Boolean) : undefined, accepts_email_marketing: b.email_marketing_consent?.state === "subscribed", accepts_sms_marketing: b.sms_marketing_consent?.state === "subscribed", shopify_updated_at: b.updated_at, country_code: da.country_code };
    Object.keys(tr).forEach((k) => tr[k] == null && delete tr[k]);
    const ct = await upsertContact(phone, { name: [b.first_name, b.last_name].filter(Boolean).join(" ") || null, email: b.email, source: "shopify", traits: tr }, []);
    if (ct._new) await fire(ct.id, "new_customer_created", { source: "shopify", customer_id: String(b.id) });
    if (prev && prev.phone !== phone) await fire(ct.id, "phone_number_updated", { old_phone: prev.phone, new_phone: phone });
    return;
  }
  if (topic.startsWith("checkouts/")) {
    const phone = normPhone(b.shipping_address?.phone || b.phone || b.customer?.phone || b.billing_address?.phone); if (!phone) return;
    if (b.completed_at) return;
    const items = (b.line_items || []).map((l: any) => `${l.title}${l.variant_title ? " - " + l.variant_title : ""} (${l.quantity})`).join(", ").slice(0, 300);
    const value = Number(b.total_price) || 0;
    const ct = await upsertContact(phone, { name: b.shipping_address?.name || [b.customer?.first_name, b.customer?.last_name].filter(Boolean).join(" ") || null, email: b.email, source: "shopify", traits: { abandoned_cart_value: value, cart_value: value, abandoned_cart_items: items, cart_items: items, last_abandoned_checkout_url: b.abandoned_checkout_url, checkout_url: b.abandoned_checkout_url, cart_at: b.updated_at || b.created_at } }, ["abandoned-cart"]);
    const p = { checkout_id: String(b.id), checkout_url: b.abandoned_checkout_url, abandoned_checkout_url: b.abandoned_checkout_url, value, total: value, items, item_count: (b.line_items || []).length, product_image: null, at: b.created_at };
    if (topic === "checkouts/create") await fire(ct.id, "checkout_started", p, "cs:" + b.id);
    // Interakt's "Abandoned checkout" fires once the checkout has the phone; campaigns add their own wait + "no order" check
    const { data: dup } = await admin.from("wa_events").select("id").eq("name", "checkout_abandoned").eq("props->>checkout_id", String(b.id)).limit(1);
    if (!dup?.length) await fire(ct.id, "checkout_abandoned", p);
    return;
  }
}

// ---------- storefront pixel ----------
const PIX_EVENTS: Record<string, string> = { product_viewed: "product_viewed", product_added_to_cart: "product_added_to_cart", checkout_started: "checkout_started", page_viewed: "page_viewed", search_submitted: "search_submitted", form_submitted: "popup_filled", popup_filled: "popup_filled", collection_viewed: "collection_viewed" };
export async function pixel(b: any) {
  const vid = String(b.vid || "").slice(0, 64); const ev = PIX_EVENTS[String(b.event || "")]; if (!vid || !ev) return { ok: false };
  let cid: number | null = null;
  const phone = normPhone(b.phone);
  if (phone) cid = (await upsertContact(phone, { email: b.email || null, name: b.name || null, source: "widget" }, [])).id;
  else if (b.customer_id) { const { data } = await admin.from("wa_contacts").select("id").eq("traits->>shopify_customer_id", String(b.customer_id)).maybeSingle(); cid = data?.id || null; }
  else if (b.email) { const { data } = await admin.from("wa_contacts").select("id").eq("email", String(b.email).toLowerCase()).limit(1); cid = data?.[0]?.id || null; }
  const { data: v } = await admin.from("wa_visitors").select("vid,contact_id").eq("vid", vid).maybeSingle();
  if (!v) await admin.from("wa_visitors").insert({ vid, contact_id: cid });
  else { if (!cid) cid = v.contact_id; await admin.from("wa_visitors").update({ last_seen: now(), ...(cid && !v.contact_id ? { contact_id: cid } : {}) }).eq("vid", vid); }
  if (cid && v && !v.contact_id) await admin.from("wa_events").update({ contact_id: cid }).is("contact_id", null).eq("props->>vid", vid); // stitch earlier anonymous events
  if (ev === "page_viewed") { if (cid) { const { data: c } = await admin.from("wa_contacts").select("traits").eq("id", cid).single(); await admin.from("wa_contacts").update({ traits: { ...(c?.traits || {}), last_seen_at: now() } }).eq("id", cid); } return { ok: true }; }
  const props = { vid, url: String(b.url || "").slice(0, 300), product_id: b.product_id ? String(b.product_id) : undefined, product_title: b.product_title ? String(b.product_title).slice(0, 200) : undefined, product_image: b.product_image ? String(b.product_image).slice(0, 300) : undefined, price: b.price != null ? Number(b.price) : undefined, variant: b.variant ? String(b.variant).slice(0, 80) : undefined, query: b.query ? String(b.query).slice(0, 120) : undefined };
  if (cid) await fire(cid, ev, props); else await admin.from("wa_events").insert({ contact_id: null, name: ev, props });
  return { ok: true };
}
export async function scopes() {
  const { shop: s, token } = await shop();
  const d = await gql(s, token, `{ currentAppInstallation{ accessScopes{ handle } } }`);
  return (d.currentAppInstallation?.accessScopes || []).map((x: any) => x.handle);
}
