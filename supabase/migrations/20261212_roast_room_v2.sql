-- Roast Room v2: richer live business facts, custom advisors with voices
alter table public.roast_seats add column if not exists custom boolean not null default false;
alter table public.roast_seats add column if not exists voice text;
alter table public.roast_seats add column if not exists gender text;
alter table public.roast_seats add column if not exists bio text;
alter table public.roast_seats add column if not exists created_by uuid;
update public.roast_seats set gender='f' where key in ('blakely','leila','sanchez') and gender is null;
update public.roast_seats set gender='m' where gender is null;

create or replace function public.roast_context_live()
 returns jsonb language sql stable security definer set search_path to 'public' as $f$
with w as (select (now() at time zone 'Asia/Kolkata')::date as today),
 o90 as (select o.* from shop_orders o where o.cancelled_at is null and o.created_at >= now() - interval '90 days'),
 cust as (select coalesce(customer_id, phone, email) c, count(*) n from shop_orders where cancelled_at is null and created_at >= now() - interval '180 days' and coalesce(customer_id, phone, email) is not null group by 1)
select jsonb_build_object(
 'last_30_days_online', (select jsonb_build_object('orders', sum(orders), 'net_sales', round(sum(net_sales)), 'avg_order', round(sum(net_sales)/nullif(sum(orders),0)), 'cod_share_pct', round(100.0*sum(cod_orders)/nullif(sum(orders),0)), 'refunds', round(sum(refunds)), 'cancelled', sum(cancelled)) from shop_daily where day > (select today from w) - 30),
 'last_30_days_stores', (select jsonb_agg(x) from (select l.name store, count(*) bills, round(sum(i.total)) sales, round(sum(i.total)/nullif(count(*),0)) avg_bill from pos_invoices i join pos_locations l on l.id=i.location_id where i.voided_at is null and i.status='paid' and i.date > (select today from w) - 30 group by 1 order by 3 desc) x),
 'last_30_days_meta_ads', (select jsonb_build_object('spend', round(sum(spend)), 'purchases', sum(purchases), 'revenue', round(sum(revenue)), 'roas', round((sum(revenue)/nullif(sum(spend),0))::numeric,2), 'clicks', sum(clicks), 'cost_per_purchase', round(sum(spend)/nullif(sum(purchases),0))) from ad_daily where day > (select today from w) - 30),
 'meta_campaigns_30_days', (select jsonb_agg(x) from (select campaign_name campaign, round(sum(spend)) spend, sum(purchases) purchases, round(sum(revenue)) revenue, round((sum(revenue)/nullif(sum(spend),0))::numeric,2) roas from ad_daily where day > (select today from w) - 30 group by 1 having sum(spend)>0 order by 2 desc limit 10) x),
 'top_online_products_90_days', (select jsonb_agg(x) from (select l.title product, sum(l.qty) units, round(sum(l.qty*l.price - coalesce(l.discount,0))) sales from shop_order_lines l join o90 on o90.id=l.order_id group by 1 order by 3 desc limit 15) x),
 'online_categories_90_days', (select jsonb_agg(x) from (select coalesce(nullif(l.product_type,''),'Other') category, sum(l.qty) units, round(sum(l.qty*l.price - coalesce(l.discount,0))) sales from shop_order_lines l join o90 on o90.id=l.order_id group by 1 order by 3 desc limit 10) x),
 'top_store_items_90_days', (select jsonb_agg(x) from (select l.name item, sum(l.qty) units, round(sum(l.amount)) sales from pos_invoice_lines l join pos_invoices i on i.id=l.invoice_id where i.voided_at is null and i.status='paid' and i.date > (select today from w) - 90 group by 1 order by 3 desc limit 15) x),
 'online_repeat_customers_180_days', (select jsonb_build_object('customers', count(*), 'repeat_customers', count(*) filter (where n>1), 'repeat_pct', round(100.0*count(*) filter (where n>1)/nullif(count(*),0))) from cust),
 'online_stock', (select jsonb_build_object('active_variants', count(*), 'out_of_stock_variants', count(*) filter (where coalesce(stock,0)<=0), 'units_in_stock', sum(greatest(stock,0))) from shop_products where active)
) $f$;
revoke all on function public.roast_context_live() from public, anon, authenticated;
grant execute on function public.roast_context_live() to service_role;
