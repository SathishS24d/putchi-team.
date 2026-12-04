// deno-lint-ignore-file no-explicit-any
// Instagram + Facebook Messenger + comments in the same inbox as WhatsApp.
// Uses the Page token saved by the Social module (social_accounts + social_tokens).
import { admin, addEvent, graph, HUB, notify, now, preview, put, recordOut, secret, setting, sleep, waUsers } from "./core.ts";

export type Ch = "instagram" | "facebook";
const KEY: Record<Ch, string> = { instagram: "ig_id", facebook: "fb_psid" };

let tokCache: Record<string, { at: number; v: any }> = {};
export async function socialTok(ch: Ch): Promise<{ token: string; page_id: string; own_id: string; user_token?: string }> {
  const c = tokCache[ch]; if (c && Date.now() - c.at < 5 * 60000) return c.v;
  const { data: acc } = await admin.from("social_accounts").select("id,external_id,status").eq("platform", ch).order("id", { ascending: false }).limit(1).maybeSingle();
  if (!acc) throw new Error(ch === "instagram" ? "Instagram isn't connected. Connect it in Social → Accounts first." : "Facebook page isn't connected. Connect it in Social → Accounts first.");
  const { data: t } = await admin.from("social_tokens").select("data").eq("account_id", acc.id).maybeSingle();
  let token = t?.data?.token as string | undefined; let page_id = t?.data?.page_id as string | undefined;
  if (!token) { const { data: s } = await admin.from("social_secrets").select("secret").eq("account_id", acc.id).maybeSingle(); token = s?.secret; }
  if (!token) throw new Error("No access token saved for " + ch + ". Reconnect it in Social → Accounts.");
  if (!page_id) page_id = ch === "facebook" ? String(acc.external_id) : undefined;
  if (!page_id) throw new Error("The Facebook Page linked to Instagram is missing. Reconnect Instagram in Social → Accounts.");
  const v = { token, page_id, own_id: String(acc.external_id), user_token: t?.data?.user_token };
  tokCache[ch] = { at: Date.now(), v };
  return v;
}

async function contactFor(ch: Ch, uid: string, hint: { name?: string; username?: string } = {}) {
  const col = KEY[ch];
  const { data: ex } = await admin.from("wa_contacts").select("*").eq(col, uid).maybeSingle();
  if (ex) {
    if (hint.username && !ex.ig_username && ch === "instagram") await admin.from("wa_contacts").update({ ig_username: hint.username }).eq("id", ex.id);
    return { ct: ex, isNew: false };
  }
  let prof: any = {};
  if (!uid.startsWith("u:")) {
    try {
      const t = await socialTok(ch);
      prof = await graph(`${uid}?fields=${ch === "instagram" ? "name,username,profile_pic" : "first_name,last_name,profile_pic"}`, t.token);
    } catch (_) { /* profile is optional */ }
  }
  const name = ch === "instagram" ? (prof.name || prof.username || hint.username || hint.name || null) : ([prof.first_name, prof.last_name].filter(Boolean).join(" ") || hint.name || null);
  const row: any = { channel: ch, [col]: uid, name, wa_name: name, source: ch, tags: [ch], opted: false, traits: {}, avatar_url: prof.profile_pic || null };
  if (ch === "instagram") row.ig_username = prof.username || hint.username || null;
  const ins = await admin.from("wa_contacts").insert(row).select("*").single();
  if (ins.error) { const { data } = await admin.from("wa_contacts").select("*").eq(col, uid).maybeSingle(); return { ct: data, isNew: false }; }
  return { ct: ins.data, isNew: true };
}

const ICON: Record<Ch, string> = { instagram: "📸 ", facebook: "💙 " };
async function pingTeam(ct: any, ch: Ch, text: string) {
  const { data: fresh } = await admin.from("wa_contacts").select("assignee").eq("id", ct.id).single();
  const who = fresh?.assignee ? [fresh.assignee] : await waUsers();
  await notify(who, ICON[ch] + (ct.name || ct.ig_username || "New message"), text.slice(0, 120), "c" + ct.id);
}

// ---------- webhook ----------
export async function handleSocialWebhook(b: any) {
  const ch: Ch = b.object === "instagram" ? "instagram" : "facebook";
  for (const e of b.entry || []) {
    const own = String(e.id || "");
    for (const m of e.messaging || []) { try { await onMessaging(ch, own, m); } catch (er) { console.error("social msg", er); } }
    for (const m of e.standby || []) { try { await onMessaging(ch, own, m); } catch (er) { console.error("social standby", er); } }
    for (const c of e.changes || []) {
      try {
        if (ch === "instagram" && c.field === "comments") await onComment(ch, own, c.value || {});
        else if (ch === "instagram" && c.field === "messages" && c.value) await onMessaging(ch, own, c.value);
        else if (ch === "facebook" && c.field === "feed" && c.value?.item === "comment" && c.value?.verb === "add") await onComment(ch, own, c.value);
      } catch (er) { console.error("social change", er); }
    }
  }
}

function attType(t: string) {
  if (["image", "video", "audio"].includes(t)) return t;
  if (t === "file") return "document";
  if (t === "story_mention") return "story_mention";
  if (["share", "ig_reel", "reel", "ig_post", "template", "fallback"].includes(t)) return "share";
  return "document";
}

async function onMessaging(ch: Ch, own: string, m: any) {
  if (m.read || m.delivery || m.message_edit) return;
  const msg = m.message || {}; const pb = m.postback;
  const echo = !!msg.is_echo || (own && String(m.sender?.id) === own);
  const other = String((echo ? m.recipient?.id : m.sender?.id) || ""); if (!other) return;
  if (m.reaction) {
    const { data: tm } = await admin.from("wa_messages").select("id,payload").eq("wamid", m.reaction.mid).maybeSingle();
    if (tm) await admin.from("wa_messages").update({ payload: { ...(tm.payload || {}), reaction: m.reaction.action === "unreact" ? null : (m.reaction.emoji || "❤️") } }).eq("id", tm.id);
    return;
  }
  if (!msg.mid && !pb) return;
  if (msg.is_deleted) { await admin.from("wa_messages").update({ body: "(message deleted)", payload: { deleted: true } }).eq("wamid", msg.mid); return; }
  const { ct, isNew } = await contactFor(ch, other);
  if (!ct) return;
  let type = "text", body = String(msg.text || pb?.title || ""); const payload: any = {};
  const att = (msg.attachments || [])[0];
  if (att) {
    type = attType(String(att.type || ""));
    payload.url = att.payload?.url || null; payload.attachments = msg.attachments;
    if (!body) body = att.type === "story_mention" ? "Mentioned you in their story" : att.payload?.title || "";
  }
  if (msg.reply_to?.story) payload.story = msg.reply_to.story;
  if (msg.reply_to?.mid) payload.context = { id: msg.reply_to.mid };
  if (pb) payload.postback = pb.payload || null;
  if (m.referral || msg.referral) payload.referral = m.referral || msg.referral;
  const wamid = msg.mid || `pb.${m.timestamp}.${other}`;
  const at = new Date(Number(m.timestamp) || Date.now()).toISOString();
  if (echo) {
    await sleep(2500); // our own sends record the row themselves; give them a moment
    const { data: ex } = await admin.from("wa_messages").select("id").eq("wamid", wamid).maybeSingle(); if (ex) return;
    await admin.from("wa_messages").insert({ contact_id: ct.id, direction: "out", type, body, payload: { ...payload, from_app: true }, wamid, status: "sent", channel: ch, created_at: at });
    await admin.from("wa_contacts").update({ last_msg_at: now(), last_preview: "You: " + preview(type, body), updated_at: now() }).eq("id", ct.id);
    return;
  }
  const ins = await admin.from("wa_messages").insert({ contact_id: ct.id, direction: "in", type, body, payload, wamid, status: "received", channel: ch, created_at: at }).select("id").single();
  if (ins.error) return; // duplicate delivery
  const { data: unread } = await admin.rpc("wa_touch_in", { cid: ct.id, preview: preview(type, body) });
  if (isNew) await addEvent(ct.id, ch + "_conversation_started", {});
  if (Number(unread) === 1) await pingTeam(ct, ch, preview(type, body));
}

async function mediaInfo(ch: Ch, id: string) {
  try {
    const t = await socialTok(ch);
    if (ch === "instagram") { const d = await graph(`${id}?fields=permalink,thumbnail_url,media_url,caption,media_type`, t.token); return { permalink: d.permalink || null, thumb: d.thumbnail_url || (d.media_type === "VIDEO" ? null : d.media_url) || null, caption: String(d.caption || "").slice(0, 140) }; }
    const d = await graph(`${id}?fields=permalink_url,full_picture,message`, t.token); return { permalink: d.permalink_url || null, thumb: d.full_picture || null, caption: String(d.message || "").slice(0, 140) };
  } catch (_) { return {}; }
}

async function onComment(ch: Ch, own: string, v: any, mi0: any = null) {
  const cid = String((ch === "instagram" ? v.id : v.comment_id) || ""); if (!cid) return;
  const text = String((ch === "instagram" ? v.text : v.message) || "");
  const from = v.from || {}; if (!from.id) return;
  const parent = v.parent_id ? String(v.parent_id) : null;
  const mediaId = ch === "instagram" ? String(v.media?.id || "") : String(v.post_id || "");
  const wamid = "c." + cid;
  const { data: dup } = await admin.from("wa_messages").select("id").eq("wamid", wamid).maybeSingle(); if (dup) return;
  if (String(from.id) === own) { // our own reply (from the app or from Instagram/Facebook itself)
    await sleep(2500);
    const { data: again } = await admin.from("wa_messages").select("id").eq("wamid", wamid).maybeSingle(); if (again) return;
    if (!parent) return;
    const { data: pm } = await admin.from("wa_messages").select("contact_id").eq("wamid", "c." + parent).maybeSingle(); if (!pm) return;
    await admin.from("wa_messages").insert({ contact_id: pm.contact_id, direction: "out", type: "comment_reply", body: text, payload: { comment_id: parent, public: true, from_app: true }, wamid, status: "sent", channel: ch, ...(v._at ? { created_at: v._at } : {}) });
    return;
  }
  const uid = ch === "instagram" ? String(from.id) : "u:" + String(from.id); // Facebook comment ids are not Messenger ids
  const { ct, isNew } = await contactFor(ch, uid, { name: from.name, username: from.username });
  if (!ct) return;
  const mi: any = mi0 || (mediaId ? await mediaInfo(ch, mediaId) : {});
  const payload = { comment_id: cid, parent_id: parent, media_id: mediaId || null, permalink: mi.permalink || null, thumb: mi.thumb || null, caption: mi.caption || null, product: v.media?.media_product_type || null };
  const ins = await admin.from("wa_messages").insert({ contact_id: ct.id, direction: "in", type: "comment", body: text, payload, wamid, status: "received", channel: ch, ...(v._at ? { created_at: v._at } : {}) }).select("id").single();
  if (ins.error) return;
  const { data: unread } = await admin.rpc("wa_touch_in", { cid: ct.id, preview: "💬 " + text });
  if (v._at) { // fetched later by polling: keep the comment's real time, not "now"
    const { data: lm } = await admin.from("wa_messages").select("created_at,direction").eq("contact_id", ct.id).order("created_at", { ascending: false }).limit(20);
    const lastAny = lm?.[0]?.created_at; const lastIn = (lm || []).find((x: any) => x.direction === "in")?.created_at;
    if (lastAny) await admin.from("wa_contacts").update({ last_msg_at: lastAny, ...(lastIn ? { last_inbound_at: lastIn } : {}) }).eq("id", ct.id);
  }
  if (isNew) await addEvent(ct.id, ch + "_comment", { text: text.slice(0, 200), permalink: payload.permalink });
  const atMs = v._at ? new Date(v._at).getTime() : Date.now();
  if (Date.now() - atMs < 2 * 3600e3) { // only fresh comments trigger automations (never the backfill)
    try { await runCommentRules(ch, ct, cid, text, mediaId, from.username || from.name || "", parent); } catch (e) { console.error("comment rules", e); }
  }
  if (Number(unread) === 1) await pingTeam(ct, ch, "💬 " + text);
}

// ---------- sending ----------
export async function sendSocial(ct: any, kind: string, b: any, uid: string | null) {
  const ch = ct.channel as Ch;
  if (kind === "template") throw new Error("Templates are WhatsApp-only. Type a normal message instead.");
  const t = await socialTok(ch);
  const text = String(b.text || b.caption || "").trim();
  let target: any = null;
  if (b.reply_to) { const { data } = await admin.from("wa_messages").select("*").eq("wamid", String(b.reply_to)).maybeSingle(); target = data; }
  const isComment = target?.type === "comment";
  // public reply under the comment
  if (isComment && b.mode !== "dm") {
    if (kind !== "text" || !text) throw new Error("Public replies can only be text.");
    const path = ch === "instagram" ? `${target.payload.comment_id}/replies` : `${target.payload.comment_id}/comments`;
    const d = await graph(path, t.token, { method: "POST", body: JSON.stringify({ message: text.slice(0, 2200) }) });
    return await recordOut(ct, { type: "comment_reply", body: text, wamid: "c." + d.id, payload: { comment_id: target.payload.comment_id, public: true }, sent_by: uid, channel: ch });
  }
  // direct message (or private reply to a comment)
  let recipient: any = null;
  if (isComment) recipient = { comment_id: target.payload.comment_id };
  else if (ch === "instagram" && ct.ig_id && !String(ct.ig_id).startsWith("u:")) recipient = { id: ct.ig_id };
  else if (ct.fb_psid && !String(ct.fb_psid).startsWith("u:")) recipient = { id: ct.fb_psid };
  else { // Facebook commenter: reply privately to their latest comment
    const { data: lc } = await admin.from("wa_messages").select("payload").eq("contact_id", ct.id).eq("type", "comment").order("id", { ascending: false }).limit(1).maybeSingle();
    if (!lc) throw new Error("This person hasn't messaged you yet, so a direct message isn't allowed. Reply to their comment instead.");
    recipient = { comment_id: lc.payload.comment_id };
  }
  const last = ct.last_inbound_at ? Date.now() - new Date(ct.last_inbound_at).getTime() : Infinity;
  if (last > 7 * 864e5) throw new Error((ch === "instagram" ? "Instagram" : "Facebook") + " only allows replies within 7 days of the customer's last message.");
  let message: any;
  if (kind === "text") { if (!text) throw new Error("Type a message"); message = { text: text.slice(0, 1000) }; }
  else {
    const path = String(b.path || ""); if (!path) throw new Error("No file");
    const { data: su, error } = await admin.storage.from("wa-media").createSignedUrl(path, 3600); if (error) throw new Error(error.message);
    const mk = b.media === "image" || b.media === "video" || b.media === "audio" ? b.media : "file";
    message = { attachment: { type: mk, payload: { url: su.signedUrl, is_reusable: false } } };
  }
  const body: any = { recipient, message, messaging_type: last > 24 * 3600e3 ? "MESSAGE_TAG" : "RESPONSE" };
  if (last > 24 * 3600e3) body.tag = "HUMAN_AGENT";
  const d = await graph(`${t.page_id}/messages`, t.token, { method: "POST", body: JSON.stringify(body) });
  const row = await recordOut(ct, { type: kind === "text" ? "text" : (b.media || "document"), body: kind === "text" ? text : String(b.caption || ""), wamid: d.message_id || null, payload: isComment ? { private_reply: target.payload.comment_id } : {}, sent_by: uid, media_path: kind === "media" ? b.path : null, channel: ch });
  if (uid) await admin.from("wa_contacts").update({ unread: 0 }).eq("id", ct.id);
  return row;
}

// ---------- one-tap setup ----------
const NEED = ["instagram_basic", "instagram_manage_messages", "instagram_manage_comments", "pages_show_list", "pages_messaging", "pages_manage_metadata", "pages_read_engagement"];
export async function socialSetup() {
  const out: any = { steps: [] as any[], missing: [] as string[] };
  const step = (name: string, ok: boolean, info = "") => out.steps.push({ name, ok, info });
  let ig: any = null, fb: any = null;
  try { ig = await socialTok("instagram"); step("Instagram account", true, "@" + ig.own_id); } catch (e) { step("Instagram account", false, String((e as Error).message)); }
  try { fb = await socialTok("facebook"); step("Facebook page", true, fb.page_id); } catch (e) { step("Facebook page", false, String((e as Error).message)); }
  const t = ig || fb; if (!t) return out;
  // permissions
  try {
    const p = await graph(`me/permissions`, t.user_token || t.token);
    const have = (p.data || []).filter((x: any) => x.status === "granted").map((x: any) => x.permission);
    out.missing = NEED.filter((x) => !have.includes(x));
    step("Permissions", !out.missing.length, out.missing.length ? "Missing: " + out.missing.join(", ") : "All granted");
  } catch (e) { step("Permissions", false, "Could not read: " + String((e as Error).message)); }
  // which Meta app made the token
  let tokApp = ""; try { const a = await graph(`app`, t.token); tokApp = String(a.id || ""); out.token_app = { id: a.id, name: a.name }; } catch (_) { /* */ }
  const waApp = (await secret("wa_app_id")) || "";
  if (tokApp && waApp && tokApp !== waApp) step("Same Meta app", false, `Instagram/Facebook were connected with app ${out.token_app?.name || tokApp}, WhatsApp uses app ${waApp}. Use one app for both (reconnect Social with a token from the WhatsApp app).`);
  else if (tokApp) step("Same Meta app", true, out.token_app?.name || tokApp);
  // page subscription (delivers Messenger + Instagram DMs + comments)
  const pages = [...new Set([ig?.page_id, fb?.page_id].filter(Boolean))] as string[];
  for (const pid of pages) {
    const tok = (fb && fb.page_id === pid ? fb.token : ig?.token) as string;
    try {
      await graph(`${pid}/subscribed_apps`, tok, { method: "POST", body: JSON.stringify({ subscribed_fields: ["messages", "messaging_postbacks", "message_echoes", "message_reactions", "feed"] }) });
      step("Page " + pid + " subscribed", true);
    } catch (e) { step("Page " + pid + " subscribed", false, String((e as Error).message)); }
  }
  // app-level webhook subscriptions (needs App ID + App secret saved in WhatsApp settings)
  const appSecret = await secret("wa_app_secret"); const vt = await secret("wa_verify_token");
  if (waApp && appSecret && vt && (!tokApp || tokApp === waApp)) {
    const appTok = `${waApp}|${appSecret}`;
    for (const [object, fields] of [["instagram", "messages,messaging_postbacks,message_reactions,comments"], ["page", "messages,messaging_postbacks,message_echoes,message_reactions,feed"]]) {
      try {
        const u = `${waApp}/subscriptions?object=${object}&callback_url=${encodeURIComponent(HUB)}&fields=${fields}&verify_token=${encodeURIComponent(vt)}&include_values=true`;
        await graph(u, appTok, { method: "POST" });
        step("Webhook: " + object, true, fields);
      } catch (e) { step("Webhook: " + object, false, String((e as Error).message)); }
    }
  } else step("Webhooks", false, "Save the Meta App ID and App secret in WhatsApp → Settings first (same app as Instagram), then tap this again.");
  out.ok = out.steps.every((s: any) => s.ok);
  return out;
}

// ---------- polling (works without webhooks; comments need only instagram_manage_comments) ----------
export async function pollSocial(force = false) {
  const last = Number((await setting("social_poll_at", "0")) || 0);
  if (!force && Date.now() - last < 120000) return { skipped: true };
  await put("social_poll_at", String(Date.now()));
  const out: any = { instagram: 0, facebook: 0, errors: [] as string[] };
  // Instagram comments
  try {
    const t = await socialTok("instagram");
    const since = Number((await setting("social_ig_since", "0")) || 0) || Date.now() - 3 * 864e5;
    let maxTs = since;
    const md = await graph(`${t.own_id}/media?fields=id,permalink,caption,media_product_type,media_type,thumbnail_url,media_url,timestamp,comments_count&limit=25`, t.token);
    for (const m of md.data || []) {
      if (!m.comments_count) continue;
      const mi = { permalink: m.permalink || null, thumb: m.thumbnail_url || (m.media_type === "VIDEO" ? null : m.media_url) || null, caption: String(m.caption || "").slice(0, 140) };
      const cm = await graph(`${m.id}/comments?fields=id,text,timestamp,username,from{id,username},replies{id,text,timestamp,username,from{id,username}}&limit=50`, t.token);
      for (const c of cm.data || []) {
        const items = [{ ...c, parent_id: null }, ...((c.replies?.data || []).map((r: any) => ({ ...r, parent_id: c.id })))];
        for (const it of items) {
          const ts = new Date(it.timestamp).getTime(); if (!(ts > since)) continue;
          if (ts > maxTs) maxTs = ts;
          const mine = !!it.username && it.username === (await igHandle());
          const from = mine ? { id: t.own_id, username: it.username } : (it.from?.id ? it.from : (it.username ? { id: "u:" + it.username, username: it.username } : null)); if (!from) continue;
          await onComment("instagram", t.own_id, { id: it.id, text: it.text, from, parent_id: it.parent_id, media: { id: m.id, media_product_type: m.media_product_type }, _at: new Date(ts).toISOString() }, mi);
          out.instagram++;
        }
      }
    }
    await put("social_ig_since", String(maxTs));
  } catch (e) { out.errors.push("instagram: " + String((e as Error).message).slice(0, 200)); }
  // Facebook page comments (best effort)
  try {
    const t = await socialTok("facebook");
    const since = Number((await setting("social_fb_since", "0")) || 0) || Date.now() - 3 * 864e5;
    let maxTs = since;
    const ps = await graph(`${t.page_id}/posts?fields=id,permalink_url,full_picture,message,comments.limit(50).filter(stream){id,message,created_time,from,parent{id}}&limit=15`, t.token);
    for (const p of ps.data || []) {
      const mi = { permalink: p.permalink_url || null, thumb: p.full_picture || null, caption: String(p.message || "").slice(0, 140) };
      for (const c of p.comments?.data || []) {
        const ts = new Date(c.created_time).getTime(); if (!(ts > since)) continue; if (ts > maxTs) maxTs = ts;
        if (!c.from?.id) continue;
        await onComment("facebook", t.page_id, { comment_id: c.id, message: c.message, from: c.from, parent_id: c.parent?.id || null, post_id: p.id, _at: new Date(ts).toISOString() }, mi);
        out.facebook++;
      }
    }
    await put("social_fb_since", String(maxTs));
  } catch (e) { out.errors.push("facebook: " + String((e as Error).message).slice(0, 200)); }
  return out;
}
let igH: string | null = null;
async function igHandle() { if (igH !== null) return igH; const { data } = await admin.from("social_accounts").select("handle").eq("platform", "instagram").order("id", { ascending: false }).limit(1).maybeSingle(); igH = data?.handle || ""; return igH; }

// ---------- comment automation ----------
function pick(a: string[]) { const L = (a || []).map((x) => String(x || "").trim()).filter(Boolean); return L.length ? L[Math.floor(Math.random() * L.length)] : ""; }
function personal(t: string, ct: any, username: string) {
  const first = String(ct?.name || username || "").trim().split(/\s+/)[0] || "";
  return t.replace(/\{first_name\}/g, first).replace(/\{name\}/g, ct?.name || username || "").replace(/\{username\}/g, username ? "@" + username : "");
}
async function runCommentRules(ch: Ch, ct: any, cid: string, text: string, mediaId: string, username: string, parent: string | null) {
  if (parent) return; // only top-level comments, not replies in a thread
  const { data: rules } = await admin.from("social_comment_rules").select("*").eq("active", true).eq("channel", ch).order("id");
  const low = String(text || "").toLowerCase().trim();
  for (const r of rules || []) {
    if ((r.post_ids || []).length && !(r.post_ids || []).includes(mediaId)) continue;
    const kws = (r.keywords || []).map((k: string) => String(k).toLowerCase().trim()).filter(Boolean);
    const hit = r.match === "any" || !kws.length ? true : r.match === "exact" ? kws.includes(low) : kws.some((k: string) => low.includes(k));
    if (!hit) continue;
    const key = ch === "instagram" ? String(ct.ig_id || username) : String(ct.fb_psid || username);
    if (r.once_per_user) {
      const ins = await admin.from("social_rule_hits").insert({ rule_id: r.id, user_key: key, comment_id: cid });
      if (ins.error) continue; // already handled this person for this automation
    }
    const t = await socialTok(ch); let err: string | null = null; let dmOk = false;
    const pub = pick(r.public_replies);
    if (pub) {
      try {
        const msg = ((r.mention !== false && username && ch === "instagram") ? "@" + username + " " : "") + personal(pub, ct, username);
        const path = ch === "instagram" ? `${cid}/replies` : `${cid}/comments`;
        const d = await graph(path, t.token, { method: "POST", body: JSON.stringify({ message: msg.slice(0, 2200) }) });
        await admin.from("wa_messages").insert({ contact_id: ct.id, direction: "out", type: "comment_reply", body: msg, payload: { comment_id: cid, public: true, bot: "comment_rule", rule_id: r.id }, wamid: "c." + d.id, status: "sent", channel: ch });
      } catch (e) { err = "Public reply: " + String((e as Error).message).slice(0, 200); }
    }
    if (r.dm_text) {
      try {
        const body = personal(String(r.dm_text), ct, username) + (r.dm_link ? "\n" + r.dm_link : "");
        const d = await graph(`${t.page_id}/messages`, t.token, { method: "POST", body: JSON.stringify({ recipient: { comment_id: cid }, message: { text: body.slice(0, 1000) } }) });
        await admin.from("wa_messages").insert({ contact_id: ct.id, direction: "out", type: "text", body, payload: { private_reply: cid, bot: "comment_rule", rule_id: r.id }, wamid: d.message_id || null, status: "sent", channel: ch });
        dmOk = true;
      } catch (e) { err = (err ? err + " · " : "") + "DM: " + String((e as Error).message).slice(0, 200); }
    }
    await admin.from("wa_contacts").update({ last_msg_at: now(), last_preview: "🤖 " + (pub ? "Auto-replied to comment" : "Sent DM"), updated_at: now() }).eq("id", ct.id);
    await admin.from("social_comment_rules").update({ runs: (r.runs || 0) + 1, dms: (r.dms || 0) + (dmOk ? 1 : 0), last_run_at: now(), last_error: err }).eq("id", r.id);
    break; // first matching automation wins
  }
}
export async function socialMedia(ch: Ch) {
  const t = await socialTok(ch);
  if (ch === "instagram") {
    const d = await graph(`${t.own_id}/media?fields=id,permalink,caption,media_product_type,media_type,thumbnail_url,media_url,timestamp,comments_count&limit=40`, t.token);
    return (d.data || []).map((m: any) => ({ id: m.id, permalink: m.permalink, caption: String(m.caption || "").slice(0, 120), thumb: m.thumbnail_url || (m.media_type === "VIDEO" ? null : m.media_url) || null, type: m.media_product_type === "REELS" ? "Reel" : m.media_type === "CAROUSEL_ALBUM" ? "Carousel" : "Post", at: m.timestamp, comments: m.comments_count || 0 }));
  }
  const d = await graph(`${t.page_id}/posts?fields=id,permalink_url,full_picture,message,created_time&limit=30`, t.token);
  return (d.data || []).map((m: any) => ({ id: m.id, permalink: m.permalink_url, caption: String(m.message || "").slice(0, 120), thumb: m.full_picture || null, type: "Post", at: m.created_time }));
}
