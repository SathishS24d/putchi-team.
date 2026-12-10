-- Reports & Export (Zoho POS style): favourites, visits, custom reports, schedules, export logs/templates + Phase-1 report RPC
create table if not exists public.report_definitions(key text primary key, name text not null, category text not null, phase int not null default 2, sort int not null default 0);
create table if not exists public.report_favorites(user_id uuid not null default auth.uid() references public.profiles(id) on delete cascade, report_key text not null, created_at timestamptz not null default now(), primary key(user_id, report_key));
create table if not exists public.report_visits(user_id uuid not null default auth.uid() references public.profiles(id) on delete cascade, report_key text not null, visited_at timestamptz not null default now(), primary key(user_id, report_key));
create table if not exists public.custom_reports(id bigserial primary key, owner uuid not null default auth.uid() references public.profiles(id) on delete cascade, name text not null, description text, folder text, base_key text not null, config jsonb not null default '{}', share_mode text not null default 'me' check (share_mode in ('me','users','all')), share_users uuid[] not null default '{}', share_perm text not null default 'view' check (share_perm in ('view','edit')), created_at timestamptz not null default now(), updated_at timestamptz not null default now());
create table if not exists public.report_schedules(id bigserial primary key, owner uuid not null default auth.uid() references public.profiles(id) on delete cascade, report_key text not null, custom_id bigint references public.custom_reports(id) on delete cascade, report_name text not null, file_name text not null check (length(file_name) between 1 and 180), frequency text not null check (frequency in ('daily','weekly','monthly','yearly')), start_at timestamptz not null, next_run timestamptz not null, period text not null default 'auto', email_users uuid[] not null default '{}', extra_emails text, wa_users uuid[] not null default '{}', format text not null default 'pdf' check (format in ('pdf','csv','xls')), active boolean not null default true, last_run timestamptz, created_at timestamptz not null default now());
create table if not exists public.report_schedule_runs(id bigserial primary key, schedule_id bigint not null references public.report_schedules(id) on delete cascade, ran_at timestamptz not null default now(), status text not null, rows int, file_path text, sent jsonb, error text);
create table if not exists public.export_logs(id bigserial primary key, user_id uuid default auth.uid(), module text not null, filters jsonb, rows int, format text, created_at timestamptz not null default now());
create table if not exists public.export_templates(id bigserial primary key, owner uuid not null default auth.uid() references public.profiles(id) on delete cascade, module text not null, name text not null, columns jsonb not null default '[]', created_at timestamptz not null default now());
create index if not exists report_schedules_next on public.report_schedules(next_run) where active;
create index if not exists pos_inv_date on public.pos_invoices(date);
create index if not exists pos_inv_reg on public.pos_invoices(register_id);
create index if not exists pos_pay_date_loc on public.pos_payments(location_id, date);
create index if not exists pos_cn_date on public.pos_credit_notes(date);
create index if not exists pos_ledger_loc_time on public.pos_stock_ledger(location_id, created_at);

alter table public.report_definitions enable row level security;
alter table public.report_favorites enable row level security;
alter table public.report_visits enable row level security;
alter table public.custom_reports enable row level security;
alter table public.report_schedules enable row level security;
alter table public.report_schedule_runs enable row level security;
alter table public.export_logs enable row level security;
alter table public.export_templates enable row level security;
create policy "rd read" on public.report_definitions for select using ((select is_active()));
create policy "rf own" on public.report_favorites for all using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "rv own" on public.report_visits for all using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "cr read" on public.custom_reports for select using (owner = (select auth.uid()) or share_mode = 'all' or (select auth.uid()) = any(share_users) or (select is_manager()));
create policy "cr add" on public.custom_reports for insert with check (owner = (select auth.uid()) and (select is_active()));
create policy "cr edit" on public.custom_reports for update using (owner = (select auth.uid()) or (share_perm = 'edit' and (share_mode = 'all' or (select auth.uid()) = any(share_users))));
create policy "cr delete" on public.custom_reports for delete using (owner = (select auth.uid()) or (select is_manager()));
create policy "rs own" on public.report_schedules for all using (owner = (select auth.uid()) or (select is_manager())) with check (owner = (select auth.uid()));
create policy "rsr read" on public.report_schedule_runs for select using (exists(select 1 from report_schedules s where s.id = schedule_id and (s.owner = (select auth.uid()) or (select is_manager()))));
create policy "el read" on public.export_logs for select using (user_id = (select auth.uid()) or (select is_manager()));
create policy "el add" on public.export_logs for insert with check (user_id = (select auth.uid()));
create policy "et own" on public.export_templates for all using (owner = (select auth.uid())) with check (owner = (select auth.uid()));

insert into public.report_definitions(key,name,category,phase,sort) values
 ('sales_by_customer','Sales by Customer','Sales',1,1),('sales_by_item','Sales by Item','Sales',1,2),('order_fulfillment_by_item','Order Fulfillment By Item','Sales',2,3),('sales_order_return_history','Sales Order Return History','Sales',2,4),('sales_by_category','Sales by Category','Sales',1,5),('sales_by_salesperson','Sales by Salesperson','Sales',1,6),('sales_by_register','Sales by Register','Sales',1,7),('sessions','Sales by Session','Sales',1,8),('sales_summary','Sales Summary','Sales',1,9),('profit_by_item','Profit By Item','Sales',1,10),
 ('inventory_summary','Inventory Summary','Inventory',1,1),('committed_stock','Committed Stock Details','Inventory',2,2),('inventory_aging','Inventory Aging Summary','Inventory',2,3),('stock_summary','Stock Summary','Inventory',1,4),('adjustment_summary','Inventory Adjustment Summary','Inventory',1,5),('item_movement','Inventory Adjustment Details','Inventory',1,6),('packing_history','Packing History','Inventory',2,7),('shipment_details','Shipment Details','Inventory',2,8),
 ('stock_valuation','Inventory Valuation Summary','Inventory Valuation',1,1),('fifo_lots','FIFO Cost Lot Tracking','Inventory Valuation',2,2),('abc_classification','ABC Classification','Inventory Valuation',1,3),('wac_summary','Weighted Average Cost (Moving Average) Summary','Inventory Valuation',2,4),
 ('sales_by_location','Location Details','Location',1,1),('transfer_summary','Transfer Order Summary','Location',1,2),('transfer_details','Transfer Order Details','Location',1,3),
 ('invoice_details','Invoice Details','Receivables',1,1),('sales_order_details','Sales Order Details','Receivables',2,2),('challan_details','Delivery Challan Details','Receivables',2,3),('receivables','Customer Balance Summary','Receivables',1,4),('receivable_summary','Receivable Summary','Receivables',1,5),('receivable_details','Receivable Details','Receivables',1,6),
 ('payments_received','Payments Received','Payments Received',1,1),('credit_notes','Credit Note Details','Payments Received',1,2),('returns','Refund History','Payments Received',1,3),
 ('vendor_balance','Vendor Balance Summary','Payables',1,1),('bill_details','Bill Details','Payables',1,2),('vendor_credit_details','Vendor Credit Details','Payables',2,3),('payments_made','Payments Made','Payables',2,4),('po_details','Purchase Order Details','Payables',1,5),('po_by_vendor','Purchase Orders by Vendor','Payables',1,6),('payable_summary','Payable Summary','Payables',2,7),('payable_details','Payable Details','Payables',2,8),
 ('active_pos','Active Purchase Orders Report','Purchases',1,1),('purchases_by_item','Purchases by Item','Purchases',1,2),('purchases_by_category','Purchases by Category','Purchases',2,3),('receives_history','Receives History','Purchases',1,4),('billable_expenses','Billable Expense Details','Purchases',2,5),
 ('system_mails','System Mails','Activity',2,1),('sms_notifications','SMS Notifications','Activity',2,2),('wa_notifications','WhatsApp Notifications','Activity',1,3),('im_credits','IM Credits Usage','Activity',2,4),('audit','Activity Logs & Audit Trail','Activity',1,5),('api_usage','API Usage','Activity',2,6),('pending_valuations','Pending Inventory Valuations','Activity',2,7),
 ('wf_date_rules','Scheduled Date Based Workflow Rules','Automation',2,1),('wf_time_actions','Scheduled Time Based Workflow Actions','Automation',2,2)
on conflict (key) do update set name=excluded.name, category=excluded.category, phase=excluded.phase, sort=excluded.sort;
