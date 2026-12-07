create table if not exists public.influencer_comments(
  id bigserial primary key,
  inf_id bigint not null references public.influencers(id) on delete cascade,
  user_id uuid references public.profiles(id) default auth.uid(),
  body text not null check (length(trim(body)) > 0),
  created_at timestamptz not null default now());
create index if not exists influencer_comments_inf on public.influencer_comments(inf_id, created_at);
alter table public.influencer_comments enable row level security;
create policy "inf comments read" on public.influencer_comments for select using ((select has_module('inf')));
create policy "inf comments add" on public.influencer_comments for insert with check ((select is_active()) and (select has_module('inf')) and user_id = (select auth.uid()));
create policy "inf comments delete" on public.influencer_comments for delete using (user_id = (select auth.uid()) or (select is_manager()));

create or replace function public.inf_comment_notify() returns trigger language plpgsql security definer set search_path to 'public' as $$
declare i influencers; who text;
begin
  select * into i from influencers where id = new.inf_id;
  select name into who from profiles where id = new.user_id;
  insert into notifications(user_id, title, body, kind, ref)
  select u, '💬 ' || coalesce(who,'Someone') || ' · ' || i.name, left(new.body, 140), 'inf', i.id::text
  from (select i.created_by u union select i.decided_by union select id from profiles where active and role = 'founder') x
  where u is not null and u is distinct from new.user_id;
  return new;
end $$;
drop trigger if exists inf_comment_notify_trg on public.influencer_comments;
create trigger inf_comment_notify_trg after insert on public.influencer_comments for each row execute function public.inf_comment_notify();

create or replace function public.inf_note_to_comment() returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  if nullif(trim(new.founder_note),'') is not null and new.founder_note is distinct from old.founder_note then
    insert into influencer_comments(inf_id, user_id, body, created_at) values (new.id, coalesce(auth.uid(), new.decided_by), new.founder_note, now());
  end if;
  return new;
end $$;
drop trigger if exists inf_note_to_comment_trg on public.influencers;
create trigger inf_note_to_comment_trg after update of founder_note on public.influencers for each row execute function public.inf_note_to_comment();

alter table public.influencer_comments disable trigger inf_comment_notify_trg;
insert into influencer_comments(inf_id, user_id, body, created_at)
select id, decided_by, founder_note, coalesce(decided_at, updated_at) from influencers where nullif(trim(founder_note),'') is not null;
alter table public.influencer_comments enable trigger inf_comment_notify_trg;
