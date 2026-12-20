import type { FastifyInstance } from 'fastify'
import type pg from 'pg'
import type { AuthHook } from '../auth.js'

type SummaryRow = {
  kind: string
  date_label: string | null
  cycle_unit: string | null
  cycle_interval: number | null
  cycle_count: number | null
  list_per_day: number | null
  item_count: number
}

const UNIT = { day: ['매일', '일마다'], week: ['매주', '주마다'], month: ['매월', '개월마다'] } as const

export function templateSummary(r: SummaryRow): string {
  if (r.kind === 'date') return `${r.item_count}단계 · ${r.date_label} 기준`
  if (r.kind === 'cycle') {
    const [every, nth] = UNIT[r.cycle_unit as keyof typeof UNIT]
    const interval = r.cycle_interval ?? 1
    return `${r.cycle_count}회 · ${interval === 1 ? every : `${interval}${nth}`} 반복`
  }
  const perDay = r.list_per_day ?? 1
  return `${Math.ceil(r.item_count / perDay)}일 · 매일 ${perDay}개`
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const SELECT = `
  select t.id, t.name, t.emoji, t.kind, t.category_id, t.downloads, t.is_official, t.description,
         t.button_label, t.date_label, t.cycle_unit, t.cycle_interval, t.cycle_count,
         t.list_per_day, t.list_send_mode, t.list_format, t.list_columns, t.source_note, t.likes, u.nickname as author_nickname,
         case when o.is_official then 'Nextick 공식'
              when o.author_id is distinct from t.author_id then ou.nickname end as origin_author_nickname,
         (select count(*)::int from template_items i where i.template_id = t.id) as item_count
  from templates t left join users u on u.id = t.author_id
    left join templates o on o.id = t.origin_template_id
    left join users ou on ou.id = o.author_id
  where t.hidden_at is null`

const HUB = ' and t.published'

type Row = SummaryRow & {
  id: string; name: string; emoji: string; category_id: string; downloads: number; is_official: boolean
  description: string; button_label: string; list_send_mode: string | null; author_nickname: string | null
  list_format: string | null; list_columns: string[] | null; source_note: string; likes: number
  origin_author_nickname: string | null
}

function toSummary(r: Row) {
  return {
    id: r.id, name: r.name, emoji: r.emoji, kind: r.kind, categoryId: r.category_id,
    summary: templateSummary(r), downloads: r.downloads, isOfficial: r.is_official,
    authorNickname: r.author_nickname,
  }
}

export function registerCatalogRoutes(app: FastifyInstance, pool: pg.Pool, auth: AuthHook): void {
  app.get('/v1/categories', { preHandler: auth }, async () => {
    const { rows } = await pool.query('select id, name, emoji from categories order by position')
    return { categories: rows }
  })

  app.get('/v1/templates', { preHandler: auth }, async (req, reply) => {
    const qs = req.query as Record<string, string | undefined>
    const sort = qs.sort ?? 'popular'
    if (sort !== 'popular' && sort !== 'latest') return reply.code(400).send({ error: 'invalid_query' })
    const limit = qs.limit === undefined ? 20 : Number(qs.limit)
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) return reply.code(400).send({ error: 'invalid_query' })
    let offset = 0
    if (qs.cursor !== undefined) {
      offset = Number(Buffer.from(qs.cursor, 'base64url').toString())
      if (!Number.isInteger(offset) || offset < 0) return reply.code(400).send({ error: 'invalid_query' })
    }
    const params: unknown[] = []
    let where = HUB
    if (qs.category) {
      params.push(qs.category)
      where += ` and t.category_id = $${params.length}`
    }
    if (qs.q) {
      params.push(`%${qs.q.replace(/[\\%_]/g, '\\$&')}%`)
      where += ` and (t.name ilike $${params.length} or t.description ilike $${params.length})`
    }
    const order = sort === 'popular' ? 't.downloads desc, t.created_at desc, t.id' : 't.created_at desc, t.id'
    params.push(limit + 1, offset)
    const { rows } = await pool.query<Row>(
      `${SELECT}${where} order by ${order} limit $${params.length - 1} offset $${params.length}`, params)
    const more = rows.length > limit
    return {
      templates: rows.slice(0, limit).map(toSummary),
      nextCursor: more ? Buffer.from(String(offset + limit)).toString('base64url') : null,
    }
  })

  app.get('/v1/templates/:id', { preHandler: auth }, async (req, reply) => {
    const { id } = req.params as { id: string }
    if (!UUID.test(id)) return reply.code(404).send({ error: 'not_found' })
    const { rows } = await pool.query<Row>(`${SELECT} and t.id = $1 and (t.published or t.author_id = $2)`, [id, req.userId])
    const r = rows[0]
    if (!r) return reply.code(404).send({ error: 'not_found' })
    let items: { position: number; title: string; offsetDays: number | null; fields: string[] }[] = []
    if (r.kind !== 'cycle') {
      const res = await pool.query(
        `select position, title, offset_days as "offsetDays", fields from template_items
         where template_id = $1 order by position ${r.kind === 'list' ? 'limit 5' : ''}`, [id])
      items = res.rows
    }
    const liked = (await pool.query('select 1 from template_likes where user_id = $1 and template_id = $2', [req.userId, id])).rowCount! > 0
    return {
      ...toSummary(r),
      sourceNote: r.source_note, originAuthorNickname: r.origin_author_nickname, likes: r.likes, liked,
      description: r.description, dateLabel: r.date_label, buttonLabel: r.button_label, items,
      cycle: r.kind === 'cycle' ? { unit: r.cycle_unit, interval: r.cycle_interval, count: r.cycle_count } : null,
      list: r.kind === 'list' ? { format: r.list_format, columns: r.list_columns, perDay: r.list_per_day, sendMode: r.list_send_mode, itemCount: r.item_count } : null,
    }
  })
}
