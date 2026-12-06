import type { FastifyInstance } from 'fastify'
import type pg from 'pg'
import type { AuthHook } from '../auth.js'
import { categoryIdFor } from '../push/category.js'

const DEFAULT_LABEL = '완료'

export function registerMeRoutes(
  app: FastifyInstance,
  pool: pg.Pool,
  auth: AuthHook,
): void {
  app.get('/v1/me/button-labels', { preHandler: auth }, async (req) => {
    const { rows } = await pool.query<{ button_label: string }>(
      `select distinct button_label from deliveries where user_id = $1 and status = 'pending'`,
      [req.userId],
    )
    const labels = [DEFAULT_LABEL, ...rows.map((r) => r.button_label).filter((l) => l !== DEFAULT_LABEL)]
    return { labels: labels.map((label) => ({ label, categoryId: categoryIdFor(label) })) }
  })
}
