-- 루틴별 알림 소리. null이면 기본음이다. 이미 있는 루틴은 기본음을 유지한다.
alter table routines add column sound text;
-- 소리 파일이 들어 있는 앱인지. 옛 앱은 보내지 않아 false로 남고 기본음을 받는다.
alter table devices add column sounds boolean not null default false;
