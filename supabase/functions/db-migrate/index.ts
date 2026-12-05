// Applies a SQL migration file from this repo (pinned commit). Protected by the cron key.
import { createClient } from "jsr:@supabase/supabase-js@2";
import postgres from "https://deno.land/x/postgresjs@v3.4.5/mod.js";
const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
Deno.serve(async (req) => {
  const key = req.headers.get("x-cron-key") || "";
  const { data } = await admin.from("app_secrets").select("value").eq("key", "cron_key").maybeSingle();
  if (!data?.value || key !== data.value) return new Response("forbidden", { status: 403 });
  const b = await req.json().catch(() => ({}));
  const path = String(b.path || ""), sha = String(b.sha || "");
  if (!/^supabase\/migrations\/[\w.-]+\.sql$/.test(path) || !/^[0-9a-f]{40}$/.test(sha)) return new Response("bad path", { status: 400 });
  const r = await fetch(`https://raw.githubusercontent.com/SathishS24d/putchi-team./${sha}/${path}`);
  if (!r.ok) return new Response("fetch " + r.status, { status: 400 });
  const sql = await r.text();
  const db = postgres(Deno.env.get("SUPABASE_DB_URL")!, { max: 1, prepare: false });
  try {
    await db.begin(async (tx) => { await tx.unsafe(sql); });
    await db.end();
    return new Response(JSON.stringify({ ok: true, bytes: sql.length }), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    try { await db.end(); } catch (_) { /* */ }
    return new Response(JSON.stringify({ ok: false, error: String((e as Error).message) }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
});
