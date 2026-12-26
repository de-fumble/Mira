-- Mira: Developer API keys, usage logs, and access requests.
-- Run once in Supabase → SQL Editor → New query → paste → Run. Safe to re-run.

create table if not exists public.api_keys (
  id                uuid primary key default gen_random_uuid(),
  owner_name        text not null,
  owner_email       text not null,
  label             text not null default 'Default key',
  key_prefix        text not null,                          -- visible masked prefix, e.g. mira_sk_a1b2c3d4…
  key_hash          text not null unique,                   -- SHA-256 hex digest of full key; plaintext is never stored
  status            text not null default 'active' check (status in ('active', 'paused', 'revoked')),
  quota_limit       integer not null default 500 check (quota_limit >= 0),
  quota_used        integer not null default 0 check (quota_used >= 0),
  requests_count    integer not null default 0 check (requests_count >= 0),
  audio_seconds     numeric(12, 2) not null default 0 check (audio_seconds >= 0),
  characters_count  bigint not null default 0 check (characters_count >= 0),
  price_amount      numeric(12, 2) not null default 0 check (price_amount >= 0),
  price_currency    text not null default 'NGN' check (price_currency in ('NGN', 'USD')),
  billing_type      text not null default 'per_quota' check (billing_type in ('per_quota', 'monthly', 'one_time')),
  payment_status    text not null default 'unpaid' check (payment_status in ('unpaid', 'paid', 'trial')),
  rate_limit_rpm    integer not null default 60 check (rate_limit_rpm >= 1),
  notes             text,
  last_used_at      timestamptz,
  created_by        text,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

create index if not exists api_keys_key_hash_idx on public.api_keys (key_hash);
create index if not exists api_keys_status_idx on public.api_keys (status);
create index if not exists api_keys_owner_email_idx on public.api_keys (owner_email);

create table if not exists public.api_usage_logs (
  id                uuid primary key default gen_random_uuid(),
  api_key_id        uuid not null references public.api_keys (id) on delete cascade,
  method            text not null,
  endpoint          text not null,
  status_code       integer not null,
  quota_units       integer not null default 0,
  audio_seconds     numeric(10, 2) not null default 0,
  characters_count  integer not null default 0,
  latency_ms        integer not null default 0,
  created_at        timestamptz not null default now()
);

create index if not exists api_usage_logs_key_created_idx on public.api_usage_logs (api_key_id, created_at desc);
create index if not exists api_usage_logs_created_idx on public.api_usage_logs (created_at desc);

create table if not exists public.api_access_requests (
  id                uuid primary key default gen_random_uuid(),
  name              text not null,
  email             text not null,
  company           text,
  use_case          text,
  requested_quota   integer not null default 500 check (requested_quota >= 1),
  status            text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  api_key_id        uuid references public.api_keys (id) on delete set null,
  created_at        timestamptz not null default now(),
  reviewed_at       timestamptz,
  reviewed_by       text
);

create index if not exists api_access_requests_status_created_idx on public.api_access_requests (status, created_at desc);

-- Atomic usage metering: updates api_keys counters and appends a usage log row.
create or replace function public.record_api_usage(
  p_key_id        uuid,
  p_units         integer,
  p_audio_seconds numeric,
  p_chars         integer,
  p_method        text,
  p_endpoint      text,
  p_status        integer,
  p_latency_ms    integer
)
returns table (quota_used integer, quota_limit integer)
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.api_keys as k
     set quota_used       = k.quota_used + greatest(0, coalesce(p_units, 0)),
         requests_count   = k.requests_count + 1,
         audio_seconds    = k.audio_seconds + greatest(0, coalesce(p_audio_seconds, 0)),
         characters_count = k.characters_count + greatest(0, coalesce(p_chars, 0)),
         last_used_at     = now(),
         updated_at       = now()
   where k.id = p_key_id
   returning k.quota_used, k.quota_limit
    into quota_used, quota_limit;

  if found then
    insert into public.api_usage_logs (
      api_key_id,
      method,
      endpoint,
      status_code,
      quota_units,
      audio_seconds,
      characters_count,
      latency_ms
    ) values (
      p_key_id,
      p_method,
      p_endpoint,
      p_status,
      greatest(0, coalesce(p_units, 0)),
      greatest(0, coalesce(p_audio_seconds, 0)),
      greatest(0, coalesce(p_chars, 0)),
      greatest(0, coalesce(p_latency_ms, 0))
    );
    return next;
  end if;
end;
$$;

revoke all on function public.record_api_usage(uuid, integer, numeric, integer, text, text, integer, integer) from public, anon, authenticated;

-- Row Level Security on, with NO policies: only the server (secret key) reads
-- or writes developer API records.
alter table public.api_keys enable row level security;
alter table public.api_usage_logs enable row level security;
alter table public.api_access_requests enable row level security;

-- Admin switches: developer_api controls /api/v1/* access; api_paywall requires Paystack payment first.
insert into public.app_settings (key, enabled) values ('developer_api', true), ('api_paywall', false)
on conflict (key) do nothing;
