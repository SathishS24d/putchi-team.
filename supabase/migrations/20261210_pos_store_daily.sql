-- pos_store_daily: daily POS sales per store (Stores dashboard)
CREATE OR REPLACE FUNCTION public.pos_store_daily(p_from date, p_to date)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select coalesce(jsonb_agg(to_jsonb(x)),'[]') from (
    select l.store_id, i.date as day, round(sum(i.total),2) total, count(*) count
    from pos_invoices i join pos_locations l on l.id = i.location_id
    where i.date between p_from and p_to and i.status not in ('void','draft') and l.store_id is not null and pos_loc_ok(i.location_id)
    group by l.store_id, i.date) x
$function$;
grant execute on function public.pos_store_daily(date,date) to authenticated;
