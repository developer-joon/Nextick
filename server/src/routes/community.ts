import type { FastifyInstance } from 'fastify'
import type pg from 'pg'
import type { AuthHook } from '../auth.js'
import { assertActive } from '../community/moderation.js'
import { viewerFilter } from '../community/viewer.js'
import { findBannedWord } from '../content/filter.js'
import { muteReceived } from '../connections/reminders.js'
import { endConnectionsBetween } from '../connections/store.js'
import { withTx } from '../db.js'
import { enqueuePush } from '../push/messages.js'
import { SELECT, UUID, toSummary, type Row } from './catalog.js'

const TEMPLATE_VF = viewerFilter({ template: 't.id', author: 't.author_id' }, '$2')
const COMMENT_VF = viewerFilter({ comment: 'c.id', author: 'c.user_id' }, '$2')
// 보는 사람($2)에게 보이는 템플릿($1). 상세와 같은 조건이다.
const VISIBLE_TEMPLATE = `from templates t where t.id = $1 and t.hidden_at is null and (t.published or t.author_id = $2)${TEMPLATE_VF}`
const REPORT_TYPES = ['template', 'comment', 'user', 'sent_reminder']
const REPORT_REASONS = ['abuse', 'spam', 'false_info', 'copyright', 'other']
const PAGE = 30
const chars = (s: string) => [...s].length

// 댓글 커서: created_at(epoch 마이크로초)과 id. 불투명한 base64url 문자열이다.
const encodeCursor = (us: string, id: string) => Buffer.from(`${us}:${id}`).toString('base64url')
function decodeCursor(cursor: string): [string, string] | null {
  const m = /^(\d{1,18}):(.+)$/.exec(Buffer.from(cursor, 'base64url').toString())
  return m && UUID.test(m[2]!) ? [m[1]!, m[2]!] : null
}

const followerCount = async (pool: pg.Pool, id: string) =>
  (await pool.query<{ n: number }>('select count(*)::int as n from follows where target_id = $1', [id])).rows[0]!.n

export function registerCommunityRoutes(app: FastifyInstance, pool: pg.Pool, auth: AuthHook): void {
  const setFollow = (on: boolean) => async (req: any, reply: any) => {
    const { id } = req.params as { id: string }
    if (!UUID.test(id)) return reply.code(404).send({ error: 'not_found' })
    if (id === req.userId) return reply.code(400).send({ error: 'self_follow' })
    if (on && !(await assertActive(pool, req.userId))) return reply.code(403).send({ error: 'suspended' })
    // 내가 차단·신고한 사용자는 팔로우할 수 없다(404). 상대가 나를 차단·신고했으면 푸시하지 않는다.
    const target = (await pool.query<{ notify: boolean; visible: boolean }>(
      `select (u.notify_new_follower${viewerFilter({ author: '$2' }, 'u.id')}) as notify,
              (true${viewerFilter({ author: 'u.id' }, '$2')}) as visible
       from users u where u.id = $1`, [id, req.userId])).rows[0]
    if (!target || (on && !target.visible)) return reply.code(404).send({ error: 'not_found' })
    if (on) {
      const ins = await pool.query('insert into follows (user_id, target_id) values ($1, $2) on conflict do nothing', [req.userId, id])
      if (ins.rowCount === 1 && target.notify) {
        const me = (await pool.query<{ nickname: string | null }>('select nickname from users where id = $1', [req.userId])).rows[0]
        await enqueuePush(pool, id, 'new_follower', '새 팔로워', `${me?.nickname ?? ''}님이 팔로우했어요`, { type: 'user', id: req.userId }, req.userId)
      }
    } else {
      await pool.query('delete from follows where user_id = $1 and target_id = $2', [req.userId, id])
    }
    return { following: on, followers: await followerCount(pool, id) }
  }
  app.put('/v1/users/:id/follow', { preHandler: auth }, setFollow(true))
  app.delete('/v1/users/:id/follow', { preHandler: auth }, setFollow(false))

  app.get('/v1/users/:id', { preHandler: auth }, async (req, reply) => {
    const { id } = req.params as { id: string }
    if (!UUID.test(id)) return reply.code(404).send({ error: 'not_found' })
    const { rows } = await pool.query(
      `select u.id, u.nickname, u.bio, u.color,
              (select count(*)::int from templates t where t.author_id = u.id and t.published and t.hidden_at is null${TEMPLATE_VF}) as routines,
              (select coalesce(sum(t.downloads), 0)::int from templates t where t.author_id = u.id and t.published and t.hidden_at is null${TEMPLATE_VF}) as downloads,
              (select count(*)::int from follows f where f.target_id = u.id) as followers,
              exists (select 1 from follows f where f.target_id = u.id and f.user_id = $2) as following
       from users u where u.id = $1${viewerFilter({ author: 'u.id' }, '$2')}`, [id, req.userId])
    const p = rows[0]
    if (!p) return reply.code(404).send({ error: 'not_found' })
    const t = await pool.query<Row>(
      `${SELECT} and t.published and t.author_id = $1${TEMPLATE_VF} order by t.downloads desc, t.created_at desc, t.id`, [id, req.userId])
    return { ...p, templates: t.rows.map(toSummary) }
  })

  app.get('/v1/me/following', { preHandler: auth }, async (req) => {
    const { rows } = await pool.query(
      `select u.id, u.nickname, u.color,
              (select count(*)::int from templates t where t.author_id = u.id and t.published and t.hidden_at is null) as routines
       from follows f join users u on u.id = f.target_id
       where f.user_id = $1${viewerFilter({ author: 'u.id' }, '$1')} order by f.created_at desc`, [req.userId])
    return rows
  })

  app.get('/v1/templates/:id/comments', { preHandler: auth }, async (req, reply) => {
    const { id } = req.params as { id: string }
    if (!UUID.test(id)) return reply.code(404).send({ error: 'not_found' })
    const { cursor } = req.query as { cursor?: unknown }
    const params: unknown[] = [id, req.userId]
    let after = ''
    if (cursor !== undefined) {
      const c = typeof cursor === 'string' ? decodeCursor(cursor) : null
      if (!c) return reply.code(400).send({ error: 'invalid_query' })
      params.push(...c)
      after = ` and (c.created_at, c.id) < (timestamptz 'epoch' + $3::bigint * interval '1 microsecond', $4::uuid)`
    }
    if ((await pool.query(`select 1 ${VISIBLE_TEMPLATE}`, [id, req.userId])).rowCount === 0) {
      return reply.code(404).send({ error: 'not_found' })
    }
    const { rows } = await pool.query(
      `select c.id, c.user_id as "userId", u.nickname, u.color, c.body, c.created_at as "createdAt", c.user_id = $2 as mine,
              (extract(epoch from c.created_at) * 1000000)::bigint::text as us
       from comments c join users u on u.id = c.user_id
       where c.template_id = $1 and c.hidden_at is null${COMMENT_VF}${after}
       order by c.created_at desc, c.id desc limit ${PAGE + 1}`, params)
    const page = rows.slice(0, PAGE)
    const last = page[page.length - 1]
    return {
      comments: page.map(({ us: _us, ...c }) => c),
      nextCursor: rows.length > PAGE ? encodeCursor(last.us, last.id) : null,
    }
  })

  app.post('/v1/templates/:id/comments', { preHandler: auth }, async (req, reply) => {
    const { id } = req.params as { id: string }
    if (!UUID.test(id)) return reply.code(404).send({ error: 'not_found' })
    if (!(await assertActive(pool, req.userId))) return reply.code(403).send({ error: 'suspended' })
    const raw = (req.body as Record<string, unknown> | null)?.body
    const body = typeof raw === 'string' ? raw.trim() : ''
    if (chars(body) < 1 || chars(body) > 300) return reply.code(400).send({ error: 'invalid_input' })
    if (findBannedWord({ body })) return reply.code(422).send({ error: 'banned_word', field: 'body' })
    // 작성자가 댓글 쓴 사람을 차단·신고했으면 푸시하지 않는다.
    const t = (await pool.query<{ name: string; author_id: string | null; notify: boolean | null }>(
      `select t.name, t.author_id,
              (select u.notify_comment${viewerFilter({ author: '$2' }, 'u.id')} from users u where u.id = t.author_id) as notify
       ${VISIBLE_TEMPLATE} and t.published`, [id, req.userId])).rows[0]
    if (!t) return reply.code(404).send({ error: 'not_found' })
    const commentId = await withTx(pool, async (c) => {
      const { rows } = await c.query<{ id: string }>(
        'insert into comments (template_id, user_id, body) values ($1, $2, $3) returning id', [id, req.userId, body])
      if (t.author_id && t.author_id !== req.userId && t.notify) {
        const me = (await c.query<{ nickname: string | null }>('select nickname from users where id = $1', [req.userId])).rows[0]
        await enqueuePush(c, t.author_id, 'comment', t.name, `${me?.nickname ?? ''}: ${[...body].slice(0, 60).join('')}`,
          { type: 'template', id }, req.userId)
      }
      return rows[0]!.id
    })
    return reply.code(201).send({ id: commentId })
  })

  app.delete('/v1/comments/:id', { preHandler: auth }, async (req, reply) => {
    const { id } = req.params as { id: string }
    if (!UUID.test(id)) return reply.code(404).send({ error: 'not_found' })
    const del = await pool.query('delete from comments where id = $1 and user_id = $2', [id, req.userId])
    return del.rowCount === 1 ? reply.code(204).send() : reply.code(404).send({ error: 'not_found' })
  })

  const setBlock = (on: boolean) => async (req: any, reply: any) => {
    const { id } = req.params as { id: string }
    if (!UUID.test(id)) return reply.code(404).send({ error: 'not_found' })
    if (id === req.userId) return reply.code(400).send({ error: 'self_block' })
    if ((await pool.query('select 1 from users where id = $1', [id])).rowCount === 0) return reply.code(404).send({ error: 'not_found' })
    if (on) {
      await withTx(pool, async (c) => {
        await c.query('insert into blocks (user_id, blocked_id) values ($1, $2) on conflict do nothing', [req.userId, id])
        await c.query('delete from follows where user_id = $1 and target_id = $2', [req.userId, id])
        await endConnectionsBetween(c, req.userId, id, new Date())
      })
    } else {
      await pool.query('delete from blocks where user_id = $1 and blocked_id = $2', [req.userId, id])
    }
    return { blocked: on }
  }
  app.put('/v1/users/:id/block', { preHandler: auth }, setBlock(true))
  app.delete('/v1/users/:id/block', { preHandler: auth }, setBlock(false))

  app.get('/v1/me/blocks', { preHandler: auth }, async (req) => {
    const { rows } = await pool.query(
      `select u.id, u.nickname, u.color, b.created_at as "blockedAt"
       from blocks b join users u on u.id = b.blocked_id
       where b.user_id = $1 order by b.created_at desc`, [req.userId])
    return rows
  })

  app.post('/v1/reports', { preHandler: auth }, async (req, reply) => {
    if (!(await assertActive(pool, req.userId))) return reply.code(403).send({ error: 'suspended' })
    const b = (req.body ?? {}) as Record<string, unknown>
    const { targetType, targetId, reason, detail } = b
    if (typeof targetType !== 'string' || !REPORT_TYPES.includes(targetType)
      || typeof targetId !== 'string' || !UUID.test(targetId)
      || typeof reason !== 'string' || !REPORT_REASONS.includes(reason)
      || (detail !== undefined && (typeof detail !== 'string' || chars(detail) > 500))) {
      return reply.code(400).send({ error: 'invalid_input' })
    }
    const params = [targetId, req.userId]
    // 이미 신고했으면 대상이 이제 보이지 않아도 새로 만들지 않고 200.
    const dup = await pool.query(
      'select 1 from viewer_hides where user_id = $2 and target_type = $3 and target_id = $1', [...params, targetType])
    if (dup.rowCount! > 0) return { reported: true }
    const owner = targetType === 'template'
      ? `select t.author_id as owner from templates t where t.id = $1 and t.hidden_at is null and t.published${TEMPLATE_VF}`
      : targetType === 'comment'
        ? `select c.user_id as owner from comments c join templates t on t.id = c.template_id
           where c.id = $1 and c.hidden_at is null and t.hidden_at is null and (t.published or t.author_id = $2)${COMMENT_VF}${TEMPLATE_VF}`
        : targetType === 'sent_reminder'
          // 받은 알림은 받는 사람만 신고한다. 보낸 사람이 탈퇴했으면 대상이 없다.
          ? 'select sender_id as owner from routines where id = $1 and user_id = $2 and sender_id is not null'
          : `select u.id as owner from users u where u.id = $1${viewerFilter({ author: 'u.id' }, '$2')}`
    const target = (await pool.query<{ owner: string | null }>(owner, params)).rows[0]
    if (!target) return reply.code(404).send({ error: 'not_found' })
    if (target.owner === req.userId) return reply.code(400).send({ error: 'self_report' })
    const inserted = await withTx(pool, async (c) => {
      const ins = await c.query(
        `insert into reports (reporter_id, target_type, target_id, reason, detail) values ($2, $3, $1, $4, $5)
         on conflict do nothing`, [...params, targetType, reason, detail ?? ''])
      await c.query(
        'insert into viewer_hides (user_id, target_type, target_id) values ($2, $3, $1) on conflict do nothing', [...params, targetType])
      // 사용자 신고는 차단과 같다: 내 팔로우도 지운다.
      if (targetType === 'user') await c.query('delete from follows where user_id = $2 and target_id = $1', params)
      // 받은 알림 신고는 끄기와 같다: 루틴을 멈추고 남은 발송을 취소한다.
      if (targetType === 'sent_reminder') await muteReceived(c, req.userId, targetId, new Date())
      return ins.rowCount === 1
    })
    // 신고한 사람과 상세 내용은 남기지 않는다.
    if (inserted) app.log.info({ targetType, targetId }, 'report_created')
    return reply.code(inserted ? 201 : 200).send({ reported: true })
  })
}
