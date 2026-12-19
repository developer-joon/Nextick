create table categories (
  id text primary key,
  name text not null,
  emoji text not null,
  position int not null unique);
insert into categories (id, name, emoji, position) values
  ('travel', '여행', '✈️', 1),
  ('health', '건강·운동', '💪', 2),
  ('diet', '식단·다이어트', '🥗', 3),
  ('mind', '마음·수면', '🧘', 4),
  ('money', '돈·저축', '💰', 5),
  ('invest', '투자·재테크', '📈', 6),
  ('study', '공부·어학', '📖', 7),
  ('exam', '시험·자격증', '🎓', 8),
  ('career', '일·커리어', '💼', 9),
  ('habit', '습관·자기계발', '🌱', 10),
  ('home', '이사·집', '🏠', 11),
  ('living', '생활·집안일', '🧹', 12),
  ('family', '결혼·가족', '💍', 13),
  ('parenting', '육아', '👶', 14),
  ('pet', '반려동물', '🐶', 15),
  ('car', '자동차', '🚗', 16),
  ('holiday', '명절·기념일', '🎉', 17),
  ('hobby', '취미', '🎨', 18),
  ('paperwork', '서류·행정', '📄', 19),
  ('etc', '기타', '📦', 20);

create table templates (
  id uuid primary key default gen_random_uuid(),
  slug text unique,
  author_id uuid references users(id) on delete set null,
  is_official boolean not null default false,
  category_id text not null references categories(id),
  kind text not null check (kind in ('date','cycle','list')),
  name text not null,
  emoji text not null default '',
  description text not null default '',
  button_label text not null default '완료',
  date_label text,
  cycle_unit text check (cycle_unit in ('day','week','month')),
  cycle_interval int,
  cycle_count int,
  cycle_title text,
  cycle_body text,
  list_per_day int,
  list_send_mode text check (list_send_mode in ('each','bundle')),
  downloads int not null default 0,
  hidden_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now());

create table template_items (
  id uuid primary key default gen_random_uuid(),
  template_id uuid not null references templates(id) on delete cascade,
  position int not null,
  title text not null,
  body text not null default '',
  button_label text,
  offset_days int check (offset_days is null or offset_days >= 0),
  unique (template_id, position));

alter table routines
  add column template_id uuid references templates(id) on delete set null,
  add column kind text not null default 'test' check (kind in ('test','date','cycle','list')),
  add column emoji text not null default '',
  add column category_id text references categories(id),
  add column date_label text,
  add column base_date date,
  add column start_date date,
  add column notify_minutes int check (notify_minutes between 0 and 1439),
  add column time_zone text,
  add column cycle_unit text,
  add column cycle_interval int,
  add column cycle_count int,
  add column cycle_title text,
  add column cycle_body text,
  add column list_per_day int,
  add column list_send_mode text,
  add column list_spacing_minutes int not null default 30,
  add column status text not null default 'active' check (status in ('active','finished','deleted','stopped')),
  add column finished_at timestamptz,
  add column deleted_at timestamptz,
  add column updated_at timestamptz not null default now();

create table routine_items (
  id uuid primary key default gen_random_uuid(),
  routine_id uuid not null references routines(id) on delete cascade,
  position int not null,
  title text not null,
  body text not null default '',
  button_label text,
  offset_days int check (offset_days is null or offset_days >= 0),
  unique (routine_id, position) deferrable initially deferred);

alter table deliveries
  add column unit_key text,
  add column item_ids uuid[] not null default '{}',
  add column snoozed_from uuid references deliveries(id) on delete cascade;
alter table deliveries drop constraint deliveries_status_check;
alter table deliveries add constraint deliveries_status_check
  check (status in ('pending','sent','expired','failed','cancelled'));
create index deliveries_routine_unit on deliveries (routine_id, unit_key);
