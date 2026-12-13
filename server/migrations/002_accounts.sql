-- 로그인 계정: 1단계 개발 사용자 행이 남아 있으므로 새 열은 모두 null 허용
alter table users
  add column nickname text unique,
  add column terms_version text,
  add column terms_agreed_at timestamptz,
  add column age_confirmed_at timestamptz;

create table identities (
  provider text not null check (provider in ('apple', 'google', 'kakao')),
  subject text not null,
  user_id uuid not null references users(id) on delete cascade,
  apple_refresh_token text,
  created_at timestamptz not null default now(),
  primary key (provider, subject)
);
create index identities_user on identities(user_id);

create table refresh_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  token_hash text not null unique,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);
create index refresh_tokens_user on refresh_tokens(user_id);
