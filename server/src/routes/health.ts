import type { FastifyInstance } from 'fastify'
import type pg from 'pg'

const READY_TIMEOUT_MS = 1000

export function registerHealthRoutes(app: FastifyInstance, pool: pg.Pool): void {
  app.get('/healthz', async () => ({ status: 'ok' }))

  app.get('/readyz', async (_req, reply) => {
    let timer: NodeJS.Timeout | undefined
    try {
      await Promise.race([
        pool.query('select 1'),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('timeout')), READY_TIMEOUT_MS)
        }),
      ])
      return { status: 'ok' }
    } catch {
      return reply.code(503).send({ status: 'unavailable' })
    } finally {
      clearTimeout(timer)
    }
  })
}
