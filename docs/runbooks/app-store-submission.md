# Nextick 1.0 App Store Connect 입력안

초안이다. 사용자가 확인한 뒤 App Store Connect에 반영한다. 제출은 사용자 승인 후에만 한다.

## 1. 앱 정보

| 항목 | 값 |
|---|---|
| 번들 ID | `ai.breadlab.nextick` (Watch: `ai.breadlab.nextick.watchkitapp`) |
| 버전 / 빌드 | 1.0 (8) |
| 출시 국가 | 대한민국만 |
| 언어 | 한국어 |
| 기본 카테고리 | 생산성 (보조: 라이프스타일) |
| 가격 | 무료, 앱 내 구입 없음 |
| 마케팅 URL | `https://breadlab.ai/nextick/` |
| 지원 URL | `https://breadlab.ai/nextick/support/` |
| 개인정보처리방침 URL | `https://breadlab.ai/nextick/privacy/` |
| 저작권 | `2026 김준우` |
| 암호화 | 면제 (Info.plist `ITSAppUsesNonExemptEncryption = false`, HTTPS만 사용) |
| 콘텐츠 권리 | 제3자 콘텐츠 있음: 공공데이터(기상청, 한국수출입은행, 에어코리아, 서울시 등). 앱의 '자료 출처'에 표시하며, 이용 조건에 맞게 사용 |

## 2. 앱 개인정보 (개인정보 라벨)

"데이터를 수집함"으로 답한다. 추적(Tracking): 예. 근거는 AdMob(ATT 허용 시 IDFA 사용)이다.

| Apple 데이터 유형 | 누가 | 목적 | 사용자와 연결 | 추적에 사용 |
|---|---|---|---|---|
| 식별자 › 사용자 ID | Nextick 서버 (Apple·Google·카카오 사용자 ID) | 앱 기능 | 예 | 아니요 |
| 식별자 › 기기 ID | AdMob (광고 식별자, IDFV) | 제3자 광고, 분석 | 예 | 예 |
| 위치 › 대략적인 위치 | AdMob (IP 기반) | 제3자 광고, 분석 | 아니요 | 예 |
| 사용 데이터 › 제품 상호작용 | AdMob | 제3자 광고, 분석 | 아니요 | 예 |
| 사용 데이터 › 광고 데이터 | AdMob | 제3자 광고, 분석 | 아니요 | 예 |
| 사용자 콘텐츠 › 기타 사용자 콘텐츠 | Nextick 서버 (루틴, 완료 기록, 댓글) | 앱 기능 | 예 | 아니요 |
| 진단 › 충돌 데이터 | AdMob | 분석 | 아니요 | 아니요 |
| 진단 › 성능 데이터 | AdMob | 제3자 광고, 분석 | 아니요 | 아니요 |

- 수집하지 않음: 이메일, 이름, 전화번호, 정확한 위치, 연락처, 사진, 건강, 금융 정보.
  - 소셜 로그인 이메일과 실명은 저장하지 않는다.
  - 날씨와 미세먼지 지역은 사용자가 직접 고르고, GPS는 쓰지 않는다.
- AdMob 항목의 근거는 Google 문서 "Data disclosure"(SDK 13.12.0 기준)다.
  - 이 문서는 '사용자와 연결'과 '추적에 사용'을 정하지 않는다. 표의 해당 값은 Google 안내 관행에 따라 정했다.
  - 추적은 ATT를 허용했을 때만 일어나므로, 추적 항목을 넓게 '예'로 잡았다.

## 3. 연령 등급

설문 답 (Apple 2025 설문 기준):

- 폭력, 성적 콘텐츠, 비속어, 약물, 도박, 공포 등: 모두 "없음"
- 의료·건강 정보: 없음
- 사용자 생성 콘텐츠: 예 (루틴 공개, 댓글). 신고, 차단, 금칙어 필터, 운영자 조치가 있다.
- 메시지·채팅: 아니요 (공개 댓글만 있고, 1:1 메시지는 없다)
- 광고: 예
- 웹 무제한 접근: 아니요
- 연령 확인: 앱 가입 때 만 16세 이상인지 확인한다.

설문 결과보다 높은 등급으로 직접 올릴 수 있다. 앱 가입 조건에 맞춰 16+로 올리는 것을 권장한다.

## 4. 심사 메모 (App Review Information)

- 연락처: 이름, 전화번호, `nextick.support@gmail.com`
- 데모 계정: 없음. "Apple로 로그인"으로 바로 쓸 수 있다.

메모 본문 (영문):

```
Nextick is a routine-reminder app. Users start a routine (from the official hub or made by others) and the server sends push reminders on schedule; Apple Watch shows the same reminders.

Sign in: use "Sign in with Apple" — no demo account is needed. Age gate: users confirm they are 16 or older at sign-up.

User-generated content (Guideline 1.2):
- Terms must be accepted before posting.
- Report: routine (••• menu > 루틴 신고), comment (댓글 신고), user (profile ••• > 사용자 신고).
- Block: ••• menu > 이 사용자 차단. Blocked users' routines and comments are hidden.
- A keyword filter screens routines and comments; the operator reviews reports in an admin console, can hide content and suspend users, and notifies authors, who can appeal in-app (내 정보 > 받은 조치).
- Operator contact: nextick.support@gmail.com

Account deletion: 내 정보 tab > 회원 탈퇴 (deletes personal data and revokes the Sign in with Apple token).

Ads: Google AdMob native ads in the hub and history lists only, labeled "광고". The ATT prompt is shown after the user starts a first routine, preceded by a short explanation screen. All features work without tracking consent. TestFlight builds show test ads; the App Store build uses live ad units.

Official data (weather, exchange rates, air quality, subway, etc.) comes from Korean public data APIs; sources are listed under 내 정보 > 자료 출처 · 문의하기.
```

## 5. 스크린샷과 문구

- 6.9인치 iPhone 스크린샷: 3~10장 (1320×2868 또는 1290×2796)
  - 후보: 내 루틴, 루틴 허브, 루틴 상세, 알림 예시, 히스토리, Watch 알림
  - 광고가 보이는 화면은 넣지 않는다.
- Apple Watch 스크린샷: 1장 이상
- 부제 (30자 이내): 예) "때맞춰 알려주는 루틴"
- 키워드 (100바이트): 예) `루틴,알림,습관,리마인더,D-day,날씨,환율,미세먼지,지하철,워치`
- 홍보 문구, 설명: 사용자 확정 필요

## 6. 제출 전 확인

- [ ] TestFlight 1.0 (8) 기기 확인을 마쳤다 (광고, ㊻ → ATT, 가이드, `official-data-device-check.md` 11~14번).
- [ ] 개인정보처리방침에 공식 데이터 제공처 이름을 넣었다. 지금 방침에는 "제공처 이름은 정해지면 추가"라고만 되어 있다.
- [ ] AdMob 앱 상태를 확인했다. 출시 후 App Store에 연결한다.
- [ ] `https://breadlab.ai/app-ads.txt`가 공개되어 있다.
