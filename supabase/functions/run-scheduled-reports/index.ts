// Runs due report schedules: builds the report as the person who scheduled it, saves PDF/CSV/XLS to Storage (exports/),
// notifies recipients in PinIn (tap opens the file), emails it when a Resend key is set, and logs the run.
import { createClient } from "jsr:@supabase/supabase-js@2";
import { PDFDocument, StandardFonts, rgb } from "npm:pdf-lib@1.17.1";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const J = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const IST = 5.5 * 3600e3;
const istDate = (d: Date) => new Date(d.getTime() + IST).toISOString().slice(0, 10);
const inr = (n: number) => "Rs." + Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dmy = (s: string) => { const d = new Date(s + "T00:00:00Z"); return d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }); };

function periodFor(freq: string, per?: string): [string, string] {
  const now = new Date(); const t = istDate(now); const d = new Date(t + "T00:00:00Z");
  const back = (n: number) => istDate(new Date(d.getTime() - n * 864e5 - IST + 1));
  const p = per && per !== "auto" ? per : ({ daily: "today", weekly: "last7", monthly: "month", yearly: "year" } as Record<string, string>)[freq] || "today";
  if (p === "today") return [t, t];
  if (p === "yesterday") { const y = back(1); return [y, y]; }
  if (p === "last7" || p === "week") return [back(6), t];
  if (p === "month") return [t.slice(0, 8) + "01", t];
  if (p === "prev_month") { const m = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1)); const e = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 0)); return [m.toISOString().slice(0, 10), e.toISOString().slice(0, 10)]; }
  if (p === "year") { const fy = d.getUTCMonth() >= 3 ? d.getUTCFullYear() : d.getUTCFullYear() - 1; return [fy + "-04-01", t]; }
  return [t, t];
}
type Col = [string, string, string, string?, boolean?];
const isNum = (c: Col) => ["money", "num", "int", "pct"].includes(c[2]);
const sumable = (c: Col) => ["money", "num", "int"].includes(c[2]) && !/avg|rate|price|share|cum_share|balance$/.test(c[0]);
function cell(c: Col, v: unknown): string {
  if (v == null || v === "") return "";
  if (c[2] === "money") return inr(Number(v));
  if (c[2] === "num") return Number(v).toLocaleString("en-IN", { maximumFractionDigits: 2 });
  if (c[2] === "int") return String(Math.round(Number(v)));
  if (c[2] === "pct") return Number(v).toFixed(2) + "%";
  if (c[2] === "date") return dmy(String(v).slice(0, 10));
  if (c[2] === "datetime") return new Date(String(v)).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
  return String(v);
}
const ascii = (s: string) => s.replace(/[^\x20-\x7E]/g, (ch) => ({ "₹": "Rs.", "—": "-", "–": "-", "’": "'", "‘": "'", "“": '"', "”": '"' } as Record<string, string>)[ch] ?? "?");

async function makePdf(org: string, title: string, from: string, to: string, cols: Col[], rows: Record<string, unknown>[]) {
  const pdf = await PDFDocument.create(); const font = await pdf.embedFont(StandardFonts.Helvetica); const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const W = 842, H = 595, M = 30, fs = cols.length > 9 ? 7 : 8.5, rh = fs + 7;
  const widths = cols.map((c) => Math.max(bold.widthOfTextAtSize(ascii(c[1].toUpperCase()), fs - 1) + 4, ...rows.slice(0, 300).map((r) => font.widthOfTextAtSize(ascii(cell(c, r[c[0]])), fs))) + 10);
  const scale = Math.min(1, (W - 2 * M) / widths.reduce((a, b) => a + b, 0)); const cw = widths.map((w) => w * scale);
  const tot: Record<string, number> = {}; cols.forEach((c) => { if (sumable(c)) tot[c[0]] = rows.reduce((a, r) => a + (Number(r[c[0]]) || 0), 0); });
  let page = pdf.addPage([W, H]); let y = H - M;
  const center = (t: string, size: number, f = font, col = rgb(0.2, 0.2, 0.2)) => { const w = f.widthOfTextAtSize(t, size); page.drawText(t, { x: (W - w) / 2, y, size, font: f, color: col }); y -= size + 6; };
  const fit = (t: string, w: number, f: typeof font, sz = fs) => { t = ascii(t); while (t.length > 1 && f.widthOfTextAtSize(t, sz) > w - 6) t = t.slice(0, -2) + "."; return t; };
  const header = () => { let x = M; page.drawRectangle({ x: M, y: y - 4, width: W - 2 * M, height: rh, color: rgb(0.95, 0.96, 0.97) });
    cols.forEach((c, i) => { const t = fit(c[1].toUpperCase(), cw[i], bold, fs - 1); const tw = bold.widthOfTextAtSize(t, fs - 1); page.drawText(t, { x: isNum(c) ? x + cw[i] - tw - 4 : x + 4, y, size: fs - 1, font: bold, color: rgb(0.4, 0.4, 0.45) }); x += cw[i]; }); y -= rh; };
  const line = (r: Record<string, unknown> | null, isTot = false) => {
    if (y < M + rh) { page = pdf.addPage([W, H]); y = H - M; header(); }
    let x = M; cols.forEach((c, i) => { const raw = isTot ? (i === 0 ? "Total" : tot[c[0]] != null ? cell(c, tot[c[0]]) : "") : cell(c, r![c[0]]); const f = isTot ? bold : font; const t = fit(raw, cw[i], f); const tw = f.widthOfTextAtSize(t, fs);
      page.drawText(t, { x: isNum(c) ? x + cw[i] - tw - 4 : x + 4, y, size: fs, font: f, color: rgb(0.1, 0.1, 0.12) }); x += cw[i]; });
    page.drawLine({ start: { x: M, y: y - 4 }, end: { x: W - M, y: y - 4 }, thickness: 0.4, color: rgb(0.9, 0.9, 0.92) }); y -= rh; };
  center(ascii(org), 10, font, rgb(0.45, 0.45, 0.5)); center(ascii(title), 14, bold, rgb(0.1, 0.1, 0.12)); center(`From ${dmy(from)} To ${dmy(to)}`, 9, font, rgb(0.4, 0.4, 0.45)); y -= 6;
  header(); if (!rows.length) { page.drawText("No data to display", { x: M + 4, y, size: fs + 1, font, color: rgb(0.5, 0.5, 0.55) }); } else { rows.slice(0, 25000).forEach((r) => line(r)); line(null, true); }
  return await pdf.save();
}
function csv(cols: Col[], rows: Record<string, unknown>[]) { const e = (v: unknown) => { const s = v == null ? "" : String(v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  return "﻿" + [cols.map((c) => e(c[1])).join(",")].concat(rows.map((r) => cols.map((c) => e(r[c[0]])).join(","))).join("\n"); }
function xls(title: string, cols: Col[], rows: Record<string, unknown>[]) { const h = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;");
  return `<html xmlns:x="urn:schemas-microsoft-com:office:excel"><head><meta charset="utf-8"></head><body><table><tr><th colspan="${cols.length}">${h(title)}</th></tr><tr>${cols.map((c) => `<th>${h(c[1])}</th>`).join("")}</tr>${rows.map((r) => `<tr>${cols.map((c) => `<td>${h(r[c[0]])}</td>`).join("")}</tr>`).join("")}</table></body></html>`; }

Deno.serve(async (req) => {
  try {
    const { data: keys } = await admin.from("app_secrets").select("key,value").in("key", ["cron_key", "resend_key", "resend_from"]);
    const k: Record<string, string> = {}; (keys || []).forEach((r: { key: string; value: string }) => (k[r.key] = r.value));
    const body = await req.json().catch(() => ({}));
    if (req.headers.get("x-cron-key") !== k.cron_key) {
      // "Run now" from the app: the signed-in owner (or a founder) can run one schedule
      const tok = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
      const { data: u } = await admin.auth.getUser(tok);
      if (!u?.user || !body.id) return J({ error: "forbidden" }, 403);
      const { data: sc } = await admin.from("report_schedules").select("owner").eq("id", body.id).maybeSingle();
      const { data: pr } = await admin.from("profiles").select("role").eq("id", u.user.id).maybeSingle();
      if (!sc || (sc.owner !== u.user.id && !["founder", "admin"].includes(pr?.role))) return J({ error: "forbidden" }, 403);
    }
    let q = admin.from("report_schedules").select("*").eq("active", true);
    q = body.id ? q.eq("id", body.id) : q.lte("next_run", new Date().toISOString());
    const { data: due } = await q.limit(20);
    const { data: orgRow } = await admin.from("pos_settings").select("value").eq("key", "org").maybeSingle();
    const org = (orgRow?.value?.name as string) || "PUTCHI NEXUS PRIVATE LIMITED";
    const out: unknown[] = [];
    for (const s of due || []) {
      let status = "done", err: string | null = null, path: string | null = null, rowsN = 0; const sent: Record<string, unknown> = {};
      try {
        let cfg: Record<string, unknown> = {}; let key = s.report_key;
        if (s.custom_id) { const { data: cr } = await admin.from("custom_reports").select("*").eq("id", s.custom_id).maybeSingle(); if (cr) { cfg = cr.config || {}; key = cr.base_key; } }
        const [from, to] = periodFor(s.frequency, (cfg.per as string) || s.period);
        const { data: rep, error } = await admin.rpc("pos_report_as", { p_user: s.owner, p_kind: key, p_from: from, p_to: to, p_loc: cfg.loc ? Number(cfg.loc) : null, p_opts: {} });
        if (error) throw new Error(error.message);
        const hidden: string[] = (cfg.hidden as string[]) || [];
        const cols: Col[] = ((rep.columns || []) as Col[]).filter((c) => (cfg.cols ? (cfg.cols as string[]).includes(c[0]) : !c[4]) && !hidden.includes(c[0]));
        const rows = (rep.rows || []) as Record<string, unknown>[]; rowsN = rows.length;
        const ext = s.format === "csv" ? "csv" : s.format === "xls" ? "xls" : "pdf";
        const bytes = ext === "pdf" ? await makePdf(org, s.report_name, from, to, cols, rows) : new TextEncoder().encode(ext === "csv" ? csv(cols, rows) : xls(s.report_name, cols, rows));
        const safe = s.file_name.replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "-") || "report";
        path = `${s.owner}/${istDate(new Date())}-${safe}-${s.id}.${ext}`;
        const up = await admin.storage.from("exports").upload(path, new Blob([bytes], { type: ext === "pdf" ? "application/pdf" : ext === "csv" ? "text/csv" : "application/vnd.ms-excel" }), { upsert: true });
        if (up.error) throw new Error(up.error.message);
        const { data: signed } = await admin.storage.from("exports").createSignedUrl(path, 7 * 86400);
        const url = signed?.signedUrl || "";
        const totCol = cols.find((c) => /total_sales_tax|sales_tax|amount_tax|total$|amount$/.test(c[0]) && c[2] === "money");
        const tot = totCol ? rows.reduce((a, r) => a + (Number(r[totCol[0]]) || 0), 0) : null;
        const summary = `${dmy(from)}${from !== to ? " – " + dmy(to) : ""} · ${rowsN} row${rowsN === 1 ? "" : "s"}${tot != null ? " · " + totCol![1] + " " + inr(tot) : ""}`;
        const users = Array.from(new Set([...(s.email_users || []), ...(s.wa_users || []), s.owner]));
        await admin.from("notifications").insert(users.map((u: string) => ({ user_id: u, title: `📊 ${s.report_name} is ready`, body: summary + " · tap to open the " + ext.toUpperCase(), kind: "report", ref: url })));
        sent.app = users.length;
        // email (needs a Resend API key saved in app_secrets as resend_key)
        const emails: string[] = [];
        if (s.email_users?.length) { const { data: acc } = await admin.from("pos_user_access").select("email").in("user_id", s.email_users); (acc || []).forEach((a: { email: string }) => a.email && emails.push(a.email)); }
        String(s.extra_emails || "").split(",").map((x: string) => x.trim()).filter((x: string) => /@/.test(x)).forEach((x: string) => emails.push(x));
        if (emails.length && k.resend_key) {
          let bin = ""; bytes.forEach((b) => (bin += String.fromCharCode(b)));
          const r = await fetch("https://api.resend.com/emails", { method: "POST", headers: { Authorization: "Bearer " + k.resend_key, "Content-Type": "application/json" },
            body: JSON.stringify({ from: k.resend_from || "PinIn Reports <reports@theputchi.com>", to: emails, subject: `${s.report_name} — ${summary}`, html: `<p>${s.report_name}</p><p>${summary}</p><p>The report is attached.</p>`, attachments: [{ filename: `${safe}.${ext}`, content: btoa(bin) }] }) });
          sent.email = r.ok ? emails.length : "failed " + r.status;
        } else if (emails.length) sent.email = "skipped: add resend_key to send email";
        if (s.wa_users?.length) sent.whatsapp = "in-app notification sent; WhatsApp file delivery needs a connected WhatsApp number";
      } catch (e) { status = "failed"; err = String((e as Error).message || e).slice(0, 500); }
      await admin.from("report_schedule_runs").insert({ schedule_id: s.id, status, rows: rowsN, file_path: path, sent, error: err });
      const next = new Date(s.next_run); const now = Date.now();
      while (next.getTime() <= now) { if (s.frequency === "daily") next.setUTCDate(next.getUTCDate() + 1); else if (s.frequency === "weekly") next.setUTCDate(next.getUTCDate() + 7); else if (s.frequency === "monthly") next.setUTCMonth(next.getUTCMonth() + 1); else next.setUTCFullYear(next.getUTCFullYear() + 1); }
      await admin.from("report_schedules").update({ last_run: new Date().toISOString(), next_run: next.toISOString() }).eq("id", s.id);
      out.push({ id: s.id, status, rows: rowsN, error: err, sent });
    }
    return J({ ok: true, ran: out });
  } catch (e) { return J({ error: String((e as Error).message || e) }, 500); }
});
