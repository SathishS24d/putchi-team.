-- Phase-1 reports with Zoho POS columns. Unknown kinds fall back to pos_report().
-- columns: [key, label, type, group, hidden_by_default]
create or replace function public.pos_report2(p_kind text, p_from date, p_to date, p_loc bigint default null, p_opts jsonb default '{}')
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare v_rows jsonb; cols jsonb; locs bigint[]; base text;
begin
  base := case p_kind
    when 'profit_by_item' then 'sales_by_item' when 'stock_summary' then 'inventory_summary' when 'abc_classification' then 'inventory_summary'
    when 'adjustment_summary' then 'item_movement' when 'transfer_summary' then 'item_movement' when 'transfer_details' then 'item_movement'
    when 'receivable_summary' then 'receivables' when 'receivable_details' then 'receivables'
    when 'vendor_balance' then 'purchases_by_vendor' when 'bill_details' then 'purchases_by_vendor' when 'po_details' then 'purchases_by_vendor'
    when 'po_by_vendor' then 'purchases_by_vendor' when 'active_pos' then 'purchases_by_vendor' when 'receives_history' then 'purchases_by_item'
    when 'wa_notifications' then 'invoice_details' when 'drill_register' then 'sales_by_register' when 'drill_invoices' then 'invoice_details'
    else p_kind end;
  if not pos_report_ok(base) then raise exception 'You don''t have permission to view this report' using errcode='42501'; end if;
  select array_agg(id) into locs from pos_locations where (p_loc is null or id=p_loc or parent_id=p_loc) and pos_loc_ok(id);
  locs := coalesce(locs,'{}');

  if p_kind='sales_by_register' then
    cols := '[["register","Register Name","text","Reports"],["location","Location","text","Location",true],["inv_count","Invoice Count","int","Reports"],["inv_sales","Invoice Sales","money","Reports"],["inv_sales_tax","Invoice Sales With Tax","money","Reports"],["cn_count","Credit Note Count","int","Reports"],["cn_sales","Credit Note Sales","money","Reports"],["cn_sales_tax","Credit Note Sales With Tax","money","Reports"],["total_sales","Total Sales","money","Reports"],["total_sales_tax","Total Sales With Tax","money","Reports"]]';
    with inv as (
      select coalesce(i.register_id, -i.location_id) rk, coalesce(r.name, l.name) register, l.name location, count(*) n, sum(i.total-i.cgst-i.sgst-i.igst) s, sum(i.total) st
      from pos_invoices i join pos_locations l on l.id=i.location_id left join pos_registers r on r.id=i.register_id
      where i.date between p_from and p_to and i.location_id=any(locs) and i.status not in ('void','draft') group by 1,2,3),
    cn as (
      select coalesce(se.register_id, -c.location_id) rk, coalesce(r.name, l.name) register, l.name location, count(*) n,
        sum(coalesce((select sum((x->>'taxable')::numeric) from jsonb_array_elements(c.lines) x), c.amount)) s, sum(c.amount) st
      from pos_credit_notes c join pos_locations l on l.id=c.location_id left join pos_returns rt on rt.id=c.return_id left join pos_sessions se on se.id=rt.session_id left join pos_registers r on r.id=se.register_id
      where c.date between p_from and p_to and c.location_id=any(locs) and c.status<>'void' group by 1,2,3)
    select coalesce(jsonb_agg(to_jsonb(x) order by x.register),'[]') into v_rows from (
      select coalesce(a.rk,b.rk) rk, coalesce(a.register,b.register) register, coalesce(a.location,b.location) location,
        coalesce(a.n,0) inv_count, round(coalesce(a.s,0),2) inv_sales, round(coalesce(a.st,0),2) inv_sales_tax,
        coalesce(b.n,0) cn_count, round(coalesce(b.s,0),2) cn_sales, round(coalesce(b.st,0),2) cn_sales_tax,
        round(coalesce(a.s,0)-coalesce(b.s,0),2) total_sales, round(coalesce(a.st,0)-coalesce(b.st,0),2) total_sales_tax
      from inv a full join cn b on a.rk=b.rk) x;

  elsif p_kind in ('drill_register','drill_invoices') then
    -- transaction list behind a clicked amount: opts {rk, entity: invoice|credit_note|all, field, value}
    cols := '[["date","Date","date"],["type","Type","text"],["status","Status","text"],["number","Number","text"],["customer","Customer Name","text"],["sales","Sales","money"],["sales_tax","Sales with Tax","money"],["balance","Balance Due","money"]]';
    select coalesce(jsonb_agg(to_jsonb(x) order by x.date desc, x.number desc),'[]') into v_rows from (
      select i.id, 'invoice' kind, i.date, 'Invoice' type, initcap(replace(i.status,'_',' ')) status, i.number, i.customer_name customer, i.total-i.cgst-i.sgst-i.igst sales, i.total sales_tax, i.balance
      from pos_invoices i where i.date between p_from and p_to and i.location_id=any(locs) and i.status not in ('void','draft')
        and coalesce(p_opts->>'entity','all') in ('all','invoice')
        and (p_opts->>'rk' is null or coalesce(i.register_id, -i.location_id) = (p_opts->>'rk')::bigint)
        and (p_opts->>'customer' is null or coalesce(i.customer_name,'Walk-in Customer') = p_opts->>'customer')
        and (p_opts->>'salesperson' is null or coalesce(i.salesperson_name,'—') = p_opts->>'salesperson')
        and (p_opts->>'day' is null or i.date = (p_opts->>'day')::date)
      union all
      select c.id, 'credit_note', c.date, 'Credit Note', initcap(c.status), c.number, c.customer_name,
        -coalesce((select sum((x->>'taxable')::numeric) from jsonb_array_elements(c.lines) x), c.amount), -c.amount, c.balance
      from pos_credit_notes c left join pos_returns rt on rt.id=c.return_id left join pos_sessions se on se.id=rt.session_id
      where c.date between p_from and p_to and c.location_id=any(locs) and c.status<>'void'
        and coalesce(p_opts->>'entity','all') in ('all','credit_note')
        and (p_opts->>'rk' is null or coalesce(se.register_id, -c.location_id) = (p_opts->>'rk')::bigint)
        and (p_opts->>'customer' is null or coalesce(c.customer_name,'Walk-in Customer') = p_opts->>'customer')
        and p_opts->>'salesperson' is null and (p_opts->>'day' is null or c.date = (p_opts->>'day')::date)
      limit 5000) x;

  elsif p_kind='sales_summary' then
    cols := '[["location","Location","text","Location"],["date","Date","date","Reports"],["inv_count","Invoice Count","int","Reports"],["total_sales","Total Sales","money","Reports"],["total_sales_tax","Total Sales With Tax","money","Reports"],["tax","Total Tax Amount","money","Reports"],["cgst","CGST","money","Reports",true],["sgst","SGST","money","Reports",true],["igst","IGST","money","Reports",true],["discount","Discount","money","Reports",true]]';
    select coalesce(jsonb_agg(to_jsonb(x) order by x.location, x.date),'[]') into v_rows from (
      select l.name location, i.date, count(*) inv_count, sum(i.total-i.cgst-i.sgst-i.igst) total_sales, sum(i.total) total_sales_tax, sum(i.cgst+i.sgst+i.igst) tax,
        sum(i.cgst) cgst, sum(i.sgst) sgst, sum(i.igst) igst, sum(i.line_discount+i.bill_discount) discount
      from pos_invoices i join pos_locations l on l.id=i.location_id where i.date between p_from and p_to and i.location_id=any(locs) and i.status not in ('void','draft') group by l.name, i.date) x;

  elsif p_kind in ('sales_by_item','profit_by_item') then
    cols := case when p_kind='sales_by_item' then
      '[["name","Item Name","text","Reports"],["sku","SKU","text","Item"],["qty","Quantity Sold","num","Reports"],["amount","Amount","money","Reports"],["avg","Average Price","money","Reports"],["amount_tax","Amount with Tax","money","Reports"],["amount_nodisc","Amount without Discount","money","Reports",true],["category","Category Name","text","Reports",true],["group_name","Group Name","text","Reports",true],["item_type","Item Type","text","Item",true],["status","Status","text","Item",true],["unit","Usage Unit","text","Item",true],["rate","Sales Price","money","Item",true],["hsn","HSN/SAC","text","Item",true],["brand","Brand","text","Item",true],["manufacturer","Manufacturer","text","Item",true]]'
      else '[["name","Item Name","text","Reports"],["sku","SKU","text","Item"],["qty","Quantity Sold","num","Reports"],["amount","Sales","money","Reports"],["cost","Cost","money","Reports"],["profit","Profit","money","Reports"],["margin_pct","Margin %","pct","Reports"],["category","Category Name","text","Reports",true]]' end;
    select coalesce(jsonb_agg(to_jsonb(x) order by x.amount desc),'[]') into v_rows from (
      select l.name, l.sku, sum(l.qty) qty, round(sum(l.taxable),2) amount, round(sum(l.taxable)/nullif(sum(l.qty),0),2) avg, round(sum(l.amount),2) amount_tax,
        round(sum(l.rate*l.qty/(1+coalesce(l.gst_pct,0)/100)),2) amount_nodisc, max(c.name) category, max(g.name) group_name, max(it.item_type) item_type, max(it.status) status, max(it.unit) unit, max(it.rate) rate,
        max(coalesce(l.hsn,it.hsn)) hsn, max(it.brand) brand, max(it.manufacturer) manufacturer,
        round(sum(l.qty*coalesce(nullif(l.cost,0),it.purchase_rate,0)),2) cost, round(sum(l.taxable)-sum(l.qty*coalesce(nullif(l.cost,0),it.purchase_rate,0)),2) profit,
        round(100*(sum(l.taxable)-sum(l.qty*coalesce(nullif(l.cost,0),it.purchase_rate,0)))/nullif(sum(l.taxable),0),2) margin_pct
      from pos_invoice_lines l join pos_invoices i on i.id=l.invoice_id left join pos_items it on it.id=l.item_id left join pos_categories c on c.id=coalesce(l.category_id,it.category_id) left join pos_item_groups g on g.id=it.group_id
      where i.date between p_from and p_to and i.location_id=any(locs) and i.status not in ('void','draft') group by l.name, l.sku limit 5000) x;

  elsif p_kind in ('sales_by_category','sales_by_customer','sales_by_salesperson') then
    cols := case p_kind when 'sales_by_category' then '[["name","Category Name","text","Reports"]' when 'sales_by_customer' then '[["name","Customer Name","text","Customer"],["phone","Customer Phone","text","Customer",true]' else '[["name","Salesperson","text","Reports"]' end
      || ',["inv_count","Invoice Count","int","Reports"],["qty","Quantity","num","Reports"],["sales","Sales","money","Reports"],["sales_tax","Sales With Tax","money","Reports"],["tax","Tax","money","Reports",true]]';
    cols := cols::jsonb;
    select coalesce(jsonb_agg(to_jsonb(x) order by x.sales_tax desc),'[]') into v_rows from (
      select case p_kind when 'sales_by_category' then coalesce(c.name,'Uncategorized') when 'sales_by_customer' then coalesce(i.customer_name,'Walk-in Customer') else coalesce(i.salesperson_name,'—') end name,
        case when p_kind='sales_by_customer' then max(i.customer_phone) end phone,
        count(distinct i.id) inv_count, sum(l.qty) qty, round(sum(l.taxable),2) sales, round(sum(l.amount),2) sales_tax, round(sum(l.cgst+l.sgst+l.igst),2) tax
      from pos_invoice_lines l join pos_invoices i on i.id=l.invoice_id left join pos_categories c on c.id=l.category_id
      where i.date between p_from and p_to and i.location_id=any(locs) and i.status not in ('void','draft') group by 1 limit 5000) x;

  elsif p_kind='sessions' then
    cols := '[["number","Session#","text","Reports"],["start_time","Start Time","datetime","Reports"],["end_time","End Time","datetime","Reports"],["register","Register Name","text","Reports"],["user_name","User","text","Reports"],["inv_count","Invoice Count","int","Reports"],["total_sales","Total Sales","money","Reports"],["discrepancy","Discrepancy","money","Reports"],["status","Status","text","Reports"],["cash","Total Cash","money","Reports"],["card","Card","money","Reports"],["upi","UPI","money","Reports"],["others","Others","money","Reports"]]';
    select coalesce(jsonb_agg(to_jsonb(x) order by x.start_time desc),'[]') into v_rows from (
      select s.number, s.opened_at start_time, s.closed_at end_time, coalesce(r.name, l.name) register, pr.name user_name,
        (select count(*) from pos_invoices i where i.session_id=s.id and i.status not in ('void','draft')) inv_count,
        (select coalesce(sum(i.total),0) from pos_invoices i where i.session_id=s.id and i.status not in ('void','draft')) total_sales,
        s.discrepancy, initcap(s.status) status,
        coalesce(sum(p.amount) filter (where p.mode='cash' and p.kind='received'),0) - coalesce(sum(p.amount) filter (where p.mode='cash' and p.kind='refund'),0) cash,
        coalesce(sum(p.amount) filter (where p.mode='card' and p.kind='received'),0) card,
        coalesce(sum(p.amount) filter (where p.mode='upi' and p.kind='received'),0) upi,
        coalesce(sum(p.amount) filter (where coalesce(p.mode,'') not in ('cash','card','upi') and p.kind='received'),0) others
      from pos_sessions s left join pos_registers r on r.id=s.register_id left join pos_locations l on l.id=s.location_id left join profiles pr on pr.id=s.opened_by
        left join pos_payments p on p.session_id=s.id and p.status='ok'
      where (s.opened_at at time zone 'Asia/Kolkata')::date between p_from and p_to and s.location_id=any(locs)
      group by s.id, r.name, l.name, pr.name) x;

  elsif p_kind='payments_received' then
    cols := '[["mode","Mode","text","Reports"],["date","Date","date","Reports"],["number","Payment#","text","Reports"],["customer","Customer","text","Customer"],["invoice","Invoice#","text","Reports"],["register","Register","text","Reports"],["reference","Reference","text","Reports",true],["amount","Amount","money","Reports"]]';
    select coalesce(jsonb_agg(to_jsonb(x) order by x.date desc, x.number desc),'[]') into v_rows from (
      select coalesce(p.tender, initcap(p.mode)) mode, p.date, p.number, coalesce(i.customer_name,c.name,'Walk-in Customer') customer, i.number invoice, coalesce(r.name, l.name) register, p.reference, p.amount
      from pos_payments p left join pos_invoices i on i.id=p.invoice_id left join store_customers c on c.id=p.customer_id left join pos_registers r on r.id=p.register_id left join pos_locations l on l.id=p.location_id
      where p.kind='received' and p.status='ok' and p.date between p_from and p_to and p.location_id=any(locs) limit 10000) x;

  elsif p_kind='stock_summary' then
    cols := '[["name","Item Name","text","Reports"],["sku","SKU","text","Item"],["location","Location","text","Location",true],["opening","Opening Stock","num","Reports"],["qty_in","Quantity In","num","Reports"],["qty_out","Quantity Out","num","Reports"],["closing","Closing Stock","num","Reports"]]';
    select coalesce(jsonb_agg(to_jsonb(x) order by x.name),'[]') into v_rows from (
      select it.name, it.sku, string_agg(distinct l.name, ', ') location,
        sum(s.on_hand - coalesce(m.d_after_from,0)) opening, sum(coalesce(m.qin,0)) qty_in, sum(coalesce(m.qout,0)) qty_out, sum(s.on_hand - coalesce(m.d_after_to,0)) closing
      from pos_stock s join pos_items it on it.id=s.item_id join pos_locations l on l.id=s.location_id
      left join lateral (select
          sum(g.delta) filter (where (g.created_at at time zone 'Asia/Kolkata')::date >= p_from) d_after_from,
          sum(g.delta) filter (where (g.created_at at time zone 'Asia/Kolkata')::date > p_to) d_after_to,
          sum(g.delta) filter (where g.delta>0 and (g.created_at at time zone 'Asia/Kolkata')::date between p_from and p_to) qin,
          -sum(g.delta) filter (where g.delta<0 and (g.created_at at time zone 'Asia/Kolkata')::date between p_from and p_to) qout
        from pos_stock_ledger g where g.item_id=s.item_id and g.location_id=s.location_id) m on true
      where s.location_id=any(locs) and it.status='active' group by it.id, it.name, it.sku
      having sum(s.on_hand)<>0 or sum(coalesce(m.qin,0))<>0 or sum(coalesce(m.qout,0))<>0 limit 10000) x;

  elsif p_kind='abc_classification' then
    cols := '[["name","Item Name","text","Reports"],["sku","SKU","text","Item"],["qty","Quantity Sold","num","Reports"],["amount","Sales","money","Reports"],["share","% of Sales","pct","Reports"],["cum_share","Cumulative %","pct","Reports"],["class","Class","text","Reports"]]';
    select coalesce(jsonb_agg(to_jsonb(x) order by x.amount desc),'[]') into v_rows from (
      select *, case when cum_share<=80 then 'A' when cum_share<=95 then 'B' else 'C' end class from (
        select name, sku, qty, amount, round(100*amount/nullif(sum(amount) over (),0),2) share, round(100*sum(amount) over (order by amount desc rows unbounded preceding)/nullif(sum(amount) over (),0),2) cum_share
        from (select l.name, l.sku, sum(l.qty) qty, sum(l.taxable) amount from pos_invoice_lines l join pos_invoices i on i.id=l.invoice_id
              where i.date between p_from and p_to and i.location_id=any(locs) and i.status not in ('void','draft') group by l.name, l.sku) a) b limit 5000) x;

  elsif p_kind='adjustment_summary' then
    cols := '[["date","Date","date","Reports"],["number","Reference#","text","Reports"],["location","Location","text","Location"],["reason","Reason","text","Reports"],["status","Status","text","Reports"],["items","Items","int","Reports"],["qty","Quantity Adjusted","num","Reports"]]';
    select coalesce(jsonb_agg(to_jsonb(x) order by x.date desc),'[]') into v_rows from (
      select a.date, a.number, l.name location, a.reason, initcap(a.status) status, jsonb_array_length(coalesce(a.lines,'[]')) items,
        (select coalesce(sum(coalesce((e->>'adjusted')::numeric,(e->>'qty')::numeric,0)),0) from jsonb_array_elements(coalesce(a.lines,'[]')) e) qty
      from pos_adjustments a join pos_locations l on l.id=a.location_id where a.date between p_from and p_to and a.location_id=any(locs)) x;

  elsif p_kind in ('transfer_summary','transfer_details') then
    cols := case when p_kind='transfer_summary' then '[["date","Date","date","Reports"],["number","Transfer Order#","text","Reports"],["from_loc","Source Location","text","Location"],["to_loc","Destination Location","text","Location"],["status","Status","text","Reports"],["items","Items","int","Reports"],["qty","Quantity Transferred","num","Reports"]]'
      else '[["date","Date","date","Reports"],["number","Transfer Order#","text","Reports"],["from_loc","Source Location","text","Location"],["to_loc","Destination Location","text","Location"],["status","Status","text","Reports"],["item","Item Name","text","Item"],["sku","SKU","text","Item"],["qty","Quantity","num","Reports"]]' end;
    if p_kind='transfer_summary' then
      select coalesce(jsonb_agg(to_jsonb(x) order by x.date desc),'[]') into v_rows from (
        select t.date, t.number, lf.name from_loc, lt.name to_loc, initcap(replace(t.status,'_',' ')) status, jsonb_array_length(coalesce(t.lines,'[]')) items,
          (select coalesce(sum((e->>'qty')::numeric),0) from jsonb_array_elements(coalesce(t.lines,'[]')) e) qty
        from pos_transfers t left join pos_locations lf on lf.id=t.from_loc left join pos_locations lt on lt.id=t.to_loc
        where t.date between p_from and p_to and (t.from_loc=any(locs) or t.to_loc=any(locs))) x;
    else
      select coalesce(jsonb_agg(to_jsonb(x) order by x.date desc, x.number),'[]') into v_rows from (
        select t.date, t.number, lf.name from_loc, lt.name to_loc, initcap(replace(t.status,'_',' ')) status, e->>'name' item, e->>'sku' sku, (e->>'qty')::numeric qty
        from pos_transfers t cross join jsonb_array_elements(coalesce(t.lines,'[]')) e left join pos_locations lf on lf.id=t.from_loc left join pos_locations lt on lt.id=t.to_loc
        where t.date between p_from and p_to and (t.from_loc=any(locs) or t.to_loc=any(locs)) limit 10000) x;
    end if;

  elsif p_kind in ('receivable_summary','receivable_details') then
    cols := case when p_kind='receivable_summary' then '[["customer","Customer Name","text","Customer"],["current","Current","money","Reports"],["d1_15","1-15 Days","money","Reports"],["d16_30","16-30 Days","money","Reports"],["d31_45","31-45 Days","money","Reports"],["d45","> 45 Days","money","Reports"],["total","Total","money","Reports"]]'
      else '[["date","Date","date","Reports"],["number","Transaction#","text","Reports"],["type","Type","text","Reports"],["status","Status","text","Reports"],["customer","Customer Name","text","Customer"],["due_date","Due Date","date","Reports"],["age","Age (days)","int","Reports"],["amount","Amount","money","Reports"],["balance","Balance Due","money","Reports"]]' end;
    if p_kind='receivable_summary' then
      select coalesce(jsonb_agg(to_jsonb(x) order by x.total desc),'[]') into v_rows from (
        select coalesce(customer_name,'Walk-in Customer') customer,
          sum(balance) filter (where coalesce(due_date,date) >= current_date) current,
          sum(balance) filter (where current_date-coalesce(due_date,date) between 1 and 15) d1_15,
          sum(balance) filter (where current_date-coalesce(due_date,date) between 16 and 30) d16_30,
          sum(balance) filter (where current_date-coalesce(due_date,date) between 31 and 45) d31_45,
          sum(balance) filter (where current_date-coalesce(due_date,date) > 45) d45, sum(balance) total
        from pos_invoices where balance>0.009 and status not in ('void','draft') and location_id=any(locs) and date<=p_to group by 1) x;
    else
      select coalesce(jsonb_agg(to_jsonb(x) order by x.date desc),'[]') into v_rows from (
        select date, number, 'Invoice' type, initcap(replace(status,'_',' ')) status, coalesce(customer_name,'Walk-in Customer') customer, due_date, greatest(current_date-coalesce(due_date,date),0) age, total amount, balance
        from pos_invoices where balance>0.009 and status not in ('void','draft') and location_id=any(locs) and date<=p_to limit 5000) x;
    end if;

  elsif p_kind in ('vendor_balance','bill_details','po_details','po_by_vendor','active_pos','receives_history') then
    if p_kind='vendor_balance' then
      cols := '[["vendor","Vendor Name","text","Reports"],["billed","Billed Amount","money","Reports"],["paid","Amount Paid","money","Reports"],["balance","Closing Balance","money","Reports"]]';
      select coalesce(jsonb_agg(to_jsonb(x) order by x.balance desc nulls last),'[]') into v_rows from (
        select v.name vendor, coalesce((select sum(total) from pos_docs d where d.kind='bill' and d.party_id=v.id and d.date<=p_to),0) billed,
          coalesce((select sum(total) from pos_docs d where d.kind='payment_made' and d.party_id=v.id and d.date<=p_to),0) paid, coalesce(v.payables,0) balance from pos_vendors v) x;
    else
      cols := case when p_kind='po_by_vendor' then '[["vendor","Vendor Name","text","Reports"],["count","Purchase Orders","int","Reports"],["amount","Amount","money","Reports"]]'
        else '[["date","Date","date","Reports"],["number","Number","text","Reports"],["vendor","Vendor Name","text","Reports"],["status","Status","text","Reports"],["ref","Reference#","text","Reports",true],["due_date","Due Date","date","Reports",true],["amount","Amount","money","Reports"]]' end;
      if p_kind='po_by_vendor' then
        select coalesce(jsonb_agg(to_jsonb(x) order by x.amount desc),'[]') into v_rows from (
          select coalesce(party_name,'—') vendor, count(*) count, sum(total) amount from pos_docs where kind='po' and date between p_from and p_to group by 1) x;
      else
        select coalesce(jsonb_agg(to_jsonb(x) order by x.date desc),'[]') into v_rows from (
          select date, number, coalesce(party_name,'—') vendor, initcap(replace(coalesce(status,''),'_',' ')) status, ref, due_date, total amount from pos_docs
          where kind = case p_kind when 'bill_details' then 'bill' when 'receives_history' then 'receive' else 'po' end and date between p_from and p_to
            and (p_kind<>'active_pos' or coalesce(status,'') not in ('closed','cancelled','billed','received','void')) limit 5000) x;
      end if;
    end if;

  elsif p_kind='wa_notifications' then
    cols := '[["date","Date","date","Reports"],["number","Invoice#","text","Reports"],["customer","Customer","text","Customer"],["location","Location","text","Location"],["wa_status","WhatsApp Status","text","Reports"],["wa_at","Sent At","datetime","Reports"]]';
    select coalesce(jsonb_agg(to_jsonb(x) order by x.date desc),'[]') into v_rows from (
      select i.date, i.number, coalesce(i.customer_name,'Walk-in Customer') customer, l.name location, coalesce(i.wa_status,'—') wa_status, i.wa_at
      from pos_invoices i join pos_locations l on l.id=i.location_id where i.date between p_from and p_to and i.location_id=any(locs) and i.status not in ('void','draft') limit 5000) x;

  else
    return pos_report(p_kind, p_from, p_to, p_loc, p_opts);
  end if;

  if not pos_protected() then
    v_rows := (select coalesce(jsonb_agg(x - 'cost' - 'profit' - 'margin_pct' || case when x ? 'phone' then jsonb_build_object('phone',pos_mask_phone(x->>'phone')) else '{}'::jsonb end),'[]') from jsonb_array_elements(v_rows) x);
    cols := (select coalesce(jsonb_agg(c),'[]') from jsonb_array_elements(cols) c where c->>0 not in ('cost','profit','margin_pct'));
  end if;
  return jsonb_build_object('kind',p_kind,'columns',cols,'rows',v_rows,'from',p_from,'to',p_to);
end $$;
grant execute on function public.pos_report2(text,date,date,bigint,jsonb) to authenticated;
