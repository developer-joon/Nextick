-- 주기형 요일 선택: 주 단위 주기에서 보낼 요일(1=월 ... 7=일). null이면 시작일 기준 반복.
alter table templates add column cycle_weekdays smallint[]
  check (cycle_weekdays is null or (cardinality(cycle_weekdays) between 1 and 7 and cycle_weekdays <@ array[1,2,3,4,5,6,7]::smallint[]));
alter table routines add column cycle_weekdays smallint[]
  check (cycle_weekdays is null or (cardinality(cycle_weekdays) between 1 and 7 and cycle_weekdays <@ array[1,2,3,4,5,6,7]::smallint[]));

-- 공식 데이터 캐시: (소스, 입력값)마다 마지막으로 받은 값. 실패하면 failed_at만 바꾸고 이전 값은 둔다.
create table data_cache (
  source text not null,
  input_key text not null,
  values jsonb,
  fetched_at timestamptz,
  failed_at timestamptz,
  primary key (source, input_key)
);

-- 공식 데이터 입력 선택지(종목, 측정소, 역 등)
create table data_options (
  source text not null,
  input text not null,
  code text not null,
  name text not null,
  parent text,
  extra jsonb not null default '{}',
  primary key (source, input, code)
);
create index data_options_name on data_options (source, input, name);

-- 워크플로우: 기준 날짜형은 단계(template_items·routine_items)마다, 주기형은 루틴(templates·routines)에 하나.
-- 모양은 src/data/workflow.ts의 Workflow. 템플릿의 '받는 사람이 고름' 입력은 value null, 사본에는 고른 값이 들어 있다.
alter table templates add column workflow jsonb;
alter table template_items add column workflow jsonb;
alter table routines add column workflow jsonb;
alter table routine_items add column workflow jsonb;

-- 건너뜀: 조건에 맞지 않거나(condition_unmet) 조건을 판단할 값을 받지 못한(data_unavailable) 알림. 사유는 last_error.
alter table deliveries drop constraint deliveries_status_check;
alter table deliveries add constraint deliveries_status_check
  check (status in ('pending','sent','expired','failed','cancelled','skipped'));
-- 보낼 때(또는 건너뛸 때) 쓴 값의 스냅숏. 모양은 src/data/evaluate.ts의 Snapshot.
alter table deliveries add column data_values jsonb;
