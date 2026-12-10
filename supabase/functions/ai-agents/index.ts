// Putchi AI Agents: agents that DO the work, not just advise.
//  - Listing agent (Sathish): sheet -> checks -> Shopify draft products -> goes live by itself once images are added
//  - Marketing agent (Nandhitha): daily Meta ads check -> pause / budget proposals -> runs them after approval
//  - Warehouse agent (Kavithra): daily stock cover check -> reorder proposals (approval) + dead stock list for marketing
//  - Head agent: morning brief across all agents + approval reminders
// Anything that spends money or can't be undone waits in the Approvals inbox (agent_actions).
import { createClient } from "jsr:@supabase/supabase-js@2";
declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void };
// deno-lint-ignore-file no-explicit-any
const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-key", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const J = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const now = () => new Date().toISOString();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const istDay = (off = 0) => new Date(Date.now() + 5.5 * 3600e3 - off * 864e5).toISOString().slice(0, 10);
const inr = (n: number) => "₹" + Math.round(n).toLocaleString("en-IN");
async function secret(k: string) { const { data } = await admin.from("app_secrets").select("value").eq("key", k).maybeSingle(); return data?.value as string | undefined; }
async function setting(k: string, d = "") { const { data } = await admin.from("app_settings").select("value").eq("key", k).maybeSingle(); return (data?.value as string | undefined) ?? d; }
async function jsetting(k: string, d: any) { try { return { ...d, ...JSON.parse(await setting(k, "{}")) }; } catch (_) { return d; } }
const RULES0 = { min_margin_pct: 40, ads_min_spend: 1500, ads_pause_roas: 1.0, ads_scale_roas: 3.0, ads_scale_pct: 20, reorder_cover_days: 21, reorder_target_days: 45, reorder_min_units: 5, dead_days: 60, dead_min_stock: 10, auto_publish: true, publish_all: true };
const rules = () => jsetting("agent_rules", RULES0);
const owners = async () => (await jsetting("agent_owners", {})) as Record<string, string>;
async function log(agent: string, text: string, kind = "note", data: any = null) { await admin.from("agent_log").insert({ agent, kind, text: text.slice(0, 2000), data }); }
async function notify(ids: (string | null | undefined)[], title: string, body: string) {
  const u = [...new Set(ids.filter(Boolean))] as string[]; if (!u.length) return;
  await admin.from("notifications").insert(u.map((user_id) => ({ user_id, title: title.slice(0, 120), body: body.slice(0, 380), kind: "aiteam", ref: "ag" })));
}
async function managers() { const { data } = await admin.from("profiles").select("id").eq("active", true).in("role", ["founder", "admin"]); return (data || []).map((p: any) => p.id as string); }
async function propose(a: { agent: string; kind: string; title: string; detail?: string; payload?: any; owner?: string | null; needs_approval?: boolean; dedupe?: string }) {
  const row: any = { agent: a.agent, kind: a.kind, title: a.title.slice(0, 200), detail: a.detail || null, payload: a.payload || {}, owner: a.owner || null, needs_approval: a.needs_approval !== false, status: a.needs_approval === false ? "info" : "pending", dedupe: a.dedupe || null };
  const { data, error } = await admin.from("agent_actions").insert(row).select("id").maybeSingle();
  if (error) { if (/duplicate|unique/i.test(error.message)) return null; throw new Error(error.message); }
  return data?.id as number;
}

// ---------- AI (same OpenAI key as the AI Team) ----------
async function ai(instructions: string, input: string, schemaName: string, schema: any): Promise<any> {
  const key = await secret("openai_key"); if (!key) throw new Error("Add the OpenAI key in Social → Accounts → AI engine.");
  const model = await setting("agents_model", await setting("aiteam_model", "gpt-5-mini"));
  const body: any = { model, instructions, input, text: { format: { type: "json_schema", name: schemaName, schema, strict: true } } };
  if (/^(gpt-5|o\d)/.test(model)) body.reasoning = { effort: "low" };
  let last = "";
  for (let a = 0; a < 3; a++) {
    const r = await fetch("https://api.openai.com/v1/responses", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + key }, body: JSON.stringify(body), signal: AbortSignal.timeout(120000) });
    const j: any = await r.json().catch(() => ({}));
    if (r.status === 429 || r.status >= 500) { last = j?.error?.message || "OpenAI " + r.status; await sleep(3000 * (a + 1)); continue; }
    if (!r.ok) throw new Error(j?.error?.message || "OpenAI " + r.status);
    let t = ""; for (const x of j.output || []) if (x.type === "message") for (const c of x.content || []) if (c.type === "output_text") t += c.text || "";
    return JSON.parse(t);
  }
  throw new Error("AI busy: " + last.slice(0, 120));
}
const S = (props: Record<string, unknown>) => ({ type: "object", additionalProperties: false, required: Object.keys(props), properties: props });
const str = { type: "string" }, arr = (i: unknown) => ({ type: "array", items: i });

// ---------- Shopify ----------
async function shopToken(shop: string, fresh = false): Promise<string> {
  const fixed = await secret("shopify_token"); if (fixed) return fixed;
  const cached = fresh ? null : await secret("shopify_access");
  if (cached) { try { const c = JSON.parse(cached); if (c.t && c.exp > Date.now() + 10 * 60000) return c.t; } catch (_) { /* */ } }
  const id = await secret("shopify_client_id"), sec = await secret("shopify_client_secret");
  if (!id || !sec) throw new Error("Shopify not connected");
  const r = await fetch(`https://${shop}/admin/oauth/access_token`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "client_credentials", client_id: id, client_secret: sec }) });
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error("Shopify login failed (" + r.status + ")");
  await admin.from("app_secrets").upsert({ key: "shopify_access", value: JSON.stringify({ t: j.access_token, exp: Date.now() + (Number(j.expires_in) || 86399) * 1000 }) });
  return String(j.access_token);
}
async function gql(query: string, variables: Record<string, unknown> = {}) {
  const shop = await setting("shopify_domain"); if (!shop) throw new Error("Shopify not connected");
  let token = await shopToken(shop); let refreshed = false;
  for (let a = 0; a < 6; a++) {
    const r = await fetch(`https://${shop}/admin/api/2026-07/graphql.json`, { method: "POST", headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": token }, body: JSON.stringify({ query, variables }) });
    if (r.status === 429) { await sleep(1500); continue; }
    const j: any = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error("Shopify API " + r.status + (j?.errors ? ": " + JSON.stringify(j.errors).slice(0, 200) : ""));
    if (j.errors) { const s = JSON.stringify(j.errors); if (/THROTTLED/i.test(s)) { await sleep(2000); continue; } if (/ACCESS_DENIED|access denied|scope/i.test(s) && !refreshed) { refreshed = true; token = await shopToken(shop, true); continue; } // new permissions need a fresh login
      if (/ACCESS_DENIED|access denied|scope/i.test(s)) throw new Error("Shopify app is missing a permission: " + s.slice(0, 220)); throw new Error("Shopify: " + s.slice(0, 300)); }
    const th = j.extensions?.cost?.throttleStatus;
    if (th && th.currentlyAvailable < 300) await sleep(Math.ceil((300 - th.currentlyAvailable) / (th.restoreRate || 50)) * 1000);
    return j.data;
  }
  throw new Error("Shopify is busy, try again");
}
let LOC: string | null = null;
async function mainLocation() {
  if (LOC) return LOC;
  const pick = await setting("agent_location", "");
  const d = await gql(`{ locations(first:20){ nodes{ id name isActive fulfillsOnlineOrders } } }`);
  const L = (d.locations?.nodes || []).filter((x: any) => x.isActive);
  const hit = L.find((x: any) => pick && (x.id === pick || x.name.toLowerCase() === pick.toLowerCase())) || L.find((x: any) => x.fulfillsOnlineOrders) || L[0];
  if (!hit) throw new Error("No active Shopify location found");
  LOC = hit.id; return LOC;
}
let PUBS: { id: string; name: string }[] | null = null;
async function publications() {
  if (PUBS) return PUBS;
  try { const d = await gql(`{ publications(first:30){ nodes{ id name } } }`); PUBS = d.publications?.nodes || []; } catch (_) { PUBS = []; }
  return PUBS!;
}
async function publishAll(productId: string) {
  // Make the product available on every sales channel (Online Store, Shop, Agentic, Interakt, ...)
  const pubs = await publications(); if (!pubs.length) return { ok: [], failed: ["Could not read sales channels (needs read_publications)"] };
  const ok: string[] = [], failed: string[] = [];
  for (const p of pubs) {
    try { const r = await gql(`mutation($id:ID!,$p:ID!){ publishablePublish(id:$id, input:[{publicationId:$p}]){ userErrors{ message } } }`, { id: productId, p: p.id }); const e = r.publishablePublish?.userErrors?.[0]?.message; if (e) failed.push(p.name + ": " + e); else ok.push(p.name); }
    catch (e) { failed.push(p.name + ": " + String((e as Error).message).slice(0, 80)); }
  }
  return { ok, failed };
}
const collCache: Record<string, string | null> = {};
async function collectionId(title: string) {
  const t = title.trim(); if (!t) return null; const k = t.toLowerCase();
  if (k in collCache) return collCache[k];
  const d = await gql(`query($q:String!){ collections(first:10, query:$q){ nodes{ id title handle } } }`, { q: `title:"${t.replace(/"/g, "")}"` });
  collCache[k] = (d.collections?.nodes || []).find((c: any) => c.title.toLowerCase() === k || c.handle === k)?.id || null;
  return collCache[k];
}

// ---------- Shopify lookups used to build products like the store's own ----------
type MfDef = { ns: string; key: string; type: string; moType?: string | null; moDefId?: string | null };
let DEFS: Record<string, MfDef> | null = null;
async function mfDefs() {
  if (DEFS) return DEFS; DEFS = {};
  let after: string | null = null;
  for (let i = 0; i < 10; i++) {
    const d: any = await gql(`query($a:String){ metafieldDefinitions(ownerType: PRODUCT, first: 250, after: $a){ nodes{ namespace key type{ name } validations{ name value } } pageInfo{ hasNextPage endCursor } } }`, { a: after });
    for (const n of d.metafieldDefinitions?.nodes || []) {
      const v = (n.validations || []).find((x: any) => /metaobject_definition_id/.test(x.name));
      DEFS[n.namespace + "." + n.key] = { ns: n.namespace, key: n.key, type: n.type.name, moDefId: v ? String(v.value).replace(/^\["?|"?\]$/g, "").split('","')[0] : null };
    }
    if (!d.metafieldDefinitions?.pageInfo?.hasNextPage) break; after = d.metafieldDefinitions.pageInfo.endCursor;
  }
  return DEFS;
}
const moTypeCache: Record<string, string | null> = {};
async function moTypeOf(def: MfDef) {
  if (def.moType !== undefined && def.moType !== null) return def.moType;
  if (def.moDefId) {
    if (!(def.moDefId in moTypeCache)) { try { const d = await gql(`query($id:ID!){ metaobjectDefinition(id:$id){ type } }`, { id: def.moDefId }); moTypeCache[def.moDefId] = d.metaobjectDefinition?.type || null; } catch (_) { moTypeCache[def.moDefId] = null; } }
    def.moType = moTypeCache[def.moDefId];
  }
  if (!def.moType && def.ns === "shopify") def.moType = "shopify--" + def.key; // Shopify's standard category values (size, color-pattern, fabric...)
  return def.moType || null;
}
const moCache: Record<string, { id: string; handle: string; name: string }[]> = {};
const slug = (s: string) => String(s || "").toLowerCase().normalize("NFKD").replace(/[^\w\s-]/g, "").trim().replace(/[\s_]+/g, "-").replace(/-+/g, "-");
async function metaobjectId(type: string, val: string) {
  if (!moCache[type]) {
    moCache[type] = []; let after: string | null = null;
    for (let i = 0; i < 8; i++) {
      const d: any = await gql(`query($t:String!,$a:String){ metaobjects(type:$t, first:250, after:$a){ nodes{ id handle displayName } pageInfo{ hasNextPage endCursor } } }`, { t: type, a: after });
      for (const n of d.metaobjects?.nodes || []) moCache[type].push({ id: n.id, handle: n.handle, name: String(n.displayName || "") });
      if (!d.metaobjects?.pageInfo?.hasNextPage) break; after = d.metaobjects.pageInfo.endCursor;
    }
  }
  const v = String(val).trim(), lv = v.toLowerCase();
  const L = moCache[type];
  return (L.find((x) => x.handle === v) || L.find((x) => x.name.toLowerCase() === lv) || L.find((x) => x.handle === slug(v)) || L.find((x) => x.handle.replace(/-\d+$/, "") === slug(v)))?.id || null;
}
const prodCache: Record<string, string | null> = {};
async function productIdByHandle(h: string) {
  if (h in prodCache) return prodCache[h];
  try { const d = await gql(`query($h:String!){ productByIdentifier(identifier:{handle:$h}){ id } }`, { h }); prodCache[h] = d.productByIdentifier?.id || null; } catch (_) { prodCache[h] = null; }
  return prodCache[h];
}
const catCache: Record<string, string | null> = {};
async function categoryId(path: string) {
  const p = path.trim(); if (!p) return null; if (p in catCache) return catCache[p];
  const last = p.split(">").pop()!.trim();
  try {
    const d = await gql(`query($s:String!){ taxonomy{ categories(first:20, search:$s){ nodes{ id fullName name } } } }`, { s: last });
    const N = d.taxonomy?.categories?.nodes || [];
    catCache[p] = (N.find((c: any) => c.fullName.toLowerCase() === p.toLowerCase()) || N.find((c: any) => c.name.toLowerCase() === last.toLowerCase()))?.id || null;
  } catch (_) { catCache[p] = null; }
  return catCache[p];
}
// Turns a sheet cell into the value format Shopify expects for that metafield's type
async function mfValue(def: MfDef, raw: string, warn: (t: string) => void): Promise<string | null> {
  const t = def.type; const isList = t.startsWith("list."); const base = t.replace(/^list\./, "");
  const parts = isList ? raw.split(/\s*;\s*|\n/).map((x) => x.trim()).filter(Boolean) : [raw.trim()];
  const conv = async (x: string): Promise<string | number | boolean | null> => {
    if (base === "metaobject_reference" || base === "mixed_reference") { const ty = await moTypeOf(def); const id = ty ? await metaobjectId(ty, x) : null; if (!id) warn(`${def.ns}.${def.key}: "${x}" not found`); return id; }
    if (base === "product_reference") { const id = await productIdByHandle(x); if (!id) warn(`${def.ns}.${def.key}: product "${x}" not found`); return id; }
    if (base === "collection_reference") { const id = await collectionId(x); if (!id) warn(`${def.ns}.${def.key}: collection "${x}" not found`); return id; }
    if (/file_reference|page_reference|variant_reference|customer_reference|company_reference/.test(base)) { warn(`${def.ns}.${def.key}: ${base} values are skipped, set them in Shopify`); return null; }
    if (base === "boolean") return /^(true|yes|1)$/i.test(x);
    if (base === "number_integer") return Math.round(Number(String(x).replace(/^'/, "")));
    if (base === "number_decimal") return Number(String(x).replace(/^'/, ""));
    if (base === "rich_text_field") return x.startsWith("{") ? x : JSON.stringify({ type: "root", children: x.split(/\n{2,}/).map((p) => ({ type: "paragraph", children: [{ type: "text", value: p }] })) });
    return String(x).replace(/^'/, "");
  };
  const vals: any[] = []; for (const p of parts) { const v = await conv(p); if (v !== null && v !== undefined && !(typeof v === "number" && isNaN(v))) vals.push(v); }
  if (!vals.length) return null;
  if (isList) return JSON.stringify(vals);
  const v = vals[0]; return typeof v === "string" ? v : String(v);
}

// ===================== LISTING AGENT =====================
// Accepts either (a) a Shopify product export CSV (Handle, Option1 Name, Variant SKU, metafield columns ...)
// or (b) a simple sheet (Title, SKU, Size, Price, MRP, Cost Price, Stock ...). Both become the same product shape.
const ALIAS: Record<string, string[]> = {
  title: ["title", "product name", "product title", "name", "product"],
  description: ["description", "desc", "body", "product description", "details"],
  sku: ["sku", "sku code", "item code", "code"],
  price: ["price", "selling price", "sp", "offer price", "sale price"],
  mrp: ["mrp", "compare at price", "compare_at_price", "compare price", "original price", "mrp / slash price"],
  cost: ["cost", "cost price", "cp", "purchase price", "total cost price (direct + indirect)"],
  size: ["size"], color: ["color", "colour"], pack: ["pack", "packs"],
  stock: ["stock", "qty", "quantity", "inventory", "virtual inventory"],
  type: ["product type", "type"], vendor: ["vendor", "brand"], tags: ["tags", "tag"],
  collection: ["collection", "collections"], barcode: ["barcode", "ean", "upc"],
  weight: ["weight", "weight (g)", "weight grams", "grams"], fabric: ["fabric", "material"],
  category: ["product category", "category"], group: ["group", "handle", "parent", "style code"],
  template: ["theme template", "template", "template suffix"], seo_title: ["seo title"], seo_description: ["seo description", "meta description"],
};
const norm = (s: string) => String(s || "").toLowerCase().replace(/[_\-]+/g, " ").replace(/\s+/g, " ").trim();
const num = (v: any) => { const s = String(v ?? "").trim().replace(/^'/, ""); if (!s) return null; const n = Number(s.replace(/[₹,\s]|rs\.?|inr/gi, "")); return isFinite(n) ? n : null; };
const esc = (s: string) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]!));
const toHtml = (t: string) => /<\/?(p|ul|li|br|h\d|strong|b)\b/i.test(t) ? t : t.split(/\n{2,}/).map((p) => "<p>" + esc(p.trim()).replace(/\n/g, "<br>") + "</p>").join("");
const cell = (r: Record<string, any>, k: string) => { const v = r[k]; return v == null ? "" : String(v).trim(); };
const splitList = (s: string) => String(s || "").split(/[,|]/).map((x) => x.trim()).filter(Boolean);

function fromShopifyCsv(rows: Record<string, any>[]) {
  const keys = Object.keys(rows[0] || {});
  const mfCols = keys.map((k) => ({ k, m: /\(product\.metafields\.([^.]+)\.([^)]+)\)\s*$/.exec(k) })).filter((x) => x.m).map((x) => ({ col: x.k, ns: x.m![1], key: x.m![2] }));
  const byHandle: Record<string, Record<string, any>[]> = {};
  rows.forEach((r, i) => { const h = cell(r, "Handle"); if (!h) return; r.__row = i + 2; (byHandle[h] ||= []).push(r); });
  return Object.entries(byHandle).map(([handle, list]) => {
    const f = list[0];
    const options: any[] = [];
    for (const n of [1, 2, 3]) { const name = cell(f, `Option${n} Name`); if (!name || name === "Title") continue; const lt = cell(f, `Option${n} Linked To`); const m = /product\.metafields\.([^.]+)\.(.+)$/.exec(lt); options.push({ name, n, linked: m ? { ns: m[1], key: m[2] } : null }); }
    const variants = list.filter((r) => cell(r, "Variant SKU") || cell(r, "Variant Price") || options.some((o) => cell(r, `Option${o.n} Value`))).map((r) => ({
      row: r.__row, opt: options.map((o) => cell(r, `Option${o.n} Value`)), sku: cell(r, "Variant SKU"), price: num(r["Variant Price"]), mrp: num(r["Variant Compare At Price"]), cost: num(r["Cost per item"]),
      stock: num(r["Variant Inventory Qty"] ?? r["Inventory Available"] ?? r["Stock"]), grams: num(r["Variant Grams"]), policy: cell(r, "Variant Inventory Policy") || "deny",
      taxable: cell(r, "Variant Taxable") ? /true/i.test(cell(r, "Variant Taxable")) : true, ship: cell(r, "Variant Requires Shipping") ? /true/i.test(cell(r, "Variant Requires Shipping")) : true,
      barcode: (cell(r, "Variant Barcode") || cell(r, "Variant Barcodes")).replace(/^'/, "") || null, image: cell(r, "Variant Image") || null,
    }));
    const images = list.filter((r) => cell(r, "Image Src")).map((r) => ({ src: cell(r, "Image Src"), alt: cell(r, "Image Alt Text"), pos: num(r["Image Position"]) || 99 })).sort((a, b) => a.pos - b.pos);
    const metafields = mfCols.map((c) => ({ ns: c.ns, key: c.key, value: cell(f, c.col) })).filter((x) => x.value && !/^app--/.test(x.ns));
    return {
      handle, title: cell(f, "Title"), body_html: cell(f, "Body (HTML)"), vendor: cell(f, "Vendor"), category: cell(f, "Product Category"), type: cell(f, "Type"),
      tags: splitList(cell(f, "Tags")), published: !/false/i.test(cell(f, "Published")), seo_title: cell(f, "SEO Title"), seo_description: cell(f, "SEO Description"),
      template: cell(f, "Template Suffix") || cell(f, "Theme Template"), collections: splitList(cell(f, "Collections") || cell(f, "Collection")),
      options, variants, images, metafields, firstRow: f.__row,
    };
  });
}
function mapRow(r: Record<string, any>) {
  const out: any = { extra: {} }; const used = new Set<string>(); const keys = Object.keys(r);
  for (const [f, al] of Object.entries(ALIAS)) { const k = keys.find((x) => !used.has(x) && al.includes(norm(x))); if (k) { out[f] = r[k]; used.add(k); } }
  for (const k of keys) if (!used.has(k) && String(r[k] ?? "").trim()) out.extra[k] = String(r[k]).slice(0, 300);
  return out;
}
function fromSimpleSheet(rows: Record<string, any>[]) {
  const mapped = rows.map((r, i) => ({ ...mapRow(r), row: i + 2 }));
  const groups: Record<string, any[]> = {};
  for (const m of mapped) { const g = norm(m.group || m.title || "") || "row-" + m.row; (groups[g] ||= []).push(m); }
  return Object.values(groups).map((list) => {
    const f = list[0]; const pick = (k: string) => String(list.find((x) => String(x[k] ?? "").trim())?.[k] ?? "").trim();
    const title = pick("title");
    const optDefs = [["size", "Size"], ["color", "Color"], ["pack", "Packs"]].filter(([k]) => list.some((x) => String(x[k] ?? "").trim()));
    return {
      handle: slug(pick("group") && !/\s/.test(pick("group")) ? pick("group") : title), title, body_html: "", description: pick("description"), vendor: pick("vendor") || "Putchi", category: pick("category"), type: pick("type"),
      tags: splitList(pick("tags")), published: true, seo_title: pick("seo_title"), seo_description: pick("seo_description"), template: pick("template"), collections: splitList(pick("collection")), fabric: pick("fabric"),
      options: optDefs.map(([, name], i) => ({ name, n: i + 1, linked: null })),
      variants: list.map((x) => ({ row: x.row, opt: optDefs.map(([k]) => String(x[k] ?? "").trim() || "Default"), sku: String(x.sku || "").trim(), price: num(x.price), mrp: num(x.mrp), cost: num(x.cost), stock: num(x.stock), grams: num(x.weight), policy: "deny", taxable: true, ship: true, barcode: String(x.barcode || "").trim() || null, image: null })),
      images: [], metafields: [], extra: f.extra, firstRow: f.row,
    };
  });
}

async function listingCheck(batchId: number, rows: any[]) {
  const R = await rules();
  const isShopify = rows.length && Object.keys(rows[0]).some((k) => k.trim() === "Handle") && Object.keys(rows[0]).some((k) => k.trim() === "Variant SKU");
  const products = isShopify ? fromShopifyCsv(rows) : fromSimpleSheet(rows);
  const skuCount: Record<string, number> = {};
  products.forEach((p: any) => p.variants.forEach((v: any) => { const s = v.sku.toUpperCase(); if (s) skuCount[s] = (skuCount[s] || 0) + 1; }));
  const items: any[] = [];
  for (const p of products as any[]) {
    const issues: { level: string; text: string }[] = [];
    if (!p.title) issues.push({ level: "block", text: `Row ${p.firstRow}: title is missing` });
    if (!p.handle) issues.push({ level: "block", text: `Row ${p.firstRow}: handle is missing` });
    if (!p.variants.length) issues.push({ level: "block", text: "No variants (SKU / price rows) found" });
    const combos = new Set<string>();
    for (const v of p.variants) {
      if (!v.sku) issues.push({ level: "block", text: `Row ${v.row}: SKU is missing` });
      else if (skuCount[v.sku.toUpperCase()] > 1) issues.push({ level: "block", text: `Row ${v.row}: SKU ${v.sku} appears more than once in the sheet` });
      if (v.price == null || v.price <= 0) issues.push({ level: "block", text: `Row ${v.row}: price is missing or zero` });
      if (v.price && v.cost != null && v.cost >= v.price) issues.push({ level: "block", text: `Row ${v.row}: selling price ${inr(v.price)} is not above cost ${inr(v.cost)}` });
      else if (v.price && v.cost != null && (v.price - v.cost) / v.price * 100 < R.min_margin_pct) issues.push({ level: "warn", text: `Row ${v.row}: margin is only ${Math.round((v.price - v.cost) / v.price * 100)}% (target ${R.min_margin_pct}%)` });
      if (v.price && v.cost == null) issues.push({ level: "warn", text: `Row ${v.row}: no cost price, so margin can't be checked` });
      if (v.mrp != null && v.price != null && v.mrp < v.price) { issues.push({ level: "warn", text: `Row ${v.row}: compare-at ${inr(v.mrp)} is below the price, so it was left out` }); v.mrp = null; }
      if (p.options.length && v.opt.some((x: string) => !x)) issues.push({ level: "block", text: `Row ${v.row}: an option value (${p.options.map((o: any) => o.name).join(" / ")}) is empty` });
      const c = v.opt.join("|").toLowerCase(); if (combos.has(c)) issues.push({ level: "block", text: `Row ${v.row}: option combination ${v.opt.join(" / ")} repeats` }); combos.add(c);
    }
    if (p.variants.length && p.variants.every((v: any) => v.stock == null)) issues.push({ level: "warn", text: "No stock column, so stock was set to 0 (existing drafts keep their stock)" });
    if (!p.collections.length) issues.push({ level: "warn", text: "No collections given" });
    items.push({ batch_id: batchId, grp: p.handle.slice(0, 200), title: p.title || "(no title)", sku_list: p.variants.map((v: any) => v.sku).filter(Boolean), data: { ...p, format: isShopify ? "shopify" : "simple" }, issues, status: issues.some((x) => x.level === "block") ? "blocked" : "ready" });
  }
  // Write only what is missing (description, SEO, tags)
  const need = items.filter((x) => x.status === "ready" && (!x.data.body_html || !x.data.seo_title || !x.data.seo_description || !x.data.tags.length));
  const brief = (await setting("social_brief", "")).slice(0, 1200);
  for (let i = 0; i < need.length; i += 10) {
    const chunk = need.slice(i, i + 10);
    try {
      const out = await ai(
        "You write Shopify product copy for The Putchi (theputchi.com), an Indian maternity, nursing/feeding, postpartum and baby wear brand. For each product: " +
        "description_html = if body_html is empty, write it in the brand's usual structure: a bold one-line intro paragraph, <p><strong>Fabric</strong>: ...</p>, <p><strong>Description:</strong></p> with 2 bullet lines, <p><strong>Why You'll Love It:</strong></p> with 4-6 bold-led bullet lines, <p><strong>Perfect For:</strong></p> with 1-2 lines; use only facts given. If body_html is given, return it unchanged. " +
        "seo_title max 60 characters. seo_description max 155 characters. tags: 5-8 tags shoppers would search. Never invent prices, fabric, sizes or claims not given. Indian English, warm, no hype." + (brief ? "\nBRAND BRIEF: " + brief : ""),
        JSON.stringify(chunk.map((x, k) => ({ i: k, title: x.data.title, body_html: x.data.body_html, description: x.data.description || "", type: x.data.type, fabric: x.data.fabric || "", options: x.data.options.map((o: any, j: number) => ({ name: o.name, values: [...new Set(x.data.variants.map((v: any) => v.opt[j]))] })), extra: x.data.extra || {} }))),
        "copy", S({ products: arr(S({ i: { type: "integer" }, description_html: str, seo_title: str, seo_description: str, tags: arr(str) })) }),
      );
      for (const p of out.products || []) {
        const it = chunk[p.i]; if (!it) continue; const d = it.data;
        if (!d.body_html) d.body_html = d.description ? toHtml(d.description) : p.description_html;
        d.seo_title = d.seo_title || p.seo_title.slice(0, 70); d.seo_description = d.seo_description || p.seo_description.slice(0, 160);
        if (!d.tags.length) d.tags = [...new Set(p.tags.map((t: string) => t.toLowerCase()))].slice(0, 10);
      }
    } catch (e) { for (const it of chunk) { it.issues.push({ level: "warn", text: "AI copy failed (" + String((e as Error).message).slice(0, 80) + ")" }); if (!it.data.body_html && it.data.description) it.data.body_html = toHtml(it.data.description); } }
  }
  for (let i = 0; i < items.length; i += 100) { const { error } = await admin.from("listing_items").insert(items.slice(i, i + 100)); if (error) throw new Error(error.message); }
  await batchCounts(batchId, "uploading");
}
async function batchCounts(batchId: number, status?: string) {
  const { data } = await admin.from("listing_items").select("status").eq("batch_id", batchId);
  const c: Record<string, number> = {}; (data || []).forEach((x: any) => c[x.status] = (c[x.status] || 0) + 1);
  const up: any = { counts: c, updated_at: now() }; if (status) up.status = status;
  await admin.from("listing_batches").update(up).eq("id", batchId); return c;
}
// Creates the product as a Shopify draft, or overwrites it if a DRAFT with the same handle exists. Live products are never touched.
async function upsertDraft(it: any) {
  const d = it.data; const warns: string[] = []; const warn = (t: string) => { if (!warns.includes(t)) warns.push(t); };
  const ex = await gql(`query($h:String!){ productByIdentifier(identifier:{handle:$h}){ id status title variants(first:250){ nodes{ id sku inventoryItem{ id } } } } }`, { h: d.handle });
  const cur = ex.productByIdentifier;
  if (cur && cur.status !== "DRAFT") throw new Error(`"${cur.title}" already uses this handle and is ${cur.status.toLowerCase()} in Shopify, so it was not changed. Only drafts are overwritten.`);
  // SKU clash with a different product
  const skus = d.variants.map((v: any) => v.sku).filter(Boolean);
  for (let i = 0; i < skus.length; i += 20) {
    const q = skus.slice(i, i + 20).map((s: string) => `sku:"${s.replace(/"/g, "")}"`).join(" OR ");
    const r = await gql(`query($q:String!){ productVariants(first:50, query:$q){ nodes{ sku product{ id handle title } } } }`, { q });
    const clash = (r.productVariants?.nodes || []).find((n: any) => skus.includes(n.sku) && (!cur || n.product.id !== cur.id));
    if (clash) throw new Error(`SKU ${clash.sku} is already used by "${clash.product.title}" (${clash.product.handle}). Nothing was changed.`);
  }
  const defs = await mfDefs(); const loc = await mainLocation();
  // options (linked to Shopify standard values when the sheet says so)
  const productOptions: any[] = []; const linkedIds: Record<number, Record<string, string>> = {};
  for (const [j, o] of d.options.entries()) {
    const vals = [...new Set(d.variants.map((v: any) => v.opt[j]))] as string[];
    if (o.linked) {
      const def = defs[o.linked.ns + "." + o.linked.key] || { ns: o.linked.ns, key: o.linked.key, type: "list.metaobject_reference" };
      const ty = await moTypeOf(def); const map: Record<string, string> = {};
      for (const v of vals) { const id = ty ? await metaobjectId(ty, v) : null; if (!id) throw new Error(`${o.name} value "${v}" is not one of the store's ${o.name} values (${o.linked.ns}.${o.linked.key})`); map[v] = id; }
      linkedIds[j] = map;
      productOptions.push({ name: o.name, position: j + 1, linkedMetafield: { namespace: o.linked.ns, key: o.linked.key, values: vals.map((v) => map[v]) } });
    } else productOptions.push({ name: o.name, position: j + 1, values: vals.map((name) => ({ name })) });
  }
  if (!productOptions.length) productOptions.push({ name: "Title", position: 1, values: [{ name: "Default Title" }] });
  const oldBySku: Record<string, any> = {}; (cur?.variants?.nodes || []).forEach((v: any) => { if (v.sku) oldBySku[v.sku] = v; });
  const variants = d.variants.map((v: any) => {
    const ov = d.options.length ? d.options.map((o: any, j: number) => linkedIds[j] ? { optionName: o.name, linkedMetafieldValue: linkedIds[j][v.opt[j]] } : { optionName: o.name, name: v.opt[j] }) : [{ optionName: "Title", name: "Default Title" }];
    const x: any = { optionValues: ov, price: String(v.price), compareAtPrice: v.mrp ? String(v.mrp) : null, sku: v.sku, inventoryPolicy: /continue/i.test(v.policy) ? "CONTINUE" : "DENY", taxable: v.taxable,
      inventoryItem: { sku: v.sku, tracked: true, requiresShipping: v.ship, cost: v.cost != null ? String(v.cost) : null, ...(v.grams ? { measurement: { weight: { value: v.grams, unit: "GRAMS" } } } : {}) } };
    if (v.barcode) x.barcode = v.barcode;
    if (oldBySku[v.sku]) x.id = oldBySku[v.sku].id; else x.inventoryQuantities = [{ locationId: loc, name: "available", quantity: Math.max(0, Math.round(v.stock || 0)) }];
    return x;
  });
  const input: any = { handle: d.handle, title: d.title, descriptionHtml: d.body_html || "", vendor: d.vendor || "Putchi", productType: d.type || null, tags: d.tags, status: "DRAFT",
    seo: { title: d.seo_title || null, description: d.seo_description || null }, productOptions, variants };
  const tpl = String(d.template || "").trim(); if (tpl && !/^default( product)?$/i.test(tpl)) input.templateSuffix = tpl.replace(/^product\./i, "");
  if (d.category) { const cid = await categoryId(d.category); if (cid) input.category = cid; else warn("Category not found: " + d.category); }
  if (d.collections?.length) { const ids: string[] = []; for (const c of d.collections) { const id = await collectionId(c); if (id) ids.push(id); else warn("Collection not found (skipped): " + c); } if (ids.length) input.collections = ids; }
  if (d.images?.length) input.files = d.images.map((im: any) => ({ originalSource: im.src, alt: im.alt || d.title, contentType: "IMAGE" }));
  // metafields: skip the ones Shopify fills from linked options
  const linkedKeys = new Set(d.options.filter((o: any) => o.linked).map((o: any) => o.linked.ns + "." + o.linked.key));
  const mfs: any[] = [];
  for (const m of d.metafields || []) {
    const k = m.ns + "." + m.key; if (linkedKeys.has(k)) continue;
    let def = defs[k]; if (!def) { if (m.ns === "shopify") def = { ns: m.ns, key: m.key, type: "list.metaobject_reference" }; else { warn(`Metafield ${k} has no definition in Shopify (skipped)`); continue; } }
    try { const value = await mfValue(def, m.value, warn); if (value != null) mfs.push({ namespace: m.ns, key: m.key, type: def.type, value }); } catch (e) { warn(`${k}: ${String((e as Error).message).slice(0, 80)}`); }
  }
  if (mfs.length) input.metafields = mfs;
  const M = `mutation($input:ProductSetInput!,$id:ProductSetIdentifiers){ productSet(input:$input, identifier:$id, synchronous:true){ product{ id handle variants(first:250){ nodes{ sku inventoryItem{ id } } } } userErrors{ field message } } }`;
  let r = await gql(M, { input, id: cur ? { id: cur.id } : null });
  let ue = r.productSet?.userErrors || [];
  // A bad metafield value should not block the whole product: drop those metafields, retry once, and report them
  const badMf = ue.filter((x: any) => (x.field || [])[1] === "metafields" || (x.field || [])[0] === "metafields").map((x: any) => ({ i: Number((x.field || []).find((f: string) => /^\d+$/.test(f))), msg: x.message }));
  if (ue.length && badMf.length === ue.length && input.metafields) {
    const drop = new Set(badMf.map((b: any) => b.i));
    badMf.forEach((b: any) => { const m = input.metafields[b.i]; if (m) warn(`Metafield ${m.namespace}.${m.key} skipped: ${b.msg}`); });
    input.metafields = input.metafields.filter((_: any, i: number) => !drop.has(i));
    r = await gql(M, { input, id: cur ? { id: cur.id } : null }); ue = r.productSet?.userErrors || [];
  }
  if (ue.length) throw new Error(ue.map((x: any) => (x.field || []).join(".") + " " + x.message).join("; ").slice(0, 500));
  const p = r.productSet.product;
  // stock for variants that already existed in the draft
  if (cur) {
    const qs = d.variants.filter((v: any) => oldBySku[v.sku] && v.stock != null).map((v: any) => ({ inventoryItemId: (p.variants.nodes.find((n: any) => n.sku === v.sku) || oldBySku[v.sku]).inventoryItem.id, locationId: loc, quantity: Math.max(0, Math.round(v.stock)) }));
    if (qs.length) { try { const s = await gql(`mutation($i:InventorySetQuantitiesInput!){ inventorySetQuantities(input:$i){ userErrors{ message } } }`, { i: { name: "available", reason: "correction", ignoreCompareQuantity: true, quantities: qs } }); const e = s.inventorySetQuantities?.userErrors?.[0]?.message; if (e) warn("Stock not updated: " + e); } catch (e) { warn("Stock not updated: " + String((e as Error).message).slice(0, 100)); } }
  }
  const R = await rules();
  if (R.publish_all !== false) { const pr = await publishAll(p.id); if (pr.failed.length) warn("Sales channels not set: " + pr.failed.join("; ").slice(0, 200)); }
  return { id: p.id, handle: p.handle, mode: cur ? "updated" : "created", warns };
}
async function listingPush(batchId: number) {
  const t0 = Date.now();
  const { data: list } = await admin.from("listing_items").select("*").eq("batch_id", batchId).eq("status", "ready").order("id").limit(30);
  for (const it of list || []) {
    if (Date.now() - t0 > 100000) break;
    try {
      const p = await upsertDraft(it);
      const issues = [...(it.issues || []), ...p.warns.map((t) => ({ level: "warn", text: t }))];
      await admin.from("listing_items").update({ status: "draft", product_id: p.id, handle: p.handle, issues, data: { ...it.data, mode: p.mode }, error: null, updated_at: now() }).eq("id", it.id);
    } catch (e) { await admin.from("listing_items").update({ status: "failed", error: String((e as Error).message).slice(0, 600), updated_at: now() }).eq("id", it.id); if (/permission|login failed|not connected/i.test(String((e as Error).message))) break; }
  }
  const { count } = await admin.from("listing_items").select("id", { count: "exact", head: true }).eq("batch_id", batchId).eq("status", "ready");
  if (count && Date.now() - t0 > 100000) { await selfCall({ action: "listing_push", batch_id: batchId }); return; } // more left: continue in a fresh run
  const c = await batchCounts(batchId, "done");
  const { data: done } = await admin.from("listing_items").select("data").eq("batch_id", batchId).eq("status", "draft");
  const upd = (done || []).filter((x: any) => x.data?.mode === "updated").length;
  const { data: b } = await admin.from("listing_batches").select("name,created_by").eq("id", batchId).single();
  const o = await owners();
  const msg = `${(c.draft || 0) - upd} new draft${(c.draft || 0) - upd === 1 ? "" : "s"}` + (upd ? `, ${upd} existing draft${upd > 1 ? "s" : ""} overwritten` : "") + (c.blocked ? `, ${c.blocked} need fixing in the sheet` : "") + (c.failed ? `, ${c.failed} failed` : "") + ". Add images in Shopify and they go live on all sales channels by themselves.";
  await log("listing", `Sheet "${b?.name || batchId}": ${msg}`, "note", { batch_id: batchId, counts: c });
  await notify([o.listing, b?.created_by], "🛍️ Listing agent: " + (b?.name || "sheet") + " done", msg);
}
async function listingWatch() {
  const R = await rules();
  const { data: list } = await admin.from("listing_items").select("id,product_id,title,batch_id").eq("status", "draft").order("updated_at").limit(60);
  const live: string[] = [];
  for (const it of list || []) {
    try {
      const d = await gql(`query($id:ID!){ product(id:$id){ id status media(first:1){ nodes{ id } } } }`, { id: it.product_id });
      const p = d.product;
      if (!p) { await admin.from("listing_items").update({ status: "failed", error: "Deleted in Shopify", updated_at: now() }).eq("id", it.id); continue; }
      const hasImg = (p.media?.nodes || []).length > 0;
      if (p.status === "ACTIVE") { await admin.from("listing_items").update({ status: "live", updated_at: now() }).eq("id", it.id); live.push(it.title); continue; }
      if (hasImg && R.auto_publish) {
        const u = await gql(`mutation($p:ProductUpdateInput!){ productUpdate(product:$p){ product{ id status } userErrors{ message } } }`, { p: { id: p.id, status: "ACTIVE" } });
        const ue = u.productUpdate?.userErrors || []; if (ue.length) throw new Error(ue[0].message);
        if (R.publish_all !== false) await publishAll(p.id);
        await admin.from("listing_items").update({ status: "live", error: null, updated_at: now() }).eq("id", it.id); live.push(it.title);
      } else await admin.from("listing_items").update({ updated_at: now() }).eq("id", it.id);
    } catch (e) { await admin.from("listing_items").update({ error: String((e as Error).message).slice(0, 300), updated_at: now() }).eq("id", it.id); }
  }
  const batches = [...new Set((list || []).map((x: any) => x.batch_id))]; for (const b of batches) await batchCounts(b as number);
  if (live.length) {
    const o = await owners();
    await log("listing", `${live.length} product${live.length > 1 ? "s" : ""} went live: ${live.slice(0, 6).join(", ")}${live.length > 6 ? "…" : ""}`);
    await notify([o.listing, o.marketing], `✅ ${live.length} new product${live.length > 1 ? "s" : ""} live on theputchi.com`, live.slice(0, 8).join(", "));
  }
  return { checked: (list || []).length, live: live.length };
}

// ===================== MARKETING AGENT =====================
const GRAPH = "https://graph.facebook.com/v23.0";
async function meta(path: string, params: Record<string, string> = {}, method = "GET") {
  const tok = await secret("meta_token"); if (!tok) throw new Error("Meta not connected");
  const qs = new URLSearchParams({ ...params, access_token: tok });
  const r = method === "GET" ? await fetch(`${GRAPH}/${path}?${qs}`) : await fetch(`${GRAPH}/${path}`, { method: "POST", body: qs });
  const j: any = await r.json().catch(() => ({}));
  if (j.error) throw new Error("Meta: " + (j.error.error_user_msg || j.error.message || "error").slice(0, 300));
  return j;
}
async function marketingDaily() {
  const R = await rules(); const o = await owners();
  const { data } = await admin.from("ad_daily").select("campaign_id,campaign_name,spend,revenue,purchases").gte("day", istDay(7)).limit(5000);
  const m: Record<string, any> = {};
  (data || []).forEach((r: any) => { const x = m[r.campaign_id] ||= { id: r.campaign_id, name: r.campaign_name, spend: 0, revenue: 0, purchases: 0 }; x.spend += Number(r.spend) || 0; x.revenue += Number(r.revenue) || 0; x.purchases += Number(r.purchases) || 0; });
  const camps = Object.values(m); let made = 0; const notes: string[] = [];
  if (!camps.length) { await log("marketing", "No Meta ad data for the last 7 days, nothing to check."); return { campaigns: 0, proposals: 0 }; }
  for (const c of camps) {
    const roas = c.spend ? c.revenue / c.spend : 0;
    if (c.spend < R.ads_min_spend) continue;
    let info: any; try { info = await meta(c.id, { fields: "name,effective_status,daily_budget,lifetime_budget" }); } catch (e) { notes.push(`${c.name}: ${String((e as Error).message).slice(0, 80)}`); continue; }
    if (info.effective_status !== "ACTIVE") continue;
    const why = `Last 7 days: spend ${inr(c.spend)}, sales ${inr(c.revenue)}, ${c.purchases} purchases, ROAS ${roas.toFixed(2)}.`;
    if (roas < R.ads_pause_roas) {
      if (await propose({ agent: "marketing", kind: "meta_pause", title: `Pause "${c.name}" (ROAS ${roas.toFixed(2)})`, detail: why + ` It is below the ${R.ads_pause_roas} ROAS floor, so it is losing money.`, payload: { id: c.id, level: "campaign", name: c.name, spend7: c.spend, roas }, owner: o.marketing, dedupe: "meta_pause:" + c.id })) made++;
    } else if (roas >= R.ads_scale_roas) {
      const targets: any[] = [];
      if (info.daily_budget) targets.push({ id: c.id, level: "campaign", name: c.name, from: Number(info.daily_budget) });
      else { try { const ad = await meta(`${c.id}/adsets`, { fields: "id,name,effective_status,daily_budget", limit: "50" }); (ad.data || []).filter((a: any) => a.effective_status === "ACTIVE" && a.daily_budget).forEach((a: any) => targets.push({ id: a.id, level: "adset", name: a.name, from: Number(a.daily_budget) })); } catch (_) { /* */ } }
      if (!targets.length) continue;
      targets.forEach((t) => t.to = Math.round(t.from * (1 + R.ads_scale_pct / 100)));
      const from = targets.reduce((s, t) => s + t.from, 0) / 100, to = targets.reduce((s, t) => s + t.to, 0) / 100;
      if (await propose({ agent: "marketing", kind: "meta_budget", title: `Raise "${c.name}" budget ${inr(from)} → ${inr(to)}/day`, detail: why + ` It is above the ${R.ads_scale_roas} ROAS target, so a ${R.ads_scale_pct}% budget step is suggested. Extra spend up to ${inr(to - from)} a day.`, payload: { campaign: c.id, name: c.name, targets, roas }, owner: o.marketing, dedupe: "meta_budget:" + c.id })) made++;
    }
  }
  await log("marketing", `Checked ${camps.length} campaigns, ${made} new proposal${made === 1 ? "" : "s"} for approval.` + (notes.length ? " Could not read: " + notes.slice(0, 3).join("; ") : ""));
  if (made) await notify([o.marketing], `📣 Marketing agent: ${made} ad change${made > 1 ? "s" : ""} need your approval`, "Open AI Team → Agents to approve or reject.");
  return { campaigns: camps.length, proposals: made };
}

// ===================== WAREHOUSE AGENT =====================
async function warehouseDaily() {
  const R = await rules(); const o = await owners();
  const prods: any[] = []; for (let f = 0; ; f += 1000) { const { data } = await admin.from("shop_products").select("product_id,title,variant,sku,stock,price").eq("active", true).range(f, f + 999); prods.push(...(data || [])); if (!data || data.length < 1000) break; }
  const sales: any[] = []; for (let f = 0; ; f += 1000) { const { data } = await admin.from("shop_products_daily").select("product_id,title,units,day").gte("day", istDay(R.dead_days)).range(f, f + 999); sales.push(...(data || [])); if (!data || data.length < 1000) break; }
  const firstDay = sales.reduce((a, s) => (!a || s.day < a ? s.day : a), "" as string);
  const histDays = firstDay ? Math.max(1, Math.round((Date.parse(istDay(0)) - Date.parse(firstDay)) / 864e5)) : 0;
  const P: Record<string, any> = {};
  prods.forEach((p) => { const x = P[p.product_id] ||= { id: p.product_id, title: p.title, stock: 0, price: Number(p.price) || 0, vars: [] as any[] }; x.stock += Math.max(0, p.stock || 0); x.vars.push({ v: p.variant, sku: p.sku, stock: p.stock || 0 }); });
  const u30: Record<string, number> = {}, uAll: Record<string, number> = {};
  sales.forEach((s) => { const k = s.product_id || s.title; uAll[k] = (uAll[k] || 0) + (s.units || 0); if (s.day >= istDay(30)) u30[k] = (u30[k] || 0) + (s.units || 0); });
  const win = Math.min(30, histDays || 30);
  let made = 0; const low: string[] = [];
  for (const p of Object.values(P)) {
    const units = u30[p.id] ?? u30[p.title] ?? 0; if (!units || units < R.reorder_min_units) continue; // too few sales to forecast
    const perDay = units / win; const cover = p.stock / perDay;
    if (cover >= R.reorder_cover_days) continue;
    const qty = Math.max(1, Math.ceil(perDay * R.reorder_target_days - p.stock));
    low.push(p.title);
    if (await propose({ agent: "warehouse", kind: "reorder", title: `Reorder ${p.title}: ${qty} pcs`, detail: `Sold ${units} in the last ${win} days (${perDay.toFixed(1)}/day). Stock ${p.stock} lasts about ${Math.floor(cover)} days. ${qty} pcs gives ${R.reorder_target_days} days of stock. Size-wise stock: ${p.vars.map((v: any) => (v.v || "one") + " " + v.stock).join(", ").slice(0, 300)}`, payload: { product_id: p.id, title: p.title, qty, per_day: perDay, stock: p.stock, variants: p.vars.slice(0, 20) }, owner: o.warehouse, dedupe: "reorder:" + p.id })) made++;
  }
  // Dead stock -> marketing (info, weekly)
  let dead: any[] = [];
  if (histDays >= R.dead_days - 1) {
    dead = Object.values(P).filter((p: any) => p.stock >= R.dead_min_stock && !(uAll[p.id] ?? uAll[p.title])).sort((a: any, b: any) => b.stock * b.price - a.stock * a.price).slice(0, 20);
    if (dead.length) {
      const wk = istDay(0).slice(0, 8) + Math.ceil(Number(istDay(0).slice(8)) / 7);
      await propose({ agent: "warehouse", kind: "dead_stock", title: `${dead.length} products with no sales in ${R.dead_days} days`, detail: "Plan an offer, bundle or content push for these: " + dead.map((p: any) => `${p.title} (${p.stock} pcs, ${inr(p.stock * p.price)})`).join("; "), payload: { items: dead.map((p: any) => ({ id: p.id, title: p.title, stock: p.stock, value: p.stock * p.price })) }, owner: o.marketing, needs_approval: false, dedupe: "dead:" + wk });
    }
  }
  const out = Object.values(P).filter((p: any) => p.stock <= 0 && (u30[p.id] ?? u30[p.title])).length;
  await log("warehouse", `Checked ${Object.keys(P).length} products against ${histDays || 0} days of sales. ${made} new reorder proposal${made === 1 ? "" : "s"}${out ? `, ${out} selling products are out of stock` : ""}${dead.length ? `, ${dead.length} dead-stock items sent to marketing` : ""}.` + (histDays < 14 ? " Sales history is still short, so reorder numbers get better as more days sync." : ""));
  if (made) await notify([o.warehouse], `📦 Warehouse agent: ${made} reorder${made > 1 ? "s" : ""} need your approval`, low.slice(0, 5).join(", "));
  return { products: Object.keys(P).length, proposals: made, dead: dead.length, history_days: histDays };
}

// ===================== EXECUTE APPROVED ACTIONS =====================
async function execute(a: any, by: string) {
  const p = a.payload || {};
  if (a.kind === "meta_pause") { await meta(p.id, { status: "PAUSED" }, "POST"); return { paused: p.id }; }
  if (a.kind === "meta_budget") {
    const done: any[] = [];
    for (const t of p.targets || []) { const cur = await meta(t.id, { fields: "daily_budget" }); if (Number(cur.daily_budget) !== Number(t.from)) throw new Error(`Budget of ${t.name} changed since the proposal (now ${inr(Number(cur.daily_budget) / 100)}). Nothing was changed.`); }
    for (const t of p.targets || []) { await meta(t.id, { daily_budget: String(t.to) }, "POST"); done.push({ id: t.id, to: t.to }); }
    return { updated: done };
  }
  if (a.kind === "reorder") {
    const due = new Date(Date.now() + 3 * 864e5); due.setUTCHours(13, 30, 0, 0);
    const { data } = await admin.from("work_items").insert({ title: `Reorder ${p.title}: ${p.qty} pcs`.slice(0, 200), details: `Approved from Warehouse agent.\n${a.detail || ""}`, area: "Other", created_by: by, assignee: a.owner || by, due_at: due.toISOString(), priority: "high", status: "todo" }).select("id").single();
    return { work_item: data?.id };
  }
  throw new Error("Nothing to run for " + a.kind);
}
async function decide(id: number, approve: boolean, uid: string, isMgr: boolean, note?: string) {
  const { data: a } = await admin.from("agent_actions").select("*").eq("id", id).single();
  if (!a) throw new Error("Not found");
  if (!isMgr && a.owner !== uid) throw new Error("Only the owner or a founder can decide this");
  if (a.status !== "pending") throw new Error("Already " + a.status);
  if (!approve) { await admin.from("agent_actions").update({ status: "rejected", decided_by: uid, decided_at: now(), result: note ? { note } : null, updated_at: now() }).eq("id", id); return { status: "rejected" }; }
  // actions from the cloud agents (prices, products, offers, themes…) are carried out by that agent on its next run
  if (!["meta_pause", "meta_budget", "reorder"].includes(a.kind)) {
    await admin.from("agent_actions").update({ status: "approved", decided_by: uid, decided_at: now(), result: note ? { note } : null, error: null, updated_at: now() }).eq("id", id);
    await log(a.agent, "Approved, the agent will do it on its next run: " + a.title);
    return { status: "approved" };
  }
  await admin.from("agent_actions").update({ status: "running", decided_by: uid, decided_at: now(), updated_at: now() }).eq("id", id);
  try { const result = await execute(a, uid); await admin.from("agent_actions").update({ status: "done", result, error: null, updated_at: now() }).eq("id", id); await log(a.agent, "Done after approval: " + a.title); return { status: "done", result }; }
  catch (e) { const msg = String((e as Error).message).slice(0, 400); await admin.from("agent_actions").update({ status: "failed", error: msg, updated_at: now() }).eq("id", id); return { status: "failed", error: msg }; }
}

// ===================== HEAD AGENT =====================
async function headDaily() {
  const o = await owners();
  const { data: ppl } = await admin.from("profiles").select("id,name").eq("active", true); const nm: Record<string, string> = {}; (ppl || []).forEach((p: any) => nm[p.id] = p.name);
  const since = new Date(Date.now() - 864e5).toISOString();
  const [pend, done24, drafts, live24, logs, sd, ads] = await Promise.all([
    admin.from("agent_actions").select("id,agent,kind,title,owner,created_at").eq("status", "pending").limit(500),
    admin.from("agent_actions").select("agent,kind,title,status").gte("updated_at", since).in("status", ["done", "failed", "rejected"]).limit(200),
    admin.from("listing_items").select("id,title,updated_at,created_at").eq("status", "draft").limit(1000),
    admin.from("listing_items").select("id").eq("status", "live").gte("updated_at", since),
    admin.from("agent_log").select("agent,text,created_at").gte("created_at", since).neq("kind", "brief").order("id", { ascending: false }).limit(40),
    admin.from("shop_daily").select("day,orders,net_sales").gte("day", istDay(7)).order("day"),
    admin.from("ad_daily").select("spend,revenue").gte("day", istDay(7)),
  ]);
  const P = pend.data || [];
  const byOwner: Record<string, number> = {}; P.forEach((a: any) => { const k = a.owner || "none"; byOwner[k] = (byOwner[k] || 0) + 1; });
  const old = P.filter((a: any) => Date.now() - Date.parse(a.created_at) > 864e5);
  const waitImg = (drafts.data || []).filter((d: any) => Date.now() - Date.parse(d.created_at) > 2 * 864e5);
  const sp = (ads.data || []).reduce((t: number, r: any) => t + Number(r.spend || 0), 0), rv = (ads.data || []).reduce((t: number, r: any) => t + Number(r.revenue || 0), 0);
  const facts = {
    date: istDay(0), sales_last_7_days: sd.data || [], ads_7d: { spend: Math.round(sp), revenue: Math.round(rv), roas: sp ? +(rv / sp).toFixed(2) : null },
    approvals_waiting: Object.entries(byOwner).map(([k, v]) => ({ who: nm[k] || "Unassigned", count: v })), approvals_older_than_1_day: old.map((a: any) => ({ who: nm[a.owner] || "?", what: a.title })).slice(0, 15),
    actions_finished_24h: (done24.data || []).map((a: any) => `${a.agent}: ${a.title} (${a.status})`).slice(0, 20),
    listings: { drafts_waiting_for_images: (drafts.data || []).length, waiting_more_than_2_days: waitImg.length, went_live_24h: (live24.data || []).length },
    agent_notes_24h: (logs.data || []).map((l: any) => `${l.agent}: ${l.text}`).slice(0, 25),
    team: { listing: nm[o.listing], marketing: nm[o.marketing], warehouse: nm[o.warehouse], images: nm[o.images], video: nm[o.video] },
  };
  let brief: any;
  try {
    brief = await ai("You are the Head agent of Putchi's AI agent team (listing, marketing, warehouse agents) reporting to the founders each morning. From the facts, write: headline (one line, the most important thing today), points (3-6 short lines with real numbers: sales, ads, approvals waiting and who must act, listings waiting for images, stock), and today (2-4 tasks, each 'Name: task'). Use only the facts. No fluff.", JSON.stringify(facts), "brief", S({ headline: str, points: arr(str), today: arr(str) }));
  } catch (_) {
    brief = { headline: `${P.length} approvals waiting, ${(drafts.data || []).length} drafts waiting for images`, points: facts.approvals_waiting.map((x) => `${x.who}: ${x.count} to approve`), today: [] };
  }
  await log("head", brief.headline, "brief", { ...brief, facts: { approvals: facts.approvals_waiting, listings: facts.listings, ads_7d: facts.ads_7d } });
  await notify(await managers(), "🧭 Head agent: " + brief.headline, [...brief.points, ...brief.today].join(" · "));
  for (const [k, v] of Object.entries(byOwner)) if (k !== "none") await notify([k], `⏳ ${v} agent action${v > 1 ? "s" : ""} waiting for your approval`, "Open AI Team → Agents.");
  if (waitImg.length && o.listing) await notify([o.listing], `🖼️ ${waitImg.length} Shopify draft${waitImg.length > 1 ? "s" : ""} still need images`, waitImg.slice(0, 6).map((d: any) => d.title).join(", "));
  return brief;
}

// ---------- plumbing ----------
async function selfCall(body: any) { const k = await secret("cron_key"); try { await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/ai-agents`, { method: "POST", headers: { "Content-Type": "application/json", "x-cron-key": k || "" }, body: JSON.stringify(body), signal: AbortSignal.timeout(8000) }); } catch (_) { /* fire and forget */ } }
const safe = (agent: string, p: Promise<unknown>) => p.catch(async (e) => { await log(agent, String((e as Error).message || e).slice(0, 500), "error"); });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const b = await req.json().catch(() => ({}));
    const act = String(b.action || ""); const bg = (p: Promise<unknown>) => EdgeRuntime.waitUntil(p);
    let uid: string | null = null, isMgr = false, isCron = false;
    const cron = req.headers.get("x-cron-key");
    if (cron) { if (cron !== await secret("cron_key")) return J({ error: "bad key" }, 401); isCron = true; isMgr = true; }
    else {
      const tok = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
      const { data: ud } = await admin.auth.getUser(tok); if (!ud?.user) return J({ error: "Please sign in again" }, 401);
      const { data: me } = await admin.from("profiles").select("role,active,modules").eq("id", ud.user.id).single();
      if (!me?.active) return J({ error: "Not allowed" }, 403);
      uid = ud.user.id; isMgr = me.role === "admin" || me.role === "founder";
      const o = await owners();
      if (!isMgr && !Object.values(o).includes(uid) && !(me.modules || []).includes("aiteam")) return J({ error: "Not allowed" }, 403);
    }
    const o = await owners();
    const mineOr = (agent: string) => isMgr || o[agent] === uid;

    if (act === "listing_upload") {
      if (!mineOr("listing")) return J({ error: "Only the listing owner or a founder can upload" }, 403);
      const rows = Array.isArray(b.rows) ? b.rows.slice(0, 2000) : []; if (!rows.length) return J({ error: "The sheet has no rows" }, 400);
      const { data: bt, error } = await admin.from("listing_batches").insert({ name: String(b.name || "Sheet").slice(0, 120), created_by: uid, status: "checking" }).select("id").single();
      if (error) throw new Error(error.message);
      const dry = !!b.dry_run; // dry run = check + copy only, nothing sent to Shopify
      bg(safe("listing", listingCheck(bt.id, rows).then(async () => { if (dry) await batchCounts(bt.id, "checked"); else await listingPush(bt.id); }).catch(async (e) => { await admin.from("listing_batches").update({ status: "failed", error: String((e as Error).message).slice(0, 400), updated_at: now() }).eq("id", bt.id); throw e; })));
      return J({ ok: true, batch_id: bt.id });
    }
    if (act === "listing_push") { if (!mineOr("listing")) return J({ error: "Not allowed" }, 403); const id = Number(b.batch_id); if (!isCron) await admin.from("listing_items").update({ status: "ready", error: null }).eq("batch_id", id).eq("status", "failed"); await admin.from("listing_batches").update({ status: "uploading" }).eq("id", id); bg(safe("listing", listingPush(id))); return J({ ok: true }); }
    if (act === "listing_watch") { if (!mineOr("listing")) return J({ error: "Not allowed" }, 403); if (isCron) { bg(safe("listing", listingWatch())); return J({ ok: true }); } return J({ ok: true, ...(await listingWatch()) }); }
    if (act === "marketing_daily") { if (!mineOr("marketing")) return J({ error: "Not allowed" }, 403); bg(safe("marketing", marketingDaily())); return J({ ok: true }); }
    if (act === "warehouse_daily") { if (!mineOr("warehouse")) return J({ error: "Not allowed" }, 403); bg(safe("warehouse", warehouseDaily())); return J({ ok: true }); }
    if (act === "head_daily") { if (!isMgr) return J({ error: "Only founders and admins" }, 403); bg(safe("head", headDaily())); return J({ ok: true }); }
    if (act === "decide") { if (isCron) return J({ error: "Needs a person" }, 403); return J({ ok: true, ...(await decide(Number(b.id), !!b.approve, uid!, isMgr, b.note ? String(b.note).slice(0, 300) : undefined)) }); }
    if (act === "config") {
      if (!isMgr) return J({ error: "Only founders and admins" }, 403);
      if (b.owners && typeof b.owners === "object") { const cur = await owners(); for (const k of ["listing", "marketing", "warehouse", "images", "video"]) if (k in b.owners) cur[k] = b.owners[k] || null; await admin.from("app_settings").upsert({ key: "agent_owners", value: JSON.stringify(cur), updated_at: now() }); }
      if (b.rules && typeof b.rules === "object") { const cur: any = await rules(); for (const k of Object.keys(RULES0)) if (k in b.rules) cur[k] = typeof (RULES0 as any)[k] === "boolean" ? !!b.rules[k] : Number(b.rules[k]); await admin.from("app_settings").upsert({ key: "agent_rules", value: JSON.stringify(cur), updated_at: now() }); }
      return J({ ok: true, owners: await owners(), rules: await rules() });
    }
    return J({ error: "unknown action" }, 400);
  } catch (e) { return J({ error: String((e as Error).message || e) }, 500); }
});
