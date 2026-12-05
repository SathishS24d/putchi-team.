// POS e-bill: sends the bill to the customer on WhatsApp right after a sale (queued by the pos_ebill_trg trigger)
import { admin, cfg, setting, upsertContact, sendTemplateTo, now } from "./core.ts";

export async function sendPosBill(p: any) {
  const id = Number(p.invoice_id); if (!id) return "no_invoice";
  const { data: inv } = await admin.from("pos_invoices").select("*").eq("id", id).single();
  if (!inv) return "gone";
  const mark = async (s: string) => { await admin.from("pos_invoices").update({ wa_status: s, wa_at: now() }).eq("id", id); return s; };
  if (inv.status === "void") return await mark("void");
  const { data: st } = await admin.from("pos_settings").select("value").eq("key", "ebill_wa").maybeSingle();
  const c = (st?.value || {}) as any;
  if (!c.on && !p.manual) return await mark("off");
  if (!c.template) return await mark("no_template");
  const conn = await cfg();
  if (conn.missing) return await mark("not_connected");
  const digits = String(inv.customer_phone || "").replace(/\D/g, "");
  if (digits.length < 10) return await mark("no_phone");
  const phone = "+91" + digits.slice(-10);
  const { data: loc } = await admin.from("pos_locations").select("name").eq("id", inv.location_id).maybeSingle();
  const base = await setting("ebill_url", "https://sathishs24d.github.io/putchi-team./bill.html?t=");
  const amount = "Rs." + Number(inv.total || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const ct = await upsertContact(phone, { name: inv.customer_name && inv.customer_name !== "Walk-in Customer" ? inv.customer_name : null, source: "pos",
    traits: { last_pos_bill: inv.number, last_pos_amount: Number(inv.total || 0), last_pos_store: loc?.name || "", last_pos_at: inv.created_at } }, ["pos-customer"]);
  const vars = { bill_no: inv.number, amount, store: loc?.name || "Putchi", token: inv.token, link: base + inv.token, date: inv.date, points: String(inv.pts_earned || 0), name: inv.customer_name || "" };
  try {
    await sendTemplateTo(ct, c.template, c.lang || null, c.vars || {}, null, { ctx: { vars, bot: "pos_ebill" }, force: true });
    return await mark("sent");
  } catch (e) {
    await mark("failed: " + String((e as any)?.message || e).slice(0, 160));
    throw e;
  }
}
