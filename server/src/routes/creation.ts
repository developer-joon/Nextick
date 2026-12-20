import type { FastifyInstance } from 'fastify'
import type pg from 'pg'
import type { AuthHook } from '../auth.js'
import { withTx } from '../db.js'
import { parseTemplateInput, saveTemplate } from '../routines/create.js'

export function registerCreationRoutes(app: FastifyInstance, pool: pg.Pool, auth: AuthHook): void {
  app.post('/v1/templates', { preHandler: auth }, async (req, reply) => {
    const input = parseTemplateInput(req.body)
    if (!input) return reply.code(400).send({ error: 'invalid_template' })
    const res = await withTx(pool, (c) => saveTemplate(c, req.userId!, input))
    if ('templateId' in res) return reply.code(201).send({ templateId: res.templateId })
    if (res.error === 'banned_word') return reply.code(422).send(res)
    return reply.code(400).send(res)
  })
}
