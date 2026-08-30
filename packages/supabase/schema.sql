-- Rukki × Supabase schema
-- Run once: Supabase Dashboard → SQL Editor → paste → Run.
--
-- Design: mirrors the Firestore layout 1:1 — one Postgres table per
-- collection, each row is (id text primary key, data jsonb) where `data`
-- holds the exact document shape from packages/firestore/src/documents.ts.
-- The app reads/writes whole documents; Postgres stores them as JSONB.

create table if not exists "users"               (id text primary key, data jsonb not null, created_at timestamptz not null default now());
create table if not exists "discordGuilds"       (id text primary key, data jsonb not null, created_at timestamptz not null default now());
create table if not exists "guildMembers"        (id text primary key, data jsonb not null, created_at timestamptz not null default now());
create table if not exists "botInstallations"    (id text primary key, data jsonb not null, created_at timestamptz not null default now());
create table if not exists "guildConfigurations" (id text primary key, data jsonb not null, created_at timestamptz not null default now());
create table if not exists "adVersions"          (id text primary key, data jsonb not null, created_at timestamptz not null default now());
create table if not exists "matchingRules"       (id text primary key, data jsonb not null, created_at timestamptz not null default now());
create table if not exists "schedules"           (id text primary key, data jsonb not null, created_at timestamptz not null default now());
create table if not exists "usageLedger"         (id text primary key, data jsonb not null, created_at timestamptz not null default now());
create table if not exists "jobQueue"            (id text primary key, data jsonb not null, created_at timestamptz not null default now());
create table if not exists "jobLeases"           (id text primary key, data jsonb not null, created_at timestamptz not null default now());
create table if not exists "subscriptions"       (id text primary key, data jsonb not null, created_at timestamptz not null default now());
create table if not exists "entitlementSnapshots"(id text primary key, data jsonb not null, created_at timestamptz not null default now());
create table if not exists "billingEvents"       (id text primary key, data jsonb not null, created_at timestamptz not null default now());
create table if not exists "adminAuditLogs"      (id text primary key, data jsonb not null, created_at timestamptz not null default now());
create table if not exists "featureFlags"        (id text primary key, data jsonb not null, created_at timestamptz not null default now());
create table if not exists "partnerships"        (id text primary key, data jsonb not null, created_at timestamptz not null default now());
create table if not exists "deliveryAttempts"    (id text primary key, data jsonb not null, created_at timestamptz not null default now());
create table if not exists "planDetails"         (id text primary key, data jsonb not null, created_at timestamptz not null default now());
create table if not exists "partnershipTransactions" (id text primary key, data jsonb not null, created_at timestamptz not null default now());
create table if not exists "guildManagers"       (id text primary key, data jsonb not null, created_at timestamptz not null default now());
create table if not exists "aiConfigurations"    (id text primary key, data jsonb not null, created_at timestamptz not null default now());
create table if not exists "activityAggregates"  (id text primary key, data jsonb not null, created_at timestamptz not null default now());
create table if not exists "analysisRuns"        (id text primary key, data jsonb not null, created_at timestamptz not null default now());
create table if not exists "recommendations"     (id text primary key, data jsonb not null, created_at timestamptz not null default now());
create table if not exists "analyzerStatus"      (id text primary key, data jsonb not null, created_at timestamptz not null default now());

-- GIN indexes so `data->>'field' = value` filters stay fast as data grows.
do $$
declare t text;
begin
  foreach t in array array[
    'users','discordGuilds','guildMembers','botInstallations','guildConfigurations',
    'adVersions','matchingRules','schedules','usageLedger','jobQueue','jobLeases',
    'subscriptions','entitlementSnapshots','billingEvents','adminAuditLogs',
    'featureFlags','partnerships','deliveryAttempts','planDetails',
    'partnershipTransactions','guildManagers','aiConfigurations','activityAggregates','analysisRuns','recommendations','analyzerStatus'
  ]
  loop
    execute format(
      'create index if not exists %I on %I using gin (data jsonb_path_ops);',
      'idx_' || t || '_data', t
    );
  end loop;
end $$;

-- Notes:
-- * No RLS is enabled: all app access uses the server-side secret key
--   (service role), which bypasses RLS anyway. Never expose these tables
--   through the publishable/anon key without adding RLS policies first.
-- * The bot worker polls jobQueue every ~5s; on Postgres this costs
--   effectively nothing (no per-read billing).
