-- =====================================================================
-- سيستم إدارة مودرن سواك — قاعدة البيانات (نفس مشروع Supabase بتاع البوالص)
-- شغّل الملف ده مرة واحدة من: Supabase → SQL Editor → New query → Run
-- آمن يتشغل أكتر من مرة. مش بيلمس جداول البوالص (orders / settings / closings).
-- =====================================================================

-- 1) الأدوار: نزوّد على جدول profiles الموجود ------------------------------
--    admin = أنت (كل حاجة) · manager = مدير السعودية (كل حاجة ما عدا المسح الكامل)
--    viewer = عرض بس · courier = المندوب (يشوف ويحدّث شحناته بس)
alter table public.profiles add column if not exists agent_key text;   -- hossam / new
alter table public.profiles add column if not exists email text;
alter table public.profiles drop constraint if exists profiles_role_check;
alter table public.profiles add constraint profiles_role_check
  check (role is null or role in ('admin','manager','viewer','courier')) not valid;

create or replace function public.ms_role() returns text
language sql stable security definer set search_path = public as $$
  select case when p.active is not false then p.role end
  from public.profiles p where p.id = auth.uid()
$$;

create or replace function public.ms_agent() returns text
language sql stable security definer set search_path = public as $$
  select coalesce(p.agent_key,
           case when p.name like '%حسام%' then 'hossam'
                when p.name like '%نيو%'  then 'new' end)
  from public.profiles p where p.id = auth.uid()
$$;

-- 2) جدول البيانات العام (كل "كوليكشن" في السيستم = صفوف هنا) -------------
create table if not exists public.ms_docs (
  collection  text        not null,
  id          text        not null,
  data        jsonb       not null default '{}'::jsonb,
  month       text        generated always as (data->>'month') stored,
  updated_at  timestamptz not null default now(),
  updated_by  uuid        default auth.uid(),
  primary key (collection, id)
);
create index if not exists ms_docs_coll_month on public.ms_docs (collection, month);
create index if not exists ms_docs_agent on public.ms_docs ((data #>> '{dispatch,agent}')) where collection = 'orders';

create or replace function public.ms_touch() returns trigger language plpgsql as $$
begin new.updated_at := now(); new.updated_by := coalesce(auth.uid(), new.updated_by); return new; end $$;
drop trigger if exists ms_docs_touch on public.ms_docs;
create trigger ms_docs_touch before insert or update on public.ms_docs
  for each row execute function public.ms_touch();

-- 3) صلاحيات الصفوف (RLS) -------------------------------------------------
alter table public.ms_docs enable row level security;

drop policy if exists ms_read  on public.ms_docs;
drop policy if exists ms_ins   on public.ms_docs;
drop policy if exists ms_upd   on public.ms_docs;
drop policy if exists ms_del   on public.ms_docs;

create policy ms_read on public.ms_docs for select to authenticated using (
  public.ms_role() in ('admin','manager','viewer')
  or (public.ms_role() = 'courier' and (
        collection in ('config','products')
     or (collection = 'orders'   and data #>> '{dispatch,agent}' = public.ms_agent())
     or (collection = 'boulises' and data ->> 'agent'            = public.ms_agent())
  ))
);

create policy ms_ins on public.ms_docs for insert to authenticated with check (
  public.ms_role() in ('admin','manager')
  or (public.ms_role() = 'courier' and collection = 'audit')
);

create policy ms_upd on public.ms_docs for update to authenticated
using (
  public.ms_role() in ('admin','manager')
  or (public.ms_role() = 'courier' and (
        (collection = 'orders'   and data #>> '{dispatch,agent}' = public.ms_agent())
     or (collection = 'boulises' and data ->> 'agent'            = public.ms_agent())))
)
with check (
  public.ms_role() in ('admin','manager')
  or (public.ms_role() = 'courier' and (
        (collection = 'orders'   and data #>> '{dispatch,agent}' = public.ms_agent())
     or (collection = 'boulises' and data ->> 'agent'            = public.ms_agent())))
);

-- المسح: الأدمن بس (المدير مش بيمسح)
create policy ms_del on public.ms_docs for delete to authenticated using (public.ms_role() = 'admin');

-- 4) تعديل جزئي آمن (زي update في فايربيز: الحقول الجديدة بتتدمج) --------
create or replace function public.ms_patch(p_collection text, p_id text, p_patch jsonb)
returns jsonb language plpgsql security invoker set search_path = public as $$
declare r jsonb;
begin
  update public.ms_docs set data = data || p_patch
   where collection = p_collection and id = p_id
  returning data into r;
  if r is null then raise exception 'not_found' using errcode = 'P0002'; end if;
  return r;
end $$;
grant execute on function public.ms_patch(text, text, jsonb) to authenticated;

-- 5) التحديث اللحظي (Realtime) ---------------------------------------------
alter table public.ms_docs replica identity full;
do $$ begin
  alter publication supabase_realtime add table public.ms_docs;
exception when duplicate_object then null; end $$;

-- 6) تخزين الصور (سكرين التحويلات) -----------------------------------------
insert into storage.buckets (id, name, public) values ('ms-assets', 'ms-assets', false)
on conflict (id) do nothing;

drop policy if exists ms_assets_read  on storage.objects;
drop policy if exists ms_assets_write on storage.objects;
create policy ms_assets_read on storage.objects for select to authenticated
  using (bucket_id = 'ms-assets' and public.ms_role() in ('admin','manager','viewer'));
create policy ms_assets_write on storage.objects for insert to authenticated
  with check (bucket_id = 'ms-assets' and public.ms_role() in ('admin','manager'));

-- 7) خلّي حسابك أدمن (غيّر الإيميل لإيميل دخولك) ---------------------------
-- update public.profiles set role = 'admin' where username = 'abdelrahman';
-- مدير السعودية:  update public.profiles set role = 'manager' where username = '...';
-- المناديب:       update public.profiles set role = 'courier', agent_key = 'hossam' where username = '...';

-- 8) قفل بسيط عشان الـ Agent ما يشتغلش مرتين في نفس الوقت (ما يعملش بوليصة مرتين)
create table if not exists public.ms_locks (name text primary key, until timestamptz not null);
alter table public.ms_locks enable row level security;
create or replace function public.ms_try_lock(p_name text, p_seconds int)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  insert into ms_locks(name, until) values (p_name, now() + make_interval(secs => p_seconds))
  on conflict (name) do update set until = excluded.until where ms_locks.until < now();
  return found;
end $$;
create or replace function public.ms_unlock(p_name text) returns void
language sql security definer set search_path = public as $$ delete from ms_locks where name = p_name $$;
revoke all on function public.ms_try_lock(text,int), public.ms_unlock(text) from public, anon, authenticated;

-- 9) تشغيل الـ Agent كل ٥ دقايق (محتاج إضافتي pg_cron و pg_net — فعّلهم من Database → Extensions)
-- غيّر <SERVICE_ROLE_KEY> بالمفتاح من Settings → API (ده سطر بتشغّله إنت، ما تحطوش في أي ملف)
-- select cron.schedule('ms-agent-tick', '*/5 * * * *', $$
--   select net.http_post(
--     url := 'https://jhrivsfmeysqxagksqiv.supabase.co/functions/v1/agent',
--     headers := jsonb_build_object('Content-Type','application/json','Authorization','Bearer <SERVICE_ROLE_KEY>'),
--     body := '{"action":"tick"}'::jsonb);
-- $$);
-- كل ساعة: متابعة التوصيل من فابريزيو وباور وتحديث شوبيفاي
-- select cron.schedule('ms-agent-track', '7 * * * *', $$
--   select net.http_post(
--     url := 'https://jhrivsfmeysqxagksqiv.supabase.co/functions/v1/agent',
--     headers := jsonb_build_object('Content-Type','application/json','Authorization','Bearer <SERVICE_ROLE_KEY>'),
--     body := '{"action":"track"}'::jsonb);
-- $$);
-- التقرير اليومي ١١:٤٥ بالليل بتوقيت القاهرة (٢١:٤٥ UTC)
-- select cron.schedule('ms-agent-report', '45 21 * * *', $$
--   select net.http_post(
--     url := 'https://jhrivsfmeysqxagksqiv.supabase.co/functions/v1/agent',
--     headers := jsonb_build_object('Content-Type','application/json','Authorization','Bearer <SERVICE_ROLE_KEY>'),
--     body := '{"action":"report"}'::jsonb);
-- $$);
