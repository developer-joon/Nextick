import type { FastifyInstance } from 'fastify'
import type pg from 'pg'
import type { AuthHook } from '../auth.js'
import { viewerFilter } from '../community/viewer.js'
import { SOURCES } from '../data/registry.js'
import type { SourceId } from '../data/types.js'
import type { Workflow } from '../data/workflow.js'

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

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const SELECT_COLUMNS = `
  t.id, t.name, t.emoji, t.kind, t.category_id, t.downloads, t.is_official, t.description,
         t.button_label, t.date_label, t.cycle_unit, t.cycle_interval, t.cycle_count, t.cycle_weekdays, t.skip_holidays, t.workflow,
         t.list_per_day, t.list_send_mode, t.list_format, t.list_columns, t.source_note, t.likes, t.author_id, u.nickname as author_nickname,
         case when o.is_official then 'Nextick 공식'
              when o.id is not null and o.author_id is null then '탈퇴한 사용자'
              when o.author_id is distinct from t.author_id then ou.nickname end as origin_author_nickname,
         (select count(*)::int from template_items i where i.template_id = t.id) as item_count,
         (t.workflow is not null or exists (select 1 from template_items i where i.template_id = t.id and i.workflow is not null)) as has_data,
         (coalesce((t.workflow->'condition'->>'enabled')::boolean, false)
           or exists (select 1 from template_items i where i.template_id = t.id
                      and coalesce((i.workflow->'condition'->>'enabled')::boolean, false))) as conditional,
         coalesce(t.workflow->>'source', (select i.workflow->>'source' from template_items i
                    where i.template_id = t.id and i.workflow is not null order by i.position limit 1)) as data_source`

export const SELECT_FROM = `
  from templates t left join users u on u.id = t.author_id
    left join templates o on o.id = t.origin_template_id
    left join users ou on ou.id = o.author_id`

export const SELECT = `select${SELECT_COLUMNS}${SELECT_FROM}
  where t.hidden_at is null`

const HUB = ' and t.published'

export type Row = SummaryRow & {
  cycle_weekdays: number[] | null; skip_holidays: boolean; workflow: Workflow | null; has_data: boolean; conditional: boolean; data_source: SourceId | null
  id: string; name: string; emoji: string; category_id: string; downloads: number; is_official: boolean
  description: string; button_label: string; list_send_mode: string | null; author_nickname: string | null
  author_id: string | null; list_format: string | null; list_columns: string[] | null; source_note: string; likes: number
  origin_author_nickname: string | null
}

export function toSummary(r: Row) {
  return {
    id: r.id, name: r.name, emoji: r.emoji, kind: r.kind, categoryId: r.category_id,
    summary: templateSummary(r), downloads: r.downloads, isOfficial: r.is_official,
    authorId: r.author_id, authorNickname: r.author_nickname, likes: r.likes,
    hasData: r.has_data, conditional: r.conditional, sourceName: r.data_source ? SOURCES[r.data_source]?.name ?? null : null,
  }
}

export function registerCatalogRoutes(app: FastifyInstance, pool: pg.Pool, auth: AuthHook): void {
  app.get('/v1/categories', { preHandler: auth }, async () => {
    const { rows } = await pool.query('select id, name, emoji from categories order by position')
    return { categories: rows }
  })

  app.get('/v1/templates', { preHandler: auth }, async (req, reply) => {
    const raw = req.query as Record<string, string | string[] | undefined>
    if (Object.values(raw).some((v) => typeof v !== 'string' && v !== undefined)) return reply.code(400).send({ error: 'invalid_query' })
    const qs = req.query as Record<string, string | undefined>
    const sort = qs.sort ?? 'popular'
    if (sort !== 'popular' && sort !== 'latest') return reply.code(400).send({ error: 'invalid_query' })
    const limit = qs.limit === undefined ? 20 : Number(qs.limit)
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) return reply.code(400).send({ error: 'invalid_query' })
    let offset = 0
    if (qs.cursor !== undefined) {
      const text = Buffer.from(qs.cursor, 'base64url').toString()
      offset = Number(text)
      if (!/^\d{1,9}$/.test(text) || !Number.isSafeInteger(offset)) return reply.code(400).send({ error: 'invalid_query' })
    }
    const params: unknown[] = [req.userId]
    let where = HUB + viewerFilter({ template: 't.id', author: 't.author_id' }, '$1')
    if (qs.category) {
      params.push(qs.category)
      where += ` and t.category_id = $${params.length}`
    }
    let nameFirst = ''
    const q = (qs.q ?? '').trim()
    if (q.length > 50) return reply.code(400).send({ error: 'invalid_query' })
    const words = q.split(/\s+/).filter(Boolean).slice(0, 5)
    if (words.length > 0) {
      const like = (w: string) => {
        params.push(`%${w.replace(/[\\%_]/g, '\\$&')}%`)
        return `$${params.length}`
      }
      const compact = like(words.join(''))
      const nameHit = words.map((w) => `t.name ilike ${like(w)}`)
      const anyHit = words.map((w) => {
        const p = like(w)
        return `(t.name ilike ${p} or t.description ilike ${p}
          or exists (select 1 from categories c where c.id = t.category_id and c.name ilike ${p})
          or exists (select 1 from template_items i where i.template_id = t.id and i.title ilike ${p}))`
      })
      const compactHit = `replace(t.name, ' ', '') ilike ${compact}`
      where += ` and ((${anyHit.join(' and ')}) or ${compactHit})`
      nameFirst = `case when (${nameHit.join(' and ')}) or ${compactHit} then 0 else 1 end, `
    }
    const order = nameFirst + (sort === 'popular' ? 't.downloads desc, t.created_at desc, t.id' : 't.created_at desc, t.id')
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
    // UUID가 아니면 slug: 공식·공개 템플릿만 열린다(사용자 템플릿의 slug는 열지 않는다).
    const bySlug = !UUID.test(id)
    const { rows } = await pool.query<Row>(
      `${SELECT} and ${bySlug ? 't.slug = $1 and t.is_official and t.published' : 't.id = $1 and (t.published or t.author_id = $2)'}${viewerFilter({ template: 't.id', author: 't.author_id' }, '$2')}`,
      [id, req.userId])
    const r = rows[0]
    if (!r) return reply.code(404).send({ error: 'not_found' })
    const tid = r.id
    // 작성자가 ?edit=1로 부르면 수정 화면을 채울 수 있게 전부 준다: 항목 전체와 본문·버튼, 주기 제목·본문, 공개 여부.
    const own = r.author_id === req.userId && (req.query as { edit?: unknown }).edit === '1'
    let items: { position: number; title: string; offsetDays: number | null; fields: string[]; workflow: Workflow | null }[] = []
    if (r.kind !== 'cycle') {
      const res = await pool.query(
        `select position, title, offset_days as "offsetDays", fields, workflow${own ? ', body, button_label as "buttonLabel"' : ''}
         from template_items where template_id = $1 order by position ${r.kind === 'list' && !own ? 'limit 5' : ''}`, [tid])
      items = res.rows
    }
    const edit = own
      ? (await pool.query<{ published: boolean; cycle_title: string | null; cycle_body: string | null }>(
        'select published, cycle_title, cycle_body from templates where id = $1', [tid])).rows[0]!
      : null
    const liked = (await pool.query('select 1 from template_likes where user_id = $1 and template_id = $2', [req.userId, tid])).rowCount! > 0
    const comments = (await pool.query<{ n: number }>(
      `select count(*)::int as n from comments c where c.template_id = $1 and c.hidden_at is null
       ${viewerFilter({ comment: 'c.id', author: 'c.user_id' }, '$2')}`, [tid, req.userId])).rows[0]!.n
    return {
      ...toSummary(r),
      sourceNote: r.source_note, originAuthorNickname: r.origin_author_nickname, likes: r.likes, liked, comments,
      description: r.description, dateLabel: r.date_label, buttonLabel: r.button_label, items,
      cycle: r.kind === 'cycle' ? {
        unit: r.cycle_unit, interval: r.cycle_interval, count: r.cycle_count, weekdays: r.cycle_weekdays, skipHolidays: r.skip_holidays, workflow: r.workflow,
        ...(edit ? { title: edit.cycle_title, body: edit.cycle_body } : {}),
      } : null,
      list: r.kind === 'list' ? { format: r.list_format, columns: r.list_columns, perDay: r.list_per_day, sendMode: r.list_send_mode, itemCount: r.item_count } : null,
      ...(edit ? { published: edit.published } : {}),
    }
  })
}
