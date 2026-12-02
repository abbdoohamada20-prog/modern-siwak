alter table public.profiles add column if not exists ms_pages jsonb;
create or replace function public.ms_can(pg text) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select case when p.active is false then false
                               when p.role = 'admin' then true
                               when p.role in ('manager','viewer') then coalesce(p.ms_pages ? pg, false)
                               else false end
                   from public.profiles p where p.id = auth.uid()), false)
$$;
create or replace function public.ms_coll_ok(coll text) returns boolean
language sql stable security definer set search_path = public as $$
  select case coll
    when 'cash'     then public.ms_can('cash') or public.ms_can('pnl')
    when 'expenses' then public.ms_can('expenses') or public.ms_can('pnl')
    when 'gifts'    then public.ms_can('marketing') or public.ms_can('pnl')
    when 'audit'    then public.ms_can('audit')
    else true end
$$;
grant execute on function public.ms_can(text), public.ms_coll_ok(text) to authenticated;
drop policy if exists ms_read on public.ms_docs;
drop policy if exists ms_ins  on public.ms_docs;
drop policy if exists ms_upd  on public.ms_docs;
create policy ms_read on public.ms_docs for select to authenticated using (
  public.ms_role() = 'admin' or (public.ms_role() in ('manager','viewer') and public.ms_coll_ok(collection)));
create policy ms_ins on public.ms_docs for insert to authenticated with check (
  public.ms_role() = 'admin' or (public.ms_role() = 'manager' and (public.ms_coll_ok(collection) or collection = 'audit')));
create policy ms_upd on public.ms_docs for update to authenticated
  using (public.ms_role() = 'admin' or (public.ms_role() = 'manager' and public.ms_coll_ok(collection)))
  with check (public.ms_role() = 'admin' or (public.ms_role() = 'manager' and public.ms_coll_ok(collection)));
drop policy if exists ms_assets_read on storage.objects;
create policy ms_assets_read on storage.objects for select to authenticated
  using (bucket_id = 'ms-assets' and public.ms_role() in ('admin','manager','viewer'));
