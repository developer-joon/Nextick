# 루틴별 알림 소리 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans (이 세션에서 직접 구현). 단계는 체크박스로 추적한다.

**Goal:** 새 루틴마다 다른 알림 소리를 무작위로 정하고, 사용자가 수정 화면에서 바꾸게 한다.

**Architecture:** 소리 ID는 `routines.sound`에 둔다(null = 기본음). 서버가 루틴을 만들 때 고르고, 발송할 때 소리 파일이 있는 기기에만 `<id>.caf`를 보낸다. 소리 파일은 iPhone 앱 번들에 넣는다.

**Tech Stack:** Fastify, PostgreSQL, vitest / SwiftUI, NextickKit, XcodeGen, Python 표준 라이브러리 + afconvert

**Spec:** `docs/superpowers/specs/2026-12-26-nextick-sound-live-activity-design.md` 4장. 실시간 현황(5장)은 기기 확인 뒤 별도 계획으로 쓴다.

## Global Constraints

- 소리 8개, 길이 1~2초. 외부 음원을 쓰지 않는다. 사용자가 듣고 확정한다.
- 진행 중인 루틴, 연결로 받은 알림, 커뮤니티·연결 푸시는 기본음이다.
- 1.0·1.1 앱이 받는 페이로드는 지금과 같다(`sound: 'default'`).
- DB는 칸을 더하기만 한다. 운영 배포는 이 계획에 없다(1.0 심사 중).
- 소리 ID: `drop` 물방울, `bell` 종, `marimba` 마림바, `chirp` 새소리, `knock` 노크, `harp` 하프, `pulse` 두근두근, `rise` 해돋이

## Review Focus

- 같은 계정에 옛 앱 기기와 새 앱 기기가 함께 있다 → 기기마다 맞는 소리 (Task 1)
- 새 앱을 쓰다 옛 앱으로 돌아가 다시 등록한다 → 기본음 (Task 1)
- 소리만 바꾼다 → 대기 중인 알림 행이 다시 만들어지지 않는다 (Task 1)
- 루틴이 8개를 넘는다 → 가장 적게 쓰는 소리에서 고른다 (Task 1)
- 서버가 앱이 모르는 소리 ID를 준다 → 수정 화면이 깨지지 않고, 바꾸지 않으면 그대로 둔다 (Task 2)

### Task 1: 서버

**Files:** Create `server/migrations/010_sounds.sql`, `server/src/push/sounds.ts`, `server/test/sounds.test.ts`. Modify `server/src/push/payload.ts`, `server/src/push/worker.ts`, `server/src/routes/devices.ts`, `server/src/routes/routines.ts`, `server/src/routines/store.ts`, `server/src/routines/view.ts`, `server/test/migrate.test.ts`

**Produces:** `SOUND_IDS`, `isSoundId(v): v is SoundId`, `pickSound(c, userId, random?)`; `POST /v1/devices`의 선택 칸 `sounds: boolean`; `PATCH /v1/routines/:id`의 `sound: string | null`; 루틴 상세의 `sound: string | null`

- [x] `sounds.test.ts`에 테스트를 쓰고 실패를 확인한다
- [x] 구현하고 `sounds.test.ts` 통과를 확인한다
- [x] 전체 테스트와 `npm run typecheck` 통과를 확인한다

### Task 2: NextickKit

**Files:** Create `Sources/NextickKit/RoutineSound.swift`, `Tests/NextickKitTests/RoutineSoundTests.swift`. Modify `APIClient.swift`, `RoutineModels.swift`, `APIClientTests.swift`

**Produces:** `enum RoutineSound: String, CaseIterable`(`fileName`), `RoutineDetail.sound: String?`, `RoutineEdit.sound: SoundChoice?`(`.standard`는 null, `.named(String)`), `registerDevice`가 `sounds: true`를 보냄

- [x] 테스트를 쓰고 실패 확인 → 구현 → `swift test --package-path ios/NextickKit` 통과

### Task 3: 소리 파일과 수정 화면

**Files:** Create `ios/scripts/make-sounds.py`, `ios/NextickApp/Sounds/<id>.caf` 8개, `ios/NextickApp/Routine/SoundPickerView.swift`. Modify `ios/NextickApp/Routine/RoutineEditView.swift`, `ios/NextickApp/Localizable.xcstrings`

- [x] 소리를 합성하고 모두 1~2초인지 확인한다
- [x] 수정 화면에 "알림 소리"를 넣는다. 고르면 바로 들려주고, "무음 모드에서는 소리가 나지 않아요"를 적는다
- [x] iOS 빌드가 통과하고 앱 번들에 caf 8개가 들어 있다
- [x] 사용자가 소리를 듣고 확정한다 (2026-12-26)
- [ ] 실제 기기: 새 루틴 알림 소리, 바꾼 소리, Watch 동작을 확인한다
