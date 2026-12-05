-- POS RPCs part 1: numbering, stock, loyalty, checkout, sessions
create or replace function public.pos_fy(d date default (now() at time zone 'Asia/Kolkata')::date) returns int language sql immutable as $$
  select case when extract(month from d)>=4 then extract(year from d)::int else extract(year from d)::int-1 end $$;

create or replace function public.pos_fmt_no(s public.pos_series, n bigint, fy int) returns text language sql immutable as $$
  select s.prefix || case when s.use_fy then
      (case when s.fy_fmt='yyyy' then lpad(((fy%100))::text,2,'0')||lpad((((fy+1)%100))::text,2,'0')
            else lpad(((fy%100))::text,2,'0')||'-'||lpad((((fy+1)%100))::text,2,'0') end) || s.fy_sep
    else '' end || lpad(n::text, s.pad, '0') $$;

-- reserve k numbers (k=1 normal, k=block for offline registers)
create or replace function public.pos_take_numbers(p_type text, p_loc bigint, k int default 1) returns text[] language plpgsql security definer set search_path to 'public' as $$
declare s pos_series; fy int := pos_fy(); res text[] := '{}'; i int;
begin
  select * into s from pos_series where doc_type=p_type and (location_id=p_loc or (location_id is null and not exists(select 1 from pos_series x where x.doc_type=p_type and x.location_id=p_loc)))
    order by location_id nulls last limit 1 for update;
  if s.id is null then
    insert into pos_series(name,doc_type,location_id,prefix,pad,next_no) values (p_type,p_type,null,upper(left(p_type,3))||'-',5,1) returning * into s;
  end if;
  if s.use_fy and coalesce(s.fy,'')<>fy::text then s.next_no := 1; s.fy := fy::text; end if;
  for i in 0..k-1 loop res := res || pos_fmt_no(s, s.next_no+i, fy); end loop;
  update pos_series set next_no=s.next_no+k, fy=s.fy where id=s.id;
  return res;
end $$;

create or replace function public.pos_next_number(p_type text, p_loc bigint default null) returns text language sql security definer set search_path to 'public' as $$ select (pos_take_numbers(p_type,p_loc,1))[1] $$;

create or replace function public.pos_reserve_block(p_register bigint, k int default 50) returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare r pos_registers; nums text[];
begin
  if not pos_write() then raise exception 'Not allowed'; end if;
  select * into r from pos_registers where id=p_register;
  if r.id is null or not pos_loc_ok(r.location_id) then raise exception 'Register not found'; end if;
  nums := pos_take_numbers('invoice', r.location_id, least(greatest(k,1),200));
  update pos_registers set num_block=jsonb_build_object('numbers',to_jsonb(nums),'at',now()), last_seen=now(), logged_in_user=auth.uid() where id=p_register;
  return jsonb_build_object('numbers',to_jsonb(nums));
end $$;

create or replace function public.pos_move_stock(p_item bigint, p_loc bigint, p_delta numeric, p_ref_type text, p_ref_id bigint, p_ref_no text, p_note text default null) returns numeric language plpgsql security definer set search_path to 'public' as $$
declare bal numeric;
begin
  if p_item is null or p_delta=0 then return null; end if;
  insert into pos_stock(item_id,location_id,on_hand) values (p_item,p_loc,p_delta)
    on conflict (item_id,location_id) do update set on_hand=pos_stock.on_hand+p_delta, updated_at=now() returning on_hand into bal;
  insert into pos_stock_ledger(item_id,location_id,delta,balance,ref_type,ref_id,ref_no,note,user_id) values (p_item,p_loc,p_delta,bal,p_ref_type,p_ref_id,p_ref_no,p_note,auth.uid());
  return bal;
end $$;

create or replace function public.pos_points_for(p_amount numeric) returns int language plpgsql stable security definer set search_path to 'public' as $$
declare l pos_loyalty; s jsonb; d date := (now() at time zone 'Asia/Kolkata')::date;
begin
  select * into l from pos_loyalty where status='active' and (start_date is null or start_date<=d) and (end_date is null or end_date>=d) order by id limit 1;
  if l.id is null then return 0; end if;
  for s in select * from jsonb_array_elements(l.slabs) loop
    if p_amount >= (s->>'min')::numeric and p_amount <= (s->>'max')::numeric then
      return floor(p_amount / (s->>'per')::numeric) * (s->>'pts')::int;
    end if;
  end loop;
  return 0;
end $$;

create or replace function public.pos_customer_upsert(p_cust jsonb, p_loc bigint) returns bigint language plpgsql security definer set search_path to 'public' as $$
declare cid bigint; ph text; sid bigint;
begin
  if p_cust is null then return null; end if;
  cid := nullif(p_cust->>'id','')::bigint;
  if cid is not null then return cid; end if;
  ph := regexp_replace(coalesce(p_cust->>'phone',''),'\D','','g');
  if length(ph)>10 then ph := right(ph,10); end if;
  if length(ph)<10 then return null; end if;
  select store_id into sid from pos_locations where id=p_loc;
  select id into cid from store_customers where phone=ph order by (store_id is not distinct from sid) desc, points desc limit 1;
  if cid is null then
    insert into store_customers(phone,name,store_id,first_store,store_ids,first_at,email,gstin,gst_treatment)
      values (ph, nullif(p_cust->>'name',''), sid, sid, case when sid is null then '{}' else array[sid] end, now(), nullif(p_cust->>'email',''), nullif(p_cust->>'gstin',''), coalesce(nullif(p_cust->>'gst_treatment',''),'Consumer'))
      returning id into cid;
  elsif nullif(p_cust->>'name','') is not null then
    update store_customers set name=coalesce(name, p_cust->>'name') where id=cid;
  end if;
  return cid;
end $$;

-- main checkout. idempotent on client_uuid
create or replace function public.pos_checkout(p jsonb) returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare
  inv pos_invoices; ex pos_invoices; loc pos_locations; prefs jsonb; l jsonb; it pos_items; pay jsonb;
  v_sub numeric := 0; v_ldisc numeric := 0; v_cg numeric := 0; v_sg numeric := 0; v_ig numeric := 0; v_bill_disc numeric; v_raw numeric; v_total numeric;
  v_paid numeric := 0; v_loyal numeric := 0; v_credits numeric := 0; v_credit_sale numeric := 0; v_pts_red int := 0; v_pts_earn int := 0;
  cid bigint; num text; conflict boolean := false; amt numeric; tx numeric; tb numeric; gst numeric; cg numeric; inter boolean;
  line_rows jsonb := '[]'; share numeric; v_units numeric := 0; bal int; ltab jsonb; cust store_customers; pts_val numeric; cn record; need numeric; used numeric;
  v_session bigint; v_uid uuid := auth.uid(); v_tender text; v_mode text; v_change numeric;
begin
  if not pos_write() then raise exception 'You do not have billing access'; end if;
  if coalesce(p->>'client_uuid','')<>'' then
    select * into ex from pos_invoices where client_uuid=p->>'client_uuid';
    if ex.id is not null then return jsonb_build_object('ok',true,'duplicate',true,'id',ex.id,'number',ex.number,'token',ex.token,'total',ex.total); end if;
  end if;
  select * into loc from pos_locations where id=(p->>'location_id')::bigint;
  if loc.id is null or not pos_loc_ok(loc.id) then raise exception 'Location not allowed'; end if;
  select value into prefs from pos_settings where key='prefs';
  prefs := coalesce(prefs,'{}');
  v_session := nullif(p->>'session_id','')::bigint;
  if coalesce((prefs->>'session_mandatory')::boolean,true) and v_session is null then raise exception 'Open a session on this register before billing'; end if;
  if v_session is not null and not exists(select 1 from pos_sessions where id=v_session and (status='open' or coalesce((p->>'offline')::boolean,false))) then raise exception 'Session is closed — open a new session'; end if;
  if jsonb_array_length(coalesce(p->'lines','[]'))=0 then raise exception 'Add at least one item'; end if;
  inter := coalesce((p->>'inter_state')::boolean,false);
  cid := pos_customer_upsert(p->'customer', loc.id);
  if cid is not null then select * into cust from store_customers where id=cid for update; end if;

  -- compute lines
  for l in select * from jsonb_array_elements(p->'lines') loop
    it := null;
    if nullif(l->>'item_id','') is not null then select * into it from pos_items where id=(l->>'item_id')::bigint; end if;
    gst := coalesce(nullif(l->>'gst_pct','')::numeric, case when inter then it.inter_tax else it.intra_tax end, 5);
    if coalesce(it.tax_pref,'Taxable') in ('Non-Taxable','Exempt','Out of Scope') then gst := 0; end if;
    amt := round((l->>'qty')::numeric * (l->>'rate')::numeric * (1 - coalesce(nullif(l->>'disc_pct','')::numeric,0)/100), 2);
    v_ldisc := v_ldisc + round((l->>'qty')::numeric * (l->>'rate')::numeric,2) - amt;
    v_sub := v_sub + amt; v_units := v_units + (l->>'qty')::numeric;
    line_rows := line_rows || jsonb_build_object('item_id',it.id,'sku',coalesce(it.sku,l->>'sku'),'name',coalesce(it.name,l->>'name'),'variant',coalesce(it.attr1,l->>'variant'),'hsn',coalesce(it.hsn,l->>'hsn'),
       'qty',(l->>'qty')::numeric,'rate',(l->>'rate')::numeric,'disc_pct',coalesce(nullif(l->>'disc_pct','')::numeric,0),'amount',amt,'gst',gst,'cost',coalesce(it.purchase_rate,0),'cat',it.category_id);
  end loop;
  v_bill_disc := round(coalesce(nullif(p->>'bill_discount','')::numeric,0),2);
  if v_bill_disc > v_sub then v_bill_disc := v_sub; end if;
  v_raw := v_sub - v_bill_disc;
  v_total := case when coalesce((prefs->>'round_off')::numeric,1)>0 then round(v_raw) else v_raw end;

  -- tax per line (bill discount distributed pro-rata)
  for i in 0..jsonb_array_length(line_rows)-1 loop
    l := line_rows->i;
    share := case when v_sub>0 then round((l->>'amount')::numeric * v_bill_disc / v_sub, 2) else 0 end;
    amt := (l->>'amount')::numeric - share; gst := (l->>'gst')::numeric;
    tb := round(amt/(1+gst/100),2); tx := amt - tb;
    if inter then v_ig := v_ig + tx; line_rows := jsonb_set(line_rows, array[i::text], l || jsonb_build_object('taxable',tb,'cgst',0,'sgst',0,'igst',tx));
    else cg := round(tx/2,2); v_cg := v_cg+cg; v_sg := v_sg+cg; line_rows := jsonb_set(line_rows, array[i::text], l || jsonb_build_object('taxable',tb,'cgst',cg,'sgst',cg,'igst',0)); end if;
  end loop;

  -- number (pre-reserved offline numbers are accepted unless already used)
  num := nullif(p->>'number','');
  if num is not null and exists(select 1 from pos_invoices where number=num) then conflict := true; num := null; end if;
  if num is null then num := pos_next_number('invoice', loc.id); end if;

  insert into pos_invoices(number,client_uuid,date,location_id,register_id,session_id,customer_id,customer_name,customer_phone,salesperson_id,salesperson_name,status,
     sub_total,line_discount,bill_discount,cgst,sgst,igst,adjustment,total,paid,balance,inter_state,notes,token,offline,ref,created_by,items_count)
  values (num, nullif(p->>'client_uuid',''), coalesce(nullif(p->>'date','')::date,(now() at time zone 'Asia/Kolkata')::date), loc.id, nullif(p->>'register_id','')::bigint, v_session,
     cid, coalesce(nullif(p->'customer'->>'name',''), cust.name, 'Walk-in Customer'), coalesce(cust.phone, nullif(p->'customer'->>'phone','')),
     coalesce(nullif(p->>'salesperson_id','')::uuid, v_uid), coalesce(nullif(p->>'salesperson_name',''),(select name from profiles where id=coalesce(nullif(p->>'salesperson_id','')::uuid, v_uid))),
     'draft', v_sub, v_ldisc, v_bill_disc, v_cg, v_sg, v_ig, v_total - v_raw, v_total, 0, v_total, inter, nullif(p->>'notes',''), encode(extensions.gen_random_bytes(9),'hex'),
     coalesce((p->>'offline')::boolean,false), nullif(p->>'ref',''), v_uid, v_units)
  returning * into inv;
  if conflict then insert into pos_conflicts(number,date,invoice_id,order_number,customer,amount,kind) values (p->>'number', inv.date, inv.id, inv.number, inv.customer_name, inv.total,'Duplicate Invoice Number'); end if;

  insert into pos_invoice_lines(invoice_id,item_id,sku,name,variant,hsn,qty,rate,disc_pct,amount,taxable,gst_pct,cgst,sgst,igst,cost,category_id)
  select inv.id, nullif(x->>'item_id','')::bigint, x->>'sku', x->>'name', x->>'variant', x->>'hsn', (x->>'qty')::numeric, (x->>'rate')::numeric, (x->>'disc_pct')::numeric,
         (x->>'amount')::numeric, (x->>'taxable')::numeric, (x->>'gst')::numeric, (x->>'cgst')::numeric, (x->>'sgst')::numeric, (x->>'igst')::numeric, (x->>'cost')::numeric, nullif(x->>'cat','')::bigint
  from jsonb_array_elements(line_rows) x;

  -- stock out
  for l in select * from jsonb_array_elements(line_rows) loop
    if nullif(l->>'item_id','') is not null then
      if not coalesce((prefs->>'allow_negative_stock')::boolean,true) and coalesce((select on_hand from pos_stock where item_id=(l->>'item_id')::bigint and location_id=loc.id),0) < (l->>'qty')::numeric then
        raise exception 'Insufficient stock for %', l->>'name'; end if;
      perform pos_move_stock((l->>'item_id')::bigint, loc.id, -(l->>'qty')::numeric, 'invoice', inv.id, inv.number);
    end if;
  end loop;

  -- payments
  for pay in select * from jsonb_array_elements(coalesce(p->'payments','[]')) loop
    v_tender := coalesce(pay->>'tender','Cash'); amt := round(coalesce(nullif(pay->>'amount','')::numeric,0),2);
    if amt<=0 then continue; end if;
    select mode into v_mode from pos_tenders where name=v_tender; v_mode := coalesce(v_mode, lower(v_tender));
    if v_mode='loyalty' then
      if cid is null then raise exception 'Select a customer to redeem points'; end if;
      select pt_value, min_redeem into pts_val, bal from pos_loyalty where status='active' order by id limit 1;
      v_pts_red := ceil(amt / coalesce(pts_val,0.5))::int;
      if v_pts_red < coalesce(bal,100) then raise exception 'Minimum % points needed to redeem', bal; end if;
      if v_pts_red > cust.points then raise exception 'Customer has only % points', cust.points; end if;
      v_loyal := v_loyal + amt;
      insert into loyalty_ledger(customer_id,store_id,points,kind,note,user_id,pos_invoice_id) values (cid, loc.store_id, -v_pts_red, 'redeem', 'Redeemed on '||inv.number, v_uid, inv.id);
      update store_customers set points=points - v_pts_red where id=cid; cust.points := cust.points - v_pts_red;
    elsif v_mode='credits' then
      if cid is null then raise exception 'Select a customer to apply credits'; end if;
      need := amt;
      for cn in select * from pos_credit_notes where customer_id=cid and status='open' and balance>0 order by date, id for update loop
        exit when need<=0;
        used := least(cn.balance, need);
        update pos_credit_notes set balance=balance-used, status=case when balance-used<=0 then 'closed' else 'open' end where id=cn.id;
        insert into pos_credit_apps(credit_note_id,invoice_id,amount) values (cn.id, inv.id, used);
        need := need - used;
      end loop;
      if need>0.009 then raise exception 'Customer credits available are lower than %', amt; end if;
      update store_customers set credits=greatest(credits-amt,0) where id=cid;
      v_credits := v_credits + amt;
    elsif v_mode='credit' then
      v_credit_sale := v_credit_sale + amt; continue;  -- stays as balance due
    end if;
    v_change := coalesce(nullif(pay->>'change','')::numeric,0);
    insert into pos_payments(number,invoice_id,customer_id,location_id,session_id,register_id,tender,mode,amount,reference,kind,created_by,date)
      values (pos_next_number('payment',null), inv.id, cid, loc.id, v_session, inv.register_id, v_tender, v_mode, amt - v_change, nullif(pay->>'reference',''), 'received', v_uid, inv.date);
    v_paid := v_paid + amt - v_change;
  end loop;

  if v_paid > v_total + 0.009 then raise exception 'Paid amount exceeds total'; end if;

  -- loyalty earn (on amount not paid by points/credits)
  if cid is not null and not coalesce((p->>'no_points')::boolean,false) then
    v_pts_earn := pos_points_for(v_total - v_loyal);
    if v_pts_earn>0 then
      insert into loyalty_ledger(customer_id,store_id,points,kind,note,user_id,pos_invoice_id,remaining) values (cid, loc.store_id, v_pts_earn, 'earn', 'Earned on '||inv.number, v_uid, inv.id, v_pts_earn);
    end if;
    update store_customers set points=points+v_pts_earn, visits=visits+1, total_spent=total_spent+v_total, last_store=loc.store_id, last_at=now(),
      store_ids=case when loc.store_id is null or loc.store_id=any(store_ids) then store_ids else store_ids||loc.store_id end where id=cid;
  end if;

  update pos_invoices set paid=v_paid, balance=v_total-v_paid, pts_earned=v_pts_earn, pts_redeemed=v_pts_red, pts_value=v_loyal, credits_applied=v_credits,
    status=case when v_total-v_paid<=0.009 then 'paid' when v_paid>0 then 'partially_paid' else 'unpaid' end,
    due_date=case when v_total-v_paid>0.009 then date + 15 else date end
  where id=inv.id returning * into inv;
  insert into pos_audit(user_id,action,entity,entity_id,detail) values (v_uid,'create','invoice',inv.id::text, jsonb_build_object('number',inv.number,'total',inv.total));
  return jsonb_build_object('ok',true,'id',inv.id,'number',inv.number,'token',inv.token,'total',inv.total,'paid',inv.paid,'balance',inv.balance,'status',inv.status,
    'pts_earned',v_pts_earn,'pts_redeemed',v_pts_red,'pts_balance',coalesce(cust.points,0) + v_pts_earn,'conflict',conflict,'customer_id',cid);
end $$;

-- record a payment against an unpaid invoice (credit sale collection)
create or replace function public.pos_record_payment(p jsonb) returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare inv pos_invoices; amt numeric := round((p->>'amount')::numeric,2); m text; num text;
begin
  if not pos_write() then raise exception 'Not allowed'; end if;
  select * into inv from pos_invoices where id=(p->>'invoice_id')::bigint for update;
  if inv.id is null or not pos_loc_ok(inv.location_id) then raise exception 'Invoice not found'; end if;
  if inv.status='void' then raise exception 'Invoice is void'; end if;
  if amt<=0 or amt>inv.balance+0.009 then raise exception 'Amount must be between 0 and balance due (%)', inv.balance; end if;
  select mode into m from pos_tenders where name=coalesce(p->>'tender','Cash');
  num := pos_next_number('payment',null);
  insert into pos_payments(number,invoice_id,customer_id,location_id,session_id,register_id,tender,mode,amount,reference,kind,created_by,date)
    values (num, inv.id, inv.customer_id, inv.location_id, nullif(p->>'session_id','')::bigint, inv.register_id, coalesce(p->>'tender','Cash'), coalesce(m,'cash'), amt, nullif(p->>'reference',''), 'received', auth.uid(), coalesce(nullif(p->>'date','')::date,(now() at time zone 'Asia/Kolkata')::date));
  update pos_invoices set paid=paid+amt, balance=balance-amt, status=case when balance-amt<=0.009 then 'paid' else 'partially_paid' end where id=inv.id;
  return jsonb_build_object('ok',true,'number',num);
end $$;

-- sessions
create or replace function public.pos_session_open(p_register bigint, p_float numeric, p_note text default null) returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare r pos_registers; s pos_sessions; prev numeric;
begin
  if not pos_write() then raise exception 'Not allowed'; end if;
  select * into r from pos_registers where id=p_register;
  if r.id is null or not pos_loc_ok(r.location_id) then raise exception 'Register not found'; end if;
  select * into s from pos_sessions where register_id=p_register and status='open';
  if s.id is not null then return to_jsonb(s); end if;
  select counted_cash into prev from pos_sessions where register_id=p_register and status='closed' order by closed_at desc limit 1;
  insert into pos_sessions(number,register_id,location_id,opened_by,opening_float,prev_close,note)
    values (pos_next_number('session',null), p_register, r.location_id, auth.uid(), coalesce(p_float,0), coalesce(prev,0), p_note) returning * into s;
  update pos_registers set logged_in_user=auth.uid(), last_seen=now(), status='active' where id=p_register;
  return to_jsonb(s);
end $$;

create or replace function public.pos_cash_move(p_session bigint, p_kind text, p_amount numeric, p_reason text) returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare s pos_sessions; m pos_cash_moves;
begin
  select * into s from pos_sessions where id=p_session;
  if s.id is null or s.status<>'open' or not pos_loc_ok(s.location_id) or not pos_write() then raise exception 'Session not open'; end if;
  if p_amount<=0 then raise exception 'Amount must be positive'; end if;
  insert into pos_cash_moves(session_id,kind,amount,reason,user_id) values (p_session,p_kind,p_amount,p_reason,auth.uid()) returning * into m;
  return to_jsonb(m);
end $$;

create or replace function public.pos_session_summary(p_session bigint) returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
declare s pos_sessions; tenders jsonb; cin numeric; cout numeric; cash_sales numeric; cash_ref numeric; inv jsonb; ret jsonb; moves jsonb;
begin
  select * into s from pos_sessions where id=p_session;
  if s.id is null or not pos_loc_ok(s.location_id) then raise exception 'Session not found'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('tender',tender,'mode',mode,'sales',sales,'refunds',refunds,'net',sales-refunds) order by min_sort),'[]') into tenders from (
    select p.tender, max(p.mode) mode, sum(case when p.kind='received' then p.amount else 0 end) sales, sum(case when p.kind='refund' then p.amount else 0 end) refunds,
      min(coalesce(t.sort,99)) min_sort
    from pos_payments p left join pos_tenders t on t.name=p.tender where p.session_id=p_session and p.status='ok' group by p.tender) x;
  select coalesce(sum(amount) filter (where kind='in'),0), coalesce(sum(amount) filter (where kind='out'),0) into cin, cout from pos_cash_moves where session_id=p_session;
  select coalesce(sum(amount) filter (where kind='received'),0), coalesce(sum(amount) filter (where kind='refund'),0) into cash_sales, cash_ref from pos_payments where session_id=p_session and mode='cash' and status='ok';
  select jsonb_build_object('count',count(*),'total',coalesce(sum(total),0),'tax',coalesce(sum(cgst+sgst+igst),0),'discount',coalesce(sum(line_discount+bill_discount),0),'units',coalesce(sum(items_count),0),
     'credit_sale',coalesce(sum(balance),0),'points_redeemed',coalesce(sum(pts_redeemed),0),'points_earned',coalesce(sum(pts_earned),0))
    into inv from pos_invoices where session_id=p_session and status<>'void';
  select jsonb_build_object('count',count(*),'amount',coalesce(sum(amount),0)) into ret from pos_returns where session_id=p_session;
  select coalesce(jsonb_agg(to_jsonb(m) || jsonb_build_object('user',(select name from profiles where id=m.user_id)) order by m.created_at),'[]') into moves from pos_cash_moves m where session_id=p_session;
  return jsonb_build_object('session', to_jsonb(s) || jsonb_build_object('register',(select name from pos_registers where id=s.register_id),'location',(select name from pos_locations where id=s.location_id),
      'opened_by_name',(select name from profiles where id=s.opened_by),'closed_by_name',(select name from profiles where id=s.closed_by)),
    'tenders',tenders,'cash_in',cin,'cash_out',cout,'cash_sales',cash_sales,'cash_refunds',cash_ref,
    'expected_cash', s.opening_float + cash_sales + cin - cout - cash_ref, 'invoices',inv,'returns',ret,'moves',moves);
end $$;

create or replace function public.pos_session_close(p_session bigint, p_counted numeric, p_note text default null) returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare s pos_sessions; sm jsonb; exp numeric; sid bigint; d date := (now() at time zone 'Asia/Kolkata')::date; agg record;
begin
  select * into s from pos_sessions where id=p_session for update;
  if s.id is null or s.status<>'open' or not pos_loc_ok(s.location_id) or not pos_write() then raise exception 'Session not open'; end if;
  sm := pos_session_summary(p_session); exp := (sm->>'expected_cash')::numeric;
  update pos_sessions set status='closed', closed_by=auth.uid(), closed_at=now(), counted_cash=p_counted, expected_cash=exp, discrepancy=p_counted-exp,
    note=coalesce(p_note,note) where id=p_session;
  -- roll the day's sessions for this store into the shift-closing report
  select store_id into sid from pos_locations where id=s.location_id;
  if sid is not null then
    select coalesce(sum(p.amount) filter (where p.mode='cash' and p.kind='received'),0) - coalesce(sum(p.amount) filter (where p.mode='cash' and p.kind='refund'),0) cash,
           coalesce(sum(p.amount) filter (where p.mode='upi' and p.kind='received'),0) - coalesce(sum(p.amount) filter (where p.mode='upi' and p.kind='refund'),0) upi,
           coalesce(sum(p.amount) filter (where p.mode='card' and p.kind='received'),0) - coalesce(sum(p.amount) filter (where p.mode='card' and p.kind='refund'),0) card
      into agg from pos_payments p join pos_sessions x on x.id=p.session_id
      where x.location_id=s.location_id and (x.closed_at at time zone 'Asia/Kolkata')::date=d and p.status='ok';
    insert into store_reports(store_id,day,kind,user_id,cash,upi,card,total,bills,opening_balance,closing_balance,note,report_text)
    select sid, d, 'close', auth.uid(), agg.cash, agg.upi, agg.card,
      (select coalesce(sum(i.total),0) from pos_invoices i join pos_sessions x on x.id=i.session_id where x.location_id=s.location_id and (x.closed_at at time zone 'Asia/Kolkata')::date=d and i.status<>'void'),
      (select count(*) from pos_invoices i join pos_sessions x on x.id=i.session_id where x.location_id=s.location_id and (x.closed_at at time zone 'Asia/Kolkata')::date=d and i.status<>'void'),
      (select sum(opening_float) from pos_sessions x where x.location_id=s.location_id and (x.closed_at at time zone 'Asia/Kolkata')::date=d),
      (select sum(counted_cash) from pos_sessions x where x.location_id=s.location_id and (x.closed_at at time zone 'Asia/Kolkata')::date=d),
      'POS session '||s.number||' closed', 'Auto from POS sessions'
    on conflict (store_id,day,kind) do update set cash=excluded.cash, upi=excluded.upi, card=excluded.card, total=excluded.total, bills=excluded.bills,
      opening_balance=excluded.opening_balance, closing_balance=excluded.closing_balance, updated_at=now(), note=excluded.note;
  end if;
  return pos_session_summary(p_session);
end $$;

create or replace function public.pos_session_comment(p_session bigint, p_text text) returns void language plpgsql security definer set search_path to 'public' as $$
begin
  if not pos_can() then raise exception 'Not allowed'; end if;
  update pos_sessions set comments=coalesce(comments,'[]')||jsonb_build_object('by',(select name from profiles where id=auth.uid()),'at',now(),'text',p_text) where id=p_session and pos_loc_ok(location_id);
end $$;

