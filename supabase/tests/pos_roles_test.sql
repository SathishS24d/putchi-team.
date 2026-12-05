-- POS roles test-suite. Runs inside one transaction and always rolls back (raises at the end with the report).
do $$
declare
  out text := ''; r jsonb; ses jsonb; ap bigint; inv jsonb;
  ADMIN uuid := '05758426-d2e4-410c-819a-fa65976721f5';   -- Deepika
  WH    uuid := '473ffb61-c453-4431-9f39-1c77bedab20f';   -- Kavithra (Warehouse Manager)
  STAFF uuid := 'e3fbbbd8-5e02-4897-8aec-f7ec9a361cd2';   -- Stella (Store Staff, Coimbatore)
  MGR   uuid := '6458705a-95e7-4531-ad83-9aa52ea0e7de';   -- Suriya, temporarily made Store Manager of Adyar for this test
  cbe bigint := (select id from pos_locations where name='Putchi Coimbatore Store');
  ady bigint := (select id from pos_locations where name='Putchi Store Adyar');
  item bigint := (select id from pos_items where rate>0 and status='active' order by id limit 1);
  rate numeric := (select rate from pos_items where id=(select id from pos_items where rate>0 and status='active' order by id limit 1));
  reg_c bigint := (select id from pos_registers where location_id=(select id from pos_locations where name='Putchi Coimbatore Store') order by id limit 1);
  reg_a bigint := (select id from pos_registers where location_id=(select id from pos_locations where name='Putchi Store Adyar') order by id limit 1);
  procedure_ok boolean;
  function_res text;
begin
  update pos_user_access set role_id=(select id from pos_roles where key='store_manager') where user_id=MGR;

  -- helper: act as a user
  -- ===== STORE STAFF =====
  perform set_config('request.jwt.claims', json_build_object('sub',STAFF,'role','authenticated')::text, true);
  out := out || E'\nSTAFF role=' || coalesce(pos_access()->>'role','-') || ' locs=' || coalesce((pos_access()->'locs')::text,'-');
  ses := pos_session_open(reg_c, 500, null);
  begin r := pos_checkout(jsonb_build_object('client_uuid','t-s1','location_id',cbe,'register_id',reg_c,'session_id',ses->>'id','customer',jsonb_build_object('phone','9999999911','name','T'),
      'lines',jsonb_build_array(jsonb_build_object('item_id',item,'qty',1,'rate',rate,'disc_pct',5)),'payments',jsonb_build_array(jsonb_build_object('tender','Cash','amount',round(rate*0.95)))));
    out := out || E'\n  PASS 5% discount allowed (' || (r->>'number') || ')'; inv := r;
  exception when others then out := out || E'\n  FAIL 5% discount: ' || sqlerrm; end;
  begin r := pos_checkout(jsonb_build_object('client_uuid','t-s2','location_id',cbe,'register_id',reg_c,'session_id',ses->>'id','customer',jsonb_build_object('phone','9999999911'),
      'lines',jsonb_build_array(jsonb_build_object('item_id',item,'qty',1,'rate',rate,'disc_pct',10)),'payments',jsonb_build_array(jsonb_build_object('tender','Cash','amount',round(rate*0.9)))));
    out := out || E'\n  FAIL 10% discount went through without approval';
  exception when others then out := out || E'\n  ' || case when sqlerrm like 'APPROVAL_REQUIRED:%' then 'PASS 10% discount -> approval required '||sqlerrm else 'FAIL '||sqlerrm end; end;
  begin r := pos_checkout(jsonb_build_object('client_uuid','t-s3','location_id',cbe,'register_id',reg_c,'session_id',ses->>'id','customer',jsonb_build_object('phone','9999999911'),
      'lines',jsonb_build_array(jsonb_build_object('item_id',item,'qty',1,'rate',rate-100,'disc_pct',0)),'payments',jsonb_build_array(jsonb_build_object('tender','Cash','amount',rate-100))));
    out := out || E'\n  FAIL price change allowed';
  exception when others then out := out || E'\n  ' || case when sqlerrm like 'Not allowed%change price%' then 'PASS price change denied' else 'FAIL '||sqlerrm end; end;
  begin r := pos_checkout(jsonb_build_object('client_uuid','t-s4','location_id',cbe,'register_id',reg_c,'session_id',ses->>'id','customer',jsonb_build_object('phone','9999999911'),
      'lines',jsonb_build_array(jsonb_build_object('item_id',item,'qty',1,'rate',rate)),'payments',jsonb_build_array(jsonb_build_object('tender','Credit Sale','amount',rate))));
    out := out || E'\n  FAIL credit sale allowed';
  exception when others then out := out || E'\n  ' || case when sqlerrm like 'Not allowed%credit sale%' then 'PASS credit sale denied' else 'FAIL '||sqlerrm end; end;
  begin r := pos_checkout(jsonb_build_object('client_uuid','t-s5','location_id',ady,'register_id',reg_a,'customer',jsonb_build_object('phone','9999999911'),
      'lines',jsonb_build_array(jsonb_build_object('item_id',item,'qty',1,'rate',rate)),'payments',jsonb_build_array(jsonb_build_object('tender','Cash','amount',rate))));
    out := out || E'\n  FAIL billed at another store';
  exception when others then out := out || E'\n  PASS other store blocked (' || sqlerrm || ')'; end;
  begin perform pos_void_invoice((inv->>'id')::bigint,'test'); out := out || E'\n  FAIL void allowed';
  exception when others then out := out || E'\n  PASS void blocked (' || sqlerrm || ')'; end;
  begin perform pos_adjust(jsonb_build_object('location_id',cbe,'status','adjusted','reason','Stock count','lines',jsonb_build_array(jsonb_build_object('item_id',item,'delta',1)))); out := out || E'\n  FAIL adjustment allowed';
  exception when others then out := out || E'\n  PASS adjustment blocked'; end;
  begin r := pos_report('sales_by_item', current_date, current_date, null, '{}'); out := out || E'\n  PASS report Sales by Item allowed';
  exception when others then out := out || E'\n  FAIL Sales by Item: ' || sqlerrm; end;
  begin r := pos_report('receivables', current_date, current_date, null, '{}'); out := out || E'\n  FAIL receivables report allowed';
  exception when others then out := out || E'\n  PASS receivables report blocked'; end;
  begin perform pos_cash_move((ses->>'id')::bigint,'in',100,'change'); out := out || E'\n  PASS cash-in allowed';
  exception when others then out := out || E'\n  FAIL cash-in: ' || sqlerrm; end;
  begin r := pos_return(jsonb_build_object('invoice_id',inv->>'id','lines',jsonb_build_array(jsonb_build_object('line_id',(select id from pos_invoice_lines where invoice_id=(inv->>'id')::bigint limit 1),'qty',1)),'refund_mode','cash','session_id',ses->>'id'));
    out := out || E'\n  FAIL return without approval';
  exception when others then out := out || E'\n  ' || case when sqlerrm like 'APPROVAL_REQUIRED:%' then 'PASS return -> approval required' else 'FAIL '||sqlerrm end; end;
  r := (select jsonb_agg(jsonb_build_object('id',id,'pr',purchase_rate)) from (select (x->>0)::bigint id, x->>11 purchase_rate from jsonb_array_elements(pos_catalog()->'items') x limit 3) y);
  out := out || E'\n  ' || case when (select bool_and(e->>'pr' is null) from jsonb_array_elements(r) e) then 'PASS cost price hidden' else 'FAIL cost price visible' end;
  out := out || E'\n  ' || case when (select phone from pos_customers(null,1,0)) like 'XXXXXX%' then 'PASS customer phone masked' else 'FAIL phone not masked' end;

  -- approval with a manager PIN: Suriya (store manager) cannot approve at Coimbatore; Deepika (admin) can
  ap := pos_approval_request('checkout','{"item_discount":10}'::jsonb,'{}'::jsonb,cbe,reg_c);
  perform set_config('request.jwt.claims', json_build_object('sub',ADMIN,'role','authenticated')::text, true); perform pos_set_pin('4321');
  perform set_config('request.jwt.claims', json_build_object('sub',MGR,'role','authenticated')::text, true); perform pos_set_pin('1111');
  perform set_config('request.jwt.claims', json_build_object('sub',STAFF,'role','authenticated')::text, true);
  r := pos_approval_pin(ap,'1111'); out := out || E'\n  ' || case when r->>'status'='pending' then 'PASS other-store manager PIN rejected' else 'FAIL other-store manager approved: '||r::text end;
  r := pos_approval_pin(ap,'4321'); out := out || E'\n  ' || case when r->>'status'='approved' then 'PASS admin PIN approved ('||(r->>'approver')||')' else 'FAIL '||r::text end;
  begin r := pos_checkout(jsonb_build_object('client_uuid','t-s6','approval_id',ap,'location_id',cbe,'register_id',reg_c,'session_id',ses->>'id','customer',jsonb_build_object('phone','9999999911'),
      'lines',jsonb_build_array(jsonb_build_object('item_id',item,'qty',1,'rate',rate,'disc_pct',10)),'payments',jsonb_build_array(jsonb_build_object('tender','Cash','amount',round(rate*0.9)))));
    out := out || E'\n  PASS 10% discount billed with approval (' || (r->>'number') || ')';
  exception when others then out := out || E'\n  FAIL approved checkout: ' || sqlerrm; end;
  begin r := pos_checkout(jsonb_build_object('client_uuid','t-s7','approval_id',ap,'location_id',cbe,'register_id',reg_c,'session_id',ses->>'id','customer',jsonb_build_object('phone','9999999911'),
      'lines',jsonb_build_array(jsonb_build_object('item_id',item,'qty',1,'rate',rate,'disc_pct',10)),'payments',jsonb_build_array(jsonb_build_object('tender','Cash','amount',round(rate*0.9)))));
    out := out || E'\n  FAIL approval reused';
  exception when others then out := out || E'\n  PASS approval cannot be reused'; end;

  -- ===== WAREHOUSE MANAGER =====
  perform set_config('request.jwt.claims', json_build_object('sub',WH,'role','authenticated')::text, true);
  out := out || E'\nWAREHOUSE role=' || coalesce(pos_access()->>'role','-');
  begin r := pos_checkout(jsonb_build_object('client_uuid','t-w1','location_id',cbe,'backoffice',true,'customer',jsonb_build_object('phone','9999999911'),
      'lines',jsonb_build_array(jsonb_build_object('item_id',item,'qty',1,'rate',rate)),'payments',jsonb_build_array(jsonb_build_object('tender','Cash','amount',rate))));
    out := out || E'\n  FAIL warehouse could bill';
  exception when others then out := out || E'\n  PASS billing blocked (' || sqlerrm || ')'; end;
  begin r := pos_adjust(jsonb_build_object('location_id',cbe,'status','adjusted','reason','Stock count','lines',jsonb_build_array(jsonb_build_object('item_id',item,'delta',2)))); out := out || E'\n  PASS stock adjustment approved';
  exception when others then out := out || E'\n  FAIL adjustment: ' || sqlerrm; end;
  begin r := pos_transfer_save(jsonb_build_object('from_loc',cbe,'to_loc',ady,'lines',jsonb_build_array(jsonb_build_object('item_id',item,'qty',1)))); out := out || E'\n  PASS transfer order created';
  exception when others then out := out || E'\n  FAIL transfer: ' || sqlerrm; end;
  begin r := pos_report('stock_valuation', current_date, current_date, null, '{}'); out := out || E'\n  PASS inventory valuation report';
  exception when others then out := out || E'\n  FAIL valuation: ' || sqlerrm; end;
  begin r := pos_report('sales_by_customer', current_date, current_date, null, '{}'); out := out || E'\n  FAIL sales report allowed';
  exception when others then out := out || E'\n  PASS sales report blocked'; end;
  begin r := pos_doc_save(jsonb_build_object('kind','po','party_name','Test vendor','lines','[]'::jsonb)); out := out || E'\n  PASS purchase order created';
  exception when others then out := out || E'\n  FAIL PO: ' || sqlerrm; end;

  -- ===== STORE MANAGER (Adyar) =====
  perform set_config('request.jwt.claims', json_build_object('sub',MGR,'role','authenticated')::text, true);
  out := out || E'\nSTORE MANAGER role=' || coalesce(pos_access()->>'role','-') || ' locs=' || coalesce((pos_access()->'locs')::text,'-');
  ses := pos_session_open(reg_a, 0, null);
  begin r := pos_checkout(jsonb_build_object('client_uuid','t-m1','location_id',ady,'register_id',reg_a,'session_id',ses->>'id','customer',jsonb_build_object('phone','9999999911'),
      'lines',jsonb_build_array(jsonb_build_object('item_id',item,'qty',1,'rate',rate,'disc_pct',15)),'payments',jsonb_build_array(jsonb_build_object('tender','Cash','amount',round(rate*0.85)))));
    out := out || E'\n  PASS 15% discount allowed'; inv := r;
  exception when others then out := out || E'\n  FAIL 15%: ' || sqlerrm; end;
  begin r := pos_checkout(jsonb_build_object('client_uuid','t-m2','location_id',ady,'register_id',reg_a,'session_id',ses->>'id','customer',jsonb_build_object('phone','9999999911'),
      'lines',jsonb_build_array(jsonb_build_object('item_id',item,'qty',1,'rate',rate,'disc_pct',20)),'payments',jsonb_build_array(jsonb_build_object('tender','Cash','amount',round(rate*0.8)))));
    out := out || E'\n  FAIL 20% allowed';
  exception when others then out := out || E'\n  ' || case when sqlerrm like 'APPROVAL_REQUIRED:%' then 'PASS 20% discount -> approval required' else 'FAIL '||sqlerrm end; end;
  begin r := pos_return(jsonb_build_object('invoice_id',inv->>'id','lines',jsonb_build_array(jsonb_build_object('line_id',(select id from pos_invoice_lines where invoice_id=(inv->>'id')::bigint limit 1),'qty',1)),'refund_mode','cash','session_id',ses->>'id'));
    out := out || E'\n  PASS return without approval (' || (r->>'return_no') || ')';
  exception when others then out := out || E'\n  FAIL return: ' || sqlerrm; end;
  begin perform pos_adjust(jsonb_build_object('location_id',ady,'status','draft','reason','Stock count','lines',jsonb_build_array(jsonb_build_object('item_id',item,'qty',3)))); out := out || E'\n  PASS draft adjustment created';
  exception when others then out := out || E'\n  FAIL draft adjustment: ' || sqlerrm; end;
  begin perform pos_adjust(jsonb_build_object('location_id',ady,'status','adjusted','reason','Stock count','lines',jsonb_build_array(jsonb_build_object('item_id',item,'qty',3)))); out := out || E'\n  FAIL manager approved adjustment';
  exception when others then out := out || E'\n  PASS approving adjustments blocked'; end;
  begin r := pos_report('sales_summary', current_date, current_date, null, '{}'); out := out || E'\n  PASS sales summary';
  exception when others then out := out || E'\n  FAIL sales summary: ' || sqlerrm; end;
  begin perform pos_user_save(jsonb_build_object('user_id',STAFF,'role_id',(select id from pos_roles where key='admin'),'location_ids','[]'::jsonb)); out := out || E'\n  FAIL manager could change users';
  exception when others then out := out || E'\n  PASS users management blocked'; end;

  -- ===== ADMIN =====
  perform set_config('request.jwt.claims', json_build_object('sub',ADMIN,'role','authenticated')::text, true);
  out := out || E'\nADMIN role=' || coalesce(pos_access()->>'role','-');
  begin r := pos_checkout(jsonb_build_object('client_uuid','t-a1','location_id',ady,'backoffice',true,'customer',jsonb_build_object('phone','9999999911'),
      'lines',jsonb_build_array(jsonb_build_object('item_id',item,'qty',1,'rate',rate-50,'disc_pct',30)),'payments',jsonb_build_array(jsonb_build_object('tender','Credit Sale','amount',100)))); out := out || E'\n  PASS admin: price change + 30% + credit sale';
  exception when others then out := out || E'\n  FAIL admin checkout: ' || sqlerrm; end;
  begin perform pos_role_save(jsonb_build_object('id',(select id from pos_roles where key='admin'),'name','X')); out := out || E'\n  FAIL admin role edited';
  exception when others then out := out || E'\n  PASS Admin role locked'; end;
  out := out || E'\n  ' || case when (select phone from pos_customers(null,1,0)) not like 'XXXXXX%' then 'PASS admin sees full phone' else 'FAIL admin phone masked' end;

  raise exception 'ROLE TESTS (rolled back):%', out;
end $$;
