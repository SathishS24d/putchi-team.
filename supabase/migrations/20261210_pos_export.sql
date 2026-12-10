-- Export any POS module (Zoho POS export column names). Masks phone/email unless PII is allowed and asked for. Max 25,000 rows. Logs every export.
create or replace function public.pos_export(p_module text, p_from date default null, p_to date default null, p_status text default 'all', p_loc bigint default null, p_pii boolean default false)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare cols jsonb; v_rows jsonb; locs bigint[]; f date := coalesce(p_from, '2000-01-01'); t date := coalesce(p_to, '2100-01-01'); pii boolean; st text := lower(coalesce(nullif(p_status,''),'all')); n int;
begin
  if pos_access() is null then raise exception 'No POS access' using errcode='42501'; end if;
  if not pos_setting_ok('export') then raise exception 'Your role cannot export data' using errcode='42501'; end if;
  pii := p_pii and pos_protected() and coalesce((pos_access()->>'admin')::boolean,false);
  select array_agg(id) into locs from pos_locations where (p_loc is null or id=p_loc or parent_id=p_loc) and pos_loc_ok(id);
  locs := coalesce(locs,'{}');

  if p_module='invoices' then
    cols := '["Invoice Date","Invoice Number","Invoice Status","Customer Name","Customer Phone","Location","Register","Salesperson","Item Name","SKU","HSN/SAC","Quantity","Item Price","Discount(%)","Item Tax %","CGST","SGST","IGST","Item Total","SubTotal","Total","Payment Mode","Balance","Notes"]';
    select coalesce(jsonb_agg(jsonb_build_array(to_char(i.date,'YYYY-MM-DD'), i.number, initcap(replace(i.status,'_',' ')), coalesce(i.customer_name,'Walk-in Customer'),
        case when pii then i.customer_phone else pos_mask_any(i.customer_phone) end, lo.name, r.name, i.salesperson_name, l.name, l.sku, l.hsn, l.qty, l.rate, l.disc_pct, l.gst_pct, l.cgst, l.sgst, l.igst, l.amount,
        i.sub_total, i.total, (select string_agg(distinct p.tender, ', ') from pos_payments p where p.invoice_id=i.id and p.kind='received' and p.status='ok'), i.balance, i.notes) order by i.date, i.number, l.id),'[]') into v_rows
    from (select * from pos_invoices where date between f and t and location_id=any(locs) and status<>'draft' and (st='all' or status=st or (st='unpaid' and balance>0.009) or (st='overdue' and balance>0.009 and due_date<current_date)) order by date limit 25000) i
      join pos_invoice_lines l on l.invoice_id=i.id left join pos_locations lo on lo.id=i.location_id left join pos_registers r on r.id=i.register_id;
  elsif p_module in ('invoice_payments','refunds') then
    cols := '["Payment Date","Payment Number","Invoice Number","Customer Name","Mode","Amount","Reference Number","Location","Register","Status"]';
    select coalesce(jsonb_agg(jsonb_build_array(to_char(p.date,'YYYY-MM-DD'), p.number, i.number, coalesce(i.customer_name,c.name), p.tender, p.amount, p.reference, lo.name, r.name, p.status) order by p.date, p.id),'[]') into v_rows
    from (select * from pos_payments where kind = case when p_module='refunds' then 'refund' else 'received' end and date between f and t and location_id=any(locs) and (st='all' or status=st) limit 25000) p
      left join pos_invoices i on i.id=p.invoice_id left join store_customers c on c.id=p.customer_id left join pos_locations lo on lo.id=p.location_id left join pos_registers r on r.id=p.register_id;
  elsif p_module in ('credit_notes','credit_notes_applied') then
    cols := '["Credit Note Date","Credit Note Number","Credit Note Status","Customer Name","Reference#","Location","Item Name","SKU","HSN/SAC","Quantity","Item Price","Item Tax %","Item Total","Total","Balance"]';
    select coalesce(jsonb_agg(jsonb_build_array(to_char(c.date,'YYYY-MM-DD'), c.number, initcap(c.status), c.customer_name, c.ref, lo.name, e->>'name', e->>'sku', e->>'hsn', (e->>'qty')::numeric, (e->>'rate')::numeric, (e->>'gst')::numeric, (e->>'amount')::numeric, c.amount, c.balance) order by c.date, c.id),'[]') into v_rows
    from (select * from pos_credit_notes where date between f and t and (location_id=any(locs) or location_id is null) and (st='all' or status=st) limit 25000) c
      cross join lateral jsonb_array_elements(case when jsonb_typeof(c.lines)='array' and jsonb_array_length(c.lines)>0 then c.lines else '[{}]'::jsonb end) e left join pos_locations lo on lo.id=c.location_id;
  elsif p_module in ('sales_returns','sales_return_receives') then
    cols := '["Date","RMA Number","Invoice Number","Customer Name","Status","Receive Status","Refund Status","Quantity","Amount","Refund Mode","Reason","Location"]';
    select coalesce(jsonb_agg(jsonb_build_array(to_char(r.date,'YYYY-MM-DD'), r.number, i.number, r.customer_name, r.status, r.receive_status, r.refund_status, r.qty, r.amount, r.refund_mode, r.reason, lo.name) order by r.date, r.id),'[]') into v_rows
    from (select * from pos_returns where date between f and t and location_id=any(locs) and (st='all' or status=st) limit 25000) r left join pos_invoices i on i.id=r.invoice_id left join pos_locations lo on lo.id=r.location_id;
  elsif p_module='sessions' then
    cols := '["Session Number","Register","Location","Opened By","Opened Time","Closed Time","Opening Float","Expected Cash","Counted Cash","Discrepancy","Status"]';
    select coalesce(jsonb_agg(jsonb_build_array(s.number, r.name, lo.name, pr.name, s.opened_at, s.closed_at, s.opening_float, s.expected_cash, s.counted_cash, s.discrepancy, initcap(s.status)) order by s.opened_at),'[]') into v_rows
    from (select * from pos_sessions where (opened_at at time zone 'Asia/Kolkata')::date between f and t and location_id=any(locs) and (st='all' or status=st) limit 25000) s
      left join pos_registers r on r.id=s.register_id left join pos_locations lo on lo.id=s.location_id left join profiles pr on pr.id=s.opened_by;
  elsif p_module='customers' then
    cols := '["Display Name","Company Name","Mobile Phone","Work Phone","EmailID","GST Treatment","GST Identification Number (GSTIN)","Place of Supply","Loyalty Points","Credits","Visits","Total Spent","Created Time"]';
    select coalesce(jsonb_agg(jsonb_build_array(c.name, c.company, case when pii then c.phone else pos_mask_any(c.phone) end, case when pii then c.work_phone else pos_mask_any(c.work_phone) end,
        case when pii then c.email else pos_mask_any(c.email) end, c.gst_treatment, c.gstin, c.state, c.points, c.credits, c.visits, c.total_spent, c.created_at) order by c.name),'[]') into v_rows
    from (select * from store_customers where (p_from is null or created_at::date between f and t) order by name limit 25000) c;
  elsif p_module='vendors' then
    cols := '["Display Name","Company Name","EmailID","Phone","GST Identification Number (GSTIN)","Address","Payables","Created Time"]';
    select coalesce(jsonb_agg(jsonb_build_array(v.name, v.company, case when pii then v.email else pos_mask_any(v.email) end, case when pii then v.phone else pos_mask_any(v.phone) end, v.gstin, v.address, v.payables, v.created_at) order by v.name),'[]') into v_rows
    from (select * from pos_vendors limit 25000) v;
  elsif p_module in ('items','marketplace_items') then
    cols := '["Item Name","SKU","UPC","EAN","Category","Brand","Manufacturer","Unit","HSN/SAC","Selling Price","MRP","Purchase Price","Intra State Tax Rate","Inter State Tax Rate","Reorder Level","Status","Item Type","Description"]';
    select coalesce(jsonb_agg(jsonb_build_array(i.name, i.sku, i.upc, i.ean, c.name, i.brand, i.manufacturer, i.unit, i.hsn, i.rate, i.mrp, case when pos_protected() then i.purchase_rate end, i.intra_tax, i.inter_tax, i.reorder_level, initcap(i.status), i.item_type, i.description) order by i.name),'[]') into v_rows
    from (select * from pos_items where (st='all' or status=st) order by name limit 25000) i left join pos_categories c on c.id=i.category_id;
  elsif p_module='item_groups' then
    cols := '["Item Group Name","Brand","Manufacturer","Unit","HSN/SAC","Item Type","Returnable","Created Time"]';
    select coalesce(jsonb_agg(jsonb_build_array(g.name, g.brand, g.manufacturer, g.unit, g.hsn, g.item_type, g.returnable, g.created_at) order by g.name),'[]') into v_rows from (select * from pos_item_groups limit 25000) g;
  elsif p_module='item_opening_stock' then
    cols := '["Item Name","SKU","Location","Opening Stock","Stock On Hand","Committed Stock","Available for Sale"]';
    select coalesce(jsonb_agg(jsonb_build_array(i.name, i.sku, lo.name, s.opening, s.on_hand, s.committed, s.on_hand-s.committed) order by i.name, lo.name),'[]') into v_rows
    from (select * from pos_stock where location_id=any(locs) limit 25000) s join pos_items i on i.id=s.item_id join pos_locations lo on lo.id=s.location_id;
  elsif p_module='inventory_adjustments' then
    cols := '["Date","Reference Number","Reason","Description","Status","Location","Adjustment Type","Item Name","SKU","Quantity Adjusted","Value Adjusted"]';
    select coalesce(jsonb_agg(jsonb_build_array(to_char(a.date,'YYYY-MM-DD'), a.number, a.reason, a.description, initcap(a.status), lo.name, initcap(a.mode), e->>'name', e->>'sku', coalesce((e->>'adjusted')::numeric,(e->>'qty')::numeric), (e->>'value')::numeric) order by a.date, a.id),'[]') into v_rows
    from (select * from pos_adjustments where date between f and t and location_id=any(locs) and (st='all' or status=st) limit 25000) a cross join lateral jsonb_array_elements(coalesce(nullif(a.lines,'[]'::jsonb),'[{}]')) e left join pos_locations lo on lo.id=a.location_id;
  elsif p_module='transfer_orders' then
    cols := '["Date","Transfer Order Number","Reason","Status","Source Location","Destination Location","Item Name","SKU","Quantity Transferred"]';
    select coalesce(jsonb_agg(jsonb_build_array(to_char(x.date,'YYYY-MM-DD'), x.number, x.reason, initcap(replace(x.status,'_',' ')), lf.name, lt.name, e->>'name', e->>'sku', (e->>'qty')::numeric) order by x.date, x.id),'[]') into v_rows
    from (select * from pos_transfers where date between f and t and (from_loc=any(locs) or to_loc=any(locs)) and (st='all' or status=st) limit 25000) x cross join lateral jsonb_array_elements(coalesce(nullif(x.lines,'[]'::jsonb),'[{}]')) e
      left join pos_locations lf on lf.id=x.from_loc left join pos_locations lt on lt.id=x.to_loc;
  elsif p_module in ('sales_orders','packages','shipments','delivery_challans','purchase_orders','receives','bills','bill_payments','vendor_credits','applied_vendor_credits','vendor_credit_refunds','documents') then
    cols := '["Date","Number","Status","Customer / Vendor","Reference#","Due Date","Location","Item Name","SKU","Quantity","Rate","Item Total","Total"]';
    select coalesce(jsonb_agg(jsonb_build_array(to_char(d.date,'YYYY-MM-DD'), d.number, initcap(replace(coalesce(d.status,''),'_',' ')), d.party_name, d.ref, d.due_date, lo.name, e->>'name', e->>'sku', (e->>'qty')::numeric, (e->>'rate')::numeric,
        coalesce((e->>'amount')::numeric, (e->>'qty')::numeric*(e->>'rate')::numeric), d.total) order by d.date, d.id),'[]') into v_rows
    from (select * from pos_docs where kind = case p_module when 'sales_orders' then 'sales_order' when 'packages' then 'package' when 'shipments' then 'shipment' when 'delivery_challans' then 'challan' when 'purchase_orders' then 'po'
          when 'receives' then 'receive' when 'bills' then 'bill' when 'bill_payments' then 'payment_made' when 'vendor_credits' then 'vendor_credit' else kind end
          and date between f and t and (location_id is null or location_id=any(locs)) and (st='all' or status=st) limit 25000) d
      cross join lateral jsonb_array_elements(case when jsonb_typeof(d.lines)='array' and jsonb_array_length(d.lines)>0 then d.lines else '[{}]'::jsonb end) e left join pos_locations lo on lo.id=d.location_id;
  elsif p_module='users' then
    if not coalesce((pos_access()->>'admin')::boolean,false) then raise exception 'Only admins can export users' using errcode='42501'; end if;
    cols := '["Name","Email","Mobile","POS Role","Locations","Status"]';
    select coalesce(jsonb_agg(jsonb_build_array(p.name, a.email, case when pii then p.phone else pos_mask_any(p.phone) end, r.name, (select string_agg(l.name, ', ') from pos_locations l where l.id=any(a.location_ids)), a.status) order by p.name),'[]') into v_rows
    from pos_user_access a join profiles p on p.id=a.user_id left join pos_roles r on r.id=a.role_id;
  elsif p_module='retail_store' then
    cols := '["Location Name","Type","Address","City","State","Phone","Email","GSTIN","Status"]';
    select coalesce(jsonb_agg(jsonb_build_array(l.name, initcap(l.type), l.address, l.city, l.state, l.phone, l.email, l.gstin, case when l.active then 'Active' else 'Inactive' end) order by l.name),'[]') into v_rows from pos_locations l where l.id=any(locs);
  elsif p_module in ('tax','tax_group') then
    cols := '["Tax Name","Rate (%)","Tax Type"]';
    v_rows := '[["GST0",0,"Tax Group"],["GST5",5,"Tax Group"],["GST12",12,"Tax Group"],["GST18",18,"Tax Group"],["GST28",28,"Tax Group"],["IGST5",5,"IGST"],["IGST12",12,"IGST"],["IGST18",18,"IGST"]]';
  else
    raise exception 'Unknown module %', p_module;
  end if;
  n := jsonb_array_length(v_rows);
  insert into export_logs(user_id, module, filters, rows, format) values (auth.uid(), p_module, jsonb_build_object('from',p_from,'to',p_to,'status',p_status,'loc',p_loc,'pii',pii), n, null);
  return jsonb_build_object('module',p_module,'columns',cols,'rows',v_rows,'count',n,'pii',pii,'capped',n>=25000);
end $$;

create or replace function public.pos_mask_any(v text) returns text language sql immutable as $$
  select case when v is null or v='' then v when position('@' in v)>0 then left(v,2)||repeat('x',greatest(position('@' in v)-3,1))||substr(v,position('@' in v))
    when length(regexp_replace(v,'\D','','g'))>=6 then left(regexp_replace(v,'\D','','g'),2)||repeat('x',length(regexp_replace(v,'\D','','g'))-4)||right(regexp_replace(v,'\D','','g'),2) else v end $$;
grant execute on function public.pos_export(text,date,date,text,bigint,boolean) to authenticated;
