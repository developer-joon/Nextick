# Nextick 출시 준비: 광고·동의·작성 가이드·영어 단어 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 1.0 심사 전에 허브·히스토리 네이티브 광고, UMP·ATT 동의(㊻), 작성 가이드(㉙)를 넣고, 공개하지 않은 영어 단어 300 공식 루틴 초안을 만든다.

**Architecture:**
- 순수 규칙(광고 단위 선택, 광고 자리 계산, ㊻ 표시 조건)은 `NextickKit`에 두고 단위 테스트한다.
- 앱의 `NextickApp/Ads/`에 SDK를 다루는 코드를 모은다: `AdsManager`(UMP·SDK 시작·환경 판별·ATT), `NativeAdSlotStore`(목록 화면 하나의 광고 자리별 로드), `NativeAdCard`(UIKit `NativeAdView`를 감싼 SwiftUI 뷰).
- 작성 가이드는 SwiftUI 화면 하나와 서버의 "공식 템플릿을 slug로 열기" 한 가지 변경.
- 단어는 서버 `content/words/`(원본)와 `content/drafts/`(공개하지 않은 루틴 JSON). 시드 코드는 바꾸지 않는다.

**Tech Stack:** iOS 18 SwiftUI, XcodeGen, Google Mobile Ads SDK 13.13.0, Google UMP SDK 3.1.0, StoreKit 2 `AppTransaction`, AppTrackingTransparency. 서버 TypeScript, Fastify 5, vitest.

**Spec:** `docs/superpowers/specs/2026-12-23-nextick-ads-guide-words-design.md` (상위: `docs/superpowers/specs/2026-11-01-nextick-routine-app-design.md`)

## Global Constraints

- 광고 앱 ID `ca-app-pub-2281035356217685~4498098800`. 허브 단위 `ca-app-pub-2281035356217685/1742335698`, 히스토리 단위 `ca-app-pub-2281035356217685/8498694585`. 테스트 네이티브 단위 `ca-app-pub-3940256099942544/3986624511`.
- 실제 단위는 `AppTransaction` 환경이 `production`일 때만. 그 밖(sandbox, xcode, 확인 실패)은 테스트 단위. 환경을 확인하기 전에는 광고를 요청하지 않는다.
- UMP가 `canRequestAds`일 때만 SDK를 시작하고 광고를 요청한다.
- 광고는 `HubView` 템플릿 목록과 `HistoryView`에만. 3, 13, 23…번째 카드 뒤(0부터 센 인덱스 2, 12, 22…). 목록이 3개 미만이면 없음. 히스토리는 연도 그룹을 이어서 센다.
- 광고를 못 받았거나 받는 중이면 그 자리는 아무것도 그리지 않는다(높이 0).
- 광고 카드: "광고" 표시, 제목, 광고주, 행동 버튼, 아이콘(있으면), 왼쪽 MediaView 120×120pt 이상, 배경 `#2a2a35` 계열로 앱 카드와 구분.
- ㊻ 문구: 제목 "🎯 Nextick은 광고로 무료로 운영돼요", 본문 "다음 화면에서 허용하면 관심사에 맞는 광고가 나와요. 거절해도 모든 기능을 그대로 쓸 수 있어요.", 버튼 "계속".
- `NSUserTrackingUsageDescription`: "허용하면 관심사에 맞는 광고가 나와요. 거절해도 모든 기능을 그대로 쓸 수 있어요."
- ㉞ "광고 설정" 행은 UMP 개인정보 옵션이 필요할 때만 보인다.
- 앱 문자열은 한국어, `Localizable.xcstrings`. 디자인은 기존 `Theme` 사용.
- iOS 테스트: `cd ios/NextickKit && swift test`. 앱 빌드: `cd ios && xcodegen generate && xcodebuild -project Nextick.xcodeproj -scheme NextickApp -destination 'generic/platform=iOS Simulator' build`.
- 서버 테스트: `server/`에서 `npx vitest run`, `npm run typecheck`(DB는 Docker `server-postgres-1`, 꺼져 있으면 `docker start server-postgres-1`).
- SDK의 Swift API 이름은 버전마다 바뀌었다. 패키지를 받은 뒤 `ios/` 아래 DerivedData의 SourcePackages 헤더나 Google 공식 문서(developers.google.com/admob/ios)로 확인하고 추측하지 않는다.
- 커밋 트레일러: `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. 광고 로드 실패·오프라인·동의 없음 → 목록에 빈 카드나 간격이 남지 않는다(Task 4).
2. 목록을 당겨 새로 고침하거나 검색어를 바꿔 목록 길이가 줄면, 없는 자리의 광고가 남지 않는다(Task 4).
3. 루틴 시작 직후 ㉓ 알림 안내와 ㊻이 동시에 뜨지 않는다(Task 3).
4. ATT를 이미 허용·거절한 사용자는 ㊻을 보지 않는다(Task 1, 3).
5. 단어 JSON에 빈 뜻·중복 단어가 없고, drafts 루틴을 시드에 넣어도 통과한다(Task 6).

---

### Task 1: 광고 규칙 (NextickKit)

**Files:**
- Create: `ios/NextickKit/Sources/NextickKit/AdRules.swift`
- Test: `ios/NextickKit/Tests/NextickKitTests/AdRulesTests.swift`

**Interfaces:**
- Produces:
  - `public enum AdPlacement: Sendable { case hub, history }`
  - `public enum AdUnits { public static func unitID(_ placement: AdPlacement, production: Bool) -> String }`
  - `public enum AdSlots { public static func isAdAfter(index: Int, count: Int) -> Bool; public static func slotNumber(afterIndex: Int) -> Int? }` — `slotNumber`는 2→0, 12→1, 22→2, 그 밖 nil.
  - `public enum TrackingPrimerRule { public static func shouldShow(trackingUndetermined: Bool, alreadyShown: Bool, otherPrimerShowing: Bool) -> Bool }`

- [ ] **Step 1: 실패하는 테스트**

```swift
func testUnitIDs() {
    XCTAssertEqual(AdUnits.unitID(.hub, production: true), "ca-app-pub-2281035356217685/1742335698")
    XCTAssertEqual(AdUnits.unitID(.history, production: true), "ca-app-pub-2281035356217685/8498694585")
    XCTAssertEqual(AdUnits.unitID(.hub, production: false), "ca-app-pub-3940256099942544/3986624511")
    XCTAssertEqual(AdUnits.unitID(.history, production: false), "ca-app-pub-3940256099942544/3986624511")
}
func testSlots() {
    XCTAssertEqual((0..<30).filter { AdSlots.isAdAfter(index: $0, count: 30) }, [2, 12, 22])
    XCTAssertEqual((0..<2).filter { AdSlots.isAdAfter(index: $0, count: 2) }, [])
    XCTAssertEqual((0..<3).filter { AdSlots.isAdAfter(index: $0, count: 3) }, [2])
    XCTAssertEqual(AdSlots.slotNumber(afterIndex: 12), 1)
    XCTAssertNil(AdSlots.slotNumber(afterIndex: 5))
}
func testTrackingPrimer() {
    XCTAssertTrue(TrackingPrimerRule.shouldShow(trackingUndetermined: true, alreadyShown: false, otherPrimerShowing: false))
    XCTAssertFalse(TrackingPrimerRule.shouldShow(trackingUndetermined: false, alreadyShown: false, otherPrimerShowing: false))
    XCTAssertFalse(TrackingPrimerRule.shouldShow(trackingUndetermined: true, alreadyShown: true, otherPrimerShowing: false))
    XCTAssertFalse(TrackingPrimerRule.shouldShow(trackingUndetermined: true, alreadyShown: false, otherPrimerShowing: true))
}
```

- [ ] **Step 2: `swift test --filter AdRulesTests` 실패 확인** (타입 없음)
- [ ] **Step 3: `AdRules.swift` 구현**
- [ ] **Step 4: `swift test` 전체 통과 확인**
- [ ] **Step 5: 커밋** `feat(ios): ad unit, slot and tracking primer rules`

### Task 2: SDK 연결, UMP 동의, 광고 설정 행

**Files:**
- Modify: `ios/project.yml` (packages `GoogleMobileAds` = `https://github.com/googleads/swift-package-manager-google-mobile-ads` exactVersion `13.13.0`, `GoogleUMP` = `https://github.com/googleads/swift-package-manager-google-user-messaging-platform` exactVersion `3.1.0`; NextickApp 의존성에 두 제품 추가; Info 속성 `GADApplicationIdentifier`, `NSUserTrackingUsageDescription`, `SKAdNetworkItems`)
- Modify: `ios/NextickApp/Info-Debug.plist` (손으로 쓴 Debug용 plist라 같은 세 키를 넣는다)
- Create: `ios/NextickApp/Ads/AdsManager.swift`
- Modify: `ios/NextickApp/NextickApp.swift` (앱이 active가 될 때 `AdsManager.shared.refreshConsent()`)
- Modify: `ios/NextickApp/Account/MyInfoView.swift` ("광고 설정" 행)
- Modify: `ios/NextickApp/Localizable.xcstrings`

**Interfaces:**
- Consumes: Task 1 `AdUnits`, `AdPlacement`.
- Produces (`@MainActor @Observable final class AdsManager`, `static let shared`):
  - `private(set) var canRequestAds: Bool` — UMP가 허락하고 SDK 시작과 환경 판별이 끝난 뒤 true.
  - `private(set) var showsPrivacyOptions: Bool` — UMP 개인정보 옵션 필요 여부.
  - `func refreshConsent() async` — UMP 갱신 → 필요하면 동의 양식(최상단 뷰 컨트롤러에서) → `canRequestAds`면 SDK 시작(한 번) → `AppTransaction` 환경 판별(한 번).
  - `func unitID(_ placement: AdPlacement) -> String` — 판별 결과로 `AdUnits.unitID` 호출.
  - `func presentPrivacyOptions() async`
  - `private(set) var isConsentFormShowing: Bool` — Task 3이 ㊻ 겹침 판단에 쓴다.

- [ ] **Step 1:** `SKAdNetworkItems` 목록을 Google 공식 문서(https://developers.google.com/admob/ios/quick-start 의 Info.plist 갱신 절)에서 그대로 가져와 `project.yml`과 `Info-Debug.plist`에 넣는다. 일부만 넣지 않는다.
- [ ] **Step 2:** `xcodegen generate` 후 패키지를 받고, 받은 SDK 헤더로 UMP(`requestConsentInfoUpdate`, `loadAndPresentIfRequired`, `canRequestAds`, `privacyOptionsRequirementStatus`, `presentPrivacyOptionsForm`)와 광고 SDK 시작 API 이름을 확인한다.
- [ ] **Step 3:** `AdsManager` 구현. 실패(네트워크 등)는 삼키고 `canRequestAds`를 UMP 값대로 둔다. `AppTransaction.shared`가 실패하거나 검증 실패면 production 아님으로 본다. DEBUG 빌드에서만 UMP 디버그 지역을 쓸 수 있게 `DevSettingsView`가 아니라 launch argument `-UMPDebugEEA`가 있을 때 EEA로 둔다(기기 확인용).
- [ ] **Step 4:** `MyInfoView`의 기존 섹션 구성을 따라 `showsPrivacyOptions`일 때만 "광고 설정" 버튼 행을 넣는다.
- [ ] **Step 5:** 앱 빌드 성공 확인(Global Constraints의 xcodebuild 명령), `swift test` 통과.
- [ ] **Step 6: 커밋** `feat(ios): Google Mobile Ads and UMP consent`

### Task 3: ㊻ 광고 추적 안내와 ATT

**Files:**
- Create: `ios/NextickApp/Ads/TrackingPrimerView.swift`
- Modify: `ios/NextickApp/Ads/AdsManager.swift` (`showsTrackingPrimer`, `routineStarted()`, `closeTrackingPrimer()`)
- Modify: `ios/NextickApp/Hub/StartRoutineSheet.swift` (`startTemplate` 성공 뒤 `AdsManager.shared.routineStarted()`)
- Modify: `ios/NextickApp/History/HistoryDetailView.swift` (`restart` 성공 뒤 같은 호출)
- Modify: `ios/NextickApp/RootView.swift` (㊻ `fullScreenCover`, ㉓과 같은 방식)
- Modify: `ios/NextickApp/Localizable.xcstrings`

**Interfaces:**
- Consumes: Task 1 `TrackingPrimerRule`; Task 2 `AdsManager.isConsentFormShowing`; `SessionStore.showsNotificationPrimer`.
- Produces: `AdsManager.showsTrackingPrimer: Bool`, `func routineStarted()`, `func closeTrackingPrimer() async`.

- [ ] **Step 1:** `routineStarted()`: `TrackingPrimerRule.shouldShow(trackingUndetermined: ATTrackingManager.trackingAuthorizationStatus == .notDetermined, alreadyShown: UserDefaults "trackingPrimerShown", otherPrimerShowing: SessionStore.shared.showsNotificationPrimer || isConsentFormShowing)`이면 `showsTrackingPrimer = true`. ㉓이 떠 있어서 못 띄운 경우는 ㉓이 닫힐 때(`SessionStore.closeNotificationPrimer` 끝) 다시 확인할 수 있게 `pendingTrackingPrimer` 플래그를 두고 RootView의 ㉓ 닫힘에서 `AdsManager.shared.retryTrackingPrimer()`를 부른다.
- [ ] **Step 2:** `TrackingPrimerView`: 시안 ㊻(`05-additional-screens.html`) 배치, Global Constraints의 문구. "계속" → `closeTrackingPrimer()`: 플래그 저장, 화면 닫기, `ATTrackingManager.requestTrackingAuthorization` 호출(화면이 닫힌 뒤 불러야 시스템 창이 뜬다).
- [ ] **Step 3:** 앱 빌드 성공, `swift test` 통과.
- [ ] **Step 4: 커밋** `feat(ios): tracking primer before ATT after first routine start`

### Task 4: 네이티브 광고 카드와 목록 삽입

**Files:**
- Create: `ios/NextickApp/Ads/NativeAdSlotStore.swift`
- Create: `ios/NextickApp/Ads/NativeAdCard.swift`
- Modify: `ios/NextickApp/Hub/HubView.swift` (`list`의 `ForEach(hub.templates)`)
- Modify: `ios/NextickApp/History/HistoryView.swift` (`list`의 연도 그룹 `ForEach`)
- Modify: `ios/NextickApp/Localizable.xcstrings`

**Interfaces:**
- Consumes: Task 1 `AdSlots`, `AdPlacement`; Task 2 `AdsManager.shared.canRequestAds`, `unitID(_:)`.
- Produces:
  - `@MainActor @Observable final class NativeAdSlotStore { init(placement: AdPlacement); func ad(slot: Int) -> NativeAd?; func load(slot: Int); func reset() }` — 자리마다 광고 하나를 한 번만 요청(이미 요청 중이거나 받았으면 무시), 실패한 자리는 그 화면에서 다시 요청하지 않는다. `reset()`은 모두 비운다.
  - `struct NativeAdCard: View { let ad: NativeAd }`

- [ ] **Step 1:** `NativeAdSlotStore`: `canRequestAds`가 false면 `load`는 아무것도 하지 않는다. 광고 로더는 자리마다 하나, `rootViewController`는 최상단 뷰 컨트롤러.
- [ ] **Step 2:** `NativeAdCard`: `UIViewRepresentable`로 SDK `NativeAdView`를 만들고 headline·advertiser·callToAction·icon·mediaView를 연결한다. 행동 버튼은 사용자 상호작용을 끄고 SDK가 클릭을 받게 한다(SDK 문서 방식). 배치는 Global Constraints의 광고 카드 규칙. 높이는 고정값(예: 140pt)으로 둬서 목록에서 흔들리지 않게 한다.
- [ ] **Step 3:** `HubView`: `ForEach(Array(hub.templates.enumerated()), id: \.element.id)`로 바꿔 각 카드 뒤에 `if let slot = AdSlots.slotNumber(afterIndex: i), AdSlots.isAdAfter(index: i, count: hub.templates.count)`면 `adSlot(slot)`(광고가 있으면 카드, 없으면 `Color.clear.frame(height: 0)`에 `.task { ads.load(slot:) }`). 검색어·카테고리·정렬이 바뀌거나 `reload()`되면 `ads.reset()`. 기존 `loadMoreIfNeeded` 동작은 그대로.
- [ ] **Step 4:** `HistoryView`: 연도 그룹을 이어서 센 전체 인덱스로 같은 규칙. `.refreshable`에서 `reset()`.
- [ ] **Step 5:** 앱 빌드 성공. 시뮬레이터에서 실행해 허브에 테스트 광고가 3번째 카드 뒤에 보이는지 스크린샷으로 확인(가능하면). 
- [ ] **Step 6: 커밋** `feat(ios): native ad cards in hub and history lists`

### Task 5: 작성 가이드 ㉙

**Files:**
- Modify: `server/src/routes/catalog.ts` (`GET /v1/templates/:id`: UUID가 아니면 `slug`로 공식(`is_official`)·공개 템플릿을 찾는다. 그 밖은 지금처럼 404)
- Test: `server/test/` 의 기존 카탈로그 테스트 파일에 케이스 추가
- Create: `ios/NextickApp/Hub/AuthoringGuideView.swift`
- Modify: `ios/NextickApp/Hub/HubView.swift` (진입점)
- Modify: `ios/NextickApp/Localizable.xcstrings`
- Create: `docs/guides/routine-authoring.md`

**Interfaces:**
- Consumes: `APIClient.template(id:)`(slug를 그대로 넘긴다), `TemplateDetail`, 기존 `HubRoute.template(id)`.
- Produces: `struct AuthoringGuideView: View { let session: SessionStore; let onOpenTemplate: (String) -> Void }`

- [ ] **Step 1: 서버 실패 테스트**: `GET /v1/templates/travel-abroad` → 200, `id`는 UUID, `name` "해외여행 준비 체크리스트". `GET /v1/templates/no-such-slug` → 404. 사용자가 만든 공개 템플릿의 slug(없으면 null)로는 열리지 않는다.
- [ ] **Step 2:** 구현, `npx vitest run`과 `npm run typecheck` 통과.
- [ ] **Step 3:** `AuthoringGuideView`: 시안 ㉙(`05-additional-screens.html`) — 제목 "루틴 만드는 법", 부제 "3분이면 충분해요", "좋은 루틴 만들기" 4단계(설계 문서 6장 문구 그대로), "공식 예시 보면서 만들기"에 `travel-abroad`, `home-savings-10y`, `english-words-300`을 slug로 불러 받은 것만 카드로 보인다(404면 숨김). 카드를 누르면 `onOpenTemplate(detail.id)`.
- [ ] **Step 4:** `HubView` 툴바 왼쪽(`topBarLeading`)에 "루틴 만드는 법" 버튼 → `navigationDestination`으로 가이드, `onOpenTemplate`은 `path.append(.template(id))`.
- [ ] **Step 5:** `docs/guides/routine-authoring.md`: 같은 4단계와 단계마다 2~3줄 설명·예시(종류별 예: 해외여행 준비=기준 날짜형, 10년 적금=주기형, 영어 단어=목록형; 버튼 문구 예 "외웠어요"·"납입했어요"; 공식 데이터 `{{환율}}` 예; 저작권 있는 자료 금지).
- [ ] **Step 6:** 앱 빌드 성공.
- [ ] **Step 7: 커밋** `feat: routine authoring guide`

### Task 6: 영어 단어 300 초안 (공개하지 않음)

**Files:**
- Create: `server/content/words/ngsl-source.csv` (NGSL 1.2 원본에서 순위·단어만, 맨 위 주석에 출처·CC BY-SA 4.0)
- Create: `server/content/words/ngsl-300.json`
- Create: `server/content/words/ngsl-300-review.csv`
- Create: `server/scripts/build-words-routine.mjs`
- Create: `server/content/drafts/english-words-300.json`
- Create: `server/content/words/README.md` (출처, 라이선스 CC BY-SA 4.0, 검수 절차, 공개 방법: drafts → official로 옮기고 서버 배포)
- Test: `server/test/words.test.ts`

**Interfaces:**
- Produces: `ngsl-300.json` = `{ "source": "New General Service List 1.2 (CC BY-SA 4.0)", "license": "CC BY-SA 4.0", "words": [{ "rank": number, "word": string, "meaning": string, "example": string, "exampleKo": string }] }` (300개, rank 오름차순)

- [ ] **Step 1:** NGSL 1.2 목록을 공식 사이트(https://www.newgeneralservicelist.com/new-general-service-list)에서 받아 `ngsl-source.csv`로 저장. 받을 수 없으면 BLOCKED로 보고한다(목록을 지어내지 않는다).
- [ ] **Step 2:** 순위 801~1,400에서 고유명사·숫자·약어·너무 기초적인 단어를 빼고 순서대로 300개. 단어마다 한글 뜻(대표 뜻 1~2개, 짧게), 직접 쓴 쉬운 영어 예문 1개(15단어 이하), 예문 한글 번역. `ngsl-300.json`과 같은 내용의 `ngsl-300-review.csv`(열: rank,word,meaning,example,exampleKo,ok — ok는 비워 둠).
- [ ] **Step 3: 실패 테스트** `words.test.ts`: 300개, 단어 중복 없음, 모든 칸 비어 있지 않음, rank 801~1400 안; `drafts/english-words-300.json`을 임시 디렉터리에 복사해 `seedOfficial`에 넣으면 성공하고 항목 300개, `kind` 'list', `listPerDay` 3, `categoryId` 'study', `buttonLabel` "외웠어요", 첫 항목 제목이 `${word} · ${meaning}`, 내용이 `${example}\n${exampleKo}`; 실제 `content/official/`로 시드하면 `english-words-300`이 없다.
- [ ] **Step 4:** `build-words-routine.mjs`로 drafts JSON 생성: slug `english-words-300`, 이름 "영어 단어 300", emoji "📖", 설명 "하루 3개씩 100일, 꼭 알아야 할 영어 단어를 알림으로 받아요", `listSendMode`는 기존 공식 목록형·시드 기본값과 같은 값(시드 코드·기존 목록형 테스트에서 확인).
- [ ] **Step 5:** `npx vitest run`, `npm run typecheck` 통과.
- [ ] **Step 6: 커밋** `feat(server): draft English 300 words routine (unpublished)`

### Task 7: 빌드 번호

**Files:**
- Modify: `ios/project.yml` (`CURRENT_PROJECT_VERSION: "8"`)

- [ ] **Step 1:** 값 변경, `xcodegen generate`, 앱 빌드 성공.
- [ ] **Step 2: 커밋** `chore(ios): build 8`

(아카이브·TestFlight 업로드, App Store Connect 개인정보·연령 등급·심사 메모, 심사 제출은 컨트롤러가 사용자 확인을 받아 진행한다.)
