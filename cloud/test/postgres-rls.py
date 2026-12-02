"""Real RLS/lease checks in a disposable Unix-socket server (TCP disabled).

Run: python3 app/cloud/test/postgres-rls.py
Optional PG_BINDIR points at the directory containing initdb/pg_ctl/psql.
Never connects to an existing cluster or uses single-user mode for assertions.
"""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import os
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
OWNER_A = '11111111-1111-4111-8111-111111111111'
OWNER_B = '22222222-2222-4222-8222-222222222222'
ENV = {k: v for k, v in os.environ.items() if not k.startswith('PG')}
ENV['LC_ALL'] = 'C'


def binary(name):
    if os.environ.get('PG_BINDIR'):
        path = Path(os.environ['PG_BINDIR']) / name
        if path.is_file():
            return str(path)
        raise RuntimeError(f'Missing {name} in PG_BINDIR')
    path = shutil.which(name)
    if path:
        return path
    config = shutil.which('pg_config')
    if config:
        bindir = subprocess.check_output([config, '--bindir'], text=True).strip()
        path = Path(bindir) / name
        if path.is_file():
            return str(path)
    raise RuntimeError(f'{name} unavailable; put PostgreSQL tools on PATH or set PG_BINDIR')


def run(*args, check=True, **kwargs):
    result = subprocess.run(args, capture_output=True, text=True, env=ENV, timeout=45, **kwargs)
    if check and result.returncode:
        raise RuntimeError(result.stdout + '\n' + result.stderr)
    return result


BOOTSTRAP = f'''
create role anon login nosuperuser nobypassrls noinherit;
create role authenticated login nosuperuser nobypassrls noinherit;
create role service_role login nosuperuser bypassrls noinherit;
create schema auth;create schema storage;
create table auth.users(id uuid primary key);
create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
grant usage on schema public,auth,storage to anon,authenticated,service_role;
create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
create table storage.objects(id uuid default gen_random_uuid(),bucket_id text,name text,metadata jsonb);
create function storage.foldername(text) returns text[] language sql immutable as $$select (string_to_array($1,'/'))[1:array_length(string_to_array($1,'/'),1)-1]$$;
alter table storage.objects enable row level security;
grant all on storage.objects to authenticated;
-- Deliberately broad policy left by an unrelated product.
create policy existing_product on storage.objects for all to authenticated using(true) with check(true);
insert into auth.users values('{OWNER_A}'),('{OWNER_B}');
'''

# Every policy assertion runs through a fresh authenticated LOGIN connection,
# never a superuser session using SET ROLE. Fail closed if RLS is not active.
NORMAL_SESSION = '''
do $$begin
  if session_user<>'authenticated' or current_user<>'authenticated'
     or exists(select 1 from pg_roles where rolname=current_user and (rolsuper or rolbypassrls))
     or not row_security_active('public.n2studio_students')
     or not row_security_active('storage.objects') then
    raise exception 'FAILED: harness is bypassing RLS';
  end if;
end $$;
'''
PRIVATE_CHECKS = '''
do $$begin
  begin
    perform * from public.n2studio_shares;
    raise exception 'FAILED: capability hashes exposed';
  exception when insufficient_privilege then null;end;
  begin
    perform * from public.n2studio_integrations;
    raise exception 'FAILED: encrypted integration state exposed';
  exception when insufficient_privilege then null;end;
  begin
    perform public.n2studio_claim_refresh('forged',null,'forged');
    raise exception 'FAILED: public refresh lease accepted';
  exception when insufficient_privilege then null;end;
end $$;
'''


def main():
    initdb, pg_ctl, psql = (binary(name) for name in ('initdb', 'pg_ctl', 'psql'))
    # /tmp avoids the AF_UNIX path limit on macOS. The parent is mode 0700.
    with tempfile.TemporaryDirectory(prefix='n2-pg-', dir='/tmp') as directory:
        base = Path(directory)
        data, socket_dir, log = base/'db', base/'s', base/'server.log'
        socket_dir.mkdir(mode=0o700)
        run(initdb, '-D', str(data), '-U', 'fixture_admin', '--no-locale', '-A', 'trust')
        with (data/'postgresql.conf').open('a') as config:
            config.write(f"\nlisten_addresses = ''\nunix_socket_directories = '{socket_dir}'\n"
                         "unix_socket_permissions = 0700\nport = 5432\nmax_connections = 12\n")
        (data/'pg_hba.conf').write_text('local all all trust\n')

        def sql(text, user='fixture_admin', database='n2_rls_fixture', check=True):
            return run(psql, '-X', '-w', '-h', str(socket_dir), '-p', '5432', '-U', user,
                       '-d', database, '-v', 'ON_ERROR_STOP=1', '-At', input=text, check=check)

        def auth(text, owner):
            return sql(f"select set_config('request.jwt.claim.sub','{owner}',false);\n"
                       + NORMAL_SESSION + text, user='authenticated')

        started = False
        try:
            result = run(pg_ctl, '-D', str(data), '-l', str(log), '-w', '-t', '20', 'start', check=False)
            if result.returncode:
                raise RuntimeError(result.stdout + result.stderr + (log.read_text() if log.exists() else ''))
            started = True
            sql('create database n2_rls_fixture;', database='postgres')
            sql("do $$begin if current_setting('listen_addresses')<>'' then raise exception 'TCP enabled';end if;end $$;")
            print('PASS: disposable server, private Unix socket, TCP disabled', flush=True)
            sql(BOOTSTRAP)
            migration = (ROOT/'migrations/001_studio.sql').read_text()
            refresh = (ROOT/'migrations/002_refresh.sql').read_text()
            for _ in range(2):
                sql(migration)
                sql(refresh)
            auth("""
insert into public.n2studio_students(owner_id,id,name) values(auth.uid(),'one','Fictitious one');
insert into storage.objects(bucket_id,name) values('n2-studio-v1',auth.uid()::text||'/video/video.mp4');
""" + PRIVATE_CHECKS, OWNER_A)
            auth(f'''
do $$declare changed integer;begin
  if (select count(*) from public.n2studio_students)<>0 then raise exception 'FAILED: student isolation';end if;
  if (select count(*) from storage.objects where bucket_id='n2-studio-v1')<>0 then raise exception 'FAILED: object isolation with legacy broad policy';end if;
  update public.n2studio_students set name='forged';get diagnostics changed=row_count;
  if changed<>0 then raise exception 'FAILED: cross-owner update';end if;
  delete from public.n2studio_students;get diagnostics changed=row_count;
  if changed<>0 then raise exception 'FAILED: cross-owner delete';end if;
  begin
    insert into public.n2studio_students(owner_id,id,name) values('{OWNER_A}','forged','Fictitious');
    raise exception 'FAILED: forged owner accepted';
  exception when insufficient_privilege then null;end;
  begin
    insert into storage.objects(bucket_id,name) values('n2-studio-v1','{OWNER_A}/forged');
    raise exception 'FAILED: forged object accepted';
  exception when insufficient_privilege then null;end;
end $$;
insert into public.n2studio_students(owner_id,id,name) values(auth.uid(),'two','Fictitious two');
insert into storage.objects(bucket_id,name) values('other-product','other/file');
''' + PRIVATE_CHECKS, OWNER_B)
            auth("""do $$begin
  if (select count(*) from public.n2studio_students)<>1 then raise exception 'FAILED: owner read';end if;
  if (select count(*) from storage.objects where bucket_id='n2-studio-v1')<>1 then raise exception 'FAILED: owner object read';end if;
end $$;""", OWNER_A)
            sql(PRIVATE_CHECKS, user='anon')
            print('PASS: normal LOGIN roles, RLS active, owner isolation/forgery, private capabilities, legacy storage policy', flush=True)

            # Two independent backend connections compete for one persisted lease.
            def claim(lease):
                result = sql(f"select public.n2studio_claim_refresh('fixture-lease','{OWNER_A}','{lease}');", user='service_role')
                return result.stdout.strip()
            with ThreadPoolExecutor(max_workers=2) as workers:
                claims = list(workers.map(claim, ['worker-one', 'worker-two']))
            if sorted(claims) != ['f', 't']:
                raise RuntimeError(f'FAILED: competing refresh leases: {claims}')
            sql("update public.n2studio_transactions set expires_at=now()-interval '1 second' where hash='fixture-lease';")
            if claim('worker-after-expiry') != 't':
                raise RuntimeError('FAILED: lease after expiry')
            sql(migration)
            sql(refresh)
            sql('''do $$begin
  if (select count(*) from public.n2studio_students)<>2 then raise exception 'FAILED: replay lost rows';end if;
  if (select count(*) from storage.buckets where id='n2-studio-v1' and public=false)<>1 then raise exception 'FAILED: private bucket';end if;
  if not exists(select 1 from storage.objects where bucket_id='other-product') then raise exception 'FAILED: other product changed';end if;
end $$;''')
            print('PASS: concurrent backend refresh lease, expiry, migration replay preserves fixture and other product', flush=True)

            # Separate database: collision rejection must leave existing data alone.
            sql('create database n2_collision_fixture;', database='postgres')
            # Roles belong to the cluster, so reuse them without recreating them.
            collision_bootstrap = BOOTSTRAP[BOOTSTRAP.index('create schema auth;'):]
            sql(collision_bootstrap + "insert into storage.buckets(id,name,public) values('n2-studio-v1','Existing product',true);", database='n2_collision_fixture')
            refused = sql(migration, database='n2_collision_fixture', check=False)
            if not refused.returncode or 'namespace or bucket already in use' not in refused.stderr:
                raise RuntimeError('FAILED: collision not refused: ' + refused.stderr)
            sql('''do $$begin
  if to_regclass('public.n2studio_installation') is not null
     or not exists(select 1 from storage.buckets where id='n2-studio-v1' and name='Existing product' and public=true)
     or not exists(select 1 from pg_policies where schemaname='storage' and policyname='existing_product') then
    raise exception 'FAILED: collision changed existing project';end if;
end $$;''', database='n2_collision_fixture')
            print('PASS: namespace collision refused atomically; existing bucket and policy preserved', flush=True)
        finally:
            # Also stop a partially started postmaster before deleting its data.
            if started or (data/'postmaster.pid').exists():
                run(pg_ctl, '-D', str(data), '-m', 'immediate', '-w', '-t', '20', 'stop')


if __name__ == '__main__':
    main()
