-- AI Agents: agents that do the work (listing, marketing, warehouse, head), with an approvals inbox.
-- All writes go through the ai-agents edge function (service role). The app only reads.

create table if not exists public.agent_actions (
  id bigserial primary key,
  agent text not null,                 -- listing | marketing | warehouse | head
  kind text not null,                  -- meta_pause | meta_budget | reorder | dead_stock | images_needed | info
  title text not null,
  detail text,
  payload jsonb not null default '{}'::jsonb,
  owner uuid references public.profiles(id),
  needs_approval boolean not null default true,
  status text not null default 'pending' check (status in ('pending','approved','rejected','running','done','failed','info')),
  result jsonb,
  error text,
  dedupe text,                         -- stops the same proposal being made twice while it is open
  decided_by uuid references public.profiles(id),
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists agent_actions_status_idx on public.agent_actions(status, created_at desc);
create index if not exists agent_actions_owner_idx on public.agent_actions(owner, status);
create unique index if not exists agent_actions_dedupe_open on public.agent_actions(dedupe) where status in ('pending','approved','running');

create table if not exists public.listing_batches (
  id bigserial primary key,
  name text,
  created_by uuid references public.profiles(id),
  status text not null default 'checking',   -- checking | uploading | done | failed
  counts jsonb not null default '{}'::jsonb,
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.listing_items (
  id bigserial primary key,
  batch_id bigint not null references public.listing_batches(id) on delete cascade,
  grp text not null,                          -- one Shopify product = one group (rows with the same title)
  title text,
  sku_list text[] not null default '{}',
  data jsonb not null default '{}'::jsonb,    -- cleaned product + variants + SEO
  issues jsonb not null default '[]'::jsonb,  -- [{level:'block'|'warn', text}]
  status text not null default 'new',         -- blocked | ready | draft | live | failed
  product_id text,
  handle text,
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists listing_items_batch_idx on public.listing_items(batch_id);
create index if not exists listing_items_status_idx on public.listing_items(status);

create table if not exists public.agent_log (
  id bigserial primary key,
  agent text not null,
  kind text not null default 'note',          -- note | brief | error
  text text not null,
  data jsonb,
  created_at timestamptz not null default now()
);
create index if not exists agent_log_idx on public.agent_log(agent, created_at desc);

-- Who each agent works for. Founders/admins can change this in the app.
insert into public.app_settings(key, value, updated_at)
select 'agent_owners', jsonb_build_object(
  'listing',   (select id from public.profiles where active and lower(name) = 'sathish' limit 1),
  'marketing', (select id from public.profiles where active and lower(name) = 'nandhitha' limit 1),
  'warehouse', (select id from public.profiles where active and lower(name) = 'kavithra' limit 1),
  'images',    (select id from public.profiles where active and lower(name) in ('jaychandran','jayachandran') limit 1),
  'video',     (select id from public.profiles where active and lower(name) = 'saran' limit 1)
)::text, now()
on conflict (key) do nothing;

insert into public.app_settings(key, value, updated_at) values
  ('agent_rules', '{"min_margin_pct":40,"ads_min_spend":1500,"ads_pause_roas":1.0,"ads_scale_roas":3.0,"ads_scale_pct":20,"reorder_cover_days":21,"reorder_target_days":45,"reorder_min_units":5,"dead_days":60,"dead_min_stock":10,"auto_publish":true}', now())
on conflict (key) do nothing;

create or replace function public.agent_is_owner() returns boolean
language sql stable security definer set search_path to 'public' as $$
  select exists(
    select 1 from public.app_settings s, jsonb_each_text(s.value::jsonb) e
    where s.key = 'agent_owners' and e.value = auth.uid()::text
  )
$$;

alter table public.agent_actions enable row level security;
alter table public.listing_batches enable row level security;
alter table public.listing_items enable row level security;
alter table public.agent_log enable row level security;

drop policy if exists agent_actions_read on public.agent_actions;
create policy agent_actions_read on public.agent_actions for select
  using (public.is_active() and (public.is_manager() or owner = auth.uid() or public.agent_is_owner() or public.has_module('aiteam')));
drop policy if exists listing_batches_read on public.listing_batches;
create policy listing_batches_read on public.listing_batches for select
  using (public.is_active() and (public.is_manager() or public.agent_is_owner() or public.has_module('aiteam')));
drop policy if exists listing_items_read on public.listing_items;
create policy listing_items_read on public.listing_items for select
  using (public.is_active() and (public.is_manager() or public.agent_is_owner() or public.has_module('aiteam')));
drop policy if exists agent_log_read on public.agent_log;
create policy agent_log_read on public.agent_log for select
  using (public.is_active() and (public.is_manager() or public.agent_is_owner() or public.has_module('aiteam')));

create or replace function public.agents_call(p_body jsonb) returns void
language sql security definer set search_path to 'public' as $$
  select net.http_post(url := 'https://tnnfzwzwpunjpjqtxpbf.supabase.co/functions/v1/ai-agents',
    headers := jsonb_build_object('Content-Type','application/json','x-cron-key',(select value from public.app_secrets where key='cron_key')),
    body := p_body, timeout_milliseconds := 5000);
$$;
revoke all on function public.agents_call(jsonb) from public, anon, authenticated;

-- Schedules (UTC). 03:30 = 9:00 AM IST.
select cron.unschedule(jobname) from cron.job where jobname in ('agents-warehouse','agents-marketing','agents-head','agents-listing-watch');
select cron.schedule('agents-warehouse', '30 3 * * *', $$select public.agents_call('{"action":"warehouse_daily"}'::jsonb)$$);
select cron.schedule('agents-marketing', '40 3 * * *', $$select public.agents_call('{"action":"marketing_daily"}'::jsonb)$$);
select cron.schedule('agents-head', '0 4 * * *', $$select public.agents_call('{"action":"head_daily"}'::jsonb)$$);
select cron.schedule('agents-listing-watch', '*/30 * * * *', $$select public.agents_call('{"action":"listing_watch"}'::jsonb) where exists (select 1 from public.listing_items where status = 'draft')$$);
