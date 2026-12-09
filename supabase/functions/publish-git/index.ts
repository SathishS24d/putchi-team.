// Publishes app.html from a GitHub commit to the web bucket (in-app update for everyone).
// Called with the cron key: { "sha": "<commit>" }. Only publishes if the version is newer than web_version.
import { createClient } from "jsr:@supabase/supabase-js@2";
const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const J = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const newer = (a: string, b: string) => { const x = a.split(".").map(Number), y = (b || "0").split(".").map(Number); for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d > 0; } return false; };
Deno.serve(async (req) => {
  try {
    const { data: k } = await admin.from("app_secrets").select("value").eq("key", "cron_key").maybeSingle();
    if (!k?.value || req.headers.get("x-cron-key") !== k.value) return J({ error: "bad key" }, 401);
    const b = await req.json().catch(() => ({}));
    const sha = String(b.sha || ""); if (!/^[0-9a-f]{40}$/.test(sha)) return J({ error: "sha needed" }, 400);
    const r = await fetch(`https://raw.githubusercontent.com/SathishS24d/putchi-team./${sha}/app.html`);
    if (!r.ok) return J({ error: "GitHub " + r.status }, 502);
    const html = await r.text();
    const v = /APP_VERSION='([\d.]+)'/.exec(html)?.[1];
    if (!v || html.indexOf("<html") < 0 || html.length < 200000) return J({ error: "bad app.html" }, 400);
    const { data: cur } = await admin.from("app_settings").select("value").eq("key", "web_version").maybeSingle();
    if (!newer(v, cur?.value || "0")) return J({ ok: true, skipped: true, current: cur?.value, version: v });
    const up = await admin.storage.from("web").upload("app.html", new Blob([html], { type: "text/html" }), { upsert: true, contentType: "text/html", cacheControl: "60" });
    if (up.error) return J({ error: up.error.message }, 500);
    await admin.from("app_settings").upsert({ key: "web_version", value: v, updated_at: new Date().toISOString() });
    if (b.notes) await admin.from("app_settings").upsert({ key: "web_notes", value: String(b.notes).slice(0, 300), updated_at: new Date().toISOString() });
    return J({ ok: true, published: v });
  } catch (e) { return J({ error: String((e as Error).message || e) }, 500); }
});
