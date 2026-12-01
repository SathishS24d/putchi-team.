import { createClient } from "jsr:@supabase/supabase-js@2";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-key, x-ai-key", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const J = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const HOOK = "https://tnnfzwzwpunjpjqtxpbf.supabase.co/functions/v1/ai-worker";

async function secret(k: string) { const { data } = await admin.from("app_secrets").select("value").eq("key", k).maybeSingle(); return data?.value as string | undefined; }

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const body = await req.json().catch(() => ({}));
    const key = await secret("ai_hook_key");

    // callback from the AI worker with the finished plan
    const aiKey = req.headers.get("x-ai-key");
    if (aiKey) {
      if (!key || aiKey !== key) return J({ error: "bad key" }, 401);
      const id = Number(body.job);
      if (!id) return J({ error: "no job" }, 400);
      const upd = body.report ? { status: "done", report: body.report, error: null, finished_at: new Date().toISOString() }
                              : { status: "error", error: String(body.error || "AI could not write the plan").slice(0, 300), finished_at: new Date().toISOString() };
      await admin.from("sales_ai_reports").update(upd).eq("id", id);
      if (body.report) {
        try {
          const { data: mgrs } = await admin.from("profiles").select("id").in("role", ["founder", "admin"]).eq("active", true);
          await admin.rpc("notify_users", { uids: (mgrs || []).map((p: any) => p.id), t: "✨ AI sales plan ready", b: String(body.report.headline || "Your new sales plan and targets are ready").slice(0, 140), k: "sales", r: String(id) });
        } catch (_) { /* ignore */ }
      }
      return J({ ok: true });
    }

    // request from the app (founder/admin) or cron
    let uid: string | null = null;
    const cron = req.headers.get("x-cron-key");
    if (cron) { if (cron !== await secret("cron_key")) return J({ error: "bad key" }, 401); }
    else {
      const tok = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
      const { data: ud } = await admin.auth.getUser(tok);
      if (!ud?.user) return J({ error: "sign in" }, 401);
      const { data: me } = await admin.from("profiles").select("role,active").eq("id", ud.user.id).single();
      if (!me?.active || !(me.role === "admin" || me.role === "founder")) return J({ error: "Only admin or founder" }, 403);
      uid = ud.user.id;
    }
    // one at a time; clear stuck jobs older than 6 min
    await admin.from("sales_ai_reports").update({ status: "error", error: "Timed out" }).eq("status", "running").lt("created_at", new Date(Date.now() - 360000).toISOString());
    const { data: running } = await admin.from("sales_ai_reports").select("id,created_at").eq("status", "running").limit(1).maybeSingle();
    if (running) return J({ ok: true, id: running.id, status: "running" });
    const { data: ctx, error: ce } = await admin.rpc("sales_ai_context");
    if (ce) throw new Error(ce.message);
    if (!ctx?.daily_last_90 || !ctx.daily_last_90.length) return J({ error: "No sales data yet. Connect Shopify first." }, 400);
    const note = String(body.note || "").slice(0, 500) || null;
    const { data: row, error: ie } = await admin.from("sales_ai_reports").insert({ created_by: uid, status: "running", context: ctx, note }).select("id").single();
    if (ie) throw new Error(ie.message);
    const r = await fetch(HOOK, { method: "POST", headers: { "Content-Type": "application/json", "x-putchi-key": key || "", "User-Agent": "PutchiTeam/1.0" }, body: JSON.stringify({ job: row.id, context: ctx, note }), signal: AbortSignal.timeout(20000) });
    if (!r.ok) { await admin.from("sales_ai_reports").update({ status: "error", error: "AI service unavailable (" + r.status + ")" }).eq("id", row.id); throw new Error("AI service unavailable (" + r.status + ")"); }
    return J({ ok: true, id: row.id, status: "running" });
  } catch (e) {
    return J({ error: String((e as Error).message || e) }, 500);
  }
});
