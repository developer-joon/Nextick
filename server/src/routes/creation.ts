import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type pg from 'pg'
import type { AuthHook } from '../auth.js'
import { assertActive } from '../community/moderation.js'
import { viewerFilter } from '../community/viewer.js'
import { withTx } from '../db.js'
import type { PoolClient } from 'pg'
import { parseTemplateInput, saveTemplate } from '../routines/create.js'

export function registerCreationRoutes(app: FastifyInstance, pool: pg.Pool, auth: AuthHook): void {
  app.post('/v1/templates', { preHandler: auth }, async (req, reply) => {
    const input = parseTemplateInput(req.body)
    if (!input) return reply.code(400).send({ error: 'invalid_template' })
    // 비공개 저장은 정지돼도 된다.
    if (input.published && !(await assertActive(pool, req.userId))) return reply.code(403).send({ error: 'suspended' })
    const res = await withTx(pool, (c) => saveTemplate(c, req.userId!, input))
    if ('templateId' in res) return reply.code(201).send({ templateId: res.templateId })
    if (res.error === 'banned_word') return reply.code(422).send(res)
    return reply.code(400).send(res)
  })

  const setLike = (liked: boolean) => async (req: FastifyRequest, reply: FastifyReply) => {
    const { id } = req.params as { id: string }
    if (!UUID.test(id)) return reply.code(404).send({ error: 'not_found' })
    if (liked && !(await assertActive(pool, req.userId))) return reply.code(403).send({ error: 'suspended' })
    const likes = await withTx(pool, async (c) => {
      const t = (await c.query<{ likes: number }>(
        `select t.likes from templates t where t.id = $1 and t.hidden_at is null and (t.published or t.author_id = $2)
         ${viewerFilter({ template: 't.id', author: 't.author_id' }, '$2')} for update of t`,
        [id, req.userId])).rows[0]
      if (!t) return null
      const changed = liked
        ? await c.query('insert into template_likes (user_id, template_id) values ($1, $2) on conflict do nothing', [req.userId, id])
        : await c.query('delete from template_likes where user_id = $1 and template_id = $2', [req.userId, id])
      if (!changed.rowCount) return t.likes
      return (await c.query<{ likes: number }>(
        'update templates set likes = likes + $2 where id = $1 returning likes', [id, liked ? 1 : -1])).rows[0]!.likes
    })
    if (likes === null) return reply.code(404).send({ error: 'not_found' })
    return { liked, likes }
  }
  app.put('/v1/templates/:id/like', { preHandler: auth }, setLike(true))
  app.delete('/v1/templates/:id/like', { preHandler: auth }, setLike(false))

  app.post('/v1/routines/:id/share', { preHandler: auth }, async (req, reply) => {
    const { id } = req.params as { id: string }
    if (!UUID.test(id)) return reply.code(404).send({ error: 'not_found' })
    if (!(await assertActive(pool, req.userId))) return reply.code(403).send({ error: 'suspended' })
    const b = (typeof req.body === 'object' && req.body !== null ? req.body : {}) as Record<string, unknown>
    const res = await withTx(pool, async (c) => {
      const r = (await c.query<RoutineRow>(
        `select * from routines where id = $1 and user_id = $2 and kind <> 'test' and status <> 'deleted'`,
        [id, req.userId])).rows[0]
      if (!r) return 'not_found' as const
      const origin = r.template_id
        ? (await c.query<{ source_note: string }>('select source_note from templates where id = $1', [r.template_id])).rows[0]
        : undefined
      const sourceNote = mergeSourceNote(origin?.source_note ?? '', typeof b.sourceNote === 'string' ? b.sourceNote.trim() : '')
      const input = parseTemplateInput(await shareBody(c, r, b, sourceNote))
      if (!input) return { error: 'invalid_template' } as const
      return saveTemplate(c, req.userId!, input, origin ? r.template_id : null)
    })
    if (res === 'not_found') return reply.code(404).send({ error: 'not_found' })
    if ('templateId' in res) return reply.code(201).send({ templateId: res.templateId })
    if (res.error === 'banned_word') return reply.code(422).send(res)
    return reply.code(400).send(res)
  })
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type RoutineRow = {
  id: string; template_id: string | null; kind: 'date' | 'cycle' | 'list'; emoji: string; button_label: string
  date_label: string | null; cycle_unit: string | null; cycle_interval: number | null; cycle_count: number | null
  cycle_title: string | null; cycle_body: string | null; list_per_day: number | null; list_send_mode: string | null
  list_format: string | null; list_columns: string[] | null
}

// 원본 출처(라이선스 표기)는 지우지 않는다. 사용자 메모는 뒤에 붙이고, 200자를 넘으면 메모 쪽만 자른다.
function mergeSourceNote(origin: string, note: string): string {
  if (origin === '') return note
  if (note === '' || origin.includes(note)) return origin
  const room = 200 - origin.length - ' · '.length
  return room > 0 ? `${origin} · ${note.slice(0, room)}` : origin
}

// 루틴 편집은 템플릿 상한보다 길게 둘 수 있어서, parseTemplateInput 상한에 맞춰 자른다.
const clip = (s: string | null, max: number) => (s === null ? null : s.slice(0, max))

// 루틴의 구조만 템플릿 입력 body로 옮긴다. 날짜·알림·시간대·완료 기록은 가져오지 않는다.
async function shareBody(c: PoolClient, r: RoutineRow, b: Record<string, unknown>, sourceNote: string) {
  const items = (await c.query<{ title: string; body: string; button_label: string | null; offset_days: number | null; fields: string[] }>(
    'select title, body, button_label, offset_days, fields from routine_items where routine_id = $1 order by position', [r.id])).rows
  const common = { name: b.name, description: b.description, categoryId: b.categoryId, sourceNote,
    emoji: clip(r.emoji, 16), buttonLabel: clip(r.button_label, 20), published: true, kind: r.kind }
  if (r.kind === 'date') {
    return { ...common, dateLabel: clip(r.date_label, 20),
      items: items.map((i) => ({ title: clip(i.title, 100), body: clip(i.body, 500), buttonLabel: clip(i.button_label, 20), offsetDays: i.offset_days })) }
  }
  if (r.kind === 'cycle') {
    return { ...common, cycle: { unit: r.cycle_unit, interval: r.cycle_interval, count: r.cycle_count,
      title: clip(r.cycle_title, 100), body: clip(r.cycle_body ?? '', 500) } }
  }
  return { ...common, list: { format: r.list_format, columns: r.list_columns?.map((x) => x.slice(0, 20)) ?? null,
    perDay: r.list_per_day, sendMode: r.list_send_mode, items: items.map((i) => ({ fields: i.fields.map((x) => x.slice(0, 200)) })) } }
}
