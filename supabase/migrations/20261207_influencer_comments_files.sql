alter table public.influencer_comments add column if not exists file_path text, add column if not exists file_name text, add column if not exists file_type text, add column if not exists file_size bigint;
alter table public.influencer_comments drop constraint if exists influencer_comments_body_check;
alter table public.influencer_comments alter column body set default '';
alter table public.influencer_comments add constraint influencer_comments_body_or_file check (length(trim(coalesce(body,''))) > 0 or file_path is not null);
-- inf_comment_notify updated to show "📎 file name" for attachments (see live definition)
