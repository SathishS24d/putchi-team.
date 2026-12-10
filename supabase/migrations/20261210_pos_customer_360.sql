-- v13.22: Customer page like Zoho POS, split by store.
-- Customers are stored one row per (store_id, phone). These functions add a store filter,
-- an "all stores" merged list (one row per phone), and one detail call that gathers
-- everything for that phone across the stores the user can see.

-- 1. Comments on a customer (per phone, optionally per store)
create table if not exists public.customer_comments (
  id bigserial primary key,
  phone text not null,
  store_id bigint references public.stores(id) on delete set null,
  user_id uuid default auth.uid(),
  body text not null check (length(trim(body)) > 0),
  created_at timestamptz not null default now()
);
create index if not exists customer_comments_phone on public.customer_comments(phone, created_at desc);
alter table public.customer_comments enable row level security;
drop policy if exists "cc read" on public.customer_comments;
create policy "cc read" on public.customer_comments for select to authenticated using ((select pos_can()));
drop policy if exists "cc add" on public.customer_comments;
create policy "cc add" on public.customer_comments for insert to authenticated with check ((select pos_can()) and user_id = (select auth.uid()));
drop policy if exists "cc delete" on public.customer_comments;
create policy "cc delete" on public.customer_comments for delete to authenticated using (user_id = (select auth.uid()) or (select is_manager()));

-- 2. Customer list with optional store filter (same columns as before)
drop function if exists public.pos_customers(text, integer, integer);
create or replace function public.pos_customers(p_q text default null, p_limit integer default 200, p_offset integer default 0, p_store bigint default null)
 returns setof store_customers language plpgsql stable security definer set search_path to 'public' as $f$
declare prot boolean := pos_protected();
begin
  if not pos_perm('customers.customers','v') and not pos_perm('sales.invoices','c') then return; end if;
  return query select c.id, case when prot then c.phone else pos_mask_phone(c.phone) end, c.name, c.points, c.visits, c.total_spent, c.first_store, c.last_store, c.store_ids, c.first_at, c.last_at, c.note, c.created_at, c.store_id, c.email, c.company, c.gst_treatment, c.gstin, c.state, c.work_phone, c.credits
    from store_customers c
    where (p_store is null or c.store_id = p_store)
      and (p_q is null or p_q='' or c.name ilike '%'||p_q||'%' or c.phone like '%'||p_q||'%' or c.email ilike '%'||p_q||'%')
    order by c.last_at desc nulls last, c.id desc limit p_limit offset p_offset;
end $f$;
grant execute on function public.pos_customers(text, integer, integer, bigint) to authenticated;

-- 3. All-stores list: one row per phone
create or replace function public.pos_customers_merged(p_q text default null, p_limit integer default 2000, p_offset integer default 0)
 returns table(id bigint, phone text, name text, store_ids bigint[], visits bigint, total_spent numeric, points bigint, credits numeric, receivables numeric,
               first_at timestamptz, last_at timestamptz, email text, company text, gst_treatment text, gstin text, work_phone text)
 language plpgsql stable security definer set search_path to 'public' as $f$
begin
  if not pos_perm('customers.customers','v') and not pos_perm('sales.invoices','c') then return; end if;
  return query
  with g as (
    select c.phone ph,
      (array_agg(c.id order by c.last_at desc nulls last, c.id desc))[1] rid,
      (array_agg(c.name order by (c.name is null), c.last_at desc nulls last))[1] nm,
      array_remove(array_agg(distinct c.store_id),null) sids,
      sum(c.visits)::bigint v, sum(c.total_spent) ts, sum(c.points)::bigint pts, sum(c.credits) cr,
      min(c.first_at) fa, max(c.last_at) la,
      max(c.email) em, max(c.company) co, max(c.gst_treatment) gt, max(c.gstin) gs, max(c.work_phone) wp,
      array_agg(c.id) ids
    from store_customers c
    where (p_q is null or p_q='' or c.name ilike '%'||p_q||'%' or c.phone like '%'||p_q||'%' or c.email ilike '%'||p_q||'%')
    group by c.phone)
  select g.rid, pos_mask_phone(g.ph), g.nm, g.sids, g.v, g.ts, g.pts, g.cr,
    coalesce((select sum(i.balance) from pos_invoices i where i.customer_id = any(g.ids) and i.status not in ('void','draft')),0),
    g.fa, g.la, g.em, g.co, g.gt, g.gs, g.wp
  from g order by g.la desc nulls last, g.rid desc limit p_limit offset p_offset;
end $f$;
grant execute on function public.pos_customers_merged(text, integer, integer) to authenticated;

-- 4. Everything about one customer (all stores of that phone, or one store)
create or replace function public.pos_customer_detail_all(p_id bigint, p_store bigint default null)
 returns jsonb language plpgsql stable security definer set search_path to 'public' as $f$
declare ph text; ids bigint[]; all_ids bigint[]; locs bigint[] := pos_loc_ids(); inv_ids bigint[]; zids text[]; res jsonb;
begin
  if not pos_can() then return null; end if;
  select phone into ph from store_customers where id = p_id;
  if ph is null then return null; end if;
  select array_agg(id) into all_ids from store_customers where phone = ph;
  select array_agg(id) into ids from store_customers where phone = ph and (p_store is null or store_id = p_store);
  ids := coalesce(ids, '{}');
  select array_agg(i.id) into inv_ids from pos_invoices i
    left join pos_locations l on l.id = i.location_id
    where i.customer_id = any(ids) and (i.location_id is null or i.location_id = any(locs)) and (p_store is null or l.store_id = p_store);
  inv_ids := coalesce(inv_ids, '{}');
  select array_agg(split_part(m.zoho_id, ':', 1)) into zids from zoho_customer_map m where m.customer_id = any(ids);

  select jsonb_build_object(
    'customer', (select to_jsonb(c) || jsonb_build_object('phone', pos_mask_phone(c.phone)) from store_customers c where c.id = p_id),
    'store_filter', p_store,
    'stores', (select coalesce(jsonb_agg(jsonb_build_object(
        'customer_id', c.id, 'store_id', c.store_id, 'store_name', coalesce(s.name, 'No store yet'),
        'visits', c.visits, 'total_spent', c.total_spent, 'points', c.points, 'credits', c.credits,
        'first_at', c.first_at, 'last_at', c.last_at,
        'receivables', coalesce((select sum(i.balance) from pos_invoices i where i.customer_id = c.id and i.status not in ('void','draft')), 0),
        'bills', (select count(*) from pos_invoices i where i.customer_id = c.id and i.status not in ('void','draft')))
        order by c.total_spent desc), '[]')
      from store_customers c left join stores s on s.id = c.store_id where c.id = any(all_ids)),
    'invoices', (select coalesce(jsonb_agg(to_jsonb(x) order by x.date desc, x.id desc), '[]') from (
        select i.id, i.number, i.date, i.due_date, i.status, i.total, i.balance, i.location_id, i.salesperson_name, i.created_at, i.items_count,
               i.sub_total, i.cgst, i.sgst, i.igst, i.wa_status, i.wa_at,
               (select d.number from pos_docs d where d.id = i.order_id) order_number
        from pos_invoices i where i.id = any(inv_ids) order by i.date desc, i.id desc limit 1000) x),
    'payments', (select coalesce(jsonb_agg(to_jsonb(x) order by x.date desc, x.id desc), '[]') from (
        select p.id, p.number, p.date, p.location_id, p.reference, coalesce(p.mode, p.tender) mode, p.amount, p.unused, p.status, p.kind, p.created_at,
               p.invoice_id, (select i.number from pos_invoices i where i.id = p.invoice_id) invoice_number
        from pos_payments p
        where (p.invoice_id = any(inv_ids) or (p.invoice_id is null and p.customer_id = any(ids)))
          and (p.location_id is null or p.location_id = any(locs))
        order by p.date desc, p.id desc limit 1000) x),
    'credit_notes', (select coalesce(jsonb_agg(to_jsonb(x) order by x.date desc, x.id desc), '[]') from (
        select c.id, c.number, c.date, c.status, c.amount, c.balance, c.location_id, c.created_at
        from pos_credit_notes c left join pos_locations l on l.id = c.location_id
        where (c.customer_id = any(ids) or c.invoice_ids && inv_ids) and (p_store is null or l.store_id = p_store)) x),
    'returns', (select coalesce(jsonb_agg(to_jsonb(x) order by x.date desc, x.id desc), '[]') from (
        select r.id, r.number, r.date, r.status, r.refund_status, r.amount, r.qty, r.location_id, r.created_at,
               (select i.number from pos_invoices i where i.id = r.invoice_id) invoice_number
        from pos_returns r where r.customer_id = any(ids) or r.invoice_id = any(inv_ids)) x),
    'sales_orders', (select coalesce(jsonb_agg(to_jsonb(x) order by x.date desc, x.id desc), '[]') from (
        select d.id, d.number, d.date, d.status, d.total, d.location_id, d.created_at
        from pos_docs d left join pos_locations l on l.id = d.location_id
        where d.kind = 'sales_order' and (d.party_id = any(ids) or (d.meta->>'customer_id') = any(coalesce(zids, '{}')))
          and (p_store is null or l.store_id = p_store)) x),
    'ledger', (select coalesce(jsonb_agg(to_jsonb(g) order by g.created_at desc), '[]') from (
        select ll.points, ll.kind, ll.note, ll.created_at, ll.store_id, ll.expires_at from loyalty_ledger ll
        where ll.customer_id = any(ids) order by ll.created_at desc limit 300) g),
    'comments', (select coalesce(jsonb_agg(jsonb_build_object('id', cc.id, 'body', cc.body, 'created_at', cc.created_at, 'store_id', cc.store_id,
        'by', coalesce((select pr.name from profiles pr where pr.id = cc.user_id), 'Team'), 'mine', cc.user_id = auth.uid()) order by cc.created_at desc), '[]')
      from customer_comments cc where cc.phone = ph and (p_store is null or cc.store_id is null or cc.store_id = p_store)),
    'receivables', (select coalesce(sum(i.balance), 0) from pos_invoices i where i.id = any(inv_ids) and i.status not in ('void','draft')),
    'unused_credits', (select coalesce(sum(c.balance), 0) from pos_credit_notes c where c.customer_id = any(ids) and c.status = 'open')
                    + (select coalesce(sum(p.unused), 0) from pos_payments p where p.customer_id = any(ids)),
    'created_by', (select pr.name from profiles pr join pos_invoices i on i.created_by = pr.id where i.id = any(inv_ids) order by i.created_at limit 1)
  ) into res;
  return res;
end $f$;
grant execute on function public.pos_customer_detail_all(bigint, bigint) to authenticated;

-- 5. Add a comment
create or replace function public.pos_customer_comment_add(p_id bigint, p_body text, p_store bigint default null)
 returns bigint language plpgsql security definer set search_path to 'public' as $f$
declare ph text; nid bigint;
begin
  if not pos_can() then raise exception 'No POS access'; end if;
  select phone into ph from store_customers where id = p_id;
  if ph is null then raise exception 'Customer not found'; end if;
  insert into customer_comments(phone, store_id, user_id, body) values (ph, p_store, auth.uid(), trim(p_body)) returning id into nid;
  return nid;
end $f$;
grant execute on function public.pos_customer_comment_add(bigint, text, bigint) to authenticated;
