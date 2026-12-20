import { DateTime } from 'luxon'

export type Unit = {
  unitKey: string
  itemPositions: number[]
  title: string
  body: string
  buttonLabel: string
  sendAt: Date
}

export type ScheduleInput = {
  kind: 'date' | 'cycle' | 'list'
  routineName: string
  buttonLabel: string
  timeZone: string
  notifyMinutes: number
  baseDate?: string
  startDate?: string
  items: {
    key?: string
    position: number
    title: string
    body: string
    buttonLabel: string | null
    offsetDays: number | null
  }[]
  cycle?: { unit: 'day' | 'week' | 'month'; interval: number; count: number; title: string; body: string; weekdays?: number[] | null }
  list?: { perDay: number; sendMode: 'each' | 'bundle'; spacingMinutes: number }
}

// 현지 날짜 + 현지 분(minutes)을 UTC Date로. 분이 1440을 넘으면 다음 날로 넘긴다.
function at(day: DateTime, minutes: number): Date {
  return day
    .plus({ days: Math.floor(minutes / 1440) })
    .set({ hour: Math.floor((minutes % 1440) / 60), minute: minutes % 60 })
    .toUTC()
    .toJSDate()
}

export function planUnits(input: ScheduleInput): Unit[] {
  const { timeZone: zone, notifyMinutes, routineName } = input
  const day = (iso: string) => DateTime.fromISO(iso, { zone }).startOf('day')
  const units: Unit[] = []

  if (input.kind === 'date') {
    const base = day(input.baseDate!)
    input.items.forEach((it) => {
      if (it.offsetDays === null) throw new Error('date item requires offsetDays')
      units.push({
        unitKey: `item:${it.key ?? it.position}`,
        itemPositions: [it.position],
        title: `${routineName} · ${it.offsetDays === 0 ? 'D-day' : `D-${it.offsetDays}`}`,
        body: it.body || it.title,
        buttonLabel: it.buttonLabel ?? input.buttonLabel,
        sendAt: at(base.minus({ days: it.offsetDays }), notifyMinutes),
      })
    })
  } else if (input.kind === 'cycle') {
    const start = day(input.startDate!)
    const c = input.cycle!
    if (c.weekdays?.length) {
      // 시작일이 속한 주(월요일 시작)를 0번째 주로 세어 interval 간격의 주마다, 고른 요일에 보낸다.
      const w0 = start.startOf('week')
      for (let w = 0, k = 0; k < c.count; w += c.interval) {
        for (const wd of c.weekdays) {
          const d = w0.plus({ weeks: w, days: wd - 1 })
          if (d < start) continue
          units.push({
            unitKey: `cycle:${k + 1}`,
            itemPositions: [],
            title: c.title.replaceAll('{{회차}}', String(k + 1)),
            body: c.body.replaceAll('{{회차}}', String(k + 1)),
            buttonLabel: input.buttonLabel,
            sendAt: at(d, notifyMinutes),
          })
          if (++k >= c.count) break
        }
      }
    } else for (let k = 0; k < c.count; k++) {
      const n = k * c.interval
      const d = start.plus(c.unit === 'day' ? { days: n } : c.unit === 'week' ? { weeks: n } : { months: n })
      units.push({
        unitKey: `cycle:${k + 1}`,
        itemPositions: [],
        title: c.title.replaceAll('{{회차}}', String(k + 1)),
        body: c.body.replaceAll('{{회차}}', String(k + 1)),
        buttonLabel: input.buttonLabel,
        sendAt: at(d, notifyMinutes),
      })
    }
  } else {
    const start = day(input.startDate!)
    const { perDay, sendMode, spacingMinutes } = input.list!
    if (sendMode === 'each') {
      input.items.forEach((it, i) => {
        units.push({
          unitKey: `item:${it.key ?? it.position}`,
          itemPositions: [it.position],
          title: it.title,
          body: it.body || it.title,
          buttonLabel: it.buttonLabel ?? input.buttonLabel,
          sendAt: at(start.plus({ days: Math.floor(i / perDay) }), notifyMinutes + (i % perDay) * spacingMinutes),
        })
      })
    } else {
      for (let i = 0; i < input.items.length; i += perDay) {
        const group = input.items.slice(i, i + perDay)
        const d = start.plus({ days: i / perDay })
        units.push({
          unitKey: `day:${d.toISODate()}`,
          itemPositions: group.map((it) => it.position),
          title: `${routineName} · 오늘 ${group.length}개`,
          body: group.map((it) => it.title).join(', '),
          buttonLabel: input.buttonLabel,
          sendAt: at(d, notifyMinutes),
        })
      }
    }
  }

  return units.sort((a, b) => a.sendAt.getTime() - b.sendAt.getTime())
}

export function splitByNow(units: Unit[], now: Date): { future: Unit[]; past: Unit[] } {
  const future: Unit[] = []
  const past: Unit[] = []
  for (const u of units) (u.sendAt.getTime() <= now.getTime() ? past : future).push(u)
  return { future, past }
}
