-- N² Studio 0.8.0. A whole migration is atomic and safe to replay.
begin;
select pg_advisory_xact_lock(723290080);
do $$ begin
  if to_regclass('public.n2studio_installation') is null and
     (exists(select 1 from pg_tables where schemaname='public' and tablename like 'n2studio_%')
      or exists(select 1 from storage.buckets where id='n2-studio-v1')) then
    raise exception 'N2 namespace or bucket already in use; select a separate project. Nothing changed.';
  end if;
end $$;
create table if not exists public.n2studio_installation (
  singleton boolean primary key default true check(singleton), product text not null check(product='n2-studio'), version integer not null
);
insert into public.n2studio_installation values(true,'n2-studio',1) on conflict do nothing;
do $$ begin
  if not exists(select 1 from public.n2studio_installation where product='n2-studio' and version=1)
  then raise exception 'Unexpected N2 migration version'; end if;
end $$;
create table if not exists public.n2studio_students (
  owner_id uuid not null references auth.users(id), id text not null, name text not null check(length(name) between 1 and 80),
  focus text not null default '', updated_at timestamptz not null default now(), primary key(owner_id,id)
);
create table if not exists public.n2studio_recordings (
  owner_id uuid not null references auth.users(id), id uuid not null, student_id text not null,
  local_id text not null default '' check(length(local_id)<=100),
  title text not null check(length(title) between 1 and 200), message text not null default '' check(length(message)<=4000),
  professional text not null default '', student text not null default '',
  object_path text not null unique, cover_path text not null unique,
  bytes bigint not null check(bytes>0), duration double precision not null check(duration>0 and duration<86400),
  state text not null default 'uploading' check(state in ('uploading','ready','failed','cancelled')),
  created_at timestamptz not null default now(), primary key(owner_id,id),
  foreign key(owner_id,student_id) references public.n2studio_students(owner_id,id),
  check(object_path=owner_id::text||'/'||id::text||'/video.mp4'),
  check(cover_path=owner_id::text||'/'||id::text||'/cover.jpg')
);
create table if not exists public.n2studio_shares (
  hash text primary key check(length(hash)=64), owner_id uuid not null, recording_id uuid not null,
  password_hash text, expires_at timestamptz not null, revoked_at timestamptz, created_at timestamptz not null default now(),
  foreign key(owner_id,recording_id) references public.n2studio_recordings(owner_id,id)
);
create table if not exists public.n2studio_comments (
  id uuid primary key default gen_random_uuid(), share_hash text not null references public.n2studio_shares(hash),
  author text not null check(length(author) between 1 and 80), text text not null check(length(text) between 1 and 2000),
  at double precision not null check(at>=0 and at<86400), created_at timestamptz not null default now()
);
create table if not exists public.n2studio_events (
  share_hash text not null references public.n2studio_shares(hash), session_id text not null, seq integer not null check(seq>=0),
  kind text not null check(kind in ('play','progress','ended')), at double precision not null check(at>=0 and at<86400),
  created_at timestamptz not null default now(), primary key(share_hash,session_id,seq)
);
create table if not exists public.n2studio_snapshots (
  owner_id uuid not null references auth.users(id), id text not null, data jsonb not null,
  updated_at timestamptz not null default now(), primary key(owner_id,id)
);
create table if not exists public.n2studio_integrations (
  owner_id uuid not null references auth.users(id), provider text not null check(provider in ('supabase','netlify','vercel')),
  sealed text not null, primary key(owner_id,provider)
);
create table if not exists public.n2studio_transactions (
  hash text primary key, owner_id uuid references auth.users(id), kind text not null,
  sealed text not null, expires_at timestamptz not null, consumed boolean not null default false
);
create table if not exists public.n2studio_rate_limits (key text primary key, count integer not null, reset_at timestamptz not null);
create index if not exists n2studio_events_created on public.n2studio_events(created_at);
create or replace function public.n2studio_maintenance() returns void
language sql security definer set search_path=pg_catalog,public as $$
  delete from public.n2studio_events where created_at<now()-interval '30 days';
  delete from public.n2studio_transactions where expires_at<now() and kind<>'migration';
  delete from public.n2studio_rate_limits where reset_at<now()-interval '1 day';
$$;
revoke all on function public.n2studio_maintenance() from public,anon,authenticated;
grant execute on function public.n2studio_maintenance() to service_role;
create or replace function public.n2studio_confirm(rid uuid) returns boolean
language plpgsql security definer set search_path=pg_catalog,public,storage as $$
declare r public.n2studio_recordings;
begin
  select * into r from public.n2studio_recordings where id=rid and owner_id=auth.uid() for update;
  if r.id is null or r.state='cancelled' then return false; end if;
  if not exists(select 1 from storage.objects where bucket_id='n2-studio-v1' and name=r.object_path
    and (metadata->>'size')::bigint=r.bytes and metadata->>'mimetype'='video/mp4')
    or not exists(select 1 from storage.objects where bucket_id='n2-studio-v1' and name=r.cover_path
    and (metadata->>'size')::bigint>0 and metadata->>'mimetype'='image/jpeg') then return false;end if;
  update public.n2studio_recordings set state='ready' where owner_id=r.owner_id and id=r.id;
  return true;
end $$;
revoke all on function public.n2studio_confirm(uuid) from public,anon;
grant execute on function public.n2studio_confirm(uuid) to authenticated;
create or replace function public.n2studio_take_transaction(k text) returns setof public.n2studio_transactions
language sql security definer set search_path=pg_catalog,public as $$
  update public.n2studio_transactions set consumed=true where hash=k and consumed=false and expires_at>now() returning *;
$$;
create or replace function public.n2studio_rate(k text,lim integer,seconds integer) returns boolean
language plpgsql security definer set search_path=pg_catalog,public as $$
declare n integer;
begin
  insert into public.n2studio_rate_limits(key,count,reset_at) values(k,1,now()+make_interval(secs=>seconds))
  on conflict(key) do update set count=case when n2studio_rate_limits.reset_at<now() then 1 else n2studio_rate_limits.count+1 end,
  reset_at=case when n2studio_rate_limits.reset_at<now() then now()+make_interval(secs=>seconds) else n2studio_rate_limits.reset_at end returning count into n;
  return n<=lim;
end $$;
revoke all on function public.n2studio_take_transaction(text),public.n2studio_rate(text,integer,integer) from public,anon,authenticated;
grant execute on function public.n2studio_take_transaction(text),public.n2studio_rate(text,integer,integer) to service_role;
do $$ declare t text; begin
  foreach t in array array['installation','students','recordings','shares','comments','events','snapshots','integrations','transactions','rate_limits'] loop
    execute format('alter table public.n2studio_%I enable row level security',t);
    execute format('revoke all on public.n2studio_%I from public,anon,authenticated',t);
    execute format('grant all on public.n2studio_%I to service_role',t);
  end loop;
  foreach t in array array['students','recordings','snapshots'] loop
    execute format('drop policy if exists n2studio_owner on public.n2studio_%I',t);
    execute format('create policy n2studio_owner on public.n2studio_%I for all to authenticated using(owner_id=(select auth.uid())) with check(owner_id=(select auth.uid()))',t);
    execute format('grant select,insert,update,delete on public.n2studio_%I to authenticated',t);
  end loop;
end $$;
-- Shares cannot be altered through the public REST API, including by their owner.
-- The backend verifies the product JWT and checks ownership before every operation.
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('n2-studio-v1','n2-studio-v1',false,52428800,array['video/mp4','image/jpeg']) on conflict(id) do nothing;
do $$ begin
 if exists(select 1 from storage.buckets where id='n2-studio-v1' and public=true) then raise exception 'Studio bucket must remain private';end if;
end $$;
drop policy if exists n2studio_objects on storage.objects;
create policy n2studio_objects on storage.objects for all to authenticated
using(bucket_id='n2-studio-v1' and (storage.foldername(name))[1]=(select auth.uid())::text)
with check(bucket_id='n2-studio-v1' and (storage.foldername(name))[1]=(select auth.uid())::text);
-- Existing permissive policies from another product must not open the N² bucket.
-- For all other buckets this restrictive policy is a no-op.
drop policy if exists n2studio_boundary on storage.objects;
create policy n2studio_boundary on storage.objects as restrictive for all to public
using(bucket_id<>'n2-studio-v1' or (storage.foldername(name))[1]=(select auth.uid())::text)
with check(bucket_id<>'n2-studio-v1' or (storage.foldername(name))[1]=(select auth.uid())::text);
commit;
