import { DateTime } from 'luxon'

// 방해 금지 구간 [start, end)(자정부터 분)이면 구간이 끝나는 시각, 아니면 null.
// start > end는 자정을 넘는 구간이다. 둘 중 하나가 null이거나 start = end면 끈 것으로 본다.
export function quietUntil(now: Date, timeZone: string | null, start: number | null, end: number | null): Date | null {
  if (start === null || end === null || start === end) return null
  const local = DateTime.fromJSDate(now, { zone: timeZone ?? 'Asia/Seoul' })
  const m = local.hour * 60 + local.minute
  const inside = start < end ? m >= start && m < end : m >= start || m < end
  if (!inside) return null
  let until = local.set({ hour: Math.floor(end / 60), minute: end % 60, second: 0, millisecond: 0 })
  if (until <= local) until = until.plus({ days: 1 })
  return until.toJSDate()
}
