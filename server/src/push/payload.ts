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
      sound: 'default',
      category: categoryIdFor(d.buttonLabel),
      'thread-id': d.routineId,
    },
    deliveryId: d.id,
    routineId: d.routineId,
    unitKey: d.unitKey ?? null,
    routineName: d.routineName ?? null,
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

export function buildPayload(d: DeliveryRow): object {
  let title = d.title
  let body = d.body
  if (size(build(d, title, body)) <= MAX_PAYLOAD_BYTES) return build(d, title, body)

  body = shrink(body, (c) => size(build(d, title, c)) - MAX_PAYLOAD_BYTES)
  if (size(build(d, title, body)) <= MAX_PAYLOAD_BYTES) return build(d, title, body)

  title = shrink(title, (c) => size(build(d, c, body)) - MAX_PAYLOAD_BYTES)
  return build(d, title, body)
}
