import type pg from 'pg'
import { findOption } from './options.js'
import { SOURCES } from './registry.js'
import type { SourceId } from './types.js'

export type InputSetting = { mode: 'fixed' | 'pick'; value: string | null }
export type Workflow = {
  source: SourceId
  inputs: Record<string, InputSetting>
  values: { key: string; label: string }[]
  condition: { key: string; op: 'gte' | 'lte'; threshold: number; enabled: boolean } | null
  fallback: { title: string; body: string }
  detail: string
}

type Q = pg.Pool | pg.PoolClient

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const text = (v: unknown, min: number, max: number): v is string =>
  typeof v === 'string' && v.trim().length >= min && v.length <= max

// 문구 안의 {{이름}}들
export function tokens(s: string): string[] {
  return [...s.matchAll(/\{\{([^{}]*)\}\}/g)].map((m) => m[1]!)
}

// 문구의 {{이름}}이 값 이름(labels)이나 주기형의 회차만 쓰는지 본다. 워크플로우가 없는 단위는 labels가 비어 있다.
export function tokensAllowed(texts: string[], labels: string[], allowRound: boolean): boolean {
  const allowed = new Set(allowRound ? [...labels, '회차'] : labels)
  return texts.flatMap(tokens).every((t) => allowed.has(t))
}

// 템플릿 입력의 워크플로우를 검사한다. 잘못되면 null. texts는 그 단위의 제목·본문, allowRound는 주기형({{회차}} 허용).
// 입력 코드가 선택지에 있는지는 validateInputs로 따로 본다(DB가 필요하다).
export function parseWorkflow(raw: unknown, texts: string[], allowRound: boolean): Workflow | null {
  if (!isObj(raw) || typeof raw.source !== 'string' || !Object.hasOwn(SOURCES, raw.source)) return null
  const source = SOURCES[raw.source as SourceId]

  // 입력: 소스의 입력마다 하나씩. 템플릿에서 fixed는 코드가 있고 pick은 null. 부모가 pick이면 자식도 pick이다.
  if (!isObj(raw.inputs) || Object.keys(raw.inputs).length !== source.inputs.length) return null
  const inputs: Record<string, InputSetting> = {}
  for (const spec of source.inputs) {
    const s = raw.inputs[spec.name]
    if (!isObj(s)) return null
    if (s.mode === 'fixed' && text(s.value, 1, 100)) inputs[spec.name] = { mode: 'fixed', value: s.value }
    else if (s.mode === 'pick' && s.value === null) inputs[spec.name] = { mode: 'pick', value: null }
    else return null
    if (spec.parent && inputs[spec.parent]?.mode === 'pick' && s.mode !== 'pick') return null
  }

  // 값: 1~5개, 이름 1~20자, 서로 다르고 중괄호 없음
  if (!Array.isArray(raw.values) || raw.values.length < 1 || raw.values.length > 5) return null
  const values: Workflow['values'] = []
  for (const v of raw.values) {
    if (!isObj(v) || typeof v.key !== 'string' || !source.values.some((s) => s.key === v.key)) return null
    if (!text(v.label, 1, 20) || /[{}]/.test(v.label)) return null
    values.push({ key: v.key, label: v.label.trim() })
  }
  const labels = values.map((v) => v.label)
  if (new Set(labels).size !== labels.length) return null

  // 조건: 고른 숫자 값 하나. 등급은 1~4로 비교한다.
  let condition: Workflow['condition'] = null
  if (raw.condition !== null && raw.condition !== undefined) {
    const c = raw.condition
    if (!isObj(c) || typeof c.key !== 'string' || !values.some((v) => v.key === c.key)) return null
    const spec = source.values.find((s) => s.key === c.key)!
    if (!spec.numeric || (c.op !== 'gte' && c.op !== 'lte') || typeof c.enabled !== 'boolean') return null
    if (!validThreshold(raw.source as SourceId, c.key, c.threshold)) return null
    condition = { key: c.key, op: c.op, threshold: c.threshold as number, enabled: c.enabled }
  }

  const f = raw.fallback
  if (!isObj(f) || !text(f.title, 1, 100) || !(f.body === undefined || text(f.body, 0, 500))) return null
  const fallback = { title: f.title.trim(), body: (f.body as string | undefined) ?? '' }
  if (tokens(fallback.title).length || tokens(fallback.body).length) return null
  if (!(raw.detail === undefined || text(raw.detail, 0, 1000))) return null
  const detail = (raw.detail as string | undefined) ?? ''

  if (!tokensAllowed([...texts, detail], labels, allowRound)) return null
  return { source: source.id, inputs, values, condition, fallback, detail }
}

// 기준값: 유한한 숫자. 등급 값은 1~4 정수.
export function validThreshold(source: SourceId, key: string, v: unknown): v is number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return false
  return !SOURCES[source].values.find((s) => s.key === key)?.grade || (Number.isInteger(v) && v >= 1 && v <= 4)
}

// mode가 'pick'인 입력 이름(소스의 입력 순서)
export function pickInputs(w: Workflow): string[] {
  return SOURCES[w.source].inputs.filter((i) => w.inputs[i.name]?.mode === 'pick').map((i) => i.name)
}

// 입력 이름 → 코드. fixed는 정한 값, pick은 given의 값(없으면 사본에 채운 값).
const codeOf = (w: Workflow, given: Record<string, string>, name: string): string | null =>
  w.inputs[name]?.mode === 'fixed' ? w.inputs[name]!.value : given[name] ?? w.inputs[name]?.value ?? null

// 정해진 코드(fixed 값과 given·채운 pick 값)가 모두 선택지에 있는지 본다. 코드가 없는 입력은 건너뛴다.
// 부모 코드는 같은 워크플로우의 입력에서 온다. 소스의 입력 순서는 부모가 먼저다.
export async function validateInputs(q: Q, w: Workflow, given: Record<string, string>): Promise<boolean> {
  return (await describeInputs(q, w, given)).every((i) => i.code === null || i.display !== null)
}

// 입력마다 코드와 선택지 이름(display). 코드가 없거나 선택지에 없으면 display는 null.
export async function describeInputs(q: Q, w: Workflow, given: Record<string, string> = {}) {
  const source = SOURCES[w.source]
  const out: { name: string; label: string; mode: InputSetting['mode']; code: string | null; display: string | null }[] = []
  for (const spec of source.inputs) {
    const code = codeOf(w, given, spec.name)
    const parent = spec.parent ? codeOf(w, given, spec.parent) : null
    const display = code === null ? null : (await findOption(q, source, spec, parent, code))?.name ?? null
    out.push({ name: spec.name, label: spec.label, mode: w.inputs[spec.name]!.mode, code, display })
  }
  return out
}

const mapPicks = (w: Workflow, value: (name: string) => string | null): Workflow => ({
  ...w,
  inputs: Object.fromEntries(Object.entries(w.inputs).map(([n, s]) => [n, s.mode === 'pick' ? { mode: 'pick', value: value(n) } : s])),
})
// 사본에 받은 값을 채운다 / 공유할 때 고른 값을 지운다.
export const fillPicks = (w: Workflow, given: Record<string, string>) => mapPicks(w, (n) => given[n] ?? null)
export const clearPicks = (w: Workflow) => mapPicks(w, () => null)

// 금칙어 검사용 글: 값 이름, 기본 문구, 상세 설명
export const workflowTexts = (w: Workflow | null | undefined): string[] =>
  w ? [...w.values.map((v) => v.label), w.fallback.title, w.fallback.body, w.detail] : []
