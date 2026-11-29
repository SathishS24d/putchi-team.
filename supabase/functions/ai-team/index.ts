// Putchi AI Team: 5 teams of AI staff (Build, Design, Research, Content, Office) that work on Putchi's own data.
// Team structure inspired by "The Claude Code Toolkit" guide (The Automation Guy).
import { createClient } from "jsr:@supabase/supabase-js@2";
import { IGK } from "../social-hub/igkit.js";
declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void };
// deno-lint-ignore-file no-explicit-any
const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-key", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const J = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const now = () => new Date().toISOString();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const istDay = (off = 0) => new Date(Date.now() + 5.5 * 3600e3 - off * 864e5).toISOString().slice(0, 10);
async function secret(k: string) { const { data } = await admin.from("app_secrets").select("value").eq("key", k).maybeSingle(); return data?.value as string | undefined; }
async function setting(k: string, d = "") { const { data } = await admin.from("app_settings").select("value").eq("key", k).maybeSingle(); return (data?.value as string | undefined) ?? d; }
const S = (props: Record<string, unknown>) => ({ type: "object", additionalProperties: false, required: Object.keys(props), properties: props });
const str = { type: "string" }, num = { type: "number" }, arr = (i: unknown) => ({ type: "array", items: i });

// ---------- AI engine (same keys as Social) ----------
async function aiOpenAI(key: string, o: any) {
  const model = await setting("aiteam_model", await setting("social_model", await setting("seo_model", "gpt-5-mini")));
  const body: any = { model, input: o.images?.length ? [{ role: "user", content: [{ type: "input_text", text: o.input }, ...o.images.map((u: string) => ({ type: "input_image", image_url: u }))] }] : o.input, instructions: o.instructions };
  if (o.web) body.tools = [{ type: "web_search", user_location: { type: "approximate", country: "IN" } }];
  if (/^(gpt-5|o\d)/.test(model)) body.reasoning = { effort: o.effort || "low" };
  if (o.schema) body.text = { format: { type: "json_schema", name: o.schema.name, schema: o.schema.schema, strict: true } };
  let last = "";
  for (let a = 0; a < 3; a++) {
    const r = await fetch("https://api.openai.com/v1/responses", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + key }, body: JSON.stringify(body), signal: AbortSignal.timeout(140000) });
    const j = await r.json().catch(() => ({}));
    const m = String(j?.error?.message || "") + " " + String(j?.error?.code || "");
    if (/insufficient_quota|billing|credit/i.test(m)) { const e: any = new Error("NO_CREDIT: OpenAI account has no credit."); e.fallback = true; throw e; }
    if (r.status === 429 || r.status >= 500) { last = m || ("OpenAI error " + r.status); await sleep(3000 * (a + 1)); continue; }
    if (!r.ok) { if (r.status === 401) { const e: any = new Error("OpenAI key is not valid."); e.fallback = true; throw e; } throw new Error(j?.error?.message || ("OpenAI error " + r.status)); }
    let t = ""; for (const x of j.output || []) if (x.type === "message") for (const c of x.content || []) if (c.type === "output_text") t += c.text || "";
    return t;
  }
  throw new Error("OpenAI is busy: " + last.slice(0, 160));
}
async function aiClaude(key: string, o: any) {
  const model = await setting("social_claude_model", "claude-sonnet-5-5");
  const tools: any[] = []; if (o.web) tools.push({ type: "web_search_20250305", name: "web_search", max_uses: 5, user_location: { type: "approximate", country: "IN" } });
  if (o.schema) tools.push({ name: "submit_" + o.schema.name, description: "Submit the final answer.", input_schema: o.schema.schema });
  const content: any = o.images?.length ? [{ type: "text", text: o.input }, ...o.images.map((u: string) => ({ type: "image", source: { type: "url", url: u } }))] : o.input;
  const body: any = { model, max_tokens: 16000, system: (o.instructions || "") + (o.schema ? `\n\nWhen done, call submit_${o.schema.name} once with the complete answer.` : ""), messages: [{ role: "user", content }] };
  if (tools.length) body.tools = tools; if (o.schema && !o.web) body.tool_choice = { type: "tool", name: "submit_" + o.schema.name };
  for (let a = 0; a < 3; a++) {
    const r = await fetch("https://api.anthropic.com/v1/messages", { method: "POST", headers: { "Content-Type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" }, body: JSON.stringify(body), signal: AbortSignal.timeout(140000) });
    const j = await r.json().catch(() => ({}));
    if (r.status === 429 || r.status >= 500) { await sleep(4000 * (a + 1)); continue; }
    if (!r.ok) throw new Error(j?.error?.message || ("Claude error " + r.status));
    const tu = (j.content || []).find((c: any) => c.type === "tool_use" && c.name === "submit_" + o.schema?.name);
    if (tu) return JSON.stringify(tu.input);
    if (o.schema && o.web && a < 2) { body.messages = [{ role: "user", content }, { role: "assistant", content: (j.content || []).filter((c: any) => c.type === "text").length ? j.content.filter((c: any) => c.type === "text") : [{ type: "text", text: "Done." }] }, { role: "user", content: "Now submit the final answer with the tool." }]; body.tool_choice = { type: "tool", name: "submit_" + o.schema.name }; body.tools = tools.filter((t) => t.name !== "web_search"); continue; }
    return (j.content || []).filter((c: any) => c.type === "text").map((c: any) => c.text).join("");
  }
  throw new Error("Claude is busy");
}
async function ai(o: any): Promise<string> {
  const oa = await secret("openai_key"), an = await secret("anthropic_key");
  const order = (await setting("social_ai", "auto")) === "claude" ? ["claude", "openai"] : ["openai", "claude"];
  let err: any = null;
  for (const e of order) {
    try { if (e === "openai" && oa) return await aiOpenAI(oa, o); if (e === "claude" && an) return await aiClaude(an, o); }
    catch (x) { err = x; if (o.images?.length && /image|url|download|fetch|media/i.test(String((x as Error).message))) { o = { ...o, images: [] }; continue; } if (!(x as any).fallback && !/NO_CREDIT|not valid/.test(String((x as Error).message))) break; }
  }
  if (!oa && !an) throw new Error("Add an OpenAI or Claude key in Social → Accounts → AI engine.");
  throw err || new Error("AI failed");
}

// ---------- Putchi data the team can read ----------
const sum = (a: any[], k: string) => a.reduce((t, x) => t + (Number(x[k]) || 0), 0);
async function team() { const { data } = await admin.from("profiles").select("id,name,title,role,modules").eq("active", true); return (data || []).map((p: any) => ({ name: p.name, title: p.title || p.role })); }
async function sales(days = 30) {
  const { data: d } = await admin.from("shop_daily").select("day,orders,net_sales,refunds,units,cancelled,cod_orders,prepaid_orders").gte("day", istDay(days)).order("day");
  const { data: t } = await admin.from("shop_targets").select("month,target,orders_target").eq("month", istDay(0).slice(0, 7)).maybeSingle();
  const { data: pd } = await admin.from("shop_products_daily").select("title,units,sales").gte("day", istDay(days)).limit(8000);
  const m: any = {}; (pd || []).forEach((r: any) => { const o = m[r.title] || (m[r.title] = { units: 0, sales: 0 }); o.units += r.units || 0; o.sales += Number(r.sales) || 0; });
  const top = Object.entries(m).sort((a: any, b: any) => b[1].sales - a[1].sales).slice(0, 10).map(([k, v]: any) => ({ product: k, units: v.units, sales: Math.round(v.sales) }));
  const mtd = (d || []).filter((r: any) => r.day.slice(0, 7) === istDay(0).slice(0, 7));
  return { period_days: days, orders: sum(d || [], "orders"), net_sales: Math.round(sum(d || [], "net_sales")), refunds: Math.round(sum(d || [], "refunds")), cancelled: sum(d || [], "cancelled"), cod_orders: sum(d || [], "cod_orders"), prepaid_orders: sum(d || [], "prepaid_orders"), last_7_days: (d || []).slice(-7), month_to_date: { net_sales: Math.round(sum(mtd, "net_sales")), orders: sum(mtd, "orders"), target: t?.target ?? null, orders_target: t?.orders_target ?? null }, top_products: top };
}
async function ads(days = 14) {
  const { data } = await admin.from("ad_daily").select("campaign_name,spend,purchases,revenue,clicks,impressions").gte("day", istDay(days)).limit(5000);
  const m: any = {}; (data || []).forEach((r: any) => { const o = m[r.campaign_name] || (m[r.campaign_name] = { spend: 0, revenue: 0, purchases: 0, clicks: 0, impressions: 0 }); for (const k of ["spend", "revenue", "purchases", "clicks", "impressions"]) o[k] += Number(r[k]) || 0; });
  const camps = Object.entries(m).map(([k, v]: any) => ({ campaign: k, spend: Math.round(v.spend), revenue: Math.round(v.revenue), purchases: v.purchases, roas: v.spend ? Math.round(v.revenue / v.spend * 100) / 100 : null, ctr_pct: v.impressions ? Math.round(v.clicks / v.impressions * 10000) / 100 : null })).sort((a, b) => b.spend - a.spend).slice(0, 12);
  const sp = camps.reduce((t, c) => t + c.spend, 0), rv = camps.reduce((t, c) => t + c.revenue, 0);
  return { period_days: days, spend: sp, revenue: rv, roas: sp ? Math.round(rv / sp * 100) / 100 : null, campaigns: camps };
}
async function customerVoice(days = 30) {
  const since = new Date(Date.now() - days * 864e5).toISOString();
  const { data: t } = await admin.from("cs_tickets").select("category,priority,status,subject,description,resolution,created_at").gte("created_at", since).order("created_at", { ascending: false }).limit(150);
  const { data: r } = await admin.from("shop_returns").select("kind,reason,amount,ptypes,day").gte("day", istDay(days)).limit(400);
  const { data: c } = await admin.from("cs_calls").select("outcome,notes,ai,started_at").gte("started_at", since).order("started_at", { ascending: false }).limit(80);
  const { data: l } = await admin.from("cs_leads").select("status,notes,ai_note,cart_value,recovered").gte("created_at", since).limit(300);
  const rc: any = {}; (r || []).forEach((x: any) => { const k = (x.reason || "unknown").slice(0, 60); rc[k] = (rc[k] || 0) + 1; });
  return { tickets: (t || []).map((x: any) => ({ cat: x.category, pri: x.priority, status: x.status, subject: x.subject, desc: String(x.description || "").slice(0, 200), resolution: String(x.resolution || "").slice(0, 120) })), returns_by_reason: rc, returns_count: (r || []).length, calls: (c || []).map((x: any) => ({ outcome: x.outcome, notes: String(x.notes || "").slice(0, 160), ai: typeof x.ai === "object" ? JSON.stringify(x.ai).slice(0, 240) : String(x.ai || "").slice(0, 240) })), abandoned_carts: { total: (l || []).length, recovered: (l || []).filter((x: any) => x.recovered).length, notes: (l || []).map((x: any) => x.ai_note || x.notes).filter(Boolean).slice(0, 40).map((x: string) => x.slice(0, 140)) } };
}
async function opsData() {
  const y = istDay(1);
  const [sl, ad, tk, lv, ex, at, sr, eod, wk, ppl, st] = await Promise.all([
    sales(7), ads(7),
    admin.from("cs_tickets").select("status,priority,created_at").neq("status", "resolved").limit(500),
    admin.from("leave_requests").select("id").eq("status", "pending"),
    admin.from("expenses").select("amount").eq("status", "pending"),
    admin.from("att_requests").select("id").eq("status", "pending"),
    admin.from("store_reports").select("store_id,total,bills,walkins,kind").eq("day", y),
    admin.from("eod_reports").select("user_id,accomplished,roadblocks,support").eq("day", y),
    admin.from("work_items").select("assignee,status,due_at,priority").neq("status", "done").limit(1000),
    admin.from("profiles").select("id,name").eq("active", true),
    admin.from("stores").select("id,name").eq("active", true),
  ]);
  const nm: any = {}; (ppl.data || []).forEach((p: any) => nm[p.id] = p.name); const sn: any = {}; (st.data || []).forEach((s: any) => sn[s.id] = s.name);
  const overdue = (wk.data || []).filter((w: any) => w.due_at && new Date(w.due_at) < new Date());
  const byA: any = {}; overdue.forEach((w: any) => { const k = nm[w.assignee] || "unassigned"; byA[k] = (byA[k] || 0) + 1; });
  const soc = await admin.from("social_reports").select("report").eq("kind", "brief").order("id", { ascending: false }).limit(1).maybeSingle();
  return { date_yesterday: y, sales_7d: sl, ads_7d: ad, support_open: { total: (tk.data || []).length, high: (tk.data || []).filter((x: any) => x.priority === "high").length }, approvals_pending: { leave: (lv.data || []).length, expenses: (ex.data || []).length, expenses_amount: Math.round(sum(ex.data || [], "amount")), attendance: (at.data || []).length }, stores_yesterday: (sr.data || []).filter((x: any) => x.total != null).map((x: any) => ({ store: sn[x.store_id] || x.store_id, total: x.total, bills: x.bills, walkins: x.walkins })), eod_yesterday: (eod.data || []).map((e: any) => ({ who: nm[e.user_id] || "?", done: String(e.accomplished || "").slice(0, 200), roadblocks: String(e.roadblocks || "").slice(0, 200), needs: String(e.support || "").slice(0, 160) })), work: { open: (wk.data || []).length, overdue: overdue.length, overdue_by_person: byA }, social_brief: soc.data?.report || null };
}
async function eodData(day: string) {
  const { data: e } = await admin.from("eod_reports").select("user_id,accomplished,roadblocks,plan,support").eq("day", day);
  const { data: p } = await admin.from("profiles").select("id,name").eq("active", true); const nm: any = {}; (p || []).forEach((x: any) => nm[x.id] = x.name);
  return (e || []).map((x: any) => ({ who: nm[x.user_id] || "?", done: x.accomplished, roadblocks: x.roadblocks, plan: x.plan, needs: x.support }));
}
async function products(q: string) {
  const qq = String(q || "").trim(); if (!qq) return [];
  const { data } = await admin.from("shop_products").select("title,variant,price,mrp,stock,ptype,tags").ilike("title", `%${qq.slice(0, 60)}%`).eq("active", true).limit(12);
  return data || [];
}
async function socialShort() {
  const { data: a } = await admin.from("social_accounts").select("platform,name,followers");
  const pb = await setting("social_playbook", ""); let p: any = null; try { p = JSON.parse(pb); } catch (_) { /* */ }
  return { accounts: a || [], playbook_focus: p?.biggest_problem_now || null, what_works: p?.what_works?.slice(0, 4) || [] };
}

// ---------- Market Watch: competitors vs Putchi ----------
const GV = "https://graph.facebook.com/v25.0";
async function igCtx() {
  const { data: acc } = await admin.from("social_accounts").select("id,external_id,handle").eq("platform", "instagram").limit(1).maybeSingle(); if (!acc) return null;
  const { data: t } = await admin.from("social_tokens").select("data").eq("account_id", acc.id).maybeSingle();
  let tok = t?.data?.token; if (!tok) { const { data: s2 } = await admin.from("social_secrets").select("secret").eq("account_id", acc.id).maybeSingle(); tok = s2?.secret; }
  return tok ? { id: acc.external_id, handle: acc.handle, token: tok } : null;
}
const med = (xs: number[]) => { const a = xs.filter((x) => x != null && !isNaN(x)).sort((p, q) => p - q); return a.length ? a[Math.floor(a.length / 2)] : null; };
async function igSnap(ctx: any, handle: string) {
  const h = String(handle || "").replace(/^@/, "").trim(); if (!h || !ctx) return null;
  const get = async (mf: string) => { const fields = `business_discovery.username(${h}){username,name,followers_count,follows_count,media_count,media.limit(15){${mf}}}`; const r = await fetch(`${GV}/${ctx.id}?fields=${encodeURIComponent(fields)}&access_token=${encodeURIComponent(ctx.token)}`, { signal: AbortSignal.timeout(20000) }); return await r.json().catch(() => ({})); };
  const base = "like_count,comments_count,timestamp,media_product_type,media_type,permalink,caption,thumbnail_url,media_url";
  let j: any = await get(base + ",view_count"); let viewsOk = true;
  if (j.error && /view_count|nonexist|field/i.test(String(j.error.message || ""))) { j = await get(base); viewsOk = false; }
  if (j.error || !j.business_discovery) return { error: String(j.error?.message || "Not a business/creator account or handle not found").slice(0, 160) };
  const b = j.business_discovery; const m = b.media?.data || [];
  const likes = m.map((x: any) => x.like_count || 0), com = m.map((x: any) => x.comments_count || 0);
  const wk = m.filter((x: any) => Date.now() - new Date(x.timestamp).getTime() < 7 * 864e5).length;
  const mL = med(likes) || 0;
  const views = m.map((x: any) => x.view_count).filter((v: any) => typeof v === "number");
  return { checked_at: now(), views_available: viewsOk && views.length > 0, median_views: views.length ? med(views) : null, likes_hidden: m.filter((x: any) => x.like_count == null).length, followers: b.followers_count, media_count: b.media_count, posts_7d: wk, median_likes: mL, median_comments: med(com), engagement_pct: b.followers_count ? Math.round(((mL + (med(com) || 0)) / b.followers_count) * 10000) / 100 : null, reels_share: m.length ? Math.round(m.filter((x: any) => x.media_product_type === "REELS").length / m.length * 100) : null, posts: m.slice(0, 12).map((x: any) => ({ likes: x.like_count ?? null, comments: x.comments_count ?? null, views: typeof x.view_count === "number" ? x.view_count : null, at: x.timestamp, type: x.media_product_type, url: x.permalink, thumb: x.thumbnail_url || (x.media_type === "IMAGE" ? x.media_url : null) || null, caption: String(x.caption || "").split("\n")[0].slice(0, 120) })) };
}
function domainOf(w: string) { return String(w || "").replace(/^https?:\/\//, "").replace(/\/.*$/, "").trim(); }
async function siteSnap(website: string) {
  const d = domainOf(website); if (!d) return null;
  let all: any[] = [];
  for (let p = 1; p <= 8; p++) {
    try { const r = await fetch(`https://${d}/products.json?limit=250&page=${p}`, { headers: { "User-Agent": "Mozilla/5.0 (compatible; PutchiMarketWatch/1.0)" }, signal: AbortSignal.timeout(12000) }); if (!r.ok) break; const j = await r.json(); const ps = j.products || []; all = all.concat(ps); if (ps.length < 250) break; } catch (_) { break; }
  }
  if (!all.length) return { error: "Product list not public (not a Shopify store, or blocked)" };
  const items = all.map((p: any) => { const v = (p.variants || [])[0] || {}; const price = Number(v.price) || null, cmp = Number(v.compare_at_price) || null; return { id: p.id, title: p.title, type: p.product_type, created: p.created_at || p.published_at, price, mrp: cmp && price && cmp > price ? cmp : null, url: `https://${d}/products/${p.handle}`, image: p.images?.[0]?.src || null }; });
  const prices = items.map((x) => x.price).filter(Boolean) as number[];
  const disc = items.filter((x) => x.mrp);
  const new7 = items.filter((x) => x.created && Date.now() - new Date(x.created).getTime() < 7 * 864e5);
  const new14 = items.filter((x) => x.created && Date.now() - new Date(x.created).getTime() < 14 * 864e5).sort((a, b) => String(b.created).localeCompare(String(a.created)));
  return { products: items.length, price_min: prices.length ? Math.min(...prices) : null, price_median: med(prices), price_max: prices.length ? Math.max(...prices) : null, discount_share_pct: items.length ? Math.round(disc.length / items.length * 100) : null, avg_discount_pct: disc.length ? Math.round(disc.reduce((t, x) => t + (1 - (x.price as number) / (x.mrp as number)), 0) / disc.length * 100) : null, new_7d: new7.length, new_14d: new14.length, new_titles: new7.slice(0, 8).map((x) => x.title), new_items: new14.slice(0, 24).map(({ id: _id, ...x }) => x), checked_at: now(), ids: items.map((x) => x.id).slice(0, 500) };
}
async function mwList() {
  let list: any[] = []; try { list = JSON.parse(await setting("mw_competitors", "[]")); } catch (_) { list = []; }
  const ctx = await igCtx();
  return { ctx, brands: [{ name: "Putchi", website: "theputchi.com", instagram: ctx?.handle || "theputchi", self: true }, ...list.filter((x: any) => x && x.name).slice(0, 12)] };
}
async function prevSnap(brand: string, kind: string) { const { data } = await admin.from("mw_snapshots").select("data,day").eq("brand", brand).eq("kind", kind).lt("day", istDay(0)).order("day", { ascending: false }).limit(1).maybeSingle(); return data; }
async function mwTrack() {
  const { ctx, brands } = await mwList(); const alerts: any[] = [];
  for (const b of brands) {
    const [ig, site] = await Promise.all([igSnap(ctx, b.instagram).catch((e) => ({ error: String(e).slice(0, 120) })), siteSnap(b.website).catch((e) => ({ error: String(e).slice(0, 120) }))]);
    await admin.from("mw_snapshots").delete().eq("brand", b.name).eq("day", istDay(0)).in("kind", ["ig", "site"]);
    if (ig) await admin.from("mw_snapshots").insert({ brand: b.name, kind: "ig", data: { ...ig, handle: b.instagram, self: !!b.self } });
    if (site) await admin.from("mw_snapshots").insert({ brand: b.name, kind: "site", data: { ...site, website: b.website, self: !!b.self } });
    if (b.self) continue;
    const pi = await prevSnap(b.name, "ig"), ps = await prevSnap(b.name, "site");
    if (ig && !(ig as any).error) {
      const g: any = ig; const mL = g.median_likes || 0;
      for (const p of g.posts || []) if (Date.now() - new Date(p.at).getTime() < 3 * 864e5 && mL > 0 && p.likes >= mL * 3 && p.likes >= 200) alerts.push({ brand: b.name, kind: "viral", text: `${b.name} has a post doing ${Math.round(p.likes / mL)}× their usual likes (${p.likes}): "${p.caption}"`, url: p.url });
      const pf = pi?.data?.followers; if (pf && g.followers && (g.followers - pf) / pf >= 0.02) alerts.push({ brand: b.name, kind: "growth", text: `${b.name} gained ${g.followers - pf} followers since ${pi.day} (+${Math.round((g.followers - pf) / pf * 1000) / 10}%).` });
    }
    if (site && !(site as any).error) {
      const st: any = site; const old = new Set(ps?.data?.ids || []);
      if (ps?.data?.ids?.length) { const fresh = (st.ids || []).filter((id: any) => !old.has(id)); if (fresh.length) alerts.push({ brand: b.name, kind: "launch", text: `${b.name} added ${fresh.length} new product${fresh.length > 1 ? "s" : ""}${st.new_titles?.length ? ": " + st.new_titles.slice(0, 3).join(", ") : ""}.`, url: st.new_items?.[0]?.url }); }
      const od = ps?.data?.discount_share_pct; if (od != null && st.discount_share_pct != null && st.discount_share_pct - od >= 15) alerts.push({ brand: b.name, kind: "sale", text: `${b.name} put ${st.discount_share_pct}% of products on discount (was ${od}%). Likely a sale is running.` });
    }
  }
  await admin.from("mw_snapshots").insert({ brand: "_all", kind: "alerts", data: { alerts } });
  if (alerts.length) {
    const { data: ppl } = await admin.from("profiles").select("id,role,modules,active");
    const ids = (ppl || []).filter((p: any) => p.active && (p.role === "founder" || p.role === "admin" || (p.modules || []).includes("aiteam"))).map((p: any) => p.id);
    if (ids.length) await admin.from("notifications").insert(ids.map((u: string) => ({ user_id: u, title: `👀 Market Watch: ${alerts.length} competitor move${alerts.length > 1 ? "s" : ""}`, body: alerts.slice(0, 3).map((a) => a.text).join(" · ").slice(0, 380), kind: "aiteam", ref: "mw" })));
  }
  return { brands: brands.length, alerts: alerts.length };
}
async function mwBoard() {
  const { brands } = await mwList(); const rows: any[] = [];
  for (const b of brands) {
    const { data } = await admin.from("mw_snapshots").select("kind,data,day").eq("brand", b.name).in("kind", ["ig", "site"]).order("day", { ascending: false }).limit(20);
    const ig = (data || []).find((x: any) => x.kind === "ig"), site = (data || []).find((x: any) => x.kind === "site");
    const igOld = (data || []).filter((x: any) => x.kind === "ig" && x.day <= istDay(7)).at(0);
    const { ids: _i, ...sd } = site?.data || {} as any; const { posts: _p, ...gd } = ig?.data || {} as any;
    rows.push({ brand: b.name, self: !!b.self, instagram: gd, followers_7d_change: igOld?.data?.followers && gd.followers ? gd.followers - igOld.data.followers : null, website: sd });
  }
  const { data: al } = await admin.from("mw_snapshots").select("data,day").eq("kind", "alerts").order("id", { ascending: false }).limit(7);
  return { leaderboard: rows, recent_alerts: (al || []).flatMap((x: any) => (x.data?.alerts || []).map((a: any) => ({ ...a, day: x.day }))).slice(0, 25) };
}
async function mwDiscover(replace = false) {
  const CP = S({ competitors: arr(S({ name: str, website: str, instagram: str, why: str })) });
  const out = await ai({ effort: "low", web: true, instructions: "Find Putchi's main competitors: Indian maternity, nursing/feeding and postpartum wear brands (online D2C and Chennai stores), 6 to 10 brands, the ones moms would compare with Putchi. For each give the official website domain and Instagram handle (without @). Only include brands you verified on the web; leave a field empty if not found.", input: (await brand()) + "\nList the competitors.", schema: { name: "comp", schema: CP } });
  const found = (JSON.parse(out).competitors || []).filter((x: any) => x.name).map((x: any) => ({ name: x.name.slice(0, 60), website: domainOf(x.website), instagram: String(x.instagram || "").replace(/^@/, "").trim(), why: String(x.why || "").slice(0, 160) }));
  let cur: any[] = []; try { cur = JSON.parse(await setting("mw_competitors", "[]")); } catch (_) { cur = []; }
  const names = new Set(cur.map((x) => x.name.toLowerCase()));
  const list = replace ? found : [...cur, ...found.filter((x: any) => !names.has(x.name.toLowerCase()))];
  await admin.from("app_settings").upsert({ key: "mw_competitors", value: JSON.stringify(list.slice(0, 12)), updated_at: now() });
  return list;
}
async function pageText(url: string) {
  try {
    const u = /^https?:/.test(url) ? url : "https://" + url;
    const r = await fetch(u, { headers: { "User-Agent": "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 Chrome/126 Mobile Safari/537.36" }, signal: AbortSignal.timeout(20000) });
    const h = await r.text(); const pick = (re: RegExp, n = 12) => [...h.matchAll(re)].map((m) => m[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()).filter(Boolean).slice(0, n);
    const text = h.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    const apps = [...new Set([...h.matchAll(/src="https?:\/\/([^\/"]+)/g)].map((m) => m[1]))].slice(0, 25);
    return { url: u, bytes: h.length, title: pick(/<title[^>]*>([\s\S]*?)<\/title>/gi, 1)[0], meta_description: pick(/<meta[^>]+name="description"[^>]+content="([^"]*)"/gi, 1)[0], h1: pick(/<h1[^>]*>([\s\S]*?)<\/h1>/gi), h2: pick(/<h2[^>]*>([\s\S]*?)<\/h2>/gi, 20), buttons: pick(/<button[^>]*>([\s\S]*?)<\/button>/gi, 25), links: pick(/<a[^>]*>([\s\S]{2,60}?)<\/a>/gi, 60), images_without_alt: (h.match(/<img(?![^>]*alt="[^"]+")[^>]*>/gi) || []).length, third_party_scripts: apps, text: text.slice(0, 7000) };
  } catch (e) { return { url, error: String((e as Error).message).slice(0, 120) }; }
}
async function uiuxData(i: any) {
  if (!i.url) return {};
  const d = domainOf(i.url); const home = await pageText(i.url);
  let product: any = null, collection: any = null;
  try { const r = await fetch(`https://${d}/products.json?limit=5`, { signal: AbortSignal.timeout(15000) }); const j = await r.json(); const h = j.products?.[0]?.handle; if (h) product = await pageText(`https://${d}/products/${h}`); } catch (_) { /* */ }
  try { collection = await pageText(`https://${d}/collections/all`); } catch (_) { /* */ }
  return { website_pages_fetched: { home, collection, product } };
}
// ---------- the team ----------
type Agent = { team: string; name: string; role: string; web?: boolean; effort?: string; prompt: string; data?: (inp: any) => Promise<any> };
const AG: Record<string, Agent> = {
  planner: { team: "build", name: "Project Planner", role: "Turns a goal into a phased plan and real tasks", prompt: "You are Putchi's project planner (structured brainstorm → plan → verify, like Superpowers/GSD). Turn the goal into phases with clear outcomes, risks, and concrete tasks. Every task must be doable by one person in under a week, assigned to the best-fit person from TEAM by name (or 'Founder'), with due_in_days. Put tasks in 'actions'. Use 'flow' for the phase order (step=phase, who=owner, detail=outcome).", data: async () => ({ team: await team() }) },
  spec: { team: "build", name: "Launch Spec Writer", role: "Writes the full brief for a launch, store, collection or feature", effort: "medium", prompt: "You write launch specs for Putchi (discovery → plan → architecture → delivery, like the BMAD method). Sections: Goal and success numbers, Customer and problem, What we will launch (scope / not in scope), Plan and timeline, Budget and owners, Risks and how we avoid them, Launch-day checklist, How we measure after 2 weeks. Use the sales data for realistic numbers. Put the checklist items in 'actions'.", data: async () => ({ team: await team(), sales: await sales(30) }) },
  simplify: { team: "build", name: "Simplifier", role: "Cuts any plan down to the smallest version that works", prompt: "You are a minimalist (like Ponytail). Take the plan or idea and find the smallest version that safely gets the result. Sections: The one thing that matters, What to cut and why, The smallest version (step by step), What to add only if it works. Be blunt and short. Put the smallest-version steps in 'actions'." },
  uiux: { team: "design", name: "UI/UX Reviewer", role: "Reviews your website, app, product page or ad", web: true, effort: "medium", data: uiuxData, prompt: "You also get the real text and structure of the website pages (home, a collection and a product page) fetched just now, and you can search the web to compare with top-converting maternity and fashion D2C sites. " + "You are a senior UI/UX designer and design critic (like UI UX Pro Max + Impeccable). Review the attached screenshot (or the URL/description) of Putchi's website, app screen, product page or ad. Judge: first impression in 3 seconds, visual hierarchy, clarity of the offer and price, trust signals, mobile readability, call to action, accessibility (contrast, tap size), consistency. Give fixes in priority order with the exact change (copy, size, colour, placement). Put each fix in 'actions'. Work from the screenshot, the fetched pages and your web research; never say you cannot see the site if pages were fetched." },
  art: { team: "design", name: "Art Director", role: "Creative direction for shoots, campaigns and festive looks", effort: "medium", prompt: "You are Putchi's art director (like the Taste skill). Write the creative direction for the shoot or campaign: concept in one line, moodboard (described image by image), colour palette with hex codes, styling and props, locations in or near Chennai, models (real moms, bump sizes, babies), shot list with framing and poses, lighting, what to avoid. Keep it realistic for a small team with phones or one photographer. Put the shot list in 'flow' (step=shot, who=talent, detail=framing) and prep tasks in 'actions'.", data: async () => ({ best_sellers: (await sales(30)).top_products }) },
  diagram: { team: "design", name: "Process Mapper", role: "Turns any process into a clear step-by-step flow", prompt: "You turn a Putchi process (order to delivery, returns, store opening, influencer campaign, hiring, etc.) into a clear flow (like Archify / Diagram Design). Put every step in 'flow' in order, with who owns it and what happens. Add sections for hand-offs, where things usually break, and how to fix them. Put fixes in 'actions'.", data: async () => ({ team: await team() }) },
  trends: { team: "research", name: "Trend Spotter", role: "What mothers in India are talking about and buying, last 30 days", web: true, prompt: "You research a topic using only the last 30 days of posts, news and community signals (like the Last 30 Days skill). Focus on India, expecting and new mothers, maternity / nursing / baby fashion, festivals and moments coming up. Sections: What is rising (with evidence and dates), What is fading, Questions moms keep asking, Moments in the next 4 weeks, What Putchi should do this week. Only cite things you actually found. Put the do-this-week items in 'actions'." },
  competitors: { team: "research", name: "Competitor Scout", role: "Tracks rival brands: launches, prices, offers and ads", web: true, prompt: "You scout Putchi's competitors (Indian maternity, nursing and baby wear brands, online and in Chennai) like a research agent with web access. For each competitor you can find: new launches, price points, current offers and discounts, how they position themselves, ads or content that is working for them. Then: where Putchi wins, where Putchi is behind, three moves to make this month. Only report what you found, with dates. Put moves in 'actions'.", data: async () => ({ competitors_to_watch: await setting("ai_competitors", "") }) },
  voice: { team: "research", name: "Customer Voice", role: "Reads tickets, returns and calls to find what customers really want", prompt: "You read Putchi's own customer data from the last 30 days: support tickets, return reasons, call notes and abandoned-cart notes. Sections: Top complaints (with counts), Product issues (fit, fabric, size, zip, delivery), Requests and unmet needs, What customers love, Fixes ranked by impact. Quote short customer phrases where useful. Never invent numbers; use only the data. Put fixes in 'actions' with the right owner.", data: async () => ({ data: await customerVoice(30), team: await team() }) },
  copy: { team: "content", name: "Copywriter", role: "Product descriptions, ads, WhatsApp and email campaigns, SEO", effort: "medium", prompt: "You are Putchi's marketing copywriter (like the Marketing Skills pack: copy, content, SEO, growth). Write exactly what was asked: product descriptions (benefit first, fabric, fit, feeding access, care, size guide), ad copy (3 variations with hook, body, CTA), WhatsApp broadcast (short, warm, one link), email (subject options + body), or SEO titles and meta. Natural Indian English, mom-to-mom tone, Tamil phrases only if asked. Never invent prices or stock; use PRODUCTS when given. Put each finished piece in its own section.", data: async (i) => ({ products: await products(i.product || i.text?.split("\n")[0] || "") }) },
  editor: { team: "content", name: "Editor", role: "Makes any text sound natural, clear and on-brand", prompt: "You are the editor (like Humanizer). Rewrite the text so it sounds like a warm, real person at Putchi wrote it: plain words, varied sentence length, no AI clichés, no em dashes, no hype, same meaning. Sections: Final version (the full rewritten text), What changed (short bullets). Keep any facts, prices and names exactly." },
  slides: { team: "content", name: "Slide Maker", role: "Builds decks: monthly reviews, investor updates, team trainings", effort: "medium", prompt: "You build presentation decks (like PPT Master). Make 8-14 slides in 'slides', each with a short title, 3-5 bullets (max 12 words each), speaker notes and a visual suggestion (chart type with which numbers, or photo). If it is a business review, use the real numbers given; never invent figures. Add a summary section with the story of the deck.", data: async () => ({ sales: await sales(30), ads: await ads(30), social: await socialShort() }) },
  video: { team: "content", name: "Video Producer", role: "Ad films, product videos and festive campaign scripts", effort: "medium", prompt: "You produce short videos for Putchi (like HyperFrames / OpenMontage): ads, product videos, festive films, store videos. Give the concept, length, and a scene-by-scene plan in 'flow' (step=time range, who=what is on screen, detail=voiceover + on-screen text + sound). Sections: concept, hook options, music and mood, edit notes, versions (9:16 reel, 1:1 feed, 6-second bumper). Put production tasks in 'actions'.", data: async () => ({ best_sellers: (await sales(30)).top_products }) },
  market: { team: "research", name: "Market Strategist", role: "Putchi vs competitors leaderboard and the plan to be #1", effort: "medium", prompt: "You are Putchi's market strategist. You get a daily-tracked leaderboard of Putchi and its competitors (Instagram followers and 7-day change, posts per week, median likes, engagement %, reels share; website products, price range, discount share, new launches) plus recent competitor moves. Sections: Where Putchi ranks (position on each metric, #1 / #2 ...), Biggest gaps vs the leader (with numbers), What competitors did this week and what it means, The plan to become #1 (specific moves for content, pricing/offers, launches, ads, website), What to watch next week. Use ONLY the numbers given; if a metric is missing for a brand, say so. Put the moves in 'actions' with owners and due dates.", data: async () => ({ market: await mwBoard(), team: await team() }) },
  ops: { team: "office", name: "Ops Manager", role: "Daily business brief across sales, ads, support, stores and team", effort: "medium", prompt: "You are Putchi's operations manager (like ECC). Write the morning brief from the data: Headline (one line: the most important thing today), Sales (yesterday and last 7 days vs target), Ads (spend, ROAS, best and worst campaign), Customers (open tickets, high priority), Stores (yesterday per store), Team (pending approvals, overdue work by person, roadblocks from yesterday's end-of-day reports), Social (focus). Then the 3-6 actions that matter most today, each with an owner from the data and due_in_days 0 or 1. Be specific with numbers; skip sections with no data.", data: async () => ({ data: await opsData() }) },
  adhd: { team: "office", name: "Straight Talker", role: "Turns long messages, notes and EOD reports into next steps", prompt: "You lead with the next step (like the I Have ADHD skill). From the text (or yesterday's end-of-day reports if no text was given), give: The one thing to do now, Next 3 actions with owners, Who is blocked and what unblocks them, What can be ignored. Short lines, no padding. Put actions in 'actions'.", data: async (i) => (String(i.text || "").trim() ? {} : { eod_yesterday: await eodData(istDay(1)) }) },
};
const OUT = S({
  title: str, summary: str,
  sections: arr(S({ heading: str, text: str, bullets: arr(str) })),
  actions: arr(S({ task: str, owner: str, due_in_days: num, priority: { type: "string", enum: ["high", "normal"] } })),
  slides: arr(S({ title: str, bullets: arr(str), notes: str, visual: str })),
  flow: arr(S({ step: str, who: str, detail: str })),
  remember: arr(str),
});
async function brand() {
  const brief = await setting("social_brief", ""); const mem = await setting("ai_memory", "[]"); const rules = await setting("ai_rules", "[]");
  let m: string[] = [], r: string[] = []; try { m = JSON.parse(mem); } catch (_) { /* */ } try { r = JSON.parse(rules); } catch (_) { /* */ }
  return `BRAND: The Putchi (theputchi.com), Indian maternity, nursing/feeding, postpartum and baby/kids wear brand with stores in Chennai. Audience: expecting and new mothers (22-38), South India core, all-India online. Currency ₹ (lakh = 1,00,000).\n${brief ? "BRAND BRIEF: " + brief.slice(0, 2500) + "\n" : ""}${r.length ? "RULES EVERY TEAM MEMBER FOLLOWS: " + r.join(" | ") + "\n" : ""}${m.length ? "TEAM MEMORY (facts and decisions): " + m.slice(-40).join(" | ") + "\n" : ""}TODAY: ${istDay(0)}`;
}
async function runAgent(id: number) {
  const { data: run } = await admin.from("ai_runs").select("*").eq("id", id).single();
  const a = AG[run.agent]; if (!a) throw new Error("Unknown team member");
  const inp = run.input || {};
  const data = a.data ? await a.data(inp) : {};
  const instructions = a.prompt + "\nDeliver the finished work now, in this answer. Never reply with a request for files or access, and never promise timelines like '48 hours' or '5 working days': you are an AI and the answer is the deliverable. If some data is missing, do the best complete version with what you have and list what extra data would sharpen it in one short section at the end.\nAlways answer for Putchi specifically, never generic advice. Fill every field: use empty arrays for slides/flow/actions/remember when they do not apply. 'remember' = up to 3 durable facts or decisions worth saving to team memory (only if new). Owners must be real names from the data when available, otherwise 'Founder'.";
  const input = `${await brand()}\n\nTASK: ${inp.text || (run.source === "auto" ? "Run your regular check for this week/today." : "")}${inp.url ? "\nLINK: " + inp.url : ""}${inp.product ? "\nPRODUCT: " + inp.product : ""}\n\nDATA: ${JSON.stringify(data).slice(0, 45000)}`;
  const res: string = await Promise.race([
    ai({ instructions, input, web: !!a.web, effort: a.effort || "low", images: inp.image_url ? [inp.image_url] : [], schema: { name: "work", schema: OUT } }),
    new Promise<string>((_, rej) => setTimeout(() => rej(new Error("This took too long. Try again, or make the task smaller.")), 135000)),
  ]);
  const out = IGK.humanizeDeep(JSON.parse(res));
  await admin.from("ai_runs").update({ output: out, status: "ready", error: null, updated_at: now() }).eq("id", id);
  if (run.source === "auto") {
    const { data: ppl } = await admin.from("profiles").select("id,role,modules,active");
    const ids = (ppl || []).filter((p: any) => p.active && (p.role === "founder" || p.role === "admin" || (p.modules || []).includes("aiteam"))).map((p: any) => p.id);
    if (ids.length) await admin.from("notifications").insert(ids.map((u: string) => ({ user_id: u, title: "🤖 " + a.name + ": " + String(out.title || "").slice(0, 60), body: String(out.summary || "").slice(0, 300), kind: "aiteam", ref: "r" + id })));
  }
}
async function startRun(agent: string, input: any, source: string, uid: string | null) {
  const a = AG[agent]; if (!a) throw new Error("Unknown team member");
  const { data } = await admin.from("ai_runs").insert({ agent, team: a.team, input, source, created_by: uid }).select("id").single();
  return data!.id as number;
}
async function selfCall(body: any) { const k = await secret("cron_key"); try { await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/ai-team`, { method: "POST", headers: { "Content-Type": "application/json", "x-cron-key": k || "" }, body: JSON.stringify(body), signal: AbortSignal.timeout(8000) }); } catch (_) { /* */ } }

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const b = await req.json().catch(() => ({}));
    let uid: string | null = null; let isMgr = false;
    const cron = req.headers.get("x-cron-key");
    if (cron) { if (cron !== await secret("cron_key")) return J({ error: "bad key" }, 401); isMgr = true; }
    else {
      const tok = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
      const { data: ud } = await admin.auth.getUser(tok); if (!ud?.user) return J({ error: "Please sign in again" }, 401);
      const { data: me } = await admin.from("profiles").select("role,active,modules").eq("id", ud.user.id).single();
      if (!(me?.active && (me.role === "admin" || me.role === "founder" || (me.modules || []).includes("aiteam")))) return J({ error: "Not allowed" }, 403);
      uid = ud.user.id; isMgr = me.role === "admin" || me.role === "founder";
    }
    const act = String(b.action || ""); const bg = (p: Promise<unknown>) => EdgeRuntime.waitUntil(p);
    const go = (id: number) => bg(runAgent(id).catch(async (e) => { await admin.from("ai_runs").update({ status: "error", error: String((e as Error).message).slice(0, 400), updated_at: now() }).eq("id", id); }));
    if (act === "agents") return J({ ok: true, agents: Object.entries(AG).map(([k, a]) => ({ id: k, team: a.team, name: a.name, role: a.role, web: !!a.web })) });
    if (act === "run") { const agent = String(b.agent || ""); const input = { text: String(b.text || "").slice(0, 12000), url: b.url ? String(b.url).slice(0, 500) : undefined, product: b.product ? String(b.product).slice(0, 120) : undefined, image_url: b.image_url ? String(b.image_url).slice(0, 600) : undefined }; const id = await startRun(agent, input, "manual", uid); go(id); return J({ ok: true, id }); }
    if (act === "auto") { const id = await startRun(String(b.agent), { text: b.text || "" }, "auto", null); go(id); return J({ ok: true, id }); }
    if (act === "auto_weekly") { for (const a of ["trends", "competitors", "voice"]) await selfCall({ action: "auto", agent: a, text: a === "trends" ? "What Indian expecting and new mothers are talking about, buying and wearing right now, and moments coming up in the next 4 weeks." : "" }); return J({ ok: true }); }
    if (act === "mw_track") { bg(mwTrack().then(async () => { if (cron && new Date(Date.now() + 5.5 * 3600e3).getUTCDay() === 1) await selfCall({ action: "auto", agent: "market" }); }).catch(() => {})); return J({ ok: true }); }
    if (act === "mw_discover") { if (!isMgr) return J({ error: "Only founders and admins" }, 403); bg(mwDiscover(!!b.replace).then(() => mwTrack()).catch(() => {})); return J({ ok: true }); }
    if (act === "mw_set") { if (!isMgr) return J({ error: "Only founders and admins" }, 403); const list = (Array.isArray(b.list) ? b.list : []).map((x: any) => ({ name: String(x.name || "").slice(0, 60).trim(), website: domainOf(x.website), instagram: String(x.instagram || "").replace(/^@/, "").trim().slice(0, 40), why: String(x.why || "").slice(0, 160) })).filter((x: any) => x.name).slice(0, 12); await admin.from("app_settings").upsert({ key: "mw_competitors", value: JSON.stringify(list), updated_at: now() }); bg(mwTrack().catch(() => {})); return J({ ok: true, list }); }
    if (act === "memory") { if (!isMgr) return J({ error: "Only founders and admins can change team memory" }, 403); for (const k of ["ai_memory", "ai_rules"]) if (Array.isArray(b[k])) await admin.from("app_settings").upsert({ key: k, value: JSON.stringify(b[k].map((x: any) => String(x).slice(0, 300)).filter(Boolean).slice(0, 80)), updated_at: now() }); if (b.ai_competitors != null) await admin.from("app_settings").upsert({ key: "ai_competitors", value: String(b.ai_competitors).slice(0, 1500), updated_at: now() }); return J({ ok: true }); }
    if (act === "remember") { const cur = JSON.parse(await setting("ai_memory", "[]") || "[]"); const add = (Array.isArray(b.facts) ? b.facts : [b.fact]).map((x: any) => String(x || "").slice(0, 300)).filter(Boolean); await admin.from("app_settings").upsert({ key: "ai_memory", value: JSON.stringify([...cur, ...add].slice(-80)), updated_at: now() }); return J({ ok: true }); }
    return J({ error: "unknown action" }, 400);
  } catch (e) { return J({ error: String((e as Error).message || e) }, 500); }
});
