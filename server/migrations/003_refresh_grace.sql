-- 회전으로 무효가 된 토큰이 어떤 토큰으로 바뀌었는지: 응답을 잃은 재시도를 재사용과 구분한다.
alter table refresh_tokens
  add column replaced_by uuid references refresh_tokens(id) on delete set null;
