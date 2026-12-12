-- AI agents inside PinIn (owner request, 12 Dec 2026)
-- 1. one-line founder notification when a cloud agent changes something, needs approval, or fails
-- 2. 9 PM daily summary   3. approvals watchdog   4. content board + WhatsApp clash guards   5. health check fix
create extension if not exists pg_trgm with schema extensions;

-- ---------- helpers ----------
create or replace function public.agent_label(k text) returns text language sql immutable set search_path to 'public' as $$
  select coalesce((jsonb_build_object(
    'growth_head','🧭 Growth Head','meta_ads','📣 Meta Ads','creators','🤳 Creators','offers','🏷️ Offers','retention','💌 Retention',
    'support','🎧 Support','shopify_store','🛒 Shopify Store','website','⚡ Website','inventory','📦 Inventory','retail_stores','🏪 Retail Stores',
    'content','🎬 Content','collection_sorter','🗂️ Collection Sorter'))->>k, '🤖 '||initcap(replace(coalesce(k,'agent'),'_',' ')));
$$;

create or replace function public.agent_is_cloud(k text) returns boolean language sql stable security definer set search_path to 'public' as $$
  select coalesce((select value::jsonb->'interval_hours' ? k from app_settings where key='agent_health'), false);
$$;

create or replace function public.agent_json_lines(j jsonb) returns text[] language sql immutable set search_path to 'public' as $$
  select coalesce(array_agg(t order by o), '{}') from (
    select o, btrim(regexp_replace(case when jsonb_typeof(e)='object' then coalesce(e->>'what',e->>'change',e->>'error',e->>'note',e->>'action',e::text) else e#>>'{}' end, '\s+', ' ', 'g')) t
    from jsonb_array_elements(case jsonb_typeof(j) when 'array' then j when 'string' then jsonb_build_array(j) else '[]'::jsonb end) with ordinality x(e,o)) y
  where t <> '';
$$;

-- real changes of one run. New runs send results.changes; older runs are filtered by wording.
create or replace function public.agent_changes(p_actions jsonb, p_results jsonb) returns text[] language sql immutable set search_path to 'public' as $$
  select case when p_results ? 'changes' then agent_json_lines(p_results->'changes')
    else (select coalesce(array_agg(x),'{}') from unnest(agent_json_lines(p_actions)) x
          where x !~* '^(read|re-?read|re-?check|retried|check|no |pulled|skipped|listings: nothing|followed|nudged|logged|compared|monday|storefront check|saved 14|live shopify check|inspected|sized|owner (chat|brief)|confirmed|reviewed|measured|task #\d+: no|approved_actions)') end;
$$;

-- why one run failed (null = fine). New runs send results.failed ('' when fine).
create or replace function public.agent_failure(p_agent text, p_actions jsonb, p_results jsonb, p_errors jsonb) returns text language sql stable security definer set search_path to 'public' as $$
  select left(case
    when p_results ? 'failed' then case -- only a real sentence counts; 0, false, none, [] mean "no failure"
      when jsonb_typeof(p_results->'failed')='string' and btrim(p_results->>'failed') ~ '[[:alpha:]]{3}' and btrim(p_results->>'failed') !~* '^(none|null|nil|false|n/?a|no|nothing|no (failures?|errors?|problems?|issues?))\.?$' then btrim(p_results->>'failed')
      when jsonb_typeof(p_results->'failed')='array' then (select x from unnest(agent_json_lines(p_results->'failed')) x where x ~ '[[:alpha:]]{3}' limit 1) end
    when cardinality(agent_changes(p_actions,p_results)) > 0 then null
    else (select x from unnest(agent_json_lines(p_errors)) x
          where x !~* 'not needed'
            and x !~* coalesce((select nullif(value::jsonb->'ignore'->>p_agent,'') from app_settings where key='agent_health'), '^$a')
          limit 1) end, 160);
$$;

create or replace function public.agent_notify_founders(p_title text, p_body text, p_ref text) returns void language sql security definer set search_path to 'public' as $$
  insert into notifications(user_id,title,body,kind,ref)
  select id, left(p_title,140), p_body, 'agent', p_ref from profiles where role='founder' and active;
$$;

-- ---------- 1. notifications ----------
create or replace function public.trg_agent_report_notify() returns trigger language plpgsql security definer set search_path to 'public' as $$
declare ch text[]; f text; code text; line text;
begin
  if not agent_is_cloud(new.agent) then return new; end if;
  ch := agent_changes(new.actions_done, new.results);
  -- Growth Head sends its own morning brief, so no second alert for the same run
  if cardinality(ch) > 0 and new.agent <> 'growth_head' then
    line := coalesce(nullif(btrim(new.results->>'headline'),''), ch[1] || case when cardinality(ch) > 1 then ' (+'||(cardinality(ch)-1)||' more)' else '' end);
    perform agent_notify_founders(agent_label(new.agent)||': '||line, 'Tap to open AI Team', 'ag:'||new.agent);
  end if;
  f := agent_failure(new.agent, new.actions_done, new.results, new.errors);
  if f is not null then
    code := case when f ~* 'n8n|whatsapp|wa_token|template' then 'whatsapp' when f ~* 'meta|adspirer' then 'meta' when f ~* 'shopify' then 'shopify'
                 when f ~* 'psi|pagespeed' then 'pagespeed' when f ~* 'supabase|database' then 'database' else 'other' end;
    -- the same problem is repeated at most once a day, not on every run
    if not exists (select 1 from notifications where kind='agent' and ref='agf:'||new.agent||':'||code and created_at > now()-interval '23 hours') then
      perform agent_notify_founders('⚠️ '||regexp_replace(agent_label(new.agent),'^\S+\s','')||' could not finish: '||f, 'Tap to open AI Team', 'agf:'||new.agent||':'||code);
    end if;
  end if;
  return new;
exception when others then raise warning 'agent notify: %', sqlerrm; return new;
end $$;
drop trigger if exists agent_report_notify on public.agent_reports;
create trigger agent_report_notify after insert on public.agent_reports for each row execute function public.trg_agent_report_notify();

create or replace function public.trg_agent_approval_notify() returns trigger language plpgsql security definer set search_path to 'public' as $$
declare r record;
begin
  for r in select agent, count(*) n, min(title) t from newrows where status='pending' and needs_approval and kind <> 'self_test' group by agent loop
    if agent_is_cloud(r.agent) then
      perform agent_notify_founders(agent_label(r.agent)||' needs your OK: '||case when r.n=1 then r.t else r.n||' items' end, 'Tap to approve or reject in AI Team', 'aga:'||r.agent);
    end if;
  end loop;
  return null;
exception when others then raise warning 'agent approval notify: %', sqlerrm; return null;
end $$;
drop trigger if exists agent_approval_notify on public.agent_actions;
create trigger agent_approval_notify after insert on public.agent_actions referencing new table as newrows for each statement execute function public.trg_agent_approval_notify();

-- result of an approved item (done by the hourly runner). Instant ones show on screen when you tap, so no alert.
create or replace function public.trg_agent_action_result() returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  if new.status = old.status or new.decided_at is null or new.decided_at > now()-interval '2 minutes' or old.status not in ('approved','running') then return new; end if;
  if new.status='done' then
    perform agent_notify_founders('✅ Done: '||new.title, 'You approved this. Tap to open AI Team', 'agr:'||new.id);
  elsif new.status='failed' then
    perform agent_notify_founders('⚠️ Could not do: '||left(new.title,70), coalesce(new.error,'No reason was given')||'. Tap to open AI Team', 'agr:'||new.id);
  end if;
  return new;
exception when others then raise warning 'agent result notify: %', sqlerrm; return new;
end $$;
drop trigger if exists agent_action_result on public.agent_actions;
create trigger agent_action_result after update of status on public.agent_actions for each row execute function public.trg_agent_action_result();

-- ---------- 2. 9 PM summary ----------
create or replace function public.fmt_inr(n numeric) returns text language sql immutable set search_path to 'public' as $$
  select '₹' || case when length(d) <= 3 then d else regexp_replace(left(d,length(d)-3), '(\d)(?=(\d\d)+$)', '\1,', 'g') || ',' || right(d,3) end
  from (select round(coalesce(n,0))::bigint::text d) x;
$$;

create or replace function public.agent_daily_summary(p_send boolean default true) returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare td date := (now() at time zone 'Asia/Kolkata')::date; mon text := to_char(now() at time zone 'Asia/Kolkata','YYYY-MM');
  since timestamptz := now()-interval '24 hours'; b text := ''; quiet text := ''; title text; n_ch int := 0; n_ag int := 0; pend int; k text; ch text[]; sh int; tot numeric; tgt numeric; tdy numeric; ord int; r record; pace numeric;
begin
  pace := extract(day from td) / extract(day from (date_trunc('month',td)+interval '1 month - 1 day'));
  select coalesce(sum(net_sales),0), coalesce(sum(net_sales) filter (where day=td),0), coalesce(sum(orders) filter (where day=td),0) into tot, tdy, ord from shop_daily where to_char(day,'YYYY-MM')=mon and day<=td;
  select target into tgt from shop_targets where month=mon;
  b := 'SALES'||chr(10)||'Online today '||fmt_inr(tdy)||' ('||ord||' orders). Month '||fmt_inr(tot)||coalesce(' of '||fmt_inr(tgt)||' = '||round(100*tot/nullif(tgt,0))||'% (should be '||round(100*pace)||'% by today)','')||chr(10);
  for r in select s.name, t.sales target,
      coalesce((select sum(total) from store_reports x where x.store_id=s.id and x.kind='close' and to_char(x.day,'YYYY-MM')=mon),0) m,
      (select sum(total) from store_reports x where x.store_id=s.id and x.kind='close' and x.day=td) d
    from store_targets t join stores s on s.id=t.store_id where t.month=mon and t.sales>0 order by s.id loop
    b := b||r.name||case when r.d is null then ' (no closing report yet)' else ' today '||fmt_inr(r.d) end||'. Month '||fmt_inr(r.m)||' of '||fmt_inr(r.target)||' = '||round(100*r.m/r.target)||'%'||chr(10);
  end loop;
  b := b||chr(10)||'WHAT THE AGENTS CHANGED'||chr(10);
  for k in select jsonb_object_keys(value::jsonb->'interval_hours') from app_settings where key='agent_health' loop
    select coalesce(array_agg(t order by at),'{}') into ch from (
      select run_at at, unnest(agent_changes(actions_done,results)) t from agent_reports where agent=k and run_at>since
      union all select updated_at, 'Approved item done: '||aa.title from agent_actions aa where aa.agent=k and aa.status='done' and aa.decided_at is not null and aa.kind<>'self_test' and aa.updated_at>since) x;
    if cardinality(ch)=0 then quiet := quiet||case when quiet='' then '' else ', ' end||regexp_replace(agent_label(k),'^\S+\s','');
    else n_ch := n_ch+cardinality(ch); n_ag := n_ag+1;
      b := b||agent_label(k)||chr(10); sh := least(cardinality(ch),6);
      for i in 1..sh loop b := b||'• '||left(ch[i],110)||case when length(ch[i])>110 then '…' else '' end||chr(10); end loop;
      if cardinality(ch)>sh then b := b||'• and '||(cardinality(ch)-sh)||' more'||chr(10); end if;
    end if;
  end loop;
  if quiet<>'' then b := b||'No changes: '||quiet||chr(10); end if;
  select count(*) into pend from agent_actions where status='pending' and needs_approval and kind<>'self_test';
  b := b||chr(10)||'APPROVALS WAITING: '||pend;
  title := '📋 Daily summary: '||n_ch||' changes by '||n_ag||' agents · online '||fmt_inr(tdy)||' · '||pend||' approvals waiting';
  if p_send then perform agent_notify_founders(title, b, 'agd:'||td); end if;
  return jsonb_build_object('title',title,'body',b);
end $$;

-- ---------- 4a. content board: one shared list, no repeated ideas ----------
create or replace function public.trg_reel_no_repeat() returns trigger language plpgsql security definer set search_path to 'public','extensions' as $$
declare m record;
begin
  if new.source not in ('manager','content_agent') or new.title ~* '^\s*(hook bank|story:)' then return new; end if;
  perform pg_advisory_xact_lock(hashtext('social_reels_board'));
  select id,title,source into m from social_reels where created_at > now()-interval '45 days' and title !~* '^\s*(hook bank|story:)'
    and extensions.similarity(lower(title),lower(new.title)) >= 0.45 order by extensions.similarity(lower(title),lower(new.title)) desc limit 1;
  if m.id is not null then
    insert into agent_log(agent,kind,text) values ('content','note','Skipped a repeated content idea: "'||left(new.title,90)||'" is like #'||m.id||' "'||left(m.title,90)||'"');
    return null;
  end if;
  return new;
end $$;
drop trigger if exists reel_no_repeat on public.social_reels;
create trigger reel_no_repeat before insert on public.social_reels for each row execute function public.trg_reel_no_repeat();

-- ---------- 4b. one marketing WhatsApp per customer: never same day, max 1 per 3 days ----------
create table if not exists public.marketing_sends(
  id bigint generated always as identity primary key, phone10 text not null, source text not null, ref text, day date not null default (now() at time zone 'Asia/Kolkata')::date,
  status text not null default 'claimed', created_at timestamptz not null default now(), unique(phone10, day));
alter table public.marketing_sends enable row level security;

create or replace function public.claim_marketing_send(p_phone text, p_source text, p_ref text default null) returns boolean language plpgsql security definer set search_path to 'public' as $$
declare p text := right(regexp_replace(coalesce(p_phone,''),'\D','','g'),10); td date := (now() at time zone 'Asia/Kolkata')::date; n int;
begin
  if length(p) < 10 then return false; end if;
  perform pg_advisory_xact_lock(hashtext('mkt:'||p));
  if exists (select 1 from marketing_sends where phone10=p and (day=td or (status='sent' and day > td-3))) then return false; end if;
  insert into marketing_sends(phone10,source,ref,day) values (p,p_source,p_ref,td) on conflict do nothing;
  get diagnostics n = row_count; return n = 1;
end $$;
create or replace function public.finish_marketing_send(p_phone text, p_source text, p_ok boolean) returns void language plpgsql security definer set search_path to 'public' as $$
declare p text := right(regexp_replace(coalesce(p_phone,''),'\D','','g'),10); td date := (now() at time zone 'Asia/Kolkata')::date;
begin
  if p_ok then update marketing_sends set status='sent' where phone10=p and day=td and source=p_source;
  else delete from marketing_sends where phone10=p and day=td and source=p_source and status='claimed'; end if;
end $$;

-- every marketing template sent from PinIn's WhatsApp is written in the same list
create or replace function public.trg_wa_marketing_ledger() returns trigger language plpgsql security definer set search_path to 'public' as $$
declare ph text;
begin
  if new.direction='out' and new.channel='whatsapp' and new.template_name is not null and coalesce(new.status,'')<>'failed' and new.payload->>'category'='MARKETING' then
    select right(regexp_replace(phone,'\D','','g'),10) into ph from wa_contacts where id=new.contact_id;
    if length(ph)=10 then insert into marketing_sends(phone10,source,ref,status) values (ph,'pinin_whatsapp',new.template_name,'sent') on conflict (phone10,day) do update set status='sent'; end if;
  end if;
  return new;
exception when others then raise warning 'wa ledger: %', sqlerrm; return new;
end $$;
drop trigger if exists wa_marketing_ledger on public.wa_messages;
create trigger wa_marketing_ledger after insert on public.wa_messages for each row execute function public.trg_wa_marketing_ledger();

-- the only send path for the Retention agent: checks hours, STOP and the shared list, then sends
create or replace function public.retention_send(p_phone text, p_template text, p_var_map jsonb default '{}'::jsonb, p_lang text default null) returns text language plpgsql security definer set search_path to 'public' as $$
declare c record; h time := (now() at time zone 'Asia/Kolkata')::time;
begin
  if not exists (select 1 from app_secrets where key='wa_token') then return 'blocked: WhatsApp is not connected'; end if;
  if h < '10:00' or h > '20:30' then return 'blocked: outside 10:00-20:30'; end if;
  if not exists (select 1 from wa_templates where name=p_template and upper(status)='APPROVED' and deleted_at is null) then return 'blocked: template not approved'; end if;
  select id,opted,opted_out_at into c from wa_contacts where phone=wa_norm_phone(p_phone) and channel='whatsapp' limit 1;
  if c.id is null then return 'blocked: contact not in PinIn WhatsApp'; end if;
  if not c.opted or c.opted_out_at is not null then return 'blocked: customer said STOP'; end if;
  if not claim_marketing_send(p_phone,'retention',p_template) then return 'blocked: already messaged in the last 3 days'; end if;
  perform wa_call(jsonb_build_object('action','send_template','contact_id',c.id,'name',p_template,'lang',p_lang,'var_map',p_var_map));
  return 'sent to WhatsApp queue';
end $$;

-- ---------- 3 + 5. health check: no false alarms, and approvals never get stuck ----------
create or replace function public.agent_health_check() returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare
  cfg jsonb := coalesce((select value::jsonb from app_settings where key='agent_health'), '{}'::jsonb);
  k text; hrs numeric; last_run timestamptz; issue text; detail text; st record; out jsonb := '[]'::jsonb; f record; ct_id bigint; a record;
  ist_hour int := extract(hour from now() at time zone 'Asia/Kolkata');
  wa_ok boolean := exists(select 1 from app_secrets where key='wa_token') and exists(select 1 from wa_templates where name = cfg->>'wa_template' and upper(status)='APPROVED' and deleted_at is null);
  send boolean; bell boolean; title text; nm text;
begin
  for k, hrs in select key, value::numeric from jsonb_each_text(cfg->'interval_hours') loop
    issue := null; detail := null; nm := regexp_replace(agent_label(k),'^\S+\s','');
    select max(run_at) into last_run from agent_reports where agent = k;
    if last_run is null or now() - last_run > make_interval(secs => (hrs * 3600 + greatest(3600, hrs * 900))::int) then
      issue := 'missed';
      detail := 'No run since ' || coalesce(to_char(last_run at time zone 'Asia/Kolkata','DD Mon HH24:MI'),'ever') || ' IST (expected every ' || hrs || ' h)';
    elsif (select count(*) from (select * from agent_reports where agent=k order by run_at desc limit 2) r where agent_failure(r.agent,r.actions_done,r.results,r.errors) is not null) = 2 then
      issue := 'failing';
      detail := 'Last 2 runs: ' || (select agent_failure(r.agent,r.actions_done,r.results,r.errors) from agent_reports r where agent=k order by run_at desc limit 1);
    end if;

    select * into st from agent_health_state where agent = k;
    send := false; bell := false;
    if issue is not null and (st.agent is null or st.issue is distinct from issue or st.alerted_at is null or now() - st.alerted_at > make_interval(hours => coalesce((cfg->>'realert_hours')::int,12))) then
      send := true; bell := issue='missed'; -- failed runs already send their own bell alert
      title := '⚠️ ' || nm || (case issue when 'missed' then ' missed its run' else ' failed 2 runs in a row' end);
    elsif issue is null and st.issue is not null then
      send := true; bell := st.issue='missed'; title := '✅ ' || nm || ' is working again'; detail := 'Last run ' || to_char(last_run at time zone 'Asia/Kolkata','DD Mon HH24:MI') || ' IST';
    end if;

    insert into agent_health_state(agent, issue, detail, since, alerted_at, checked_at)
    values (k, issue, detail, case when issue is not null then now() end, case when send then now() end, now())
    on conflict (agent) do update set issue = excluded.issue, detail = excluded.detail, checked_at = now(),
      since = case when excluded.issue is null then null when agent_health_state.issue is distinct from excluded.issue then now() else agent_health_state.since end,
      alerted_at = case when send then now() else agent_health_state.alerted_at end;

    if bell then perform agent_notify_founders(title, detail||'. Tap to open AI Team', 'agh:'||k); end if;
    if send and wa_ok and ist_hour >= coalesce((cfg->>'wa_from_hour')::int,8) and ist_hour < coalesce((cfg->>'wa_to_hour')::int,22) then
      for f in select id, phone from profiles where role='founder' and active and phone is not null loop
        select id into ct_id from wa_contacts where right(regexp_replace(phone,'\D','','g'),10) = right(regexp_replace(f.phone,'\D','','g'),10) order by id limit 1;
        if ct_id is not null then
          perform wa_call(jsonb_build_object('action','send_template','contact_id',ct_id,'name',cfg->>'wa_template','var_map', jsonb_build_object('body', jsonb_build_array(title, detail))));
        end if;
      end loop;
    end if;
    if send then out := out || jsonb_build_object('agent',k,'alert',title,'detail',detail,'whatsapp',wa_ok); end if;
  end loop;

  -- approved more than 80 minutes ago and nobody did it: say so on the card, once
  for a in update agent_actions set error='Not done yet: the hourly agent run has not picked this up. It stays in the queue.' where status='approved' and error is null and updated_at < now()-interval '80 minutes' returning agent_actions.id, agent_actions.title loop
    perform agent_notify_founders('⏳ Approved but not done yet: '||left(a.title,80), 'The hourly run has not picked it up. Tap to open AI Team', 'agr:'||a.id);
  end loop;
  update agent_actions set status='failed', error='The agent stopped halfway. Check the result before you try again.', updated_at=now() where status='running' and updated_at < now()-interval '2 hours';
  return out;
end $$;

update app_settings set value = jsonb_set(value::jsonb,'{ignore}','{"inventory":"n8n|whatsapp","shopify_store":"n8n|whatsapp","content":"n8n|whatsapp|adspirer","website":"n8n|whatsapp","collection_sorter":"n8n|whatsapp"}'::jsonb)::text where key='agent_health';

-- ---------- access ----------
do $$ declare f text; begin
  foreach f in array array['agent_is_cloud(text)','agent_failure(text,jsonb,jsonb,jsonb)','agent_notify_founders(text,text,text)','agent_daily_summary(boolean)','claim_marketing_send(text,text,text)','finish_marketing_send(text,text,boolean)','retention_send(text,text,jsonb,text)','agent_health_check()',
    'trg_agent_report_notify()','trg_agent_approval_notify()','trg_agent_action_result()','trg_reel_no_repeat()','trg_wa_marketing_ledger()'] loop
    execute 'revoke all on function public.'||f||' from public, anon, authenticated'; execute 'grant execute on function public.'||f||' to service_role';
  end loop; end $$;

-- ---------- schedules ----------
select cron.schedule('agents-daily-summary','30 15 * * *','select public.agent_daily_summary(true)'); -- 9:00 PM IST
select cron.alter_job((select jobid from cron.job where jobname='ai-ops-daily'), active := false);      -- only the Growth Head brief stays
select cron.schedule('agents-approval-preflight','10,40 * * * *',$c$select net.http_post(url:='https://tnnfzwzwpunjpjqtxpbf.supabase.co/functions/v1/agent-approve',headers:=jsonb_build_object('Content-Type','application/json','x-cron-key',(select value from public.app_secrets where key='cron_key')),body:='{"action":"preflight"}'::jsonb,timeout_milliseconds:=20000) where exists (select 1 from public.agent_actions where status='pending' and kind in ('meta_pause','meta_budget'))$c$);

-- PageSpeed key: founders/admins save it from PinIn; nobody can read it back in the app
create or replace function public.set_pagespeed_key(p_key text) returns boolean language plpgsql security definer set search_path=public as $$
begin
  if not exists(select 1 from profiles where id=auth.uid() and active and role in ('admin','founder')) then raise exception 'Only admin or founder can change this'; end if;
  if coalesce(trim(p_key),'')='' then delete from app_secrets where key='google_psi_key'; return false; end if;
  if trim(p_key) !~ '^AIza[0-9A-Za-z_-]{30,50}$' then raise exception 'This does not look like a Google API key (it starts with AIza)'; end if;
  insert into app_secrets(key,value) values('google_psi_key',trim(p_key)) on conflict(key) do update set value=excluded.value;
  return true;
end $$;
create or replace function public.pagespeed_key_set() returns boolean language sql stable security definer set search_path=public as $$
  select exists(select 1 from profiles where id=auth.uid() and active and role in ('admin','founder')) and exists(select 1 from app_secrets where key='google_psi_key') $$;
revoke execute on function public.set_pagespeed_key(text), public.pagespeed_key_set() from public, anon;
grant execute on function public.set_pagespeed_key(text), public.pagespeed_key_set() to authenticated;
