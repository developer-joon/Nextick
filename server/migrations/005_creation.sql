alter table templates
  add column published boolean not null default true,
  add column source_note text not null default '',
  add column origin_template_id uuid references templates(id) on delete set null,
  add column list_format text check (list_format in ('vocab','sentence','exercise','custom')),
  add column list_columns text[],
  add column likes int not null default 0;

alter table template_items add column fields text[] not null default '{}';
alter table routine_items add column fields text[] not null default '{}';

alter table routines
  add column list_format text,
  add column list_columns text[];

create table template_likes (
  user_id uuid not null references users(id) on delete cascade,
  template_id uuid not null references templates(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, template_id));

create index templates_hub on templates (published, hidden_at, downloads desc);

-- 묶음 발송 단위 키가 day:N에서 day:<YYYY-MM-DD>로 바뀌었다. 기존 행을 새 형식으로 옮긴다.
update deliveries d set unit_key = 'day:' || (r.start_date + (substr(d.unit_key,5)::int - 1))::text
  from routines r where r.id = d.routine_id and d.unit_key ~ '^day:\d+$';
