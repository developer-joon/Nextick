import { categoryIdFor } from './category.js'

export type DeliveryRow = {
  id: string
  routineId: string
  title: string
  body: string
  buttonLabel: string
  sendAt: Date
  unitKey?: string | null
  routineName?: string
  hasData?: boolean // 워크플로우 알림이면 true(앱이 알림 상세를 연다)
  sound?: string // 소리 파일 이름. 없으면 기본음
  snooze?: boolean // false면 미루기 버튼이 없는 카테고리(연결로 받은 알림)
}

const MAX_PAYLOAD_BYTES = 4096
const ELLIPSIS = '…'

// maxBytes 이하가 되도록 코드포인트 경계에서 자른다(서로게이트 쌍을 쪼개지 않는다).
export function truncateUtf8(s: string, maxBytes: number): string {
  let bytes = 0
  let out = ''
  for (const ch of s) {
    const n = Buffer.byteLength(ch, 'utf8')
    if (bytes + n > maxBytes) break
    bytes += n
    out += ch
  }
  return out
}

function build(d: DeliveryRow, title: string, body: string): object {
  return {
    aps: {
      alert: { title, body },
      sound: d.sound ?? 'default',
      category: categoryIdFor(d.buttonLabel, { snooze: d.snooze }),
      'thread-id': d.routineId,
    },
    deliveryId: d.id,
    routineId: d.routineId,
    unitKey: d.unitKey ?? null,
    routineName: d.routineName ?? null,
    ...(d.hasData ? { hasData: true } : {}),
  }
}

const size = (p: object) => Buffer.byteLength(JSON.stringify(p), 'utf8')

// 필드 하나를 payload가 한도 안에 들어올 때까지 줄인다. JSON 이스케이프로 늘어나는 바이트도 반복해서 맞춘다.
function shrink(value: string, fits: (candidate: string) => number): string {
  let limit = Buffer.byteLength(value, 'utf8')
  let candidate = value
  while (fits(candidate) > 0 && limit > 0) {
    limit = Math.max(0, limit - fits(candidate) - Buffer.byteLength(ELLIPSIS, 'utf8'))
    candidate = truncateUtf8(value, limit) + ELLIPSIS
  }
  return candidate
}

// title과 body를 payload가 한도 안에 들어올 때까지 body부터 줄인다.
export function fit(make: (title: string, body: string) => object, title: string, body: string): object {
  if (size(make(title, body)) <= MAX_PAYLOAD_BYTES) return make(title, body)

  body = shrink(body, (c) => size(make(title, c)) - MAX_PAYLOAD_BYTES)
  if (size(make(title, body)) <= MAX_PAYLOAD_BYTES) return make(title, body)

  title = shrink(title, (c) => size(make(c, body)) - MAX_PAYLOAD_BYTES)
  return make(title, body)
}

export function buildPayload(d: DeliveryRow): object {
  return fit((title, body) => build(d, title, body), d.title, d.body)
}

// 커뮤니티 푸시. 카테고리(버튼)는 없다.
export function buildMessagePayload(m: { title: string; body: string; link: object }): object {
  return fit((title, body) => ({ aps: { alert: { title, body }, sound: 'default' }, link: m.link }), m.title, m.body)
}
