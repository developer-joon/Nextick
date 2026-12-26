import type { FastifyInstance } from 'fastify'
import type pg from 'pg'
import type { AuthHook } from '../auth.js'

type DeviceBody = { apnsToken: string; environment: 'sandbox' | 'production'; sounds?: boolean }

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
          },
        },
      },
    },
    async (req, reply) => {
      await pool.query(
        `insert into devices (user_id, apns_token, environment, sounds) values ($1, $2, $3, $4)
         on conflict (apns_token) do update
           set user_id = excluded.user_id, environment = excluded.environment, sounds = excluded.sounds, updated_at = now()`,
        [req.userId, req.body.apnsToken, req.body.environment, req.body.sounds ?? false],
      )
      return reply.code(204).send()
    },
  )
}
