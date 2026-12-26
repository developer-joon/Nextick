import type { FastifyInstance } from 'fastify'
import type pg from 'pg'
import type { AuthHook } from '../auth.js'
import { CUSTOM_SOUND } from '../push/sounds.js'

type DeviceBody = { apnsToken: string; environment: 'sandbox' | 'production'; sounds?: boolean; customSounds?: string[] }

export function registerDeviceRoutes(
  app: FastifyInstance,
  pool: pg.Pool,
  auth: AuthHook,
): void {
  app.post<{ Body: DeviceBody }>(
    '/v1/devices',
    {
      preHandler: auth,
      schema: {
        body: {
          type: 'object',
          required: ['apnsToken', 'environment'],
          additionalProperties: false,
          properties: {
            apnsToken: { type: 'string', minLength: 1 },
            environment: { type: 'string', enum: ['sandbox', 'production'] },
            sounds: { type: 'boolean' },
            customSounds: { type: 'array', maxItems: 50, items: { type: 'string', pattern: CUSTOM_SOUND.source } },
          },
        },
      },
    },
    async (req, reply) => {
      await pool.query(
        `insert into devices (user_id, apns_token, environment, sounds, custom_sounds) values ($1, $2, $3, $4, $5)
         on conflict (apns_token) do update
           set user_id = excluded.user_id, environment = excluded.environment, sounds = excluded.sounds,
               custom_sounds = excluded.custom_sounds, updated_at = now()`,
        [req.userId, req.body.apnsToken, req.body.environment, req.body.sounds ?? false, req.body.customSounds ?? []],
      )
      return reply.code(204).send()
    },
  )

  // 카드 시작용 토큰. iOS 설정에서 실시간 현황을 끄면 null로 지운다.
  app.put<{ Body: { apnsToken: string; token: string | null } }>(
    '/v1/devices/live-token',
    {
      preHandler: auth,
      schema: {
        body: {
          type: 'object',
          required: ['apnsToken', 'token'],
          additionalProperties: false,
          properties: {
            apnsToken: { type: 'string', minLength: 1 },
            token: { type: ['string', 'null'], minLength: 1, maxLength: 512 },
          },
        },
      },
    },
    async (req, reply) => {
      const { apnsToken, token } = req.body
      const r = await pool.query('update devices set live_start_token = $3 where user_id = $1 and apns_token = $2', [req.userId, apnsToken, token])
      if (!r.rowCount) return reply.code(404).send({ error: 'not_found' })
      // APNs 토큰이 바뀐 같은 기기의 옛 행에 남아 있으면 카드가 두 개 뜬다.
      if (token) await pool.query('update devices set live_start_token = null where live_start_token = $1 and apns_token <> $2', [token, apnsToken])
      return reply.code(204).send()
    },
  )

  // 카드 갱신용 토큰. 이미 끝난 카드면 404이고 앱이 그 카드를 끝낸다.
  app.post<{ Body: { apnsToken: string; deliveryId: string; token: string } }>(
    '/v1/live-activities',
    {
      preHandler: auth,
      schema: {
        body: {
          type: 'object',
          required: ['apnsToken', 'deliveryId', 'token'],
          additionalProperties: false,
          properties: {
            apnsToken: { type: 'string', minLength: 1 },
            deliveryId: { type: 'string', format: 'uuid' },
            token: { type: 'string', minLength: 1, maxLength: 512 },
          },
        },
      },
    },
    async (req, reply) => {
      const r = await pool.query(
        `update live_activities a set update_token = $4,
                next_at = case when a.started and a.update_token is not distinct from $4 then a.next_at else now() end
           from devices v
          where v.id = a.device_id and v.user_id = $1 and v.apns_token = $2 and a.delivery_id = $3`,
        [req.userId, req.body.apnsToken, req.body.deliveryId, req.body.token],
      )
      return r.rowCount ? reply.code(204).send() : reply.code(404).send({ error: 'not_found' })
    },
  )
}
