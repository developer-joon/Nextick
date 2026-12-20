import type { FastifyInstance } from 'fastify'
import type pg from 'pg'
import type { AuthHook } from '../auth.js'
import { fill, type Snapshot } from '../data/evaluate.js'
import { workflowForDelivery } from '../data/prefetch.js'
import { SOURCES } from '../data/registry.js'
import { tokens } from '../data/workflow.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const iso = (d: Date | null) => (d ? d.toISOString() : null)

type Row = {
  id: string; routine_id: string; routine_name: string; emoji: string; unit_key: string | null; title: string; body: string
  button_label: string; status: string; sent_at: Date | null; last_error: string | null; data_values: Snapshot | null
  completed_at: Date | null
}

export function registerDeliveryRoutes(app: FastifyInstance, pool: pg.Pool, auth: AuthHook): void {
  // ㉑ 알림 상세. 본인 알림만, 아니면 404.
  app.get('/v1/deliveries/:id', { preHandler: auth }, async (req, reply) => {
    const { id } = req.params as { id: string }
    if (!UUID.test(id)) return reply.code(404).send({ error: 'not_found' })
    const d = (await pool.query<Row>(
      `select d.id, d.routine_id, r.name as routine_name, r.emoji, d.unit_key, d.title, d.body, d.button_label, d.status,
              d.sent_at, d.last_error, d.data_values,
              (select min(k.completed_at) from completions k join deliveries x on x.id = k.delivery_id
                where x.id = d.id or (d.unit_key is not null and x.routine_id = d.routine_id and x.unit_key = d.unit_key)) as completed_at
         from deliveries d join routines r on r.id = d.routine_id
        where d.id = $1 and d.user_id = $2`,
      [id, req.userId!],
    )).rows[0]
    if (!d) return reply.code(404).send({ error: 'not_found' })

    const snap = d.data_values
    const w = await workflowForDelivery(pool, d.routine_id, d.unit_key)
    const detail = w?.detail && snap ? fill(w.detail, new Map(snap.values.map((v) => [v.label, v.display]))) : null
    // 채우지 못한 채 남은 행(건너뜀·끔·만료 등)은 {{이름}} 대신 기본 문구를 보인다.
    const raw = w !== null && tokens(d.title).length + tokens(d.body).length > 0
    const title = raw ? w.fallback.title : d.title
    const body = raw ? w.fallback.body : d.body
    return {
      id: d.id, routineId: d.routine_id, routineName: d.routine_name, emoji: d.emoji, unitKey: d.unit_key,
      title, body, buttonLabel: d.button_label, status: d.status, sentAt: iso(d.sent_at),
      skipReason: d.status === 'skipped' ? d.last_error : null, completedAt: iso(d.completed_at),
      data: snap?.values.length
        ? {
            sourceName: SOURCES[snap.source].name, attribution: SOURCES[snap.source].attribution,
            fetchedAt: snap.fetchedAt, stale: snap.stale, values: snap.values.map((v) => ({ label: v.label, display: v.display })),
          }
        : null,
      detail,
    }
  })
}
