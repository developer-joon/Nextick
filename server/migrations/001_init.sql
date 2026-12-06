create table users (id uuid primary key default gen_random_uuid(), created_at timestamptz not null default now());
create table devices (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  apns_token text not null unique,
  environment text not null check (environment in ('sandbox','production')),
  updated_at timestamptz not null default now());
create table routines (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  name text not null,
  button_label text not null default '완료',
  created_at timestamptz not null default now());
create table deliveries (
  id uuid primary key default gen_random_uuid(),
  routine_id uuid not null references routines(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  title text not null, body text not null, button_label text not null,
  send_at timestamptz not null,
  status text not null default 'pending' check (status in ('pending','sent','expired','failed')),
  attempts int not null default 0,
  next_attempt_at timestamptz not null,
  sent_at timestamptz, last_error text);
create index deliveries_due on deliveries (next_attempt_at) where status = 'pending';
create table completions (
  id uuid primary key default gen_random_uuid(),
  delivery_id uuid not null unique references deliveries(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  source text not null check (source in ('app','phone','watch')),
  completed_at timestamptz not null,
  created_at timestamptz not null default now());
