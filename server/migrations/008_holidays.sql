-- 공휴일 목록(특일 정보 API에서 해마다 받아 채운다)
create table holidays (
  day date primary key,
  name text not null
);

-- 공휴일에는 쉬기
alter table templates add column skip_holidays boolean not null default false;
alter table routines add column skip_holidays boolean not null default false;
