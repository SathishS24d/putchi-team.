-- resolve the signed-in user's POS access once per statement
create or replace function public.pos_access() returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
declare u uuid := auth.uid(); a pos_user_access; r pos_roles; locs bigint[]; sids bigint[];
begin
  if u is null or not public.is_active() then return null; end if;
  select * into a from pos_user_access where user_id=u;
  if a.user_id is not null then
    if a.status<>'active' then return null; end if;
    select * into r from pos_roles where id=a.role_id;
    if r.is_admin then locs := (select coalesce(array_agg(id),'{}') from pos_locations);
    else locs := (select coalesce(array_agg(l.id),'{}') from pos_locations l where l.id = any(a.location_ids) or l.parent_id = any(a.location_ids)); end if;
  else
    if public.is_manager() then select * into r from pos_roles where key='admin';
    else
      sids := (select coalesce(array_agg(distinct sid),'{}') from (select store_id sid from store_staff where user_id=u union select id from stores where manager_id=u) x);
      if cardinality(sids)=0 then return null; end if;
      if exists(select 1 from stores where manager_id=u) or exists(select 1 from store_staff where user_id=u and role='manager') then select * into r from pos_roles where key='store_manager';
      else select * into r from pos_roles where key='store_staff'; end if;
    end if;
    if r.id is null then return null; end if;
    if r.is_admin then locs := (select coalesce(array_agg(id),'{}') from pos_locations);
    else locs := (select coalesce(array_agg(l.id),'{}') from pos_locations l where l.store_id = any(sids) or l.parent_id in (select id from pos_locations where store_id = any(sids))); end if;
  end if;
  return jsonb_build_object('role_id',r.id,'role_key',r.key,'role',r.name,'admin',r.is_admin,'web',r.web_access,'billing',r.billing_app_access,'perms',r.perms,'locs',to_jsonb(locs),'default_loc',a.default_loc,'explicit',a.user_id is not null);
end $$;

create or replace function public.pos_perm(p_key text, p_act text) returns boolean language sql stable security definer set search_path to 'public' as $$
  with a as (select pos_access() j)
  select case when (select j from a) is null then false when ((select j from a)->>'admin')::boolean then true
    when p_act in ('v','c','e','d','a') then coalesce(((select j from a)->'perms'->'m'->p_key->>p_act)::boolean,false)
    else coalesce(((select j from a)->'perms'->'m'->p_key->'x'->>p_act)::boolean,false) end $$;

create or replace function public.pos_setting_ok(p_key text) returns boolean language sql stable security definer set search_path to 'public' as $$
  with a as (select pos_access() j)
  select case when (select j from a) is null then false when ((select j from a)->>'admin')::boolean then true
    when p_key in ('profile','locations','users','hours') then coalesce((select j from a)->'perms'->'s'->>p_key,'none')='manage'
    else coalesce(((select j from a)->'perms'->'s'->>p_key)::boolean,false) end $$;

create or replace function public.pos_require(p_key text, p_act text) returns void language plpgsql stable security definer set search_path to 'public' as $$
begin
  if not pos_perm(p_key,p_act) then
    raise exception 'You don''t have permission to % %', case p_act when 'v' then 'view' when 'c' then 'create' when 'e' then 'edit' when 'd' then 'delete' when 'a' then 'approve' else p_act end, replace(split_part(p_key,'.',2),'_',' ') using errcode='42501';
  end if;
end $$;

-- back-compat helpers used by earlier policies / RPCs
create or replace function public.pos_role() returns text language sql stable security definer set search_path to 'public' as $$
  with a as (select pos_access() j)
  select case when (select j from a) is null then null when ((select j from a)->>'admin')::boolean then 'admin'
    when (select j from a)->>'role_key' in ('store_manager','warehouse_manager') or coalesce((select j from a)->'perms'->'p'->'approve'->>'m','deny')='allow' then 'manager'
    else 'staff' end $$;
create or replace function public.pos_loc_ids() returns bigint[] language sql stable security definer set search_path to 'public' as $$
  select coalesce((select array_agg(x::bigint) from jsonb_array_elements_text(pos_access()->'locs') x),'{}') $$;
create or replace function public.pos_loc_ok(loc bigint) returns boolean language sql stable security definer set search_path to 'public' as $$ select loc = any(pos_loc_ids()) $$;
create or replace function public.pos_can() returns boolean language sql stable security definer set search_path to 'public' as $$ select pos_access() is not null $$;
create or replace function public.pos_write() returns boolean language sql stable security definer set search_path to 'public' as $$ select pos_access() is not null $$;
create or replace function public.pos_protected() returns boolean language sql stable security definer set search_path to 'public' as $$ select pos_setting_ok('protected') $$;
create or replace function public.pos_mask_phone(ph text) returns text language sql stable security definer set search_path to 'public' as $$
  select case when ph is null or pos_protected() then ph when length(ph)>=4 then 'XXXXXX'||right(ph,4) else ph end $$;

-- POS rules: allow / approval / deny with optional max %; raises APPROVAL_REQUIRED:{json}
create or replace function public.pos_rules_check(p_vals jsonb, p_appr bigint, p_loc bigint) returns bigint language plpgsql security definer set search_path to 'public' as $$
declare a jsonb := pos_access(); k text; v jsonb; rule jsonb; mode text; mx numeric; num numeric; need jsonb := '{}'; denied text := null; ap pos_approvals; ok boolean;
begin
  if a is null then raise exception 'No POS access' using errcode='42501'; end if;
  if (a->>'admin')::boolean then return null; end if;
  for k, v in select * from jsonb_each(p_vals) loop
    if v is null or v='false'::jsonb or v='0'::jsonb or v='null'::jsonb then continue; end if;
    rule := a->'perms'->'p'->k; mode := coalesce(rule->>'m','deny'); mx := nullif(rule->>'max','')::numeric;
    num := case when jsonb_typeof(v)='number' then (v#>>'{}')::numeric else null end;
    if mode='deny' then denied := k; exit;
    elsif mode='approval' then need := need || jsonb_build_object(k,v);
    elsif mx is not null and num is not null and num > mx + 0.0001 then need := need || jsonb_build_object(k,v); end if;
  end loop;
  if denied is not null then raise exception 'Not allowed for your role: %', replace(denied,'_',' ') using errcode='42501'; end if;
  if need='{}'::jsonb then return null; end if;
  if p_appr is null then raise exception 'APPROVAL_REQUIRED:%', need::text; end if;
  select * into ap from pos_approvals where id=p_appr for update;
  if ap.id is null or ap.requested_by<>auth.uid() or ap.status<>'approved' or ap.created_at < now()-interval '3 hours' then raise exception 'APPROVAL_REQUIRED:%', need::text; end if;
  for k, v in select * from jsonb_each(need) loop
    ok := case when jsonb_typeof(v)='number' then coalesce(nullif(ap.limits->>k,'')::numeric,-1) >= (v#>>'{}')::numeric - 0.0001 else coalesce((ap.limits->>k)::boolean,false) or (ap.limits ? k) end;
    if not ok then raise exception 'APPROVAL_REQUIRED:%', need::text; end if;
  end loop;
  update pos_approvals set status='used', used_at=now() where id=ap.id;
  return ap.id;
end $$;

create or replace function public.pos_is_approver(p_user uuid, p_loc bigint) returns boolean language plpgsql stable security definer set search_path to 'public' as $$
declare x pos_user_access; r pos_roles; pr profiles;
begin
  select * into pr from profiles where id=p_user; if pr.id is null or pr.active=false then return false; end if;
  select * into x from pos_user_access where user_id=p_user;
  if x.user_id is null then
    if pr.role in ('admin','founder') then return true; end if;
    return exists(select 1 from stores s join pos_locations l on l.store_id=s.id where s.manager_id=p_user and (p_loc is null or l.id=p_loc))
        or exists(select 1 from store_staff ss join pos_locations l on l.store_id=ss.store_id where ss.user_id=p_user and ss.role='manager' and (p_loc is null or l.id=p_loc));
  end if;
  if x.status<>'active' then return false; end if;
  select * into r from pos_roles where id=x.role_id;
  if r.is_admin then return true; end if;
  return coalesce(r.perms->'p'->'approve'->>'m','deny')='allow' and (p_loc is null or p_loc = any(x.location_ids) or exists(select 1 from pos_locations l where l.id=p_loc and l.parent_id = any(x.location_ids)));
end $$;

create or replace function public.pos_approval_request(p_action text, p_limits jsonb, p_detail jsonb, p_loc bigint, p_register bigint default null) returns bigint language plpgsql security definer set search_path to 'public' as $$
declare id bigint; uids uuid[];
begin
  if pos_access() is null then raise exception 'No POS access'; end if;
  insert into pos_approvals(requested_by,location_id,register_id,action,limits,detail) values (auth.uid(),p_loc,p_register,p_action,coalesce(p_limits,'{}'),coalesce(p_detail,'{}')) returning pos_approvals.id into id;
  select array_agg(p.id) into uids from profiles p where p.active is not false and p.id<>auth.uid() and pos_is_approver(p.id,p_loc);
  if uids is not null then
    begin perform notify_users(uids,'POS approval needed',(select name from profiles where id=auth.uid())||' · '||replace(p_action,'_',' ')||' at '||coalesce((select name from pos_locations where id=p_loc),''),'pos','pos_approval:'||id);
    exception when others then null; end;
  end if;
  insert into pos_audit(user_id,action,entity,entity_id,detail) values (auth.uid(),'approval_request','approval',id::text,jsonb_build_object('action',p_action,'limits',p_limits,'detail',p_detail,'location_id',p_loc));
  return id;
end $$;

create or replace function public.pos_set_pin(p_pin text) returns void language plpgsql security definer set search_path to 'public' as $$
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  if p_pin !~ '^\d{4,6}$' then raise exception 'PIN must be 4 to 6 digits'; end if;
  insert into pos_user_pins(user_id,pin_hash,updated_at) values (auth.uid(), extensions.crypt(p_pin, extensions.gen_salt('bf')), now())
    on conflict (user_id) do update set pin_hash=excluded.pin_hash, updated_at=now();
  insert into pos_audit(user_id,action,entity,entity_id,detail) values (auth.uid(),'set_pin','user',auth.uid()::text,'{}');
end $$;

create or replace function public.pos_approval_pin(p_id bigint, p_pin text) returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare ap pos_approvals; who uuid;
begin
  select * into ap from pos_approvals where id=p_id for update;
  if ap.id is null or ap.requested_by<>auth.uid() then raise exception 'Request not found'; end if;
  if ap.status<>'pending' then return jsonb_build_object('status',ap.status); end if;
  if ap.attempts>=5 then update pos_approvals set status='rejected', note='Too many wrong PINs', decided_at=now() where id=p_id; raise exception 'Too many wrong PINs — request rejected'; end if;
  select pp.user_id into who from pos_user_pins pp where pp.pin_hash = extensions.crypt(p_pin, pp.pin_hash) and pp.user_id<>auth.uid() and pos_is_approver(pp.user_id, ap.location_id) limit 1;
  if who is null then update pos_approvals set attempts=attempts+1 where id=p_id; raise exception 'Wrong PIN or this person cannot approve here'; end if;
  update pos_approvals set status='approved', approver=who, method='pin', decided_at=now() where id=p_id;
  insert into pos_audit(user_id,action,entity,entity_id,detail) values (who,'approve','approval',p_id::text,jsonb_build_object('method','pin','requested_by',ap.requested_by,'action',ap.action,'limits',ap.limits));
  return jsonb_build_object('status','approved','approver',(select name from profiles where id=who));
end $$;

create or replace function public.pos_approval_decide(p_id bigint, p_approve boolean, p_note text default null) returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare ap pos_approvals;
begin
  select * into ap from pos_approvals where id=p_id for update;
  if ap.id is null then raise exception 'Request not found'; end if;
  if not pos_is_approver(auth.uid(), ap.location_id) or ap.requested_by=auth.uid() then raise exception 'You cannot approve this request' using errcode='42501'; end if;
  if ap.status<>'pending' then return jsonb_build_object('status',ap.status); end if;
  update pos_approvals set status=case when p_approve then 'approved' else 'rejected' end, approver=auth.uid(), method='app', note=p_note, decided_at=now() where id=p_id;
  insert into pos_audit(user_id,action,entity,entity_id,detail) values (auth.uid(),case when p_approve then 'approve' else 'reject' end,'approval',p_id::text,jsonb_build_object('method','app','requested_by',ap.requested_by,'action',ap.action,'limits',ap.limits,'note',p_note));
  return jsonb_build_object('status',case when p_approve then 'approved' else 'rejected' end);
end $$;

create or replace function public.pos_approvals_list(p_status text default 'pending') returns jsonb language sql stable security definer set search_path to 'public' as $$
  select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc),'[]') from (
    select a.*, (select name from profiles where id=a.requested_by) requested_name, (select name from profiles where id=a.approver) approver_name, (select name from pos_locations where id=a.location_id) location_name
    from pos_approvals a where (p_status='all' or a.status=p_status) and a.created_at > now()-interval '30 days'
      and (a.requested_by=auth.uid() or pos_is_approver(auth.uid(), a.location_id)) limit 300) x $$;

create or replace function public.pos_approval_status(p_id bigint) returns jsonb language sql stable security definer set search_path to 'public' as $$
  select jsonb_build_object('status',status,'approver',(select name from profiles where id=approver),'note',note) from pos_approvals where id=p_id and requested_by=auth.uid() $$;

-- the signed-in user's access for the app
create or replace function public.pos_my_access() returns jsonb language sql stable security definer set search_path to 'public' as $$
  select pos_access() || jsonb_build_object('has_pin', exists(select 1 from pos_user_pins where user_id=auth.uid()), 'is_approver', pos_is_approver(auth.uid(), null)) $$;

-- users & roles admin
create or replace function public.pos_users_list() returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
begin
  if not (pos_setting_ok('users') or coalesce(pos_access()->'perms'->'s'->>'users','none')='view') then raise exception 'You don''t have permission to view users' using errcode='42501'; end if;
  return jsonb_build_object(
   'users',(select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'name',p.name,'phone',p.phone,'email',coalesce(x.email,p.email),'app_role',p.role,'title',p.title,'avatar_url',p.avatar_url,'active',p.active,
       'access',to_jsonb(x),'stores',(select coalesce(jsonb_agg(store_id),'[]') from store_staff where user_id=p.id),'has_pin',exists(select 1 from pos_user_pins where user_id=p.id)) order by p.name),'[]')
     from profiles p left join pos_user_access x on x.user_id=p.id),
   'invites',(select coalesce(jsonb_agg(to_jsonb(i) order by i.created_at desc),'[]') from pos_invites i where i.status='pending'));
end $$;

create or replace function public.pos_user_save(p jsonb) returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare uid uuid := (p->>'user_id')::uuid; old jsonb; r pos_roles;
begin
  if not pos_setting_ok('users') then raise exception 'You don''t have permission to manage users' using errcode='42501'; end if;
  select * into r from pos_roles where id=(p->>'role_id')::bigint; if r.id is null then raise exception 'Choose a role'; end if;
  select to_jsonb(x) into old from pos_user_access x where user_id=uid;
  insert into pos_user_access(user_id,role_id,location_ids,default_loc,status,email,custom,updated_by,updated_at)
  values (uid, r.id, coalesce((select array_agg(x::bigint) from jsonb_array_elements_text(p->'location_ids') x),'{}'), nullif(p->>'default_loc','')::bigint, coalesce(nullif(p->>'status',''),'active'), nullif(p->>'email',''), coalesce(p->'custom','{}'), auth.uid(), now())
  on conflict (user_id) do update set role_id=excluded.role_id, location_ids=excluded.location_ids, default_loc=excluded.default_loc, status=excluded.status, email=excluded.email, custom=excluded.custom, updated_by=auth.uid(), updated_at=now();
  if nullif(p->>'email','') is not null then update profiles set email=p->>'email' where id=uid and (email is null or email=''); end if;
  insert into pos_audit(user_id,action,entity,entity_id,detail) values (auth.uid(),case when old is null then 'user_add' else 'user_edit' end,'user',uid::text,jsonb_build_object('before',old,'after',p));
  return jsonb_build_object('ok',true);
end $$;

create or replace function public.pos_user_remove(p_user uuid) returns jsonb language plpgsql security definer set search_path to 'public' as $$
begin
  if not pos_setting_ok('users') then raise exception 'You don''t have permission to manage users' using errcode='42501'; end if;
  insert into pos_audit(user_id,action,entity,entity_id,detail) values (auth.uid(),'user_remove','user',p_user::text,(select to_jsonb(x) from pos_user_access x where user_id=p_user));
  delete from pos_user_access where user_id=p_user;
  return jsonb_build_object('ok',true);
end $$;

create or replace function public.pos_role_save(p jsonb) returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare r pos_roles; old jsonb; nid bigint;
begin
  if not pos_setting_ok('users') then raise exception 'You don''t have permission to manage roles' using errcode='42501'; end if;
  if nullif(p->>'id','') is not null then
    select * into r from pos_roles where id=(p->>'id')::bigint;
    if r.is_admin then raise exception 'The Admin role cannot be changed'; end if;
    old := to_jsonb(r);
    update pos_roles set name=p->>'name', description=p->>'description', web_access=coalesce((p->>'web_access')::boolean,true), billing_app_access=coalesce((p->>'billing_app_access')::boolean,false), perms=coalesce(p->'perms','{}'), updated_at=now() where id=r.id;
    nid := r.id;
  else
    insert into pos_roles(key,name,description,web_access,billing_app_access,perms) values ('custom_'||extract(epoch from now())::bigint, p->>'name', p->>'description', coalesce((p->>'web_access')::boolean,true), coalesce((p->>'billing_app_access')::boolean,false), coalesce(p->'perms','{}')) returning id into nid;
  end if;
  insert into pos_audit(user_id,action,entity,entity_id,detail) values (auth.uid(),case when old is null then 'role_add' else 'role_edit' end,'role',nid::text,jsonb_build_object('before',old,'after',p));
  return jsonb_build_object('ok',true,'id',nid);
end $$;

create or replace function public.pos_role_delete(p_id bigint) returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare r pos_roles;
begin
  if not pos_setting_ok('users') then raise exception 'You don''t have permission to manage roles' using errcode='42501'; end if;
  select * into r from pos_roles where id=p_id;
  if r.is_admin then raise exception 'The Admin role cannot be deleted'; end if;
  if exists(select 1 from pos_user_access where role_id=p_id) then raise exception 'Move the users on this role to another role first'; end if;
  insert into pos_audit(user_id,action,entity,entity_id,detail) values (auth.uid(),'role_delete','role',p_id::text,to_jsonb(r));
  delete from pos_roles where id=p_id;
  return jsonb_build_object('ok',true);
end $$;

create or replace function public.pos_invite_save(p jsonb) returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare i pos_invites;
begin
  if not pos_setting_ok('users') then raise exception 'You don''t have permission to manage users' using errcode='42501'; end if;
  if nullif(p->>'id','') is not null then
    update pos_invites set name=coalesce(p->>'name',name), email=p->>'email', phone=p->>'phone', role_id=(p->>'role_id')::bigint, location_ids=coalesce((select array_agg(x::bigint) from jsonb_array_elements_text(p->'location_ids') x),'{}'),
      status=coalesce(p->>'status',status), user_id=coalesce(nullif(p->>'user_id','')::uuid,user_id), sent_at=case when (p->>'sent')::boolean then now() else sent_at end where id=(p->>'id')::bigint returning * into i;
  else
    insert into pos_invites(name,email,phone,role_id,location_ids,invited_by) values (p->>'name',p->>'email',p->>'phone',(p->>'role_id')::bigint,coalesce((select array_agg(x::bigint) from jsonb_array_elements_text(p->'location_ids') x),'{}'),auth.uid()) returning * into i;
  end if;
  insert into pos_audit(user_id,action,entity,entity_id,detail) values (auth.uid(),'invite','user',i.id::text,p);
  return to_jsonb(i);
end $$;

-- RLS for the new tables
create policy r on public.pos_roles for select to authenticated using ((select pos_can()));
create policy r on public.pos_user_access for select to authenticated using (user_id=auth.uid() or (select pos_setting_ok('users')));
create policy r on public.pos_invites for select to authenticated using ((select pos_setting_ok('users')));
create policy r on public.pos_approvals for select to authenticated using (requested_by=auth.uid() or pos_is_approver(auth.uid(), location_id));
-- pins: never readable from the client
