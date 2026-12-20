import type { FastifyInstance } from 'fastify'
import type pg from 'pg'
import type { AuthHook } from '../auth.js'
import { enabledSources } from '../data/registry.js'
import type { DataEnv } from '../data/types.js'

type Option = { code: string; name: string }

const LIMIT = 50
const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null)
const matches = (q: string | null) => (o: Option) =>
  !q || o.name.toLowerCase().includes(q.toLowerCase()) || o.code.toLowerCase().includes(q.toLowerCase())

export function registerDataRoutes(app: FastifyInstance, pool: pg.Pool, env: DataEnv, auth: AuthHook) {
  app.get('/v1/data/sources', { preHandler: auth }, async () =>
    enabledSources(env).map((s) => ({
      id: s.id, name: s.name, attribution: s.attribution,
      inputs: s.inputs.map((i) => ({ name: i.name, label: i.label, parent: i.parent ?? null })),
      values: s.values.map((v) => ({ key: v.key, label: v.label, numeric: v.numeric, unit: v.unit, sample: v.sample, grade: v.grade ?? false })),
    })),
  )

  app.get('/v1/data/options', { preHandler: auth }, async (request, reply) => {
    const query = request.query as Record<string, unknown>
    const [sourceId, inputName, q, parent] = [str(query.source), str(query.input), str(query.q), str(query.parent)]
    const source = enabledSources(env).find((s) => s.id === sourceId)
    const spec = source?.inputs.find((i) => i.name === inputName)
    if (!source || !spec) return reply.code(404).send({ error: 'not_found' })

    if (spec.options === 'static') {
      return { options: (source.staticOptions?.(spec.name, parent) ?? []).filter(matches(q)).slice(0, LIMIT) }
    }
    if (spec.options === 'table') {
      // q의 %, _, \ 는 글자 그대로 찾는다.
      const like = q === null ? null : `%${q.replace(/[\\%_]/g, '\\$&')}%`
      const { rows } = await pool.query<Option>(
        `select code, name from data_options
         where source = $1 and input = $2 and ($3::text is null or name ilike $3 or code ilike $3) and ($4::text is null or parent = $4)
         order by name, code limit ${LIMIT}`,
        [source.id, spec.name, like, parent],
      )
      return { options: rows }
    }
    // fromParent: 부모 코드 행의 extra[필드] 배열({id, name})이 선택지다.
    if (!spec.parent || parent === null) return { options: [] }
    const { rows } = await pool.query<{ extra: Record<string, unknown> }>(
      'select extra from data_options where source = $1 and input = $2 and code = $3',
      [source.id, spec.parent, parent],
    )
    const list = rows[0]?.extra[spec.options.fromParent]
    // id·name이 문자열인 객체만 쓴다.
    const options = (Array.isArray(list) ? list : [])
      .filter((o): o is { id: string; name: string } => typeof o?.id === 'string' && typeof o?.name === 'string')
      .map((o) => ({ code: o.id, name: o.name }))
    return { options: options.filter(matches(q)).slice(0, LIMIT) }
  })
}
