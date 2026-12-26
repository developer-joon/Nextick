-- 실시간 현황(잠금 화면 카드)을 켠 루틴. 이미 있는 루틴은 끔이다.
alter table routines add column live boolean not null default false;
-- 카드 시작용 토큰. 옛 앱이거나 iOS 설정에서 실시간 현황을 껐으면 null이다.
alter table devices add column live_start_token text;
-- 이 기기에 저장된 내 소리(my-<uuid>). 여기에 없는 기기에는 기본음을 보낸다.
alter table devices add column custom_sounds text[] not null default '{}';

-- 떠 있거나 곧 띄울 카드. 끝나면 행을 지운다.
create table live_activities (
  id uuid primary key default gen_random_uuid(),
  delivery_id uuid not null references deliveries(id) on delete cascade,
  device_id uuid not null references devices(id) on delete cascade,
  created_at timestamptz not null,
  expires_at timestamptz not null,
  state jsonb not null, -- 마지막으로 보낸 content-state
  source text, inputs jsonb, -- 버스·지하철 갱신용. 갱신하지 않는 카드는 null
  started boolean not null default false,
  update_token text,
  attempts int not null default 0,
  next_at timestamptz not null, -- 다음 시작 시도 또는 갱신
  end_at timestamptz, -- 다음 종료 재시도
  sent_at timestamptz, -- 마지막 갱신 푸시
  urgent_sent boolean not null default false, -- 3분 이하를 높은 우선순위로 이미 보냈는지
  unique (delivery_id, device_id)
);
create index live_activities_device on live_activities (device_id);

-- 카드 갱신이 쓴 제공처별 하루 호출 수(서울 날짜). 일반 알림 몫을 남기는 상한에 쓴다.
create table live_api_calls (
  provider text not null,
  day date not null,
  n int not null,
  primary key (provider, day)
);
