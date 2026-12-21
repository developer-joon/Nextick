import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type pg from 'pg'
import { loadConfig } from './config.js'
import { createPool, withTx } from './db.js'
import { seedOptions } from './data/options.js'
import { parseWorkflow, validateInputs, type Workflow } from './data/workflow.js'

type SeedItem = { title: string; body: string; buttonLabel?: string; offsetDays?: number; workflow?: unknown }
type SeedTemplate = {
  slug: string
  categoryId: string
  kind: 'date' | 'cycle' | 'list'
  name: string
  emoji: string
  description: string
  buttonLabel?: string
  dateLabel?: string
  cycleUnit?: string
  cycleInterval?: number
  cycleCount?: number
  cycleTitle?: string
  cycleBody?: string
  cycleWeekdays?: number[]
  skipHolidays?: boolean
  workflow?: unknown
  listPerDay?: number
  listSendMode?: string
  items?: SeedItem[]
}

// 여러 api 파드의 init container가 동시에 돌 수 있어서, 트랜잭션 안에서 advisory lock으로 직렬화한다.
const SEED_LOCK_KEY = 4_004_001

// 공식 루틴 JSON의 워크플로우는 만들기 화면과 같은 규칙으로 검사한다. 틀리면 배포가 멈추도록 던진다.
async function seedWorkflow(q: pg.PoolClient, slug: string, raw: unknown, texts: string[], allowRound: boolean): Promise<Workflow | null> {
  if (raw === undefined || raw === null) return null
  const w = parseWorkflow(raw, texts, allowRound)
  if (!w || !(await validateInputs(q, w, {}))) throw new Error(`invalid workflow in official template ${slug}`)
  return w
}

export async function seedOfficial(pool: pg.Pool, dir: string): Promise<{ upserted: number }> {
  const files = (await readdir(dir)).filter((f) => f.endsWith('.json')).sort()
  const templates: SeedTemplate[] = []
  for (const f of files) templates.push(JSON.parse(await readFile(join(dir, f), 'utf8')))

  return withTx(pool, async (c) => {
    await c.query('select pg_advisory_xact_lock($1)', [SEED_LOCK_KEY])
    for (const t of templates) {
      if (t.cycleWeekdays && (t.cycleUnit !== 'week' || !t.cycleWeekdays.every((d, i, a) => Number.isInteger(d) && d >= 1 && d <= 7 && (i === 0 || d > a[i - 1]!)))) {
        throw new Error(`invalid cycleWeekdays in official template ${t.slug}`)
      }
      if (t.skipHolidays !== undefined && (t.kind !== 'cycle' || typeof t.skipHolidays !== 'boolean')) {
        throw new Error(`invalid skipHolidays in official template ${t.slug}`)
      }
      const workflow = await seedWorkflow(c, t.slug, t.workflow, [t.cycleTitle ?? '', t.cycleBody ?? ''], true)
      const { rows } = await c.query<{ id: string }>(
        `insert into templates (slug, is_official, category_id, kind, name, emoji, description, button_label,
                                date_label, cycle_unit, cycle_interval, cycle_count, cycle_title, cycle_body,
                                list_per_day, list_send_mode, cycle_weekdays, workflow, skip_holidays)
         values ($1, true, $2, $3, $4, $5, $6, coalesce($7, '완료'), $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
         on conflict (slug) do update set
           category_id = excluded.category_id, kind = excluded.kind, name = excluded.name, emoji = excluded.emoji,
           description = excluded.description, button_label = excluded.button_label, date_label = excluded.date_label,
           cycle_unit = excluded.cycle_unit, cycle_interval = excluded.cycle_interval,
           cycle_count = excluded.cycle_count, cycle_title = excluded.cycle_title, cycle_body = excluded.cycle_body,
           list_per_day = excluded.list_per_day, list_send_mode = excluded.list_send_mode,
           cycle_weekdays = excluded.cycle_weekdays, workflow = excluded.workflow,
           skip_holidays = excluded.skip_holidays,
           is_official = true, updated_at = now()
         returning id`,
        [
          t.slug, t.categoryId, t.kind, t.name, t.emoji, t.description, t.buttonLabel ?? null,
          t.dateLabel ?? null, t.cycleUnit ?? null, t.cycleInterval ?? null, t.cycleCount ?? null,
          t.cycleTitle ?? null, t.cycleBody ?? null, t.listPerDay ?? null, t.listSendMode ?? null,
          t.cycleWeekdays ?? null, workflow, t.skipHolidays ?? false,
        ],
      )
      const id = rows[0]!.id
      await c.query('delete from template_items where template_id = $1', [id])
      for (const [i, it] of (t.items ?? []).entries()) {
        const itemWorkflow = await seedWorkflow(c, t.slug, it.workflow, [it.title, it.body], false)
        await c.query(
          `insert into template_items (template_id, position, title, body, button_label, offset_days, workflow)
           values ($1, $2, $3, $4, $5, $6, $7)`,
          [id, i + 1, it.title, it.body, it.buttonLabel ?? null, it.offsetDays ?? null, itemWorkflow],
        )
      }
    }
    return { upserted: templates.length }
  })
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const config = loadConfig(process.env)
  const pool = createPool(config.databaseUrl)
  try {
    const { upserted } = await seedOfficial(pool, 'content/official')
    console.log(`seeded ${upserted} official templates`)
    const o = await seedOptions(pool)
    console.log(`seeded ${o.regions} weather regions, ${o.stations} subway stations, ${o.busStops} bus stops`)
  } finally {
    await pool.end()
  }
}
