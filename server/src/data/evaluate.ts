import { display } from './format.js'
import type { Fetched, Source, SourceId, Value } from './types.js'
import { tokens, type Workflow } from './workflow.js'

export type Snapshot = {
  source: SourceId; fetchedAt: string; stale: boolean
  values: { key: string; label: string; value: Value; display: string }[]
}
export type Outcome =
  | { kind: 'send'; title: string; body: string; snapshot: Snapshot }
  | { kind: 'skip'; reason: 'condition_unmet' | 'data_unavailable'; snapshot: Snapshot | null }

// 보내는 순간의 캐시로 알림 하나를 판단한다.
// 조건은 나이 ≤ ttl인 값으로만 판단하고, 문구는 나이 ≤ maxAge인 값으로 채운다. 하나라도 없으면 기본 문구 전체로 보낸다.
export function evaluate(
  w: Workflow, title: string, body: string, cache: { values: Fetched; fetchedAt: Date } | null, now: Date, source: Source,
): Outcome {
  const age = cache ? now.getTime() - cache.fetchedAt.getTime() : Infinity
  const usable = age <= source.maxAgeMs ? cache : null
  const snapshot: Snapshot = {
    source: source.id,
    fetchedAt: (cache?.fetchedAt ?? now).toISOString(),
    stale: age > source.ttlMs,
    values: usable
      ? w.values.filter((v) => usable.values[v.key] !== undefined).map((v) => {
          const value = usable.values[v.key]!
          return { key: v.key, label: v.label, value, display: display(source.id, v.key, value) }
        })
      : [],
  }

  const c = w.condition
  if (c?.enabled) {
    const v = age <= source.ttlMs ? cache?.values[c.key] : undefined
    if (typeof v !== 'number') return { kind: 'skip', reason: 'data_unavailable', snapshot: cache ? snapshot : null }
    if (!(c.op === 'gte' ? v >= c.threshold : v <= c.threshold)) return { kind: 'skip', reason: 'condition_unmet', snapshot }
  }

  const byLabel = new Map(snapshot.values.map((v) => [v.label, v.display]))
  if (![title, body, w.detail].flatMap(tokens).every((t) => byLabel.has(t))) {
    return { kind: 'send', title: w.fallback.title, body: w.fallback.body, snapshot }
  }
  return { kind: 'send', title: fill(title, byLabel)!, body: fill(body, byLabel)!, snapshot }
}

// {{이름}}을 값으로 바꾼다. values에 없는 이름이 있으면 null.
export function fill(s: string, values: Map<string, string>): string | null {
  let missing = false
  const out = s.replace(/\{\{([^{}]*)\}\}/g, (m, name: string) => values.get(name) ?? ((missing = true), m))
  return missing ? null : out
}
