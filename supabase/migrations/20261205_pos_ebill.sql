alter table public.pos_invoices add column if not exists wa_status text, add column if not exists wa_at timestamptz;
insert into public.pos_settings(key,value) values ('ebill_wa','{"on":true,"template":"","lang":"en","vars":{"body":["{first_name}","{var.bill_no}","{var.amount}","{var.store}"],"buttons":{"0":"{var.token}"}}}') on conflict (key) do nothing;
create or replace function public.pos_ebill_enqueue() returns trigger language plpgsql security definer set search_path to 'public' as $$
declare cfg jsonb;
begin
  if new.status in ('draft','void') or coalesce(old.status,'')<>'draft' then return new; end if;
  if length(regexp_replace(coalesce(new.customer_phone,''),'\D','','g'))<10 then return new; end if;
  select value into cfg from pos_settings where key='ebill_wa';
  if cfg is null or not coalesce((cfg->>'on')::boolean,false) then return new; end if;
  if coalesce(cfg->>'template','')='' then update pos_invoices set wa_status='no_template' where id=new.id; return new; end if;
  insert into wa_jobs(kind,payload,dedupe) values ('pos_ebill',jsonb_build_object('invoice_id',new.id),'pos_ebill:'||new.id) on conflict do nothing;
  update pos_invoices set wa_status='queued' where id=new.id;
  return new;
end $$;
drop trigger if exists pos_ebill_trg on public.pos_invoices;
create trigger pos_ebill_trg after update of status on public.pos_invoices for each row execute function public.pos_ebill_enqueue();
create or replace function public.pos_ebill_resend(p_id bigint) returns jsonb language plpgsql security definer set search_path to 'public' as $$
begin
  perform pos_require('sales.invoices','v');
  if not exists(select 1 from pos_invoices where id=p_id and location_id = any(pos_loc_ids())) then raise exception 'Invoice not found'; end if;
  insert into wa_jobs(kind,payload) values ('pos_ebill',jsonb_build_object('invoice_id',p_id,'manual',true));
  update pos_invoices set wa_status='queued' where id=p_id;
  return jsonb_build_object('ok',true);
end $$;
