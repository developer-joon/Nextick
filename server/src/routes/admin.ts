import { createHash, timingSafeEqual } from 'node:crypto'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type pg from 'pg'
import type { AuthHook } from '../auth.js'
import { applyAction, resolveAction, targetNameSql, unsuspend, type TargetType } from '../community/moderation.js'
import { withTx } from '../db.js'
import { registerAdminPage } from './admin-page.js'
import { UUID } from './catalog.js'

const chars = (s: string) => [...s].length
// 길이가 달라도 예외 없이 비교하려고 양쪽을 같은 길이의 해시로 만든다.
const digest = (s: string) => createHash('sha256').update(s).digest()

const ACTION_FIELDS = `a.id, a.target_type as "targetType", a.target_id as "targetId",
  ${targetNameSql('a.target_type', 'a.target_id')} as "targetName", a.action, a.reason, a.created_at as "createdAt",
  a.appeal, a.appealed_at as "appealedAt", a.resolution`

export function registerAdminRoutes(app: FastifyInstance, pool: pg.Pool, adminApiKey: string, auth: AuthHook): void {
  app.get('/v1/me/actions', { preHandler: auth }, async (req) => {
    const { rows } = await pool.query(
      `select ${ACTION_FIELDS} from moderation_actions a where a.user_id = $1 order by a.created_at desc, a.id`, [req.userId])
    return rows
  })

  app.post('/v1/me/actions/:id/appeal', { preHandler: auth }, async (req, reply) => {
    const { id } = req.params as { id: string }
    if (!UUID.test(id)) return reply.code(404).send({ error: 'not_found' })
    const raw = (req.body as Record<string, unknown> | null)?.text
    const text = typeof raw === 'string' ? raw.trim() : ''
    if (chars(text) < 1 || chars(text) > 1000) return reply.code(400).send({ error: 'invalid_input' })
    const upd = await pool.query(
      `update moderation_actions set appeal = $3, appealed_at = now()
       where id = $1 and user_id = $2 and appeal is null and resolved_at is null`, [id, req.userId, text])
    if (upd.rowCount === 1) return { appealed: true }
    const a = (await pool.query<{ appealed: boolean }>(
      'select appeal is not null as appealed from moderation_actions where id = $1 and user_id = $2', [id, req.userId])).rows[0]
    if (!a) return reply.code(404).send({ error: 'not_found' })
    return reply.code(409).send({ error: a.appealed ? 'already_appealed' : 'already_resolved' })
  })

  // 키가 설정되지 않았으면 관리자 경로를 아예 만들지 않는다(404).
  if (!adminApiKey) return
  registerAdminPage(app)
  const expected = digest(adminApiKey)
  const requireAdmin = async (req: FastifyRequest, reply: FastifyReply) => {
    const got = req.headers['x-admin-key']
    if (typeof got !== 'string' || !timingSafeEqual(digest(got), expected)) return reply.callNotFound()
  }
  const opts = { preHandler: requireAdmin }

  app.get('/admin/reports', opts, async (req, reply) => {
    const { status = 'open' } = req.query as { status?: string }
    if (status !== 'open' && status !== 'all') return reply.code(400).send({ error: 'invalid_query' })
    // open은 처리 안 된 신고만 센다. all은 처리된 것까지 센다.
    const { rows } = await pool.query(
      `select g.*, ${targetNameSql('g."targetType"', 'g."targetId"')} as "targetName",
              case g."targetType"
                when 'template' then (select t.author_id from templates t where t.id = g."targetId")
                when 'comment' then (select c.user_id from comments c where c.id = g."targetId")
                when 'sent_reminder' then (select rt.sender_id from routines rt where rt.id = g."targetId")
                else g."targetId" end as "authorId"
       from (select r.target_type as "targetType", r.target_id as "targetId", count(*)::int as count,
                    jsonb_build_object(${['abuse', 'spam', 'false_info', 'copyright', 'other']
                      .map((x) => `'${x}', count(*) filter (where r.reason = '${x}')`).join(', ')}) as reasons,
                    array_remove(array_agg(nullif(r.detail, '') order by r.created_at), null) as details,
                    max(r.created_at) as "latestAt", bool_or(r.resolved_at is null) as open
             from reports r ${status === 'open' ? 'where r.resolved_at is null' : ''}
             group by r.target_type, r.target_id) g
       order by g."latestAt" desc`)
    return rows
  })

  // 조치 없이 대상의 열린 신고를 닫는다(문제가 없다고 본 경우). 신고한 사람의 숨김은 그대로다.
  app.post('/admin/reports/resolve', opts, async (req, reply) => {
    const { targetType, targetId } = (req.body ?? {}) as Record<string, unknown>
    if (typeof targetType !== 'string' || !['template', 'comment', 'user', 'sent_reminder'].includes(targetType)
      || typeof targetId !== 'string' || !UUID.test(targetId)) return reply.code(400).send({ error: 'invalid_input' })
    const { rowCount } = await pool.query(
      'update reports set resolved_at = now() where target_type = $1 and target_id = $2 and resolved_at is null', [targetType, targetId])
    return { resolved: rowCount ?? 0 }
  })

  const parseReason = (body: unknown): string | null => {
    const raw = (body as Record<string, unknown> | null)?.reason
    const reason = typeof raw === 'string' ? raw.trim() : ''
    return chars(reason) >= 1 && chars(reason) <= 500 ? reason : null
  }
  const act = (type: TargetType) => async (req: FastifyRequest, reply: FastifyReply) => {
    const { id } = req.params as { id: string }
    if (!UUID.test(id)) return reply.code(404).send({ error: 'not_found' })
    const reason = parseReason(req.body)
    if (!reason) return reply.code(400).send({ error: 'invalid_input' })
    const res = await withTx(pool, (c) => applyAction(c, type, id, reason, new Date()))
    if (res === 'not_found') return reply.code(404).send({ error: 'not_found' })
    if (res === 'conflict') return reply.code(409).send({ error: 'already_applied' })
    return { ok: true }
  }
  app.post('/admin/templates/:id/hide', opts, act('template'))
  app.post('/admin/comments/:id/hide', opts, act('comment'))
  app.post('/admin/users/:id/suspend', opts, act('user'))

  app.post('/admin/users/:id/unsuspend', opts, async (req, reply) => {
    const { id } = req.params as { id: string }
    if (!UUID.test(id)) return reply.code(404).send({ error: 'not_found' })
    const ok = await withTx(pool, (c) => unsuspend(c, id, new Date()))
    return ok ? { ok: true } : reply.code(404).send({ error: 'not_found' })
  })

  app.get('/admin/appeals', opts, async () => {
    const { rows } = await pool.query(
      `select ${ACTION_FIELDS}, a.user_id as "userId" from moderation_actions a
       where a.appeal is not null and a.resolved_at is null order by a.appealed_at`)
    return rows
  })

  app.post('/admin/actions/:id/resolve', opts, async (req, reply) => {
    const { id } = req.params as { id: string }
    if (!UUID.test(id)) return reply.code(404).send({ error: 'not_found' })
    const resolution = (req.body as Record<string, unknown> | null)?.resolution
    if (resolution !== 'upheld' && resolution !== 'reverted') return reply.code(400).send({ error: 'invalid_input' })
    const res = await withTx(pool, (c) => resolveAction(c, id, resolution, new Date()))
    if (res === 'not_found') return reply.code(404).send({ error: 'not_found' })
    if (res === 'conflict') return reply.code(409).send({ error: 'already_resolved' })
    return { ok: true }
  })
}
