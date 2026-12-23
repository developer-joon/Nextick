import type { FastifyInstance } from 'fastify'
import type pg from 'pg'
import { IANAZone } from 'luxon'
import type { AuthHook } from '../auth.js'
import { appleFailureLog, type AppleClient } from '../accounts/apple.js'
import { assertActive } from '../community/moderation.js'
import { viewerFilter } from '../community/viewer.js'
import { findBannedWord } from '../content/filter.js'
import { exportReminders } from '../connections/reminders.js'
import { normalizeNickname } from '../accounts/nickname.js'
import { deleteUser } from '../accounts/deleteUser.js'
import { withTx } from '../db.js'
import { categoryIdFor } from '../push/category.js'
import { SELECT_COLUMNS, SELECT_FROM, toSummary, type Row } from './catalog.js'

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
      // 정지된 사용자는 닉네임·소개를 바꿀 수 없다. 색만 바꾸는 건 된다.
      if ((req.body.nickname !== undefined || bio !== undefined) && !(await assertActive(pool, req.userId))) {
        return reply.code(403).send({ error: 'suspended' })
      }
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

  // 내가 올린 루틴(㊲). 숨긴 것도 포함한다. 숨긴 것에는 최신 조치 ID를 붙인다.
  app.get('/v1/me/templates', { preHandler: auth }, async (req) => {
    const { rows } = await pool.query<Row & { published: boolean; hidden: boolean; action_id: string | null; comments: number }>(
      `select${SELECT_COLUMNS}, t.published, t.hidden_at is not null as hidden,
         (select a.id from moderation_actions a where a.target_type = 'template' and a.target_id = t.id
           order by a.created_at desc limit 1) as action_id,
         (select count(*)::int from comments cm where cm.template_id = t.id and cm.hidden_at is null
           ${viewerFilter({ comment: 'cm.id', author: 'cm.user_id' }, '$1')}) as comments
       ${SELECT_FROM}
       where t.author_id = $1 order by t.created_at desc, t.id`,
      [req.userId])
    return {
      templates: rows.map((r) => ({
        ...toSummary(r), published: r.published, hidden: r.hidden, comments: r.comments,
        ...(r.hidden && r.action_id ? { actionId: r.action_id } : {}),
      })),
    }
  })

  // 내 데이터 받기. 토큰, 기기 토큰, 공급자 ID는 넣지 않는다.
  app.get('/v1/me/export', { preHandler: auth }, async (req, reply) => {
    const uid = req.userId
    const q = async <T extends object>(sql: string) => (await pool.query<T>(sql, [uid])).rows
    const user = (await pool.query<SettingsRow & { nickname: string | null; bio: string; created_at: Date }>(
      `select nickname, bio, created_at, ${SETTINGS_COLUMNS} from users where id = $1`, [uid])).rows[0]
    if (!user) return reply.code(401).send({ error: 'unauthorized' })

    const routines = await q<{ id: string }>(
      `select id, template_id as "templateId", name, kind, emoji, status, button_label as "buttonLabel",
              category_id as "categoryId", date_label as "dateLabel", base_date::text as "baseDate", start_date::text as "startDate",
              notify_minutes as "notifyMinutes", time_zone as "timeZone", cycle_unit as "cycleUnit", cycle_interval as "cycleInterval",
              cycle_count as "cycleCount", cycle_title as "cycleTitle", cycle_body as "cycleBody", cycle_weekdays as "cycleWeekdays", skip_holidays as "cycleSkipHolidays",
              workflow, list_per_day as "listPerDay",
              list_send_mode as "listSendMode", list_format as "listFormat", list_columns as "listColumns",
              created_at as "createdAt", finished_at as "finishedAt", deleted_at as "deletedAt"
         from routines where user_id = $1 and kind <> 'test' order by created_at, id`)
    const by = <T extends { routineId: string }>(rows: T[]) => {
      const m = new Map<string, Omit<T, 'routineId'>[]>()
      for (const { routineId, ...rest } of rows) m.set(routineId, [...(m.get(routineId) ?? []), rest])
      return m
    }
    const items = by(await q<{ routineId: string }>(
      `select i.routine_id as "routineId", i.position, i.title, i.body, i.button_label as "buttonLabel",
              i.offset_days as "offsetDays", i.fields, i.workflow
         from routine_items i join routines r on r.id = i.routine_id where r.user_id = $1 and r.kind <> 'test'
         order by i.routine_id, i.position`))
    const deliveries = by(await q<{ routineId: string }>(
      `select routine_id as "routineId", send_at as "sendAt", status from deliveries
        where user_id = $1 order by routine_id, send_at, id`))
    const completions = by(await q<{ routineId: string }>(
      `select d.routine_id as "routineId", d.title, c.completed_at as "completedAt", c.source
         from completions c join deliveries d on d.id = c.delivery_id where c.user_id = $1
         order by d.routine_id, c.completed_at, c.id`))

    const templates = await q<{ id: string }>(
      `select id, name, emoji, kind, category_id as "categoryId", description, button_label as "buttonLabel",
              source_note as "sourceNote", published, hidden_at is not null as hidden, downloads, likes,
              date_label as "dateLabel", cycle_unit as "cycleUnit", cycle_interval as "cycleInterval",
              cycle_count as "cycleCount", cycle_title as "cycleTitle", cycle_body as "cycleBody",
              cycle_weekdays as "cycleWeekdays", skip_holidays as "cycleSkipHolidays", workflow, list_per_day as "listPerDay", list_send_mode as "listSendMode", list_format as "listFormat",
              list_columns as "listColumns", created_at as "createdAt"
         from templates where author_id = $1 order by created_at, id`)
    const tItems = by(await q<{ routineId: string }>(
      `select i.template_id as "routineId", i.position, i.title, i.body, i.button_label as "buttonLabel",
              i.offset_days as "offsetDays", i.fields, i.workflow
         from template_items i join templates t on t.id = i.template_id where t.author_id = $1
         order by i.template_id, i.position`))

    reply.header('Content-Disposition', 'attachment; filename="nextick-export.json"')
    return {
      exportedAt: new Date().toISOString(),
      profile: { nickname: user.nickname, bio: user.bio, createdAt: user.created_at },
      settings: settingsView(user),
      routines: routines.map((r) => ({
        ...r, items: items.get(r.id) ?? [], deliveries: deliveries.get(r.id) ?? [], completions: completions.get(r.id) ?? [],
      })),
      templates: templates.map((t) => ({ ...t, items: tItems.get(t.id) ?? [] })),
      comments: await q(
        `select template_id as "templateId", body, created_at as "createdAt", hidden_at is not null as hidden
           from comments where user_id = $1 order by created_at, id`),
      following: (await q<{ nickname: string }>(
        `select u.nickname from follows f join users u on u.id = f.target_id where f.user_id = $1 order by f.created_at`)).map((r) => r.nickname),
      blocks: (await q<{ nickname: string }>(
        `select u.nickname from blocks b join users u on u.id = b.blocked_id where b.user_id = $1 order by b.created_at`)).map((r) => r.nickname),
      likes: (await q<{ template_id: string }>(
        'select template_id from template_likes where user_id = $1 order by created_at')).map((r) => r.template_id),
      // 상대가 탈퇴했으면 닉네임은 null이다.
      connections: await q(
        `select c.kind, u.nickname as "partnerNickname", c.created_at as "createdAt", c.ended_at as "endedAt"
           from connections c left join users u on u.id = case when c.user_a = $1 then c.user_b else c.user_a end
          where c.user_a = $1 or c.user_b = $1 order by c.created_at, c.id`),
      sentReminders: await exportReminders(pool, 'sent', uid),
      receivedReminders: await exportReminders(pool, 'received', uid),
    }
  })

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
    // received: 연결로 받은 알림이면 미루기 없는 카테고리(snooze false)로 따로 등록한다.
    const { rows } = await pool.query<{ button_label: string; received: boolean }>(
      `select distinct d.button_label, r.connection_id is not null as received
         from deliveries d join routines r on r.id = d.routine_id
        where d.user_id = $1
          and (d.status = 'pending' or (d.status = 'sent' and d.sent_at > now() - interval '24 hours'))`,
      [req.userId],
    )
    // 같은 카테고리 ID(공백·정규화 차이)는 하나만 남긴다. "완료"가 맨 앞.
    const active = await pool.query<{ button_label: string; received: boolean }>(
      `select r.button_label, r.connection_id is not null as received from routines r
        where r.user_id = $1 and r.status = 'active' and r.kind <> 'test' and r.button_label is not null
       union
       select i.button_label, false from routine_items i join routines r on r.id = i.routine_id
        where r.user_id = $1 and r.status = 'active' and r.kind <> 'test' and i.button_label is not null`,
      [req.userId],
    )
    const byCategory = new Map<string, { label: string; snooze: boolean }>()
    for (const r of [{ button_label: DEFAULT_LABEL, received: false }, ...rows, ...active.rows]) {
      const snooze = !r.received
      const categoryId = categoryIdFor(r.button_label, { snooze })
      if (!byCategory.has(categoryId)) byCategory.set(categoryId, { label: r.button_label, snooze })
    }
    return { labels: [...byCategory].map(([categoryId, { label, snooze }]) => ({ label, categoryId, snooze })) }
  })
}
