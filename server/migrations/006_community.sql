alter table users
  add column bio text not null default '',
  add column color int not null default 0 check (color between 0 and 7),
  add column suspended_at timestamptz,
  add column time_zone text,
  add column notify_routine boolean not null default true,
  add column dnd_start int check (dnd_start between 0 and 1439),
  add column dnd_end int check (dnd_end between 0 and 1439),
  add column notify_follow_new boolean not null default true,
  add column notify_comment boolean not null default true,
  add column notify_new_follower boolean not null default false;

alter table templates add column announced_at timestamptz;
alter table deliveries add column deferred_until timestamptz;

create table comments (
  id uuid primary key default gen_random_uuid(),
  template_id uuid not null references templates(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  body text not null,
  created_at timestamptz not null default now(),
  hidden_at timestamptz
);
create index comments_template on comments (template_id, created_at desc);

create table follows (
  user_id uuid not null references users(id) on delete cascade,
  target_id uuid not null references users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, target_id),
  check (user_id <> target_id)
);
create index follows_target on follows (target_id);

create table blocks (
  user_id uuid not null references users(id) on delete cascade,
  blocked_id uuid not null references users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, blocked_id),
  check (user_id <> blocked_id)
);
create index blocks_blocked on blocks (blocked_id);

create table reports (
  id uuid primary key default gen_random_uuid(),
  reporter_id uuid references users(id) on delete set null,
  target_type text not null check (target_type in ('template', 'comment', 'user')),
  target_id uuid not null,
  reason text not null check (reason in ('abuse', 'spam', 'false_info', 'copyright', 'other')),
  detail text not null default '',
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  unique (reporter_id, target_type, target_id)
);

-- 신고한 사람의 '내 화면에서 숨기기'. 신고 기록(6개월 뒤 삭제)과 따로 두어 계속 숨긴다.
create table viewer_hides (
  user_id uuid not null references users(id) on delete cascade,
  target_type text not null check (target_type in ('template', 'comment', 'user')),
  target_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (user_id, target_type, target_id)
);

create table moderation_actions (
  id uuid primary key default gen_random_uuid(),
  target_type text not null check (target_type in ('template', 'comment', 'user')),
  target_id uuid not null,
  user_id uuid references users(id) on delete cascade,
  action text not null check (action in ('hide', 'suspend')),
  reason text not null,
  created_at timestamptz not null default now(),
  appeal text,
  appealed_at timestamptz,
  resolved_at timestamptz,
  resolution text check (resolution in ('upheld', 'reverted'))
);

create table push_messages (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  kind text not null check (kind in ('comment', 'new_routine', 'new_follower', 'moderation')),
  title text not null,
  body text not null,
  link jsonb not null,
  status text not null default 'pending' check (status in ('pending', 'sent', 'failed', 'cancelled')),
  attempts int not null default 0,
  next_attempt_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  last_error text
);
create index push_messages_due on push_messages (next_attempt_at) where status = 'pending';
