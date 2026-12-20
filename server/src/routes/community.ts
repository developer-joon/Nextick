import type { FastifyInstance } from 'fastify'
import type pg from 'pg'
import type { AuthHook } from '../auth.js'
import { enqueuePush } from '../push/messages.js'
import { SELECT, UUID, toSummary, type Row } from './catalog.js'

// 보는 사람이 차단한 작성자인지. Task 3의 viewerFilter가 이 조건을 대체한다.
const notBlocked = (viewer: string, author: string) =>
  `not exists (select 1 from blocks b where b.user_id = ${viewer} and b.blocked_id = ${author})`

const followerCount = async (pool: pg.Pool, id: string) =>
  (await pool.query<{ n: number }>('select count(*)::int as n from follows where target_id = $1', [id])).rows[0]!.n

export function registerCommunityRoutes(app: FastifyInstance, pool: pg.Pool, auth: AuthHook): void {
  const setFollow = (on: boolean) => async (req: any, reply: any) => {
    const { id } = req.params as { id: string }
    if (!UUID.test(id)) return reply.code(404).send({ error: 'not_found' })
    if (id === req.userId) return reply.code(400).send({ error: 'self_follow' })
    const target = (await pool.query<{ notify: boolean }>('select notify_new_follower as notify from users where id = $1', [id])).rows[0]
    if (!target) return reply.code(404).send({ error: 'not_found' })
    if (on) {
      const ins = await pool.query('insert into follows (user_id, target_id) values ($1, $2) on conflict do nothing', [req.userId, id])
      if (ins.rowCount === 1 && target.notify) {
        const me = (await pool.query<{ nickname: string | null }>('select nickname from users where id = $1', [req.userId])).rows[0]
        await enqueuePush(pool, id, 'new_follower', '새 팔로워', `${me?.nickname ?? ''}님이 팔로우했어요`, { type: 'user', id: req.userId })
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
              (select count(*)::int from templates t where t.author_id = u.id and t.published and t.hidden_at is null) as routines,
              (select coalesce(sum(t.downloads), 0)::int from templates t where t.author_id = u.id and t.published and t.hidden_at is null) as downloads,
              (select count(*)::int from follows f where f.target_id = u.id) as followers,
              exists (select 1 from follows f where f.target_id = u.id and f.user_id = $2) as following
       from users u where u.id = $1 and ${notBlocked('$2', 'u.id')}`, [id, req.userId])
    const p = rows[0]
    if (!p) return reply.code(404).send({ error: 'not_found' })
    const t = await pool.query<Row>(
      `${SELECT} and t.published and t.author_id = $1 order by t.downloads desc, t.created_at desc, t.id`, [id])
    return { ...p, templates: t.rows.map(toSummary) }
  })

  app.get('/v1/me/following', { preHandler: auth }, async (req) => {
    const { rows } = await pool.query(
      `select u.id, u.nickname, u.color,
              (select count(*)::int from templates t where t.author_id = u.id and t.published and t.hidden_at is null) as routines
       from follows f join users u on u.id = f.target_id
       where f.user_id = $1 order by f.created_at desc`, [req.userId])
    return rows
  })
}
