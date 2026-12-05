-- POS RPCs part 2: returns, void, stock docs, purchases, imports
create or replace function public.pos_return(p jsonb) returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare inv pos_invoices; l jsonb; ln pos_invoice_lines; q numeric; amt numeric; v_total numeric := 0; v_qty numeric := 0; lines jsonb := '[]';
  rt pos_returns; cn pos_credit_notes; v_rmode text := coalesce(p->>'refund_mode','credit_note'); v_tender text; m text; pts int; v_uid uuid := auth.uid(); restock boolean := coalesce((p->>'restock')::boolean,true);
begin
  if not pos_write() then raise exception 'Not allowed'; end if;
  select * into inv from pos_invoices where id=(p->>'invoice_id')::bigint for update;
  if inv.id is null or not pos_loc_ok(inv.location_id) then raise exception 'Invoice not found'; end if;
  if inv.status='void' then raise exception 'Invoice is void'; end if;
  for l in select * from jsonb_array_elements(p->'lines') loop
    select * into ln from pos_invoice_lines where id=(l->>'line_id')::bigint and invoice_id=inv.id for update;
    q := coalesce(nullif(l->>'qty','')::numeric,0);
    if ln.id is null or q<=0 then continue; end if;
    if q > ln.qty - ln.returned_qty then raise exception 'Only % of % can be returned', ln.qty-ln.returned_qty, ln.name; end if;
    amt := round(ln.amount / ln.qty * q, 2);
    if inv.bill_discount>0 and inv.sub_total>0 then amt := round(amt * (1 - inv.bill_discount/inv.sub_total),2); end if;
    update pos_invoice_lines set returned_qty=returned_qty+q where id=ln.id;
    v_total := v_total + amt; v_qty := v_qty + q;
    lines := lines || jsonb_build_object('line_id',ln.id,'item_id',ln.item_id,'sku',ln.sku,'name',ln.name,'variant',ln.variant,'hsn',ln.hsn,'qty',q,'rate',ln.rate,'amount',amt,'gst',ln.gst_pct,
      'taxable',round(amt/(1+ln.gst_pct/100),2));
  end loop;
  if v_qty=0 then raise exception 'Select items to return'; end if;
  insert into pos_returns(number,invoice_id,location_id,customer_id,customer_name,lines,qty,amount,refund_mode,session_id,reason,created_by,receive_status,refund_status)
    values (pos_next_number('return',null), inv.id, inv.location_id, inv.customer_id, inv.customer_name, lines, v_qty, v_total, v_rmode, nullif(p->>'session_id','')::bigint, nullif(p->>'reason',''), v_uid,
      case when restock then 'received' else 'not_received' end, case when v_rmode='credit_note' then 'credited' else 'refunded' end)
    returning * into rt;
  insert into pos_credit_notes(number,location_id,customer_id,customer_name,invoice_ids,ref,amount,balance,lines,return_id,created_by,status)
    values (pos_next_number('credit_note',inv.location_id), inv.location_id, inv.customer_id, inv.customer_name, array[inv.id], inv.number, v_total,
      case when v_rmode='credit_note' then v_total else 0 end, lines, rt.id, v_uid, case when v_rmode='credit_note' then 'open' else 'closed' end)
    returning * into cn;
  update pos_returns set credit_note_id=cn.id where id=rt.id;
  if v_rmode='credit_note' then
    if inv.customer_id is null then raise exception 'Select a customer to issue store credit'; end if;
    update store_customers set credits=credits+v_total where id=inv.customer_id;
  else
    v_tender := case v_rmode when 'cash' then 'Cash' when 'upi' then 'UPI' when 'card' then 'Card' else coalesce(p->>'tender','Cash') end;
    select t.mode into m from pos_tenders t where t.name=v_tender;
    insert into pos_payments(number,invoice_id,customer_id,location_id,session_id,register_id,tender,mode,amount,reference,kind,created_by)
      values (pos_next_number('payment',null), inv.id, inv.customer_id, inv.location_id, nullif(p->>'session_id','')::bigint, inv.register_id, v_tender, coalesce(m,'cash'), v_total, cn.number, 'refund', v_uid);
  end if;
  if restock then
    for l in select * from jsonb_array_elements(lines) loop
      perform pos_move_stock(nullif(l->>'item_id','')::bigint, inv.location_id, (l->>'qty')::numeric, 'return', rt.id, rt.number);
    end loop;
  end if;
  -- reverse earned points proportionally
  if inv.customer_id is not null and inv.pts_earned>0 and inv.total>0 then
    pts := least(inv.pts_earned, round(inv.pts_earned * v_total / inv.total)::int);
    if pts>0 then
      insert into loyalty_ledger(customer_id,store_id,points,kind,note,user_id,pos_invoice_id) values (inv.customer_id,(select store_id from pos_locations where id=inv.location_id),-pts,'adjust','Return '||rt.number,v_uid,inv.id);
      update store_customers set points=greatest(points-pts,0) where id=inv.customer_id;
    end if;
  end if;
  insert into pos_audit(user_id,action,entity,entity_id,detail) values (v_uid,'return','invoice',inv.id::text, jsonb_build_object('return',rt.number,'amount',v_total,'credit_note',cn.number));
  return jsonb_build_object('ok',true,'return_id',rt.id,'return_no',rt.number,'credit_note',cn.number,'credit_note_id',cn.id,'amount',v_total);
end $$;

create or replace function public.pos_refund_credit_note(p_cn bigint, p_tender text, p_amount numeric, p_session bigint default null) returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare cn pos_credit_notes; m text;
begin
  if pos_role() not in ('admin','manager') then raise exception 'Only managers can refund credit notes'; end if;
  select * into cn from pos_credit_notes where id=p_cn for update;
  if cn.id is null or p_amount<=0 or p_amount>cn.balance+0.009 then raise exception 'Invalid amount'; end if;
  select mode into m from pos_tenders where name=p_tender;
  insert into pos_payments(number,customer_id,location_id,session_id,tender,mode,amount,reference,kind,created_by)
    values (pos_next_number('payment',null), cn.customer_id, cn.location_id, p_session, p_tender, coalesce(m,'cash'), p_amount, cn.number, 'refund', auth.uid());
  update pos_credit_notes set balance=balance-p_amount, status=case when balance-p_amount<=0.009 then 'closed' else 'open' end where id=p_cn;
  update store_customers set credits=greatest(credits-p_amount,0) where id=cn.customer_id;
  return jsonb_build_object('ok',true);
end $$;

create or replace function public.pos_void_invoice(p_id bigint, p_reason text) returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare inv pos_invoices; ln record; r record;
begin
  if pos_role() not in ('admin','manager') then raise exception 'Only managers can void invoices'; end if;
  select * into inv from pos_invoices where id=p_id for update;
  if inv.id is null or not pos_loc_ok(inv.location_id) then raise exception 'Invoice not found'; end if;
  if inv.status='void' then return jsonb_build_object('ok',true); end if;
  if exists(select 1 from pos_returns where invoice_id=p_id) then raise exception 'Invoice has returns — cannot void'; end if;
  for ln in select * from pos_invoice_lines where invoice_id=p_id loop
    perform pos_move_stock(ln.item_id, inv.location_id, ln.qty, 'void', inv.id, inv.number, 'Void');
  end loop;
  update pos_payments set status='void' where invoice_id=p_id;
  for r in select * from pos_credit_apps where invoice_id=p_id loop
    update pos_credit_notes set balance=balance+r.amount, status='open' where id=r.credit_note_id;
    update store_customers set credits=credits+r.amount where id=inv.customer_id;
  end loop;
  delete from pos_credit_apps where invoice_id=p_id;
  if inv.customer_id is not null then
    update store_customers set points=greatest(points - inv.pts_earned + inv.pts_redeemed,0), total_spent=greatest(total_spent-inv.total,0) where id=inv.customer_id;
    insert into loyalty_ledger(customer_id,store_id,points,kind,note,user_id,pos_invoice_id) values (inv.customer_id,(select store_id from pos_locations where id=inv.location_id), inv.pts_redeemed-inv.pts_earned,'adjust','Void '||inv.number,auth.uid(),inv.id);
  end if;
  update pos_invoices set status='void', voided_at=now(), voided_by=auth.uid(), notes=coalesce(notes||E'\n','')||'Void: '||coalesce(p_reason,'') where id=p_id;
  insert into pos_audit(user_id,action,entity,entity_id,detail) values (auth.uid(),'void','invoice',p_id::text, jsonb_build_object('number',inv.number,'reason',p_reason));
  return jsonb_build_object('ok',true);
end $$;

-- inventory adjustment: lines [{item_id, qty (new on hand) | delta, value}]
create or replace function public.pos_adjust(p jsonb) returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare a pos_adjustments; l jsonb; cur numeric; d numeric; out_lines jsonb := '[]'; loc bigint := (p->>'location_id')::bigint; st text := coalesce(p->>'status','adjusted');
begin
  if pos_role() not in ('admin','manager') then raise exception 'Only managers can adjust stock'; end if;
  if not pos_loc_ok(loc) then raise exception 'Location not allowed'; end if;
  for l in select * from jsonb_array_elements(p->'lines') loop
    select coalesce(on_hand,0) into cur from pos_stock where item_id=(l->>'item_id')::bigint and location_id=loc;
    cur := coalesce(cur,0);
    d := case when nullif(l->>'delta','') is not null then (l->>'delta')::numeric else coalesce(nullif(l->>'qty','')::numeric,cur) - cur end;
    out_lines := out_lines || (l || jsonb_build_object('before',cur,'delta',d,'after',cur+d,'name',(select name from pos_items where id=(l->>'item_id')::bigint),'sku',(select sku from pos_items where id=(l->>'item_id')::bigint)));
  end loop;
  if nullif(p->>'id','') is not null then
    update pos_adjustments set date=coalesce(nullif(p->>'date','')::date,date), location_id=loc, reason=p->>'reason', description=p->>'description', ref_no=p->>'ref_no', lines=out_lines, status=st, updated_by=auth.uid(), updated_at=now(), mode=coalesce(p->>'mode','quantity')
      where id=(p->>'id')::bigint and status='draft' returning * into a;
    if a.id is null then raise exception 'Only draft adjustments can be edited'; end if;
  else
    insert into pos_adjustments(number,date,location_id,mode,reason,description,status,ref_no,lines,created_by,updated_by)
      values (pos_next_number('adjustment',null), coalesce(nullif(p->>'date','')::date,(now() at time zone 'Asia/Kolkata')::date), loc, coalesce(p->>'mode','quantity'), p->>'reason', p->>'description', st, p->>'ref_no', out_lines, auth.uid(), auth.uid())
      returning * into a;
  end if;
  if st='adjusted' then
    for l in select * from jsonb_array_elements(out_lines) loop
      perform pos_move_stock((l->>'item_id')::bigint, loc, (l->>'delta')::numeric, 'adjustment', a.id, a.number, a.reason);
    end loop;
  end if;
  return to_jsonb(a);
end $$;

create or replace function public.pos_transfer_save(p jsonb) returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare t pos_transfers;
begin
  if pos_role() not in ('admin','manager') then raise exception 'Only managers can create transfer orders'; end if;
  if (p->>'from_loc')=(p->>'to_loc') then raise exception 'Source and destination must differ'; end if;
  if not pos_loc_ok((p->>'from_loc')::bigint) then raise exception 'Location not allowed'; end if;
  if nullif(p->>'id','') is not null then
    update pos_transfers set date=coalesce(nullif(p->>'date','')::date,date), from_loc=(p->>'from_loc')::bigint, to_loc=(p->>'to_loc')::bigint, reason=p->>'reason', lines=p->'lines'
      where id=(p->>'id')::bigint and status='draft' returning * into t;
  else
    insert into pos_transfers(number,date,from_loc,to_loc,reason,lines,created_by) values (pos_next_number('transfer',null), coalesce(nullif(p->>'date','')::date,(now() at time zone 'Asia/Kolkata')::date),
      (p->>'from_loc')::bigint,(p->>'to_loc')::bigint,p->>'reason',coalesce(p->'lines','[]'),auth.uid()) returning * into t;
  end if;
  if coalesce(p->>'action','')<>'' then return pos_transfer_action(t.id, p->>'action'); end if;
  return to_jsonb(t);
end $$;

create or replace function public.pos_transfer_action(p_id bigint, p_action text) returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare t pos_transfers; l jsonb;
begin
  select * into t from pos_transfers where id=p_id for update;
  if t.id is null then raise exception 'Transfer not found'; end if;
  if p_action='initiate' and t.status='draft' then
    if not pos_loc_ok(t.from_loc) or pos_role() not in ('admin','manager') then raise exception 'Not allowed'; end if;
    for l in select * from jsonb_array_elements(t.lines) loop perform pos_move_stock((l->>'item_id')::bigint, t.from_loc, -(l->>'qty')::numeric, 'transfer_out', t.id, t.number); end loop;
    update pos_transfers set status='in_transit', initiated_at=now() where id=p_id;
  elsif p_action='receive' and t.status in ('in_transit','draft') then
    if not pos_loc_ok(t.to_loc) or not pos_write() then raise exception 'Not allowed'; end if;
    if t.status='draft' then for l in select * from jsonb_array_elements(t.lines) loop perform pos_move_stock((l->>'item_id')::bigint, t.from_loc, -(l->>'qty')::numeric, 'transfer_out', t.id, t.number); end loop; end if;
    for l in select * from jsonb_array_elements(t.lines) loop perform pos_move_stock((l->>'item_id')::bigint, t.to_loc, (l->>'qty')::numeric, 'transfer_in', t.id, t.number); end loop;
    update pos_transfers set status='transferred', received_at=now(), initiated_at=coalesce(initiated_at,now()) where id=p_id;
  elsif p_action='void' and t.status in ('draft','in_transit') then
    if pos_role() not in ('admin','manager') then raise exception 'Not allowed'; end if;
    if t.status='in_transit' then for l in select * from jsonb_array_elements(t.lines) loop perform pos_move_stock((l->>'item_id')::bigint, t.from_loc, (l->>'qty')::numeric, 'transfer_void', t.id, t.number); end loop; end if;
    update pos_transfers set status='void' where id=p_id;
  else raise exception 'Action % not allowed in status %', p_action, t.status; end if;
  select * into t from pos_transfers where id=p_id;
  return to_jsonb(t);
end $$;

-- generic document save for sales orders, packages, shipments, challans, POs, receives, bills, payments made, vendor credits, e-way bills
create or replace function public.pos_doc_save(p jsonb) returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare d pos_docs; k text := p->>'kind'; l jsonb; old_status text;
begin
  if not pos_write() then raise exception 'Not allowed'; end if;
  if nullif(p->>'location_id','') is not null and not pos_loc_ok((p->>'location_id')::bigint) then raise exception 'Location not allowed'; end if;
  if nullif(p->>'id','') is not null then
    select status into old_status from pos_docs where id=(p->>'id')::bigint;
    update pos_docs set date=coalesce(nullif(p->>'date','')::date,date), due_date=nullif(p->>'due_date','')::date, location_id=nullif(p->>'location_id','')::bigint,
      party_id=nullif(p->>'party_id','')::bigint, party_name=p->>'party_name', ref=p->>'ref', status=coalesce(p->>'status',status), lines=coalesce(p->'lines',lines),
      total=coalesce(nullif(p->>'total','')::numeric,total), flags=coalesce(p->'flags',flags), meta=coalesce(p->'meta',meta), notes=p->>'notes', updated_at=now()
      where id=(p->>'id')::bigint returning * into d;
  else
    insert into pos_docs(kind,number,date,due_date,location_id,party_id,party_name,ref,status,lines,total,flags,meta,notes,created_by)
      values (k, coalesce(nullif(p->>'number',''), pos_next_number(k,null)), coalesce(nullif(p->>'date','')::date,(now() at time zone 'Asia/Kolkata')::date), nullif(p->>'due_date','')::date,
        nullif(p->>'location_id','')::bigint, nullif(p->>'party_id','')::bigint, p->>'party_name', p->>'ref', coalesce(p->>'status','draft'), coalesce(p->'lines','[]'),
        coalesce(nullif(p->>'total','')::numeric,0), coalesce(p->'flags','{}'), coalesce(p->'meta','{}'), p->>'notes', auth.uid()) returning * into d;
  end if;
  -- purchase receive adds stock once
  if d.kind='receive' and d.status='received' and coalesce(old_status,'')<>'received' and d.location_id is not null then
    for l in select * from jsonb_array_elements(d.lines) loop
      perform pos_move_stock(nullif(l->>'item_id','')::bigint, d.location_id, coalesce(nullif(l->>'qty','')::numeric,0), 'receive', d.id, d.number);
      if nullif(l->>'rate','') is not null then update pos_items set purchase_rate=(l->>'rate')::numeric where id=(l->>'item_id')::bigint; end if;
    end loop;
    if nullif(d.meta->>'po_id','') is not null then update pos_docs set status=case when status in ('issued','draft','partially_received') then 'received' else status end where id=(d.meta->>'po_id')::bigint; end if;
  end if;
  if d.kind='bill' and coalesce(old_status,'')='' and d.party_id is not null then update pos_vendors set payables=payables+d.total where id=d.party_id; end if;
  if d.kind='payment_made' and coalesce(old_status,'')='' and d.party_id is not null then
    update pos_vendors set payables=greatest(payables-d.total,0) where id=d.party_id;
    if nullif(d.meta->>'bill_id','') is not null then update pos_docs set status='paid' where id=(d.meta->>'bill_id')::bigint; end if;
  end if;
  if d.kind='vendor_credit' and coalesce(old_status,'')='' and d.party_id is not null then update pos_vendors set payables=greatest(payables-d.total,0) where id=d.party_id; end if;
  return to_jsonb(d);
end $$;

-- item import: rows = canonical objects; opts {duplicate:'skip'|'overwrite'}
create or replace function public.pos_import_items(p_rows jsonb, p_opts jsonb default '{}') returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare r jsonb; ok int := 0; skipped int := 0; errs jsonb := '[]'; v_sku text; ex bigint; gid bigint; cat bigint; n int := 0; st text; intra numeric; inter numeric; v_unit text; idx int := coalesce((p_opts->>'offset')::int,0);
begin
  if pos_role() not in ('admin','manager') then raise exception 'Only admins and managers can import items'; end if;
  for r in select * from jsonb_array_elements(p_rows) loop
    n := n + 1;
    begin
      if coalesce(trim(r->>'name'),'')='' then errs := errs || jsonb_build_object('row',idx+n,'error','Item Name is required'); continue; end if;
      ex := null;
      v_sku := nullif(trim(r->>'sku'),'');
      if v_sku is null then v_sku := 'PUT-AUTO-'||lpad((nextval('pos_items_id_seq'))::text,6,'0'); end if;
      select i.id into ex from pos_items i where i.sku=v_sku;
      if ex is not null and coalesce(p_opts->>'duplicate','skip')='skip' then skipped := skipped+1; continue; end if;
      v_unit := lower(coalesce(nullif(trim(r->>'unit'),''),'pcs'));
      if v_unit in ('g','kg','gm','gms','grams') then v_unit := 'pcs'; end if;
      intra := coalesce(nullif(regexp_replace(coalesce(r->>'intra_tax',''),'[^0-9.]','','g'),'')::numeric, nullif(regexp_replace(coalesce(r->>'inter_tax',''),'[^0-9.]','','g'),'')::numeric, 5);
      inter := coalesce(nullif(regexp_replace(coalesce(r->>'inter_tax',''),'[^0-9.]','','g'),'')::numeric, intra);
      st := case when lower(coalesce(r->>'status',''))='inactive' then 'inactive' when lower(coalesce(r->>'status','')) in ('confirmation_pending','unconfirmed') then 'confirmation_pending' else 'active' end;
      cat := null;
      if nullif(trim(r->>'category'),'') is not null then
        select id into cat from pos_categories where lower(name)=lower(trim(r->>'category')) limit 1;
        if cat is null then insert into pos_categories(name) values (trim(r->>'category')) returning id into cat; end if;
      end if;
      gid := null;
      if nullif(trim(r->>'group'),'') is not null then
        insert into pos_item_groups(name,category_id,brand,hsn,unit,intra_tax,inter_tax) values (trim(r->>'group'),cat,nullif(r->>'brand',''),nullif(r->>'hsn',''),v_unit,intra,inter)
          on conflict (name) do update set name=excluded.name returning id into gid;
      end if;
      if ex is null then
        insert into pos_items(group_id,name,sku,ean,upc,isbn,mpn,attr1_name,attr1,attr2_name,attr2,attr3_name,attr3,rate,mrp,purchase_rate,hsn,unit,tax_pref,intra_tax,inter_tax,
          reorder_level,status,category_id,brand,manufacturer,description,item_type,returnable,image,flags,preferred_vendor,created_by)
        values (gid, trim(r->>'name'), v_sku, coalesce(nullif(r->>'ean',''), v_sku), nullif(r->>'upc',''), nullif(r->>'isbn',''), nullif(r->>'mpn',''),
          nullif(r->>'attr1_name',''), nullif(r->>'attr1',''), nullif(r->>'attr2_name',''), nullif(r->>'attr2',''), nullif(r->>'attr3_name',''), nullif(r->>'attr3',''),
          coalesce(nullif(regexp_replace(coalesce(r->>'rate',''),'[^0-9.]','','g'),'')::numeric,0), nullif(regexp_replace(coalesce(r->>'mrp',''),'[^0-9.]','','g'),'')::numeric,
          coalesce(nullif(regexp_replace(coalesce(r->>'purchase_rate',''),'[^0-9.]','','g'),'')::numeric,0), nullif(r->>'hsn',''), v_unit, coalesce(nullif(r->>'tax_pref',''),'Taxable'), intra, inter,
          nullif(regexp_replace(coalesce(r->>'reorder_level',''),'[^0-9.]','','g'),'')::numeric, st, cat, nullif(r->>'brand',''), nullif(r->>'manufacturer',''), nullif(r->>'description',''),
          coalesce(nullif(lower(r->>'item_type'),''),'inventory'), coalesce(lower(r->>'returnable') not in ('false','no','0'),true), nullif(r->>'image',''),
          case when nullif(r->>'hsn','') is null then array['missing_hsn'] else '{}' end, nullif(r->>'vendor',''), auth.uid()) returning id into ex;
        insert into pos_stock(item_id,location_id,on_hand) select ex, id, 0 from pos_locations where active on conflict do nothing;
      else
        update pos_items set group_id=coalesce(gid,group_id), name=trim(r->>'name'), ean=coalesce(nullif(r->>'ean',''),ean),
          attr1_name=coalesce(nullif(r->>'attr1_name',''),attr1_name), attr1=coalesce(nullif(r->>'attr1',''),attr1), attr2_name=coalesce(nullif(r->>'attr2_name',''),attr2_name), attr2=coalesce(nullif(r->>'attr2',''),attr2),
          rate=coalesce(nullif(regexp_replace(coalesce(r->>'rate',''),'[^0-9.]','','g'),'')::numeric,rate), mrp=coalesce(nullif(regexp_replace(coalesce(r->>'mrp',''),'[^0-9.]','','g'),'')::numeric,mrp),
          purchase_rate=coalesce(nullif(regexp_replace(coalesce(r->>'purchase_rate',''),'[^0-9.]','','g'),'')::numeric,purchase_rate), hsn=coalesce(nullif(r->>'hsn',''),hsn), unit=v_unit, intra_tax=intra, inter_tax=inter,
          status=st, category_id=coalesce(cat,category_id), brand=coalesce(nullif(r->>'brand',''),brand), description=coalesce(nullif(r->>'description',''),description), updated_at=now(),
          flags=case when coalesce(nullif(r->>'hsn',''),hsn) is null then array['missing_hsn'] else '{}' end
          where id=ex;
      end if;
      if nullif(r->>'opening_stock','') is not null and nullif(r->>'location_id','') is not null then
        perform pos_move_stock(ex, (r->>'location_id')::bigint, (r->>'opening_stock')::numeric - coalesce((select on_hand from pos_stock where item_id=ex and location_id=(r->>'location_id')::bigint),0), 'opening', null, 'Import');
      end if;
      ok := ok + 1;
    exception when others then errs := errs || jsonb_build_object('row',idx+n,'error',sqlerrm);
    end;
  end loop;
  return jsonb_build_object('ok',ok,'skipped',skipped,'errors',errs);
end $$;

-- opening stock import: rows [{sku, location (name) | location_id, qty, rate}]
create or replace function public.pos_import_stock(p_rows jsonb) returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare r jsonb; it bigint; loc bigint; ok int := 0; errs jsonb := '[]'; n int := 0; cur numeric;
begin
  if pos_role() not in ('admin','manager') then raise exception 'Not allowed'; end if;
  for r in select * from jsonb_array_elements(p_rows) loop
    n := n+1;
    select id into it from pos_items where sku=trim(r->>'sku');
    loc := coalesce(nullif(r->>'location_id','')::bigint, (select id from pos_locations where lower(name)=lower(trim(r->>'location')) limit 1));
    if it is null then errs := errs || jsonb_build_object('row',n,'error','SKU not found: '||coalesce(r->>'sku','')); continue; end if;
    if loc is null then errs := errs || jsonb_build_object('row',n,'error','Location not found'); continue; end if;
    select on_hand into cur from pos_stock where item_id=it and location_id=loc;
    perform pos_move_stock(it, loc, coalesce(nullif(r->>'qty','')::numeric,0) - coalesce(cur,0), 'opening', null, 'Opening stock');
    update pos_stock set opening=coalesce(nullif(r->>'qty','')::numeric,0) where item_id=it and location_id=loc;
    if nullif(r->>'rate','') is not null then update pos_items set purchase_rate=(r->>'rate')::numeric where id=it; end if;
    ok := ok+1;
  end loop;
  return jsonb_build_object('ok',ok,'errors',errs);
end $$;

-- e-bill for POS invoices (falls back to old store bills)
create or replace function public.get_ebill(t text) returns json language sql stable security definer set search_path to 'public' as $function$
  select coalesce(
   (select json_build_object('bill', json_build_object('bill_no',b.bill_no,'day',b.day,'created_at',b.created_at,'customer_name',b.customer_name,'customer_phone',
      case when length(coalesce(b.customer_phone,''))>=10 then 'XXXXXX'||right(b.customer_phone,4) else b.customer_phone end,
      'lines',b.lines,'items',b.items,'subtotal',b.subtotal,'discount',b.discount,'amount',b.amount,'pay_mode',b.pay_mode,'cash_amt',b.cash_amt,'upi_amt',b.upi_amt,'card_amt',b.card_amt,'units',b.units,
      'pts_earned',b.pts_earned,'pts_redeemed',b.pts_redeemed,'pts_value',b.pts_value,
      'pts_balance',(select points from store_customers c where c.id=b.customer_id),
      'staff',(select split_part(name,' ',1) from profiles where id=b.user_id)),
    'store', json_build_object('name',s.name,'address',s.address,'phone',s.phone,'gstin',s.gstin,'loyalty_on',s.loyalty_on,'pt_value',s.pt_value),
    'brand', coalesce((select value from app_settings where key='ebill_brand'),(select value from app_settings where key='shopify_shop_name'),'The Putchi'),
    'logo', coalesce(nullif((select value from app_settings where key='ebill_logo'),''), (select 'https://tnnfzwzwpunjpjqtxpbf.supabase.co/storage/v1/object/public/web/logo.png?v=' || extract(epoch from o.updated_at)::bigint from storage.objects o where o.bucket_id='web' and o.name='logo.png' limit 1)),
    'footer', (select value from app_settings where key='ebill_footer'),
    'web', (select value from app_settings where key='ebill_web'))
    from store_bills b join stores s on s.id=b.store_id where b.token = t and length(t) >= 10),
   (select json_build_object('bill', json_build_object('bill_no',i.number,'day',i.date,'created_at',i.created_at,'customer_name',i.customer_name,'customer_phone',
      case when length(coalesce(i.customer_phone,''))>=10 then 'XXXXXX'||right(i.customer_phone,4) else i.customer_phone end,
      'lines',(select json_agg(json_build_object('title',x.name,'variant',x.variant,'sku',x.sku,'qty',x.qty,'price',round(x.amount/nullif(x.qty,0),2),'mrp',x.rate,'hsn',x.hsn,'gst',x.gst_pct) order by x.id) from pos_invoice_lines x where x.invoice_id=i.id),
      'subtotal',i.sub_total+i.line_discount,'discount',i.line_discount+i.bill_discount,'amount',i.total,'cgst',i.cgst,'sgst',i.sgst,'igst',i.igst,'adjustment',i.adjustment,
      'pay_mode',(select string_agg(distinct tender,'+') from pos_payments where invoice_id=i.id and kind='received' and status='ok'),
      'cash_amt',(select coalesce(sum(amount),0) from pos_payments where invoice_id=i.id and mode='cash' and kind='received' and status='ok'),
      'upi_amt',(select coalesce(sum(amount),0) from pos_payments where invoice_id=i.id and mode='upi' and kind='received' and status='ok'),
      'card_amt',(select coalesce(sum(amount),0) from pos_payments where invoice_id=i.id and mode='card' and kind='received' and status='ok'),
      'units',i.items_count,'pts_earned',i.pts_earned,'pts_redeemed',i.pts_redeemed,'pts_value',i.pts_value,
      'pts_balance',(select points from store_customers c where c.id=i.customer_id),'status',i.status,
      'staff',split_part(coalesce(i.salesperson_name,''),' ',1)),
    'store', json_build_object('name',l.name,'address',coalesce(l.address,s.address),'phone',coalesce(l.phone,s.phone),'gstin',coalesce(l.gstin,'33AAOCP6008L1Z5'),'loyalty_on',true,'pt_value',0.5),
    'brand', coalesce((select value from app_settings where key='ebill_brand'),'The Putchi'),
    'logo', coalesce(nullif((select value from app_settings where key='ebill_logo'),''), (select 'https://tnnfzwzwpunjpjqtxpbf.supabase.co/storage/v1/object/public/web/logo.png?v=' || extract(epoch from o.updated_at)::bigint from storage.objects o where o.bucket_id='web' and o.name='logo.png' limit 1)),
    'footer', (select value from app_settings where key='ebill_footer'),
    'web', (select value from app_settings where key='ebill_web'))
    from pos_invoices i join pos_locations l on l.id=i.location_id left join stores s on s.id=l.store_id where i.token=t and length(t)>=10)) $function$;
