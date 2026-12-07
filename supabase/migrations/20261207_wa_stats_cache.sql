-- wa_tag_counts / wa_contact_stats read a 10-minute cache instead of scanning all 28k contacts on every login
create table if not exists public.wa_stats_cache(k text primary key, v jsonb not null, at timestamptz not null default now());
alter table public.wa_stats_cache enable row level security;
-- (function bodies as applied live: compute when cache older than 10 minutes, else return cached value)
