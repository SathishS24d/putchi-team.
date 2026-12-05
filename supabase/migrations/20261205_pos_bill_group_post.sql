-- Post every completed POS bill into its store's team group chat (same card as Store Operations bills)
create or replace function public.pos_bill_group_post()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare sid bigint; cid uuid; txt text; li text := ''; l record; n int := 0; tot int; pm text; ph text;
begin
  if old.status is distinct from 'draft' or new.status in ('draft','void') then return new; end if;
  select store_id into sid from pos_locations where id = new.location_id;
  if sid is null then return new; end if;
  begin
    cid := ensure_store_channel(sid);
    select string_agg(distinct tender, ' + ') into pm from pos_payments where invoice_id = new.id and kind = 'received' and status <> 'void';
    if new.balance > 0.009 then pm := coalesce(pm || ' + ', '') || 'Due ₹' || to_char(new.balance,'FM99,99,99,990'); end if;
    select count(*) into tot from pos_invoice_lines where invoice_id = new.id;
    for l in select qty, name, variant, amount from pos_invoice_lines where invoice_id = new.id order by id limit 6 loop
      li := li || E'\n• ' || trim(to_char(l.qty,'FM999990.##')) || '× ' || coalesce(l.name,'Item') || coalesce(' (' || nullif(l.variant,'') || ')','') || ' — ₹' || to_char(coalesce(l.amount,0),'FM99,99,99,990');
    end loop;
    if tot > 6 then li := li || E'\n• +' || (tot - 6) || ' more'; end if;
    ph := case when length(coalesce(new.customer_phone,'')) >= 10 then 'XXXXXX' || right(new.customer_phone,4) end;
    txt := '🧾 New sale · ₹' || to_char(new.total,'FM99,99,99,990') || coalesce(' · ' || pm,'') ||
      E'\nBill ' || coalesce(new.number,'') || coalesce(' · ' || nullif(trim(new.customer_name),''),'') || coalesce(' · ' || ph,'') ||
      li ||
      case when coalesce(new.line_discount,0) + coalesce(new.bill_discount,0) > 0 then E'\nDiscount −₹' || to_char(coalesce(new.line_discount,0) + coalesce(new.bill_discount,0),'FM99,99,99,990') else '' end ||
      case when coalesce(new.pts_redeemed,0) > 0 then E'\n⭐ ' || new.pts_redeemed || ' points used (−₹' || to_char(coalesce(new.pts_value,0),'FM99,99,99,990') || ')' else '' end ||
      case when coalesce(new.pts_earned,0) > 0 then E'\n⭐ +' || new.pts_earned || ' points earned' else '' end ||
      coalesce(E'\n👤 ' || nullif(new.salesperson_name,''),'') ||
      case when new.token is not null then E'\n🔗 ' || coalesce((select value from app_settings where key='ebill_url'),'https://sathishs24d.github.io/putchi-team./bill.html?t=') || new.token else '' end;
    insert into messages(channel_id, user_id, body, msg_type, meta)
    values (cid, coalesce(new.created_by, new.salesperson_id), txt, 'bill',
      jsonb_build_object('pos_invoice_id', new.id, 'store_id', sid, 'amount', new.total, 'bill_no', new.number, 'token', new.token, 'source', 'pos'));
  exception when others then
    insert into pos_audit(user_id, action, entity, entity_id, detail) values (new.created_by, 'group_post_failed', 'invoice', new.id::text, jsonb_build_object('error', sqlerrm));
  end;
  return new;
end $$;
drop trigger if exists pos_bill_group_trg on public.pos_invoices;
create trigger pos_bill_group_trg after update of status on public.pos_invoices for each row execute function public.pos_bill_group_post();
