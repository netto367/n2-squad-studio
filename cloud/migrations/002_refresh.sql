-- Broker-only lease: one refresh request per account across serverless workers.
begin;
select pg_advisory_xact_lock(hashtext('n2studio-migration-002'));
create or replace function public.n2studio_claim_refresh(k text, who uuid, lease text)
returns boolean language sql security definer set search_path=pg_catalog,public as $$
  with claimed as (
    insert into public.n2studio_transactions(hash,owner_id,kind,sealed,expires_at)
    values(k,who,'integration-refresh',lease,now()+interval '60 seconds')
    on conflict(hash) do update set sealed=excluded.sealed,expires_at=excluded.expires_at
    where public.n2studio_transactions.expires_at<now()
    returning hash
  ) select exists(select 1 from claimed);
$$;
revoke all on function public.n2studio_claim_refresh(text,uuid,text) from public,anon,authenticated;
grant execute on function public.n2studio_claim_refresh(text,uuid,text) to service_role;
commit;
