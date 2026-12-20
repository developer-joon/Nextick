-- 주기형 요일 선택: 주 단위 주기에서 보낼 요일(1=월 ... 7=일). null이면 시작일 기준 반복.
alter table templates add column cycle_weekdays smallint[]
  check (cycle_weekdays is null or (cardinality(cycle_weekdays) between 1 and 7 and cycle_weekdays <@ array[1,2,3,4,5,6,7]::smallint[]));
alter table routines add column cycle_weekdays smallint[]
  check (cycle_weekdays is null or (cardinality(cycle_weekdays) between 1 and 7 and cycle_weekdays <@ array[1,2,3,4,5,6,7]::smallint[]));
