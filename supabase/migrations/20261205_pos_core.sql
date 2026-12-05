-- ===== Putchi Stores POS (Zoho POS replica) : core schema =====
create table if not exists public.pos_settings (key text primary key, value jsonb not null default '{}'::jsonb, updated_at timestamptz default now());
create table if not exists public.pos_locations (id bigserial primary key, name text not null, type text not null default 'business' check (type in ('business','storage')), parent_id bigint references public.pos_locations(id), store_id bigint references public.stores(id) on delete set null, city text, address text, phone text, email text, gstin text, state text default 'Tamil Nadu', state_code text default '33', web_ref text, is_default boolean not null default false, active boolean not null default true, created_at timestamptz default now());
create table if not exists public.pos_register_profiles (id bigserial primary key, name text not null, config jsonb not null default '{}'::jsonb, created_at timestamptz default now());
create table if not exists public.pos_registers (id bigserial primary key, name text not null, location_id bigint not null references public.pos_locations(id), device_id text, device_name text, profile_id bigint references public.pos_register_profiles(id) on delete set null, status text not null default 'pending' check (status in ('active','pending','inactive')), logged_in_user uuid, last_seen timestamptz, num_block jsonb, created_at timestamptz default now());
create table if not exists public.pos_tenders (id bigserial primary key, name text not null, processing text not null default 'Manual Entry', mode text not null default 'cash', sort int not null default 0, active boolean not null default true);
create table if not exists public.pos_series (id bigserial primary key, name text not null, doc_type text not null, location_id bigint references public.pos_locations(id) on delete cascade, prefix text not null default '', use_fy boolean not null default false, fy_sep text not null default '-', pad int not null default 3, next_no bigint not null default 1, fy text, active boolean not null default true, unique (doc_type, location_id));
create table if not exists public.pos_categories (id bigserial primary key, name text not null, parent_id bigint references public.pos_categories(id) on delete set null, image text, sort int default 0, created_at timestamptz default now());
create table if not exists public.pos_item_groups (id bigserial primary key, name text not null, attributes jsonb not null default '[]'::jsonb, category_id bigint references public.pos_categories(id) on delete set null, brand text, manufacturer text, hsn text, unit text default 'pcs', tax_pref text default 'Taxable', intra_tax numeric default 5, inter_tax numeric default 5, description text, images text[] default '{}', returnable boolean default true, item_type text default 'inventory', shopify_product_id text, created_at timestamptz default now(), unique(name));
create table if not exists public.pos_items (id bigserial primary key, group_id bigint references public.pos_item_groups(id) on delete set null, name text not null, sku text unique, ean text, upc text, isbn text, mpn text,
  attr1_name text, attr1 text, attr2_name text, attr2 text, attr3_name text, attr3 text,
  rate numeric not null default 0, mrp numeric, purchase_rate numeric default 0, hsn text, unit text default 'pcs', tax_pref text default 'Taxable', intra_tax numeric default 5, inter_tax numeric default 5,
  allowed_discount numeric not null default 100, restrict_price boolean not null default false, weigh boolean not null default false, qty_first boolean not null default false, returnable boolean not null default true,
  reorder_level numeric, status text not null default 'active' check (status in ('active','inactive','confirmation_pending')), shopify_variant_id text, category_id bigint references public.pos_categories(id) on delete set null,
  brand text, manufacturer text, image text, images text[] default '{}', item_type text not null default 'inventory', track_inventory boolean not null default true, description text, flags text[] default '{}', preferred_vendor text,
  created_by uuid, created_at timestamptz default now(), updated_at timestamptz default now());
create index if not exists pos_items_group on public.pos_items(group_id);
create index if not exists pos_items_ean on public.pos_items(ean);
create index if not exists pos_items_name on public.pos_items using gin (to_tsvector('simple', name));
create index if not exists pos_items_shopify on public.pos_items(shopify_variant_id);
create table if not exists public.pos_stock (item_id bigint references public.pos_items(id) on delete cascade, location_id bigint references public.pos_locations(id) on delete cascade, on_hand numeric not null default 0, committed numeric not null default 0, opening numeric default 0, updated_at timestamptz default now(), primary key (item_id, location_id));
create table if not exists public.pos_stock_ledger (id bigserial primary key, item_id bigint references public.pos_items(id) on delete cascade, location_id bigint references public.pos_locations(id) on delete cascade, delta numeric not null, balance numeric, ref_type text, ref_id bigint, ref_no text, note text, user_id uuid, created_at timestamptz default now());
create index if not exists pos_ledger_item on public.pos_stock_ledger(item_id, created_at desc);
create table if not exists public.pos_adjustments (id bigserial primary key, number text, date date not null default current_date, location_id bigint references public.pos_locations(id), mode text not null default 'quantity', reason text, description text, status text not null default 'draft', ref_no text, lines jsonb not null default '[]', created_by uuid, created_at timestamptz default now(), updated_by uuid, updated_at timestamptz default now());
create table if not exists public.pos_transfers (id bigserial primary key, number text, date date not null default current_date, from_loc bigint references public.pos_locations(id), to_loc bigint references public.pos_locations(id), reason text, status text not null default 'draft' check (status in ('draft','in_transit','transferred','void')), lines jsonb not null default '[]', created_by uuid, created_at timestamptz default now(), initiated_at timestamptz, received_at timestamptz);
alter table public.store_customers add column if not exists email text, add column if not exists company text, add column if not exists gst_treatment text default 'Consumer', add column if not exists gstin text, add column if not exists state text, add column if not exists work_phone text, add column if not exists credits numeric not null default 0;
alter table public.loyalty_ledger add column if not exists pos_invoice_id bigint;
create table if not exists public.pos_sessions (id bigserial primary key, number text, register_id bigint references public.pos_registers(id), location_id bigint references public.pos_locations(id), opened_by uuid, opened_at timestamptz default now(), opening_float numeric not null default 0, prev_close numeric default 0, closed_by uuid, closed_at timestamptz, counted_cash numeric, expected_cash numeric, discrepancy numeric, status text not null default 'open', note text, comments jsonb default '[]');
create unique index if not exists pos_sessions_open on public.pos_sessions(register_id) where status='open';
create table if not exists public.pos_cash_moves (id bigserial primary key, session_id bigint references public.pos_sessions(id) on delete cascade, kind text not null check (kind in ('in','out')), amount numeric not null, reason text, user_id uuid, created_at timestamptz default now());
create table if not exists public.pos_invoices (id bigserial primary key, number text, client_uuid text unique, date date not null default (now() at time zone 'Asia/Kolkata')::date, due_date date, location_id bigint references public.pos_locations(id), register_id bigint references public.pos_registers(id), session_id bigint references public.pos_sessions(id),
  customer_id bigint references public.store_customers(id) on delete set null, customer_name text, customer_phone text, salesperson_id uuid, salesperson_name text, status text not null default 'paid', terms text default 'Due on Receipt',
  sub_total numeric default 0, line_discount numeric default 0, bill_discount numeric default 0, cgst numeric default 0, sgst numeric default 0, igst numeric default 0, adjustment numeric default 0, total numeric default 0, paid numeric default 0, balance numeric default 0,
  inter_state boolean default false, notes text, pts_earned int default 0, pts_redeemed int default 0, pts_value numeric default 0, credits_applied numeric default 0, token text unique, order_id bigint, offline boolean default false, ref text,
  created_by uuid, created_at timestamptz default now(), voided_at timestamptz, voided_by uuid, items_count numeric default 0);
create index if not exists pos_inv_loc_date on public.pos_invoices(location_id, date desc);
create index if not exists pos_inv_cust on public.pos_invoices(customer_id);
create table if not exists public.pos_invoice_lines (id bigserial primary key, invoice_id bigint not null references public.pos_invoices(id) on delete cascade, item_id bigint references public.pos_items(id) on delete set null, sku text, name text, variant text, hsn text, qty numeric not null, rate numeric not null, disc_pct numeric default 0, amount numeric, taxable numeric, gst_pct numeric default 0, cgst numeric default 0, sgst numeric default 0, igst numeric default 0, cost numeric default 0, returned_qty numeric default 0, category_id bigint);
create index if not exists pos_lines_inv on public.pos_invoice_lines(invoice_id);
create index if not exists pos_lines_item on public.pos_invoice_lines(item_id);
create table if not exists public.pos_payments (id bigserial primary key, number text, invoice_id bigint references public.pos_invoices(id) on delete cascade, customer_id bigint, location_id bigint, session_id bigint, register_id bigint, tender text, mode text, amount numeric not null, unused numeric default 0, reference text, kind text not null default 'received', status text not null default 'ok', date date default (now() at time zone 'Asia/Kolkata')::date, created_by uuid, created_at timestamptz default now());
create index if not exists pos_pay_session on public.pos_payments(session_id);
create table if not exists public.pos_returns (id bigserial primary key, number text, invoice_id bigint references public.pos_invoices(id), location_id bigint, customer_id bigint, customer_name text, date date default (now() at time zone 'Asia/Kolkata')::date, status text default 'approved', receive_status text default 'received', refund_status text default 'refunded', lines jsonb not null default '[]', qty numeric default 0, amount numeric default 0, refund_mode text, credit_note_id bigint, session_id bigint, reason text, created_by uuid, created_at timestamptz default now());
create table if not exists public.pos_credit_notes (id bigserial primary key, number text, location_id bigint, customer_id bigint, customer_name text, invoice_ids bigint[] default '{}', ref text, date date default (now() at time zone 'Asia/Kolkata')::date, status text default 'open', amount numeric default 0, balance numeric default 0, lines jsonb default '[]', return_id bigint, created_by uuid, created_at timestamptz default now());
create table if not exists public.pos_credit_apps (id bigserial primary key, credit_note_id bigint references public.pos_credit_notes(id) on delete cascade, invoice_id bigint references public.pos_invoices(id) on delete cascade, amount numeric not null, created_at timestamptz default now());
create table if not exists public.pos_docs (id bigserial primary key, kind text not null, number text, date date default (now() at time zone 'Asia/Kolkata')::date, due_date date, location_id bigint, party_id bigint, party_name text, ref text, status text default 'draft', lines jsonb default '[]', total numeric default 0, flags jsonb default '{}', meta jsonb default '{}', notes text, created_by uuid, created_at timestamptz default now(), updated_at timestamptz default now());
create index if not exists pos_docs_kind on public.pos_docs(kind, date desc);
create table if not exists public.pos_vendors (id bigserial primary key, name text not null, company text, email text, phone text, gstin text, address text, payables numeric default 0, created_at timestamptz default now());
create table if not exists public.pos_conflicts (id bigserial primary key, number text, date date, kind text default 'Duplicate Invoice Number', invoice_id bigint, order_number text, customer text, status text default 'open', due_date date, amount numeric, created_at timestamptz default now());
create table if not exists public.pos_loyalty (id bigserial primary key, name text not null, description text, start_date date, end_date date, redeem_start date, redeem_end date, single boolean default false, slabs jsonb not null default '[]', pt_value numeric not null default 0.5, min_redeem int not null default 100, status text default 'active', created_at timestamptz default now());
create table if not exists public.pos_import_jobs (id bigserial primary key, kind text not null, file_name text, mapping jsonb, options jsonb, status text default 'running', total int default 0, ok int default 0, skipped int default 0, errors int default 0, error_rows jsonb default '[]', created_by uuid, created_at timestamptz default now(), finished_at timestamptz);
create table if not exists public.pos_audit (id bigserial primary key, user_id uuid, action text, entity text, entity_id text, detail jsonb, created_at timestamptz default now());
create table if not exists public.pos_held (id bigserial primary key, register_id bigint, user_id uuid, label text, data jsonb, created_at timestamptz default now());
create table if not exists public.pos_views (id bigserial primary key, page text, name text, filters jsonb, user_id uuid, created_at timestamptz default now());

-- ===== access helpers =====
create or replace function public.pos_store_ids() returns bigint[] language sql stable security definer set search_path to 'public' as $$
  select coalesce(array_agg(distinct sid),'{}') from (select store_id sid from store_staff where user_id=auth.uid() union select id from stores where manager_id=auth.uid()) x $$;
create or replace function public.pos_role() returns text language sql stable security definer set search_path to 'public' as $$
  select case when not public.is_active() then null
    when public.is_manager() then 'admin'
    when exists(select 1 from stores where manager_id=auth.uid()) or exists(select 1 from store_staff where user_id=auth.uid() and role='manager') then 'manager'
    when exists(select 1 from store_staff where user_id=auth.uid() and role='viewer') and not exists(select 1 from store_staff where user_id=auth.uid() and role<>'viewer') then 'viewer'
    when exists(select 1 from store_staff where user_id=auth.uid()) or public.has_module('store') or public.has_module('pos') then 'staff'
    else null end $$;
create or replace function public.pos_loc_ok(loc bigint) returns boolean language sql stable security definer set search_path to 'public' as $$
  select case when public.pos_role() in ('admin','viewer') then true when public.pos_role() is null then false
    else exists(select 1 from pos_locations l where l.id=loc and (l.store_id = any(public.pos_store_ids()) or l.parent_id in (select id from pos_locations where store_id = any(public.pos_store_ids())))) end $$;
create or replace function public.pos_can() returns boolean language sql stable security definer set search_path to 'public' as $$ select public.pos_role() is not null $$;
create or replace function public.pos_write() returns boolean language sql stable security definer set search_path to 'public' as $$ select public.pos_role() in ('admin','manager','staff') $$;

do $$ declare t text; begin
  foreach t in array array['pos_settings','pos_locations','pos_register_profiles','pos_registers','pos_tenders','pos_series','pos_categories','pos_item_groups','pos_items','pos_stock','pos_stock_ledger','pos_adjustments','pos_transfers','pos_sessions','pos_cash_moves','pos_invoices','pos_invoice_lines','pos_payments','pos_returns','pos_credit_notes','pos_credit_apps','pos_docs','pos_vendors','pos_conflicts','pos_loyalty','pos_import_jobs','pos_audit','pos_held','pos_views'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists r on public.%I', t);
    execute format('drop policy if exists w on public.%I', t);
  end loop;
end $$;
-- catalogue + config: everyone in POS reads; admins write (items: managers too)
create policy r on public.pos_settings for select to authenticated using (public.pos_can());
create policy w on public.pos_settings for all to authenticated using (public.is_manager()) with check (public.is_manager());
create policy r on public.pos_locations for select to authenticated using (public.pos_can());
create policy w on public.pos_locations for all to authenticated using (public.is_manager()) with check (public.is_manager());
create policy r on public.pos_register_profiles for select to authenticated using (public.pos_can());
create policy w on public.pos_register_profiles for all to authenticated using (public.is_manager()) with check (public.is_manager());
create policy r on public.pos_registers for select to authenticated using (public.pos_can());
create policy w on public.pos_registers for all to authenticated using (public.pos_role() in ('admin','manager')) with check (public.pos_role() in ('admin','manager'));
create policy r on public.pos_tenders for select to authenticated using (public.pos_can());
create policy w on public.pos_tenders for all to authenticated using (public.is_manager()) with check (public.is_manager());
create policy r on public.pos_series for select to authenticated using (public.pos_can());
create policy w on public.pos_series for all to authenticated using (public.is_manager()) with check (public.is_manager());
create policy r on public.pos_categories for select to authenticated using (public.pos_can());
create policy w on public.pos_categories for all to authenticated using (public.pos_role() in ('admin','manager')) with check (public.pos_role() in ('admin','manager'));
create policy r on public.pos_item_groups for select to authenticated using (public.pos_can());
create policy w on public.pos_item_groups for all to authenticated using (public.pos_role() in ('admin','manager')) with check (public.pos_role() in ('admin','manager'));
create policy r on public.pos_items for select to authenticated using (public.pos_can());
create policy w on public.pos_items for all to authenticated using (public.pos_role() in ('admin','manager')) with check (public.pos_role() in ('admin','manager'));
create policy r on public.pos_loyalty for select to authenticated using (public.pos_can());
create policy w on public.pos_loyalty for all to authenticated using (public.is_manager()) with check (public.is_manager());
create policy r on public.pos_vendors for select to authenticated using (public.pos_can());
create policy w on public.pos_vendors for all to authenticated using (public.pos_role() in ('admin','manager')) with check (public.pos_role() in ('admin','manager'));
create policy r on public.pos_views for select to authenticated using (public.pos_can());
create policy w on public.pos_views for all to authenticated using (user_id=auth.uid()) with check (user_id=auth.uid());
-- location-scoped records: read by location; writes through RPCs (security definer)
create policy r on public.pos_stock for select to authenticated using (public.pos_loc_ok(location_id));
create policy r on public.pos_stock_ledger for select to authenticated using (public.pos_loc_ok(location_id));
create policy r on public.pos_adjustments for select to authenticated using (public.pos_loc_ok(location_id));
create policy r on public.pos_transfers for select to authenticated using (public.pos_loc_ok(from_loc) or public.pos_loc_ok(to_loc));
create policy r on public.pos_sessions for select to authenticated using (public.pos_loc_ok(location_id));
create policy w on public.pos_sessions for update to authenticated using (public.pos_loc_ok(location_id) and public.pos_write()) with check (public.pos_loc_ok(location_id));
create policy r on public.pos_cash_moves for select to authenticated using (exists(select 1 from pos_sessions s where s.id=session_id and public.pos_loc_ok(s.location_id)));
create policy r on public.pos_invoices for select to authenticated using (public.pos_loc_ok(location_id));
create policy r on public.pos_invoice_lines for select to authenticated using (exists(select 1 from pos_invoices i where i.id=invoice_id and public.pos_loc_ok(i.location_id)));
create policy r on public.pos_payments for select to authenticated using (public.pos_loc_ok(location_id));
create policy r on public.pos_returns for select to authenticated using (public.pos_loc_ok(location_id));
create policy r on public.pos_credit_notes for select to authenticated using (public.pos_loc_ok(location_id) or location_id is null);
create policy r on public.pos_credit_apps for select to authenticated using (public.pos_can());
create policy r on public.pos_docs for select to authenticated using (location_id is null and public.pos_can() or public.pos_loc_ok(location_id));
create policy w on public.pos_docs for all to authenticated using (public.pos_write() and (location_id is null or public.pos_loc_ok(location_id))) with check (public.pos_write() and (location_id is null or public.pos_loc_ok(location_id)));
create policy r on public.pos_conflicts for select to authenticated using (public.pos_can());
create policy r on public.pos_import_jobs for select to authenticated using (public.pos_can());
create policy r on public.pos_audit for select to authenticated using (public.pos_role() in ('admin','manager','viewer'));
create policy r on public.pos_held for select to authenticated using (public.pos_can());
create policy w on public.pos_held for all to authenticated using (public.pos_write()) with check (public.pos_write());
