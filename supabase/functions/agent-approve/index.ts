// Approve / reject an AI agent's request.
//  - reorder, meta_pause, meta_budget: done here, right away
//  - everything else: status 'approved'; the hourly cloud run (Support agent, :05 past every hour) does it and writes done/failed + reason
//  - if it can't be done, the plain reason is saved in agent_actions.error and shown on the card
import { createClient } from "jsr:@supabase/supabase-js@2";
// deno-lint-ignore-file no-explicit-any
const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-key", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const J = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const now = () => new Date().toISOString();
const GRAPH = "https://graph.facebook.com/v23.0";
const META = ["meta_pause", "meta_budget"];
async function secret(k: string) { const { data } = await admin.from("app_secrets").select("value").eq("key", k).maybeSingle(); return data?.value as string | undefined; }
async function log(agent: string, text: string) { await admin.from("agent_log").insert({ agent, kind: "note", text: text.slice(0, 2000) }); }

async function meta(path: string, params: Record<string, string> = {}, method = "GET") {
  const tok = await secret("meta_token"); if (!tok) throw new Error("Meta is not connected in PinIn.");
  const qs = new URLSearchParams(params); const h = { Authorization: "Bearer " + tok };
  const r = method === "GET" ? await fetch(`${GRAPH}/${path}?${qs}`, { headers: h }) : await fetch(`${GRAPH}/${path}`, { method: "POST", headers: h, body: qs });
  const j: any = await r.json().catch(() => ({}));
  if (j.error) throw new Error("Meta said: " + String(j.error.error_user_msg || j.error.message || "error").slice(0, 300));
  return j;
}
// null = PinIn can change ads. Otherwise the reason, in plain words.
async function metaBlock(): Promise<string | null> {
  try {
    const p = await meta("me/permissions");
    const ok = (p.data || []).some((x: any) => x.permission === "ads_management" && x.status === "granted");
    return ok ? null : "Can't do this yet: PinIn's Meta token is read-only. Add a token with ads_management in Ads → Meta Ads connection, then approve again. Or make the change yourself in Meta Ads Manager.";
  } catch (e) { return "Can't do this yet. " + String((e as Error).message); }
}
async function preflight() {
  const { data } = await admin.from("agent_actions").select("id,error").eq("status", "pending").in("kind", META);
  if (!data?.length) return { checked: 0 };
  const why = await metaBlock();
  for (const a of data) if ((a.error || null) !== why) await admin.from("agent_actions").update({ error: why }).eq("id", a.id).eq("status", "pending");
  return { checked: data.length, blocked: why };
}

async function execute(a: any, by: string | null) {
  const p = a.payload || {};
  if (a.kind === "self_test") return { ok: true };
  if (a.kind === "meta_pause") {
    if (!p.id) throw new Error("The request has no campaign ID.");
    await meta(String(p.id), { status: "PAUSED" }, "POST");
    const c = await meta(String(p.id), { fields: "status" }); if (c.status !== "PAUSED") throw new Error("Meta still shows it as " + c.status + ".");
    return { paused: p.id };
  }
  if (a.kind === "meta_budget") {
    const T = p.targets || []; if (!T.length) throw new Error("The request has no budget details.");
    for (const t of T) { const cur = await meta(String(t.id), { fields: "daily_budget" }); if (Number(cur.daily_budget) !== Number(t.from)) throw new Error(`The budget of ${t.name} changed since this was asked (now ₹${Math.round(Number(cur.daily_budget) / 100)}). Nothing was changed.`); }
    const done: any[] = [];
    for (const t of T) {
      try { await meta(String(t.id), { daily_budget: String(t.to) }, "POST"); done.push({ id: t.id, to: t.to }); }
      catch (e) { throw new Error(`${done.length} of ${T.length} budgets were changed, then it stopped. ${(e as Error).message}`); }
    }
    return { updated: done };
  }
  if (a.kind === "reorder") {
    const due = new Date(Date.now() + 3 * 864e5); due.setUTCHours(13, 30, 0, 0);
    const { data, error } = await admin.from("work_items").insert({ title: `Reorder ${p.title || a.title}: ${p.qty || "?"} pcs`.slice(0, 200), details: `Approved in AI Team.\n${a.detail || ""}`, area: "Other", created_by: by, assignee: a.owner || by, due_at: due.toISOString(), priority: "high", status: "todo" }).select("id").single();
    if (error) throw new Error("The work task could not be created: " + error.message);
    return { work_item: data.id };
  }
  throw new Error("PinIn does not know how to do this: " + a.kind);
}

async function decide(id: number, approve: boolean, uid: string | null, isMgr: boolean, isCron: boolean, note?: string) {
  const { data: a } = await admin.from("agent_actions").select("*").eq("id", id).maybeSingle();
  if (!a) throw new Error("Not found");
  if (isCron && a.kind !== "self_test") throw new Error("Needs a person");
  if (!isCron && !isMgr && a.owner !== uid) throw new Error("Only the owner or a founder can decide this");
  const from = ["pending", "failed"]; // failed = "Try again" or "Dismiss"
  const move = async (row: any) => { // only one tap wins
    const { data } = await admin.from("agent_actions").update({ ...row, decided_by: uid, decided_at: now(), updated_at: now() }).eq("id", id).in("status", from).select("id");
    if (!data?.length) throw new Error("Already decided. Refresh the page.");
  };
  if (!approve) { await move({ status: "rejected", result: note ? { note } : null }); return { status: "rejected" }; }
  const instant = [...META, "reorder", "self_test"].includes(a.kind);
  if (!instant) {
    await move({ status: "approved", error: null, result: note ? { note } : null });
    await log(a.agent, "Approved, will be done within about an hour: " + a.title);
    return { status: "approved" };
  }
  if (META.includes(a.kind)) { // stays on the approval list, with the reason on the card
    const why = await metaBlock();
    if (why) { await admin.from("agent_actions").update({ status: "pending", error: why, updated_at: now() }).eq("id", id).in("status", from); return { status: "blocked", error: why }; }
  }
  await move({ status: "running", error: null });
  try {
    const result = await execute(a, uid);
    await admin.from("agent_actions").update({ status: "done", result, error: null, updated_at: now() }).eq("id", id);
    if (a.kind !== "self_test") await log(a.agent, "Done after approval: " + a.title);
    return { status: "done", result };
  } catch (e) {
    const error = String((e as Error).message).slice(0, 400);
    await admin.from("agent_actions").update({ status: "failed", error, updated_at: now() }).eq("id", id);
    return { status: "failed", error };
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const b: any = await req.json().catch(() => ({}));
    let uid: string | null = null, isMgr = false, isCron = false;
    const cron = req.headers.get("x-cron-key");
    if (cron) { const k = await secret("cron_key"); if (!k || cron !== k) return J({ error: "bad key" }, 401); isCron = true; }
    else {
      const tok = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
      const { data: ud } = await admin.auth.getUser(tok); if (!ud?.user) return J({ error: "Please sign in again" }, 401);
      const { data: me } = await admin.from("profiles").select("role,active").eq("id", ud.user.id).single();
      if (!me?.active) return J({ error: "Not allowed" }, 403);
      uid = ud.user.id; isMgr = me.role === "admin" || me.role === "founder";
    }
    if (b.action === "preflight") { if (!isCron && !isMgr) return J({ error: "Not allowed" }, 403); return J({ ok: true, ...(await preflight()) }); }
    if (b.action === "decide") return J({ ok: true, ...(await decide(Number(b.id), b.approve === true, uid, isMgr, isCron, b.note ? String(b.note).slice(0, 300) : undefined)) });
    return J({ error: "unknown action" }, 400);
  } catch (e) { return J({ error: String((e as Error).message || e) }, 500); }
});
