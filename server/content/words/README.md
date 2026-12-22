# 영어 단어 300 (초안, 공개 전)

## 출처와 라이선스
- 단어 목록: New General Service List (NGSL) 1.2, https://www.newgeneralservicelist.com/ 의 `NGSL_12_stats.csv`(빈도 순위 SFI Rank).
- 저작자 표시: New General Service List by Browne, C., Culligan, B., and Phillips, J. is licensed under a Creative Commons Attribution-ShareAlike 4.0 International License (CC BY-SA 4.0).
- 이 폴더의 단어 자료(`ngsl-300.json`, `ngsl-300-review.csv`)와 거기서 만든 루틴 JSON은 NGSL의 파생물이라 CC BY-SA 4.0으로 공유한다. 한글 뜻·예문은 AI가 직접 쓴 초안이다(사전·Tatoeba 복사 없음).

## 파일
- `ngsl-source.csv`: NGSL 1.2 순위·단어 원본(2,809개).
- `ngsl-300.json`: 고른 300개. 단어 자료의 원본.
- `ngsl-300-review.csv`: 검수용 표. `ok` 열에 검수 결과를 적는다.
- `../drafts/english-words-300.json`: `node scripts/build-words-routine.mjs`로 `ngsl-300.json`에서 만든 루틴 JSON.

## 고른 방법
순위 801~1,400(실제로는 802~1,187)에서 고유명사·숫자·약어·너무 기초적인 단어를 빼고 순서대로 300개. 건너뛴 단어와 이유(순위 1,187까지):
- 대명사: yourself herself somebody everybody nobody none
- 구어: okay
- 다의어/통화 단위: pound
- 너무 기초: bus fish baby cold hot dog hair clock sing sleep dress star box sea rock river dinner horse farm taxi dance song smile fly fun afternoon weekend telephone radio video hang bar slow clean deep dark dry warm cool heavy safe huge rich cheap expensive wonderful famous dead female male adult library restaurant university newspaper magazine garden clothes
- 기능어: shall nor
- 민감 주제: sex
- 너무 기초(가족): husband brother sister daughter
- 구어 부사: anyway
- 너무 기초 또는 약어형: weather glass leg south email wind blood chair
- 너무 기초(색): blue green
- 대명사/다의어: mine
- 감탄사/구어: yeah
- 너무 기초(통화): dollar

## 검수 절차
1. `ngsl-300-review.csv`를 열어 뜻·예문·번역을 확인하고 `ok`에 표시한다.
2. 고칠 곳은 `ngsl-300.json`을 고친 뒤 `node scripts/build-words-routine.mjs`를 다시 돌린다(CSV도 같은 내용으로 맞춘다).
3. `npx vitest run test/words.test.ts` 통과를 확인한다.

## 공개 방법
`server/content/drafts/english-words-300.json`을 `server/content/official/`로 옮기고 서버를 배포한다(시드가 `official/`만 읽는다). 공식 루틴 개수를 세는 기존 테스트(`seed.test.ts` 등)의 숫자도 함께 맞춘다.
