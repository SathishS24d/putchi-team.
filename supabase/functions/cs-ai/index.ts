import { createClient } from "jsr:@supabase/supabase-js@2";

// Call recording -> transcript + AI insights (via the ai-worker function), then updates the lead / creates issue.
const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-ai-key, x-cron-key", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const J = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const HOOK = "https://tnnfzwzwpunjpjqtxpbf.supabase.co/functions/v1/ai-worker";
const MIME: Record<string, string> = { m4a: "audio/mp4", mp4: "audio/mp4", aac: "audio/aac", mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", opus: "audio/ogg", webm: "audio/webm", amr: "audio/amr", "3gp": "audio/3gpp" };
const CATS = ["delivery", "exchange_size", "return_refund", "quality", "payment", "order_status", "product_query", "other"];

async function secret(k: string) { const { data } = await admin.from("app_secrets").select("value").eq("key", k).maybeSingle(); return data?.value as string | undefined; }
const ist = (d: Date) => new Date(d.getTime() + 330 * 60000).toISOString().replace("T", " ").slice(0, 16);
const fmt = (d: Date) => { const x = new Date(d.getTime() + 330 * 60000); let h = x.getUTCHours(); const m = String(x.getUTCMinutes()).padStart(2, "0"); const ap = h >= 12 ? "pm" : "am"; h = h % 12 || 12; const day = ist(d).slice(0, 10) === ist(new Date()).slice(0, 10) ? "today" : x.getUTCDate() + "/" + (x.getUTCMonth() + 1); return `${day} ${h}:${m} ${ap}`; };

async function startJob(id: number) {
  const { data: c } = await admin.from("cs_calls").select("*").eq("id", id).single();
  if (!c) throw new Error("Call not found");
  if (!c.recording_path) throw new Error("This call has no recording");
  const { data: su, error: se } = await admin.storage.from("team-files").createSignedUrl(c.recording_path, 3600);
  if (se || !su?.signedUrl) throw new Error("Could not open recording");
  let lead: any = null; if (c.lead_id) { const { data } = await admin.from("cs_leads").select("name,items,source,cart_value").eq("id", c.lead_id).single(); lead = data; }
  let tk: any = null; if (c.ticket_id) { const { data } = await admin.from("cs_tickets").select("subject").eq("id", c.ticket_id).single(); tk = data; }
  const ext = String(c.recording_path).split(".").pop()!.toLowerCase();
  await admin.from("cs_calls").update({ ai_status: "running", ai_error: null }).eq("id", id);
  const body = { call_id: id, url: su.signedUrl, ext, mime: MIME[ext] || "audio/mpeg", customer: c.customer_name || lead?.name || c.phone,
    reason: tk ? "Support issue: " + tk.subject : lead?.source === "abandoned" ? "Abandoned cart recovery call" : "Customer call",
    items: lead?.items || "", call_time: ist(new Date(c.started_at)), duration: c.duration_s || "", notes: c.notes || "" };
  const r = await fetch(HOOK, { method: "POST", headers: { "Content-Type": "application/json", "x-putchi-key": (await secret("call_ai_key")) || "", "User-Agent": "PutchiTeam/1.0" }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) });
  if (!r.ok) { await admin.from("cs_calls").update({ ai_status: "error", ai_error: "AI service unavailable" }).eq("id", id); throw new Error("AI service unavailable (" + r.status + ")"); }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const body = await req.json().catch(() => ({}));
    const aiKey = req.headers.get("x-ai-key");
    if (aiKey) {
      if (aiKey !== await secret("call_ai_key")) return J({ error: "bad key" }, 401);
      const id = Number(body.call_id); if (!id) return J({ error: "no call" }, 400);
      const ai = body.ai && typeof body.ai === "object" ? body.ai : null;
      await admin.from("cs_calls").update({ transcript: body.transcript || null, ai, ai_status: ai ? "done" : "error", ai_error: ai ? null : String(body.error || "Could not analyse").slice(0, 300) }).eq("id", id);
      if (!ai) return J({ ok: true });
      const { data: c } = await admin.from("cs_calls").select("*").eq("id", id).single();
      let follow: Date | null = null;
      if (ai.follow_up_at) { const d = new Date(ai.follow_up_at); if (!isNaN(d.getTime()) && d.getTime() > Date.now() - 3600e3 && d.getTime() < Date.now() + 60 * 864e5) follow = d; }
      const note = String(ai.promise || ai.next_action || ai.summary || "").slice(0, 300);
      let msg = "";
      if (c?.lead_id) {
        const { data: l } = await admin.from("cs_leads").select("status,name").eq("id", c.lead_id).single();
        const upd: any = { ai_note: note || null, updated_at: new Date().toISOString() };
        const map: Record<string, string> = { will_order: "interested", ordered_already: "converted", interested: "interested", thinking: "callback", callback: "callback", price_concern: "interested", size_query: "interested", delivery_query: "interested", not_interested: "not_interested", wrong_number: "wrong_number" };
        const ns = map[ai.intent];
        if (ns && l && !["converted", "closed"].includes(l.status)) upd.status = follow && ns === "interested" ? "callback" : ns;
        if (follow) { upd.next_call_at = follow.toISOString(); upd.reminded_at = null; }
        else if (ai.intent === "will_order") { upd.next_call_at = new Date(Date.now() + 6 * 3600e3).toISOString(); upd.reminded_at = null; }
        await admin.from("cs_leads").update(upd).eq("id", c.lead_id);
      }
      if (ai.issue?.has_issue && c && !c.ticket_id) {
        const cat = CATS.includes(ai.issue.category) ? ai.issue.category : "other";
        const { data: t } = await admin.from("cs_tickets").insert({ lead_id: c.lead_id, customer_name: c.customer_name, phone: c.phone, category: cat, priority: ai.sentiment === "negative" ? "high" : "normal",
          subject: String(ai.issue.subject || ai.summary || "Customer issue").slice(0, 140), description: "From call on " + ist(new Date(c.started_at)) + ": " + String(ai.summary || ""), assigned_to: c.agent_id, created_by: c.agent_id }).select("id").single();
        if (t) { await admin.from("cs_calls").update({ ticket_id: t.id }).eq("id", id); msg += " · issue logged"; }
      }
      if (c?.agent_id) {
        const who = c.customer_name || c.phone;
        const head = ai.promise ? `${who}: ${ai.promise}` : `${who}: ${ai.summary || "call analysed"}`;
        try { await admin.rpc("notify_users", { uids: [c.agent_id], t: "🧠 Call insight", b: (head + (follow ? ` · reminder ${fmt(follow)}` : "") + msg).slice(0, 180), k: "cscall", r: String(id) }); } catch (_) { /* */ }
      }
      return J({ ok: true });
    }
    // app request (or cron)
    const cron = req.headers.get("x-cron-key");
    if (cron) { if (cron !== await secret("cron_key")) return J({ error: "bad key" }, 401); }
    else {
      const tok = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
      const { data: ud } = await admin.auth.getUser(tok);
      if (!ud?.user) return J({ error: "sign in" }, 401);
      const { data: me } = await admin.from("profiles").select("role,active,modules").eq("id", ud.user.id).single();
      if (!me?.active || !(me.role === "founder" || (me.modules || []).includes("support"))) return J({ error: "Not allowed" }, 403);
    }
    const ids: number[] = (Array.isArray(body.call_ids) ? body.call_ids : [body.call_id]).map(Number).filter(Boolean).slice(0, 20);
    if (!ids.length) return J({ error: "No call" }, 400);
    const done: number[] = [], errs: string[] = [];
    for (const id of ids) { try { await startJob(id); done.push(id); } catch (e) { errs.push(String((e as Error).message)); } }
    if (!done.length) return J({ error: errs[0] || "Could not start" }, 400);
    return J({ ok: true, started: done });
  } catch (e) {
    return J({ error: String((e as Error).message || e) }, 500);
  }
});
