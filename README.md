<div align="center">

<img src="docs/images/icon.png" width="112" alt="Nextick 앱 아이콘">

# Nextick

**내가 정한 계획을 적절한 순간에 알려주는 앱**

남이 만들어 둔 루틴을 골라 내 날짜만 넣으면, 해야 할 때 iPhone과 Apple Watch로 알려줍니다.

![iOS 18+](https://img.shields.io/badge/iOS-18%2B-000000?logo=apple&logoColor=white)
![watchOS 11+](https://img.shields.io/badge/watchOS-11%2B-000000?logo=apple&logoColor=white)
![SwiftUI](https://img.shields.io/badge/SwiftUI-F05138?logo=swift&logoColor=white)
![Node.js 24](https://img.shields.io/badge/Node.js-24-5FA04E?logo=nodedotjs&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)
![PostgreSQL 17](https://img.shields.io/badge/PostgreSQL-17-4169E1?logo=postgresql&logoColor=white)
[![Sponsor](https://img.shields.io/badge/Sponsor-EA4AAA?logo=githubsponsors&logoColor=white)](https://github.com/sponsors/developer-joon)

[소개](https://www.breadlab.ai/nextick/) · [지원](https://www.breadlab.ai/nextick/support/) · [개인정보처리방침](https://www.breadlab.ai/nextick/privacy/)

</div>

<table>
  <tr>
    <td><img src="docs/images/hub.png" alt="공식 루틴 목록이 보이는 루틴 허브 화면"></td>
    <td><img src="docs/images/home.png" alt="진행 중인 적금 루틴 카드가 있는 내 루틴 화면"></td>
    <td><img src="docs/images/detail.png" alt="회차별 체크 목록이 있는 루틴 상세 화면"></td>
    <td><img src="docs/images/edit.png" alt="시작일, 알림 시간, 주기를 바꾸는 루틴 수정 화면"></td>
  </tr>
  <tr>
    <td align="center">루틴 허브</td>
    <td align="center">내 루틴</td>
    <td align="center">상세</td>
    <td align="center">수정</td>
  </tr>
</table>

## 주요 기능

- **골라서 시작하기**: 허브에서 루틴을 받으면 내 사본이 생깁니다. 원본이 바뀌어도 진행 중인 루틴은 그대로입니다.
- **세 가지 루틴**

  | 종류 | 예 | 알림 시점 |
  |---|---|---|
  | 기준 날짜형 | 해외여행 준비 | 출국일 같은 기준 날짜의 D-n |
  | 주기형 | 10년 적금, 평일 출근 | 매일·매주·매월 반복, 공휴일엔 쉬기 선택 |
  | 목록형 | 하루 몇 개씩 외우기 | 항목을 나눠 매일 |

- **알림에서 바로 완료**: iPhone과 Apple Watch 알림에서 완료하거나 미룹니다.
- **공식 데이터 알림**: 환율, 날씨, 미세먼지, 지하철·버스 도착, 자외선, 꽃가루 값을 알림에 넣거나, 조건에 맞을 때만 알립니다. 기기 위치는 쓰지 않고 지역과 역을 직접 고릅니다.
- **연인 연결** (1.1 예정): 코드로 연결한 두 사람이 서로에게 알림을 예약하고 응답을 확인합니다.
- **커뮤니티**: 루틴 공유, 댓글, 팔로우, 신고, 차단을 지원합니다.

## 구조

```mermaid
flowchart LR
  App["iPhone 앱"] -->|HTTPS| API["API 서버<br/>ROLE=api"]
  Watch["Apple Watch 앱"] -->|HTTPS| API
  API --> DB[("PostgreSQL")]
  Worker["발송 워커<br/>ROLE=worker"] --> DB
  Data["공공데이터 API"] --> Worker
  Worker --> APNs["APNs"]
  APNs --> App
  APNs --> Watch
```

API와 워커는 같은 이미지를 쓰고 `ROLE` 환경 변수로 나뉩니다. 알림은 기기에 예약하지 않고 워커가 제때 APNs로 보냅니다.

| 경로 | 내용 |
|---|---|
| [`ios/NextickApp`](ios/NextickApp) | iPhone 앱 (SwiftUI) |
| [`ios/NextickWatch`](ios/NextickWatch) | Apple Watch 앱 |
| [`ios/NextickKit`](ios/NextickKit) | 두 앱이 함께 쓰는 모델, API 클라이언트, 규칙 |
| [`server/src`](server/src) | API 서버와 발송 워커 (Fastify) |
| [`server/content`](server/content) | 공식 루틴, 지역·역·정류장 목록, 금칙어 |
| [`server/migrations`](server/migrations) | DB 스키마 |
| [`deploy`](deploy) | Helm 차트와 배포 스크립트 |
| [`docs`](docs) | 설계 문서, 구현 계획, 런북 |

## 로컬에서 실행하기

### 서버

Node.js 24와 Docker가 필요합니다. 저장소 루트에서 실행합니다.

```sh
docker compose -f server/docker-compose.test.yml up -d
docker compose -f server/docker-compose.test.yml exec postgres \
  psql -U nextick -d nextick_test -c "create database nextick_dev"

cd server
npm ci
export DATABASE_URL=postgres://nextick:nextick@localhost:54329/nextick_dev
export JWT_SECRET=dev
export APNS_KEY_P8=dummy APNS_KEY_ID=dummy APNS_TEAM_ID=dummy

npm run build
npm run migrate
npm run seed      # 공식 루틴과 선택지 목록
npm run dev       # http://localhost:8080/healthz
```

`dummy` 값으로도 API는 뜨지만 푸시는 가지 않습니다. 푸시까지 확인하려면 실제 APNs 키를 넣고 `ROLE=worker`로 프로세스를 하나 더 띄웁니다. 환경 변수는 [`server/.env.example`](server/.env.example)과 [`server/src/config.ts`](server/src/config.ts)에 있습니다. `.env` 파일은 자동으로 읽지 않습니다.

### iOS

Xcode와 [XcodeGen](https://github.com/yonaskolb/XcodeGen)이 필요합니다. Xcode 프로젝트는 저장소에 없고 `project.yml`에서 만듭니다.

```sh
brew install xcodegen
cd ios
xcodegen generate
open Nextick.xcodeproj
```

기본 서버 주소는 운영 서버입니다. 디버그 빌드에서는 "검증" 탭에서 로컬 서버 주소로 바꿀 수 있습니다.

## 테스트

```sh
# 서버: 위의 PostgreSQL 컨테이너가 떠 있어야 합니다
cd server && npm test && npm run typecheck

# 앱 공용 코드 (저장소 루트에서)
swift test --package-path ios/NextickKit
```

## 문서

- [앱 설계](docs/superpowers/specs/2026-11-01-nextick-routine-app-design.md)
- [연결 기능 설계](docs/superpowers/specs/2026-12-23-nextick-connections-design.md)
- [루틴 작성 가이드](docs/guides/routine-authoring.md)
- [서버 배포 런북](docs/runbooks/deploy-k8s.md)

## 문의

[nextick.support@gmail.com](mailto:nextick.support@gmail.com)
