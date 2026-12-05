-- patch existing RPCs with permission checks (text replace on the live definitions)
do $$ declare d text; n int;
  procedure_fix text;
begin
  -- checkout
  d := pg_get_functiondef('public.pos_checkout(jsonb)'::regprocedure);
  d := replace(d, $q$if not pos_write() then raise exception 'You do not have billing access'; end if;$q$,
    $q$perform pos_require('sales.invoices','c');
  if nullif(p->>'register_id','') is not null and not coalesce((pos_access()->>'billing')::boolean,false) then raise exception 'Your role has no billing app access' using errcode='42501'; end if;$q$);
  d := replace(d, $q$  num := nullif(p->>'number','');$q$,
    $q$  declare r_disc numeric; r_price numeric; r_cs boolean; r_cr boolean; begin
    select coalesce(max((x->>'disc_pct')::numeric),0), coalesce(max(case when i.rate>0 and abs((x->>'rate')::numeric - i.rate)>0.004 then round(abs((x->>'rate')::numeric - i.rate)/i.rate*100,2) end),0)
      into r_disc, r_price from jsonb_array_elements(line_rows) x left join pos_items i on i.id=nullif(x->>'item_id','')::bigint;
    select bool_or(t.mode='credit'), bool_or(t.mode='credits') into r_cs, r_cr from jsonb_array_elements(coalesce(p->'payments','[]')) y join pos_tenders t on t.name=y->>'tender' where coalesce(nullif(y->>'amount','')::numeric,0)>0;
    perform pos_rules_check(jsonb_build_object('item_discount',r_disc,'change_price',r_price,'txn_discount',case when v_sub>0 then round(v_bill_disc/v_sub*100,2) else 0 end,'credit_sale',coalesce(r_cs,false),'apply_credits',coalesce(r_cr,false)), nullif(p->>'approval_id','')::bigint, loc.id);
  end;
  num := nullif(p->>'number','');$q$);
  if position('pos_rules_check' in d)=0 or position('pos_require' in d)=0 then raise exception 'checkout patch failed'; end if;
  execute d;

  d := pg_get_functiondef('public.pos_return(jsonb)'::regprocedure);
  d := replace(d, $q$if not pos_write() then raise exception 'Not allowed'; end if;$q$, $q$perform pos_require('sales.returns','c');
  perform pos_rules_check(jsonb_build_object('returns',true), nullif(p->>'approval_id','')::bigint, (select location_id from pos_invoices where id=(p->>'invoice_id')::bigint));$q$);
  if position('pos_rules_check' in d)=0 then raise exception 'return patch failed'; end if; execute d;

  d := pg_get_functiondef('public.pos_void_invoice(bigint,text)'::regprocedure);
  d := replace(d, $q$if pos_role() not in ('admin','manager') then raise exception 'Only managers can void invoices'; end if;$q$, $q$perform pos_require('sales.invoices','d');$q$);
  if position('pos_require' in d)=0 then raise exception 'void patch failed'; end if; execute d;

  d := pg_get_functiondef('public.pos_refund_credit_note(bigint,text,numeric,bigint)'::regprocedure);
  d := replace(d, $q$if pos_role() not in ('admin','manager') then raise exception 'Only managers can refund credit notes'; end if;$q$, $q$perform pos_require('sales.returns','e');$q$);
  if position('pos_require' in d)=0 then raise exception 'refund patch failed'; end if; execute d;

  d := pg_get_functiondef('public.pos_record_payment(jsonb)'::regprocedure);
  d := replace(d, $q$if not pos_write() then raise exception 'Not allowed'; end if;$q$, $q$perform pos_require('sales.payments','c');$q$);
  if position('pos_require' in d)=0 then raise exception 'payment patch failed'; end if; execute d;

  d := pg_get_functiondef('public.pos_adjust(jsonb)'::regprocedure);
  d := replace(d, $q$if pos_role() not in ('admin','manager') then raise exception 'Only managers can adjust stock'; end if;$q$, $q$perform pos_require('inventory.adjustments', case when coalesce(p->>'status','adjusted')='adjusted' then 'a' else 'c' end);$q$);
  if position('pos_require' in d)=0 then raise exception 'adjust patch failed'; end if; execute d;

  d := pg_get_functiondef('public.pos_transfer_save(jsonb)'::regprocedure);
  d := replace(d, $q$if pos_role() not in ('admin','manager') then raise exception 'Only managers can create transfer orders'; end if;$q$, $q$perform pos_require('inventory.transfers', case when nullif(p->>'id','') is null then 'c' else 'e' end);$q$);
  if position('pos_require' in d)=0 then raise exception 'transfer save patch failed'; end if; execute d;

  d := pg_get_functiondef('public.pos_transfer_action(bigint,text)'::regprocedure);
  d := replace(d, $q$if not pos_loc_ok(t.from_loc) or pos_role() not in ('admin','manager') then raise exception 'Not allowed'; end if;$q$, $q$if not pos_loc_ok(t.from_loc) then raise exception 'Not allowed'; end if; perform pos_require('inventory.transfers','c');$q$);
  d := replace(d, $q$if not pos_loc_ok(t.to_loc) or not pos_write() then raise exception 'Not allowed'; end if;$q$, $q$if not pos_loc_ok(t.to_loc) then raise exception 'Not allowed'; end if; if not (pos_perm('inventory.transfers','e') or pos_perm('inventory.transfers','receive')) then raise exception 'You don''t have permission to receive transfers' using errcode='42501'; end if;$q$);
  d := replace(d, $q$if pos_role() not in ('admin','manager') then raise exception 'Not allowed'; end if;$q$, $q$perform pos_require('inventory.transfers','d');$q$);
  execute d;

  d := pg_get_functiondef('public.pos_import_items(jsonb,jsonb)'::regprocedure);
  d := replace(d, $q$if pos_role() not in ('admin','manager') then raise exception 'Only admins and managers can import items'; end if;$q$, $q$perform pos_require('inventory.items','c'); if coalesce(p_opts->>'duplicate','skip')='overwrite' then perform pos_require('inventory.items','e'); end if;$q$);
  if position('pos_require' in d)=0 then raise exception 'import patch failed'; end if; execute d;

  d := pg_get_functiondef('public.pos_import_stock(jsonb)'::regprocedure);
  d := replace(d, $q$if pos_role() not in ('admin','manager') then raise exception 'Not allowed'; end if;$q$, $q$perform pos_require('inventory.items','e');$q$);
  execute d;

  d := pg_get_functiondef('public.pos_session_open(bigint,numeric,text)'::regprocedure);
  d := replace(d, $q$if not pos_write() then raise exception 'Not allowed'; end if;$q$, $q$perform pos_require('sales.sessions','c');$q$); execute d;
  d := pg_get_functiondef('public.pos_session_close(bigint,numeric,text)'::regprocedure);
  d := replace(d, $q$or not pos_write() then$q$, $q$or not (pos_perm('sales.sessions','e') or pos_perm('sales.sessions','c')) then$q$); execute d;

  d := pg_get_functiondef('public.pos_customer_save(jsonb)'::regprocedure);
  d := replace(d, $q$if not pos_write() then raise exception 'Not allowed'; end if;$q$, $q$perform pos_require('customers.customers', case when nullif(p->>'id','') is null then 'c' else 'e' end);$q$); execute d;

  d := pg_get_functiondef('public.pos_points_adjust(bigint,integer,text)'::regprocedure);
  d := replace(d, $q$if pos_role() not in ('admin','manager') then raise exception 'Only managers can adjust points'; end if;$q$, $q$perform pos_require('customers.loyalty','adjust_points');$q$); execute d;

  d := pg_get_functiondef('public.pos_invoice_edit(bigint,jsonb)'::regprocedure);
  d := replace(d, $q$if pos_role() not in ('admin','manager') then raise exception 'Only managers can edit invoices'; end if;$q$, $q$perform pos_require('sales.invoices','e');$q$); execute d;
end $$;

-- cash moves: POS rule cash_in / cash_out with approval
drop function if exists public.pos_cash_move(bigint,text,numeric,text);
create or replace function public.pos_cash_move(p_session bigint, p_kind text, p_amount numeric, p_reason text, p_approval bigint default null) returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare s pos_sessions; m pos_cash_moves;
begin
  select * into s from pos_sessions where id=p_session;
  if s.id is null or s.status<>'open' or not pos_loc_ok(s.location_id) then raise exception 'Session not open'; end if;
  if p_amount<=0 then raise exception 'Amount must be positive'; end if;
  perform pos_rules_check(jsonb_build_object(case when p_kind='in' then 'cash_in' else 'cash_out' end, true), p_approval, s.location_id);
  insert into pos_cash_moves(session_id,kind,amount,reason,user_id) values (p_session,p_kind,p_amount,p_reason,auth.uid()) returning * into m;
  return to_jsonb(m);
end $$;

-- generic documents by kind
create or replace function public.pos_doc_key(k text) returns text language sql immutable as $$
  select case k when 'sales_order' then 'sales.orders' when 'package' then 'sales.packages' when 'shipment' then 'sales.shipments' when 'challan' then 'sales.challans' when 'eway' then 'sales.challans'
    when 'po' then 'purchases.orders' when 'receive' then 'purchases.receives' when 'bill' then 'purchases.bills' when 'payment_made' then 'purchases.payments' when 'vendor_credit' then 'purchases.vendor_credits'
    when 'document' then 'documents.documents' else 'sales.orders' end $$;
do $$ declare d text; begin
  d := pg_get_functiondef('public.pos_doc_save(jsonb)'::regprocedure);
  d := replace(d, $q$if not pos_write() then raise exception 'Not allowed'; end if;$q$, $q$perform pos_require(pos_doc_key(coalesce(p->>'kind',(select kind from pos_docs where id=nullif(p->>'id','')::bigint))), case when nullif(p->>'id','') is null then 'c' else 'e' end);
  if p->>'status'='void' and coalesce(p->>'kind','')='bill' then perform pos_require('purchases.bills','void'); end if;$q$);
  if position('pos_require' in d)=0 then raise exception 'doc patch failed'; end if; execute d;
end $$;

-- reports: per-report view permission + protected field masking
create or replace function public.pos_report_ok(p_kind text) returns boolean language sql stable security definer set search_path to 'public' as $$
  with a as (select pos_access() j)
  select case when (select j from a) is null then false when ((select j from a)->>'admin')::boolean then true
   else exists(select 1 from jsonb_each((select j from a)->'perms'->'r') e where coalesce((e.value->>'v')::boolean,false)
     and (case e.key when 'profit_by_item' then 'sales_by_item' when 'stock_summary' then 'inventory_summary' else e.key end) = p_kind) end $$;
do $$ declare d text; begin
  d := pg_get_functiondef('public.pos_report(text,date,date,bigint,jsonb)'::regprocedure);
  d := replace(d, $q$if not pos_can() then raise exception 'Not allowed'; end if;$q$, $q$if not pos_report_ok(p_kind) then raise exception 'You don''t have permission to view this report' using errcode='42501'; end if;$q$);
  d := replace(d, $q$  return jsonb_build_object('kind',p_kind,'columns',cols,'rows',v_rows,'from',p_from,'to',p_to);$q$,
    $q$  if not pos_protected() then v_rows := (select coalesce(jsonb_agg(x - 'cost' - 'margin' || case when x ? 'phone' then jsonb_build_object('phone',pos_mask_phone(x->>'phone')) else '{}'::jsonb end),'[]') from jsonb_array_elements(v_rows) x);
    cols := (select coalesce(jsonb_agg(c),'[]') from jsonb_array_elements(cols) c where c->>0 not in ('cost','margin')); end if;
  return jsonb_build_object('kind',p_kind,'columns',cols,'rows',v_rows,'from',p_from,'to',p_to);$q$);
  if position('pos_report_ok' in d)=0 or position('pos_protected' in d)=0 then raise exception 'report patch failed'; end if; execute d;
end $$;

-- catalogue / customers: mask cost price and phone
do $$ declare d text; begin
  d := pg_get_functiondef('public.pos_catalog()'::regprocedure);
  d := replace(d, $q$rate,mrp,purchase_rate,hsn$q$, $q$rate,mrp,case when pos_protected() then purchase_rate end,hsn$q$);
  if position('pos_protected' in d)=0 then raise exception 'catalog patch failed'; end if; execute d;
end $$;
create or replace function public.pos_customers(p_q text default null, p_limit int default 200, p_offset int default 0) returns setof store_customers language plpgsql stable security definer set search_path to 'public' as $$
declare prot boolean := pos_protected();
begin
  if not pos_perm('customers.customers','v') and not pos_perm('sales.invoices','c') then return; end if;
  return query select c.id, case when prot then c.phone else pos_mask_phone(c.phone) end, c.name, c.points, c.visits, c.total_spent, c.first_store, c.last_store, c.store_ids, c.first_at, c.last_at, c.note, c.created_at, c.store_id, c.email, c.company, c.gst_treatment, c.gstin, c.state, c.work_phone, c.credits
    from store_customers c where (p_q is null or p_q='' or c.name ilike '%'||p_q||'%' or c.phone like '%'||p_q||'%' or c.email ilike '%'||p_q||'%')
    order by c.last_at desc nulls last, c.id desc limit p_limit offset p_offset;
end $$;
do $$ declare d text; begin
  d := pg_get_functiondef('public.pos_customer_detail(bigint)'::regprocedure);
  d := replace(d, $q$'customer',(select to_jsonb(c) from store_customers c where id=p_id)$q$, $q$'customer',(select to_jsonb(c) || jsonb_build_object('phone',pos_mask_phone(c.phone)) from store_customers c where id=p_id)$q$);
  execute d;
  d := pg_get_functiondef('public.pos_customer_get(bigint)'::regprocedure);
  d := replace(d, $q$(select to_jsonb(c) from store_customers c where id=p_id)$q$, $q$(select to_jsonb(c) || jsonb_build_object('phone',pos_mask_phone(c.phone)) from store_customers c where id=p_id)$q$);
  execute d;
end $$;

-- write policies by permission
drop policy if exists w on public.pos_items;
create policy wi on public.pos_items for insert to authenticated with check ((select pos_perm('inventory.items','c')));
create policy wu on public.pos_items for update to authenticated using ((select pos_perm('inventory.items','e'))) with check ((select pos_perm('inventory.items','e')));
create policy wd on public.pos_items for delete to authenticated using ((select pos_perm('inventory.items','d')));
drop policy if exists w on public.pos_item_groups;
create policy w on public.pos_item_groups for all to authenticated using ((select pos_perm('inventory.items','e')) or (select pos_perm('inventory.items','c'))) with check ((select pos_perm('inventory.items','e')) or (select pos_perm('inventory.items','c')));
drop policy if exists w on public.pos_categories;
create policy w on public.pos_categories for all to authenticated using ((select pos_perm('inventory.items','e'))) with check ((select pos_perm('inventory.items','e')));
drop policy if exists w on public.pos_vendors;
create policy wi on public.pos_vendors for insert to authenticated with check ((select pos_perm('purchases.vendors','c')));
create policy wu on public.pos_vendors for update to authenticated using ((select pos_perm('purchases.vendors','e')));
create policy wd on public.pos_vendors for delete to authenticated using ((select pos_perm('purchases.vendors','d')));
drop policy if exists w on public.pos_settings;
create policy w on public.pos_settings for all to authenticated using ((select pos_setting_ok(case key when 'org' then 'profile' when 'taxes' then 'taxes' when 'pdf' then 'pdf' when 'roles' then 'users' else 'prefs' end)))
  with check ((select pos_setting_ok(case key when 'org' then 'profile' when 'taxes' then 'taxes' when 'pdf' then 'pdf' when 'roles' then 'users' else 'prefs' end)));
drop policy if exists w on public.pos_locations;
create policy w on public.pos_locations for all to authenticated using ((select pos_setting_ok('locations'))) with check ((select pos_setting_ok('locations')));
drop policy if exists w on public.pos_registers;
create policy w on public.pos_registers for all to authenticated using ((select pos_setting_ok('channels')) or ((select (pos_access()->'perms'->'p'->'map_devices'->>'m')='allow') and location_id in (select unnest(pos_loc_ids()))))
  with check ((select pos_setting_ok('channels')) or ((select (pos_access()->'perms'->'p'->'map_devices'->>'m')='allow') and location_id in (select unnest(pos_loc_ids()))));
drop policy if exists w on public.pos_tenders; create policy w on public.pos_tenders for all to authenticated using ((select pos_setting_ok('channels'))) with check ((select pos_setting_ok('channels')));
drop policy if exists w on public.pos_series; create policy w on public.pos_series for all to authenticated using ((select pos_setting_ok('prefs'))) with check ((select pos_setting_ok('prefs')));
drop policy if exists w on public.pos_register_profiles; create policy w on public.pos_register_profiles for all to authenticated using ((select pos_setting_ok('channels'))) with check ((select pos_setting_ok('channels')));
drop policy if exists w on public.pos_loyalty; create policy w on public.pos_loyalty for all to authenticated using ((select pos_perm('customers.loyalty','e'))) with check ((select pos_perm('customers.loyalty','e')));
drop policy if exists w on public.pos_docs; create policy wd on public.pos_docs for delete to authenticated using (pos_perm(pos_doc_key(kind),'d'));
drop policy if exists w on public.pos_import_jobs; create policy w on public.pos_import_jobs for all to authenticated using ((select pos_perm('inventory.items','c'))) with check ((select pos_perm('inventory.items','c')));
drop policy if exists w on public.pos_conflicts; create policy w on public.pos_conflicts for update to authenticated using ((select pos_perm('sales.invoices','e')));
drop policy if exists r on public.pos_audit; create policy r on public.pos_audit for select to authenticated using ((select pos_report_ok('audit')) or (select pos_setting_ok('users')));
