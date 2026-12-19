import type { FastifyInstance } from 'fastify'
import type pg from 'pg'
import type { AuthHook } from '../auth.js'

export function registerCatalogRoutes(app: FastifyInstance, pool: pg.Pool, auth: AuthHook): void {
  app.get('/v1/categories', { preHandler: auth }, async () => {
    const { rows } = await pool.query('select id, name, emoji from categories order by position')
    return { categories: rows }
  })
}
