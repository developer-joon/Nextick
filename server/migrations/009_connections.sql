-- 연결(연인·보호자). user_a는 코드를 만든 사람이다. 탈퇴한 쪽은 null이 되고 남은 쪽은 끊긴 연결로 본다.
create table connections (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('couple', 'guardian')),
  user_a uuid references users(id) on delete set null,
  user_b uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  ended_at timestamptz
);
create index connections_user_a on connections (user_a);
create index connections_user_b on connections (user_b);

create table connection_codes (
  code text primary key,
  user_id uuid not null unique references users(id) on delete cascade,
  kind text not null check (kind in ('couple', 'guardian')),
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create table connection_code_failures (
  user_id uuid not null references users(id) on delete cascade,
  created_at timestamptz not null default now()
);
create index connection_code_failures_user on connection_code_failures (user_id, created_at);

alter table routines
  add column sender_id uuid references users(id) on delete set null,
  add column connection_id uuid references connections(id) on delete set null,
  add column response_minutes int check (response_minutes in (5, 15, 30, 60)),
  add column stopped_by text check (stopped_by in ('sender', 'recipient', 'disconnect'));
create index routines_connection on routines (connection_id) where connection_id is not null;

alter table deliveries
  add column notified_done_at timestamptz,
  add column notified_missed_at timestamptz;

alter table push_messages drop constraint push_messages_kind_check;
alter table push_messages add constraint push_messages_kind_check
  check (kind in ('comment', 'new_routine', 'new_follower', 'moderation', 'connection_new', 'connection_done', 'connection_missed'));
alter table reports drop constraint reports_target_type_check;
alter table reports add constraint reports_target_type_check
  check (target_type in ('template', 'comment', 'user', 'sent_reminder'));
alter table viewer_hides drop constraint viewer_hides_target_type_check;
alter table viewer_hides add constraint viewer_hides_target_type_check
  check (target_type in ('template', 'comment', 'user', 'sent_reminder'));
