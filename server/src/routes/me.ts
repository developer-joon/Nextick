import type { FastifyInstance } from 'fastify'
import type pg from 'pg'
import { IANAZone } from 'luxon'
import type { AuthHook } from '../auth.js'
import { appleFailureLog, type AppleClient } from '../accounts/apple.js'
import { findBannedWord } from '../content/filter.js'
import { normalizeNickname } from '../accounts/nickname.js'
import { deleteUser } from '../accounts/deleteUser.js'
import { withTx } from '../db.js'
import { categoryIdFor } from '../push/category.js'

const DEFAULT_LABEL = '완료'

export function registerMeRoutes(
  app: FastifyInstance,
  pool: pg.Pool,
  auth: AuthHook,
  apple: AppleClient,
): void {
  app.get('/v1/me', { preHandler: auth }, async (req, reply) => {
    const { rows } = await pool.query<{
      id: string; nickname: string | null; provider: string | null; bio: string; color: number; followers: number; following: number
    }>(
      `select u.id, u.nickname, u.bio, u.color,
              (select i.provider from identities i where i.user_id = u.id order by i.created_at limit 1) as provider,
              (select count(*)::int from follows f where f.target_id = u.id) as followers,
              (select count(*)::int from follows f where f.user_id = u.id) as following
       from users u where u.id = $1`,
      [req.userId],
    )
    if (!rows[0]) return reply.code(401).send({ error: 'unauthorized' })
    return rows[0]
  })

  app.patch<{ Body: { nickname?: string; bio?: string; color?: number } }>(
    '/v1/me',
    {
      preHandler: auth,
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          properties: {
            nickname: { type: 'string', maxLength: 100 },
            bio: { type: 'string', maxLength: 60 },
            color: { type: 'integer', minimum: 0, maximum: 7 },
          },
        },
      },
      attachValidation: true,
    },
    async (req, reply) => {
      if (req.validationError) return reply.code(400).send({ error: 'invalid_input' })
      const { bio, color } = req.body
      let nickname: string | undefined
      if (req.body.nickname !== undefined) {
        const n = normalizeNickname(req.body.nickname)
        if (!n) return reply.code(400).send({ error: 'nickname_invalid' })
        nickname = n
      }
      const texts: Record<string, string> = {}
      if (nickname !== undefined) texts.nickname = nickname
      if (bio !== undefined) texts.bio = bio
      const banned = findBannedWord(texts)
      if (banned) return reply.code(422).send({ error: 'banned_word', field: banned.field })
      try {
        const { rows } = await pool.query<{ id: string; nickname: string }>(
          `update users set nickname = coalesce($2, nickname), bio = coalesce($3, bio), color = coalesce($4, color)
           where id = $1 returning id, nickname`,
          [req.userId, nickname ?? null, bio ?? null, color ?? null],
        )
        return rows[0]
      } catch (err) {
        if ((err as { code?: string }).code === '23505') return reply.code(409).send({ error: 'nickname_taken' })
        throw err
      }
    },
  )

  type SettingsRow = {
    notify_routine: boolean; dnd_start: number | null; dnd_end: number | null; notify_follow_new: boolean
    notify_comment: boolean; notify_new_follower: boolean; time_zone: string | null
  }
  const settingsView = (r: SettingsRow) => ({
    notifyRoutine: r.notify_routine,
    dnd: r.dnd_start === null || r.dnd_end === null ? null : { start: r.dnd_start, end: r.dnd_end },
    notifyFollowNew: r.notify_follow_new,
    notifyComment: r.notify_comment,
    notifyNewFollower: r.notify_new_follower,
    timeZone: r.time_zone,
  })
  const SETTINGS_COLUMNS = 'notify_routine, dnd_start, dnd_end, notify_follow_new, notify_comment, notify_new_follower, time_zone'

  app.get('/v1/me/settings', { preHandler: auth }, async (req, reply) => {
    const { rows } = await pool.query<SettingsRow>(`select ${SETTINGS_COLUMNS} from users where id = $1`, [req.userId])
    if (!rows[0]) return reply.code(401).send({ error: 'unauthorized' })
    return settingsView(rows[0])
  })

  type SettingsBody = {
    notifyRoutine?: boolean; dnd?: { start: number; end: number } | null; notifyFollowNew?: boolean
    notifyComment?: boolean; notifyNewFollower?: boolean; timeZone?: string
  }
  app.patch<{ Body: SettingsBody }>(
    '/v1/me/settings',
    {
      preHandler: auth,
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          properties: {
            notifyRoutine: { type: 'boolean' },
            dnd: {
              anyOf: [
                { type: 'null' },
                {
                  type: 'object',
                  required: ['start', 'end'],
                  additionalProperties: false,
                  properties: {
                    start: { type: 'integer', minimum: 0, maximum: 1439 },
                    end: { type: 'integer', minimum: 0, maximum: 1439 },
                  },
                },
              ],
            },
            notifyFollowNew: { type: 'boolean' },
            notifyComment: { type: 'boolean' },
            notifyNewFollower: { type: 'boolean' },
            timeZone: { type: 'string', maxLength: 100 },
          },
        },
      },
      attachValidation: true,
    },
    async (req, reply) => {
      if (req.validationError) return reply.code(400).send({ error: 'invalid_input' })
      const b = req.body
      if (b.timeZone !== undefined && !IANAZone.isValidZone(b.timeZone)) return reply.code(400).send({ error: 'invalid_input' })
      const dndSet = b.dnd !== undefined
      const { rows } = await pool.query<SettingsRow>(
        `update users set
           notify_routine = coalesce($2, notify_routine),
           dnd_start = case when $3::boolean then $4::int else dnd_start end,
           dnd_end = case when $3::boolean then $5::int else dnd_end end,
           notify_follow_new = coalesce($6, notify_follow_new),
           notify_comment = coalesce($7, notify_comment),
           notify_new_follower = coalesce($8, notify_new_follower),
           time_zone = coalesce($9, time_zone)
         where id = $1 returning ${SETTINGS_COLUMNS}`,
        [
          req.userId, b.notifyRoutine ?? null, dndSet, b.dnd?.start ?? null, b.dnd?.end ?? null,
          b.notifyFollowNew ?? null, b.notifyComment ?? null, b.notifyNewFollower ?? null, b.timeZone ?? null,
        ],
      )
      if (!rows[0]) return reply.code(401).send({ error: 'unauthorized' })
      return settingsView(rows[0])
    },
  )

  app.delete('/v1/me', { preHandler: auth }, async (req, reply) => {
    const { rows } = await pool.query<{ apple_refresh_token: string }>(
      'select apple_refresh_token from identities where user_id = $1 and apple_refresh_token is not null',
      [req.userId],
    )
    await withTx(pool, (c) => deleteUser(c, req.userId!))
    // 운영 DB 삭제가 먼저다. 해지 실패는 응답을 막지 않고 기록만 남긴다(토큰·오류 내용은 남기지 않는다).
    for (const { apple_refresh_token } of rows) {
      try {
        await apple.revoke(apple_refresh_token)
      } catch (err) {
        app.log.error({ ...appleFailureLog('apple_revoke_failed', err), userId: req.userId })
      }
    }
    return reply.code(204).send()
  })

  app.get('/v1/me/button-labels', { preHandler: auth }, async (req) => {
    // 카테고리 등록은 전체 교체라서, 이미 도착한 알림(최근 24시간 발송분)의 버튼도 남겨야 한다.
    const { rows } = await pool.query<{ button_label: string }>(
      `select distinct button_label from deliveries
        where user_id = $1
          and (status = 'pending' or (status = 'sent' and sent_at > now() - interval '24 hours'))`,
      [req.userId],
    )
    // 같은 카테고리 ID(공백·정규화 차이)는 하나만 남긴다. "완료"가 맨 앞.
    const active = await pool.query<{ button_label: string }>(
      `select r.button_label from routines r where r.user_id = $1 and r.status = 'active' and r.kind <> 'test' and r.button_label is not null
       union
       select i.button_label from routine_items i join routines r on r.id = i.routine_id
        where r.user_id = $1 and r.status = 'active' and r.kind <> 'test' and i.button_label is not null`,
      [req.userId],
    )
    const byCategory = new Map<string, string>()
    for (const label of [DEFAULT_LABEL, ...rows.map((r) => r.button_label), ...active.rows.map((r) => r.button_label)]) {
      const categoryId = categoryIdFor(label)
      if (!byCategory.has(categoryId)) byCategory.set(categoryId, label)
    }
    return { labels: [...byCategory].map(([categoryId, label]) => ({ label, categoryId })) }
  })
}
