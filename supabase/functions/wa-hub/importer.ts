// deno-lint-ignore-file no-explicit-any
// Full Shopify customer import (orders → contacts), chained in the background.
import { admin, gql, normPhone, now, put, secret, setting, shopToken, URL0 } from "./core.ts";
const QO = `query($c:String){ orders(first:100, after:$c, sortKey:CREATED_AT){ pageInfo{hasNextPage endCursor} nodes{ id name createdAt cancelledAt test currentTotalPriceSet{shopMoney{amount}} CUST shippingAddress{ name phone city } billingAddress{ name phone city } } } }`;
const QO_FULL = QO.replace("CUST", "email customer{ firstName lastName email phone }");
const QO_MIN = QO.replace("CUST ", "");
export async function importShopify(cursor: string | null, chain: number) {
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

