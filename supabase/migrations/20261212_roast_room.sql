-- Roast Room (already applied to production as roast_room + roast_room_full_months).
-- Seats and brains are filled by calling the roast-room function with {"action":"seed"} and the cron key.
create table if not exists public.roast_seats(
  key text primary key, name text not null, short text not null, pillar text not null, question text not null, dimension text not null, color text, sort int default 0);
create table if not exists public.roast_brains(
  key text primary key references public.roast_seats(key) on delete cascade, agent text not null, brain text not null, quotes text not null, source_commit text, updated_at timestamptz default now());
create table if not exists public.roast_sessions(
  id bigint generated always as identity primary key, created_by uuid, created_at timestamptz not null default now(), updated_at timestamptz not null default now(), finished_at timestamptz,
  question text not null, mode text not null default 'quick' check (mode in ('quick','full')), status text not null default 'setup' check (status in ('setup','confirm','running','done','error')), stage text not null default 'setup',
  title text, seats text[] not null default '{}', facts jsonb, setup jsonb, answers jsonb, cruxes jsonb, draft jsonb, scores jsonb, verdict jsonb, error text, model text, tokens_in bigint not null default 0, tokens_out bigint not null default 0);
create table if not exists public.roast_cards(
  id bigint generated always as identity primary key, session_id bigint not null references public.roast_sessions(id) on delete cascade, round int not null, seat text not null, card jsonb not null, created_at timestamptz not null default now(), unique(session_id, round, seat));
create index if not exists roast_sessions_created on public.roast_sessions(created_at desc);
alter table public.roast_seats enable row level security;
alter table public.roast_brains enable row level security;
alter table public.roast_sessions enable row level security;
alter table public.roast_cards enable row level security;
drop policy if exists roast_seats_read on public.roast_seats;
create policy roast_seats_read on public.roast_seats for select to authenticated using (is_active() and is_manager());
drop policy if exists roast_sessions_read on public.roast_sessions;
create policy roast_sessions_read on public.roast_sessions for select to authenticated using (is_active() and is_manager());
drop policy if exists roast_cards_read on public.roast_cards;
create policy roast_cards_read on public.roast_cards for select to authenticated using (is_active() and is_manager());
revoke all on public.roast_seats, public.roast_brains, public.roast_sessions, public.roast_cards from anon;
revoke insert, update, delete, truncate on public.roast_seats, public.roast_sessions, public.roast_cards from authenticated;
revoke all on public.roast_brains from authenticated;

create or replace function public.roast_add_tokens(sid bigint, ti bigint, tout bigint) returns void language sql security definer set search_path to 'public' as
$$ update public.roast_sessions set tokens_in=tokens_in+ti, tokens_out=tokens_out+tout, updated_at=now() where id=sid $$;

-- Business facts for the advisors. Starts on the 1st of a month so every month shown is complete (except the current one).
create or replace function public.roast_context() returns jsonb language sql stable security definer set search_path to 'public' as $$
with w as (select (now() at time zone 'Asia/Kolkata')::date as today, (date_trunc('month', now() at time zone 'Asia/Kolkata') - interval '13 months')::date as d0)
select jsonb_build_object(
 'today', (select today from w),
 'online_by_month', (select jsonb_agg(x order by x.month) from (select to_char(day,'YYYY-MM') as month, count(*) as days, sum(orders) as orders, round(sum(net_sales)) as net_sales, round(sum(refunds)) as refunds from shop_daily where day >= (select d0 from w) group by 1 having sum(orders)>0) x),
 'stores_by_month', (select jsonb_agg(x order by x.store, x.month) from (select l.name as store, to_char(i.date,'YYYY-MM') as month, count(*) as bills, round(sum(i.total)) as sales, count(distinct i.date) as selling_days from pos_invoices i join pos_locations l on l.id=i.location_id where i.voided_at is null and i.status='paid' and i.date >= (select d0 from w) group by 1,2) x),
 'stores_last_bill', (select jsonb_agg(x) from (select l.name as store, max(i.date) as last_bill from pos_invoices i join pos_locations l on l.id=i.location_id where i.voided_at is null and i.status='paid' group by 1) x),
 'meta_ads_by_month', (select jsonb_agg(x order by x.month) from (select to_char(day,'YYYY-MM') as month, count(distinct day) as days, round(sum(spend)) as spend, sum(purchases) as purchases, round(sum(revenue)) as revenue, round((sum(revenue)/nullif(sum(spend),0))::numeric,2) as roas from ad_daily group by 1) x),
 'online_target', (select jsonb_agg(jsonb_build_object('month',month,'target',target)) from shop_targets where month >= to_char((select today from w),'YYYY-MM')),
 'store_targets', (select jsonb_agg(jsonb_build_object('store',s.name,'month',t.month,'target',t.sales)) from store_targets t join stores s on s.id=t.store_id where t.month >= to_char((select today from w),'YYYY-MM')),
 'active_team_members', (select count(*) from profiles where active),
 'house_rules', (select value::jsonb from app_settings where key='agent_rules')) $$;
revoke all on function public.roast_context() from public, anon, authenticated;
revoke all on function public.roast_add_tokens(bigint,bigint,bigint) from public, anon, authenticated;
grant execute on function public.roast_context() to service_role;
grant execute on function public.roast_add_tokens(bigint,bigint,bigint) to service_role;
insert into public.app_settings(key,value) values('roast_model','gpt-6.1-terra') on conflict(key) do nothing;
