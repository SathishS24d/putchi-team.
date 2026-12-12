# Due-date journey agent (v13.29)

Database objects (applied directly to putchi-team-app on 2026-12-12):
- tables: journey_customers, journey_stages, journey_messages, journey_asks, journey_alerts
- functions: journey_current_stage, journey_queue_post_order, journey_queue_broadcast, journey_add_from_store,
  journey_due_today, journey_bought_titles, journey_attribute, journey_dashboard, journey_call
- view: journey_stats
- cron: journey-post-order-asks (09:00 IST), journey-daily-send (10:30 IST), journey-attribute (23:00 IST)
- edge functions: journey-signup (website popup), journey-reply (reads replies), journey-send (daily sender),
  journey-interakt-hook (Interakt webhook)
- settings: app_settings.journey_settings {live, asks_on, lang, max_asks, max_stage}; both switches start off
