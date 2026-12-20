import { describe, it, expect } from 'vitest'
import { DateTime } from 'luxon'
import { planUnits, splitByNow, type ScheduleInput } from '../src/routines/schedule.js'

const base = { routineName: '해외여행', buttonLabel: '확인', timeZone: 'Asia/Seoul', notifyMinutes: 540 }
const local = (u: { sendAt: Date }, zone = 'Asia/Seoul') =>
  DateTime.fromJSDate(u.sendAt, { zone }).toFormat("yyyy-MM-dd HH:mm")

describe('date', () => {
  const input = (offsetDays: number, extra: Partial<ScheduleInput> = {}): ScheduleInput => ({
    ...base,
    kind: 'date',
    baseDate: '2027-03-10',
    items: [{ position: 0, title: '여권 확인', body: '', buttonLabel: null, offsetDays }],
    ...extra,
  })

  it('D-45 at 09:00 Seoul', () => {
    const [u] = planUnits(input(45))
    expect(u.sendAt.toISOString()).toBe('2027-01-24T00:00:00.000Z')
    expect(u.title).toBe('해외여행 · D-45')
    expect(u.body).toBe('여권 확인')
    expect(u.buttonLabel).toBe('확인')
    expect(u.unitKey).toBe('item:0')
    expect(u.itemPositions).toEqual([0])
  })

  it('D-0 is D-day', () => {
    expect(planUnits(input(0))[0].title.endsWith('D-day')).toBe(true)
  })

  it('uses item buttonLabel and body when present', () => {
    const [u] = planUnits({
      ...input(1),
      items: [{ position: 0, title: 't', body: 'b', buttonLabel: '완료', offsetDays: 1 }],
    })
    expect(u.body).toBe('b')
    expect(u.buttonLabel).toBe('완료')
  })

  it('DST: New York D-1 after spring forward', () => {
    const [u] = planUnits(input(1, { timeZone: 'America/New_York', baseDate: '2027-03-15' }))
    expect(u.sendAt.toISOString()).toBe('2027-03-14T13:00:00.000Z')
  })

  it('unitKey uses item key when given', () => {
    const [u] = planUnits({
      ...input(1),
      items: [{ key: 'abc', position: 0, title: 't', body: '', buttonLabel: null, offsetDays: 1 }],
    })
    expect(u.unitKey).toBe('item:abc')
  })

  it('sorts by sendAt ascending', () => {
    const units = planUnits({
      ...input(1),
      items: [
        { position: 0, title: 'a', body: '', buttonLabel: null, offsetDays: 1 },
        { position: 1, title: 'b', body: '', buttonLabel: null, offsetDays: 10 },
      ],
    })
    expect(units.map((u) => u.itemPositions[0])).toEqual([1, 0])
  })

  it('throws on null offsetDays', () => {
    expect(() =>
      planUnits({ ...input(1), items: [{ position: 0, title: 't', body: '', buttonLabel: null, offsetDays: null }] }),
    ).toThrow()
  })
})

describe('cycle', () => {
  const cycle = (startDate: string, count = 3, body = 'b'): ScheduleInput => ({
    ...base,
    kind: 'cycle',
    startDate,
    items: [],
    cycle: { unit: 'month', interval: 1, count, title: '적금', body },
  })

  it('month clamps to end of month from start each time', () => {
    const units = planUnits(cycle('2027-01-31'))
    expect(units.map((u) => local(u).slice(0, 10))).toEqual(['2027-01-31', '2027-02-28', '2027-03-31'])
    expect(units.map((u) => u.unitKey)).toEqual(['cycle:1', 'cycle:2', 'cycle:3'])
  })

  it('leap year', () => {
    expect(local(planUnits(cycle('2028-01-31'))[1]).slice(0, 10)).toBe('2028-02-29')
  })

  it('replaces {{회차}}', () => {
    const units = planUnits(cycle('2027-01-31', 3, '{{회차}}회차 납입할 차례예요'))
    expect(units[1].body).toBe('2회차 납입할 차례예요')
  })
})

describe('list', () => {
  const list = (sendMode: 'each' | 'bundle'): ScheduleInput => ({
    ...base,
    kind: 'list',
    startDate: '2027-01-01',
    notifyMinutes: 480,
    items: Array.from({ length: 7 }, (_, i) => ({
      position: i, title: `항목${i}`, body: '', buttonLabel: null, offsetDays: null,
    })),
    list: { perDay: 3, sendMode, spacingMinutes: 30 },
  })

  it('each', () => {
    const units = planUnits(list('each'))
    expect(units.map((u) => local(u))).toEqual([
      '2027-01-01 08:00', '2027-01-01 08:30', '2027-01-01 09:00',
      '2027-01-02 08:00', '2027-01-02 08:30', '2027-01-02 09:00',
      '2027-01-03 08:00',
    ])
    expect(units.map((u) => u.unitKey)).toEqual([0, 1, 2, 3, 4, 5, 6].map((i) => `item:${i}`))
  })

  it('bundle', () => {
    const units = planUnits(list('bundle'))
    expect(units).toHaveLength(3)
    expect(units.map((u) => u.unitKey)).toEqual(['day:2027-01-01', 'day:2027-01-02', 'day:2027-01-03'])
    expect(units[0].title).toBe('해외여행 · 오늘 3개')
    expect(units[0].body).toBe('항목0, 항목1, 항목2')
    expect(units[2].itemPositions).toEqual([6])
  })
})

describe('splitByNow', () => {
  it('sendAt == now is past', () => {
    const now = new Date('2027-01-01T00:00:00.000Z')
    const mk = (sendAt: Date) => ({ unitKey: 'k', itemPositions: [], title: '', body: '', buttonLabel: '', sendAt })
    const r = splitByNow([mk(now), mk(new Date(now.getTime() + 1))], now)
    expect(r.past).toHaveLength(1)
    expect(r.future).toHaveLength(1)
  })
})
