import type pg from 'pg'
import { DateTime } from 'luxon'
import { withTx } from '../db.js'
import { DataFetchError, getJson } from './http.js'
import type { DataEnv } from './types.js'

type Item = Record<string, unknown>

// 특일 정보 API에서 그 해의 공휴일(isHoliday Y)을 받는다. 항목이 1개면 item이 객체, 0개면 items가 빈 문자열로 온다.
export async function fetchHolidays(env: DataEnv, year: number): Promise<{ day: string; name: string }[]> {
  const url = new URL('/B090041/openapi/service/SpcdeInfoService/getRestDeInfo', env.bases.dataGoKr)
  url.search = new URLSearchParams({
    serviceKey: env.keys.dataGoKr ?? '', solYear: String(year), _type: 'json', numOfRows: '100',
  }).toString()
  const res = (await getJson(url.toString(), env)) as { response?: { header?: { resultCode?: string }; body?: { items?: { item?: Item | Item[] } | string } } }
  const code = res?.response?.header?.resultCode
  if (code !== '00') throw new DataFetchError(`resultCode ${code}`)
  const items = res.response?.body?.items
  const raw = items && typeof items === 'object' ? items.item : undefined
  const list = Array.isArray(raw) ? raw : raw ? [raw] : []
  const out: { day: string; name: string }[] = []
  for (const i of list) {
    if (i.isHoliday !== 'Y') continue
    const d = String(i.locdate ?? '')
    const name = typeof i.dateName === 'string' ? i.dateName.trim() : ''
    if (!/^\d{8}$/.test(d) || !name) continue
    out.push({ day: `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`, name })
  }
  return out
}

// 서울 날짜의 올해와 내년 공휴일을 받아 그 해 행을 바꾼다. 못 받았거나 빈 해는 기존 행을 그대로 둔다. 예외를 던지지 않는다.
export async function syncHolidays(pool: pg.Pool, env: DataEnv, now: Date): Promise<Record<string, number | 'failed'>> {
  const result: Record<string, number | 'failed'> = {}
  if (!env.keys.dataGoKr) return result
  const year = DateTime.fromJSDate(now, { zone: 'Asia/Seoul' }).year
  for (const y of [year, year + 1]) {
    try {
      const rows = [...new Map((await fetchHolidays(env, y)).map((r) => [r.day, r])).values()]
      if (rows.length > 0) {
        await withTx(pool, async (c) => {
          await c.query('delete from holidays where extract(year from day) = $1', [y])
          await c.query(
            'insert into holidays (day, name) select * from unnest($1::date[], $2::text[])',
            [rows.map((r) => r.day), rows.map((r) => r.name)],
          )
        })
      }
      result[String(y)] = rows.length
    } catch (err) {
      // DataFetchError 메시지에는 URL·키가 없다. 그 밖의 오류는 메시지를 남기지 않는다.
      console.error(`holidays: ${y} sync failed`, err instanceof DataFetchError ? err.message : 'unknown')
      result[String(y)] = 'failed'
    }
  }
  return result
}
