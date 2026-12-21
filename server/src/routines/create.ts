import type { PoolClient } from 'pg'
import { findBannedWord } from '../content/filter.js'
import { parseWorkflow, tokensAllowed, validateInputs, workflowTexts, type Workflow } from '../data/workflow.js'
import { announceTemplate } from '../push/messages.js'
import { LIST_COLUMNS, listItemText, listRequired, type ListFormat } from './listText.js'

type DateItem = { title: string; body: string; buttonLabel: string | null; offsetDays: number; workflow: Workflow | null }
type Common = {
  name: string; emoji: string; categoryId: string; description: string; sourceNote: string
  published: boolean; buttonLabel: string
}
export type TemplateInput = Common & (
  | { kind: 'date'; dateLabel: string; items: DateItem[] }
  | { kind: 'cycle'; cycle: { unit: 'day' | 'week' | 'month'; interval: number; count: number; title: string; body: string; weekdays: number[] | null; skipHolidays: boolean; workflow: Workflow | null } }
  | { kind: 'list'; list: { format: ListFormat; columns: string[]; perDay: number; sendMode: 'each' | 'bundle'; items: string[][] } }
)

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown, min: number, max: number): v is string =>
  typeof v === 'string' && v.trim().length >= min && v.length <= max
const optStr = (v: unknown, max: number): v is string | undefined => v === undefined || (typeof v === 'string' && v.length <= max)
const int = (v: unknown, min: number, max: number): v is number => Number.isInteger(v) && (v as number) >= min && (v as number) <= max

const FORMATS = ['vocab', 'sentence', 'exercise', 'custom']

// body 모양과 입력 상한을 검사한다. 잘못되면 null. 카테고리 존재는 saveTemplate에서 본다.
export function parseTemplateInput(body: unknown): TemplateInput | null {
  if (!isObj(body)) return null
  const b = body
  if (!str(b.name, 1, 40) || typeof b.published !== 'boolean') return null
  if (typeof b.categoryId !== 'string' || b.categoryId === '') return null
  if (!optStr(b.description, 500) || !optStr(b.sourceNote, 200) || !optStr(b.emoji, 16)) return null
  if (b.buttonLabel !== undefined && !str(b.buttonLabel, 1, 20)) return null
  const common: Common = {
    name: b.name.trim(), emoji: (b.emoji as string | undefined) ?? '', categoryId: b.categoryId,
    description: (b.description as string | undefined) ?? '', sourceNote: (b.sourceNote as string | undefined) ?? '',
    published: b.published, buttonLabel: (b.buttonLabel as string | undefined)?.trim() ?? '완료',
  }

  if (b.kind === 'date') {
    if (!str(b.dateLabel, 1, 20) || !Array.isArray(b.items) || b.items.length < 1 || b.items.length > 100) return null
    const items: DateItem[] = []
    for (const it of b.items) {
      if (!isObj(it) || !str(it.title, 1, 100) || !optStr(it.body, 500) || !int(it.offsetDays, 0, 3650)) return null
      if (it.buttonLabel !== undefined && it.buttonLabel !== null && !str(it.buttonLabel, 1, 20)) return null
      const title = it.title.trim()
      const body = (it.body as string | undefined) ?? ''
      const workflow = it.workflow === undefined || it.workflow === null ? null : parseWorkflow(it.workflow, [title, body], false)
      if (workflow === null && it.workflow !== undefined && it.workflow !== null) return null
      // 워크플로우가 없는 단계의 문구에는 {{이름}}을 쓸 수 없다.
      if (workflow === null && !tokensAllowed([title, body], [], false)) return null
      items.push({ title, body, buttonLabel: (it.buttonLabel as string | null | undefined)?.trim() ?? null, offsetDays: it.offsetDays, workflow })
    }
    return { ...common, kind: 'date', dateLabel: b.dateLabel.trim(), items }
  }

  if (b.kind === 'cycle') {
    const c = b.cycle
    if (!isObj(c) || !(c.unit === 'day' || c.unit === 'week' || c.unit === 'month')) return null
    if (!int(c.interval, 1, 365) || !int(c.count, 1, 1000) || !str(c.title, 1, 100) || !optStr(c.body, 500)) return null
    let weekdays: number[] | null = null
    if (c.weekdays !== undefined && c.weekdays !== null) {
      if (c.unit !== 'week' || !Array.isArray(c.weekdays) || c.weekdays.length < 1 || c.weekdays.length > 7) return null
      // 앱이 정렬해서 보낸다: 1~7 정수, 오름차순, 중복 없음.
      if (!c.weekdays.every((x, i, a) => int(x, 1, 7) && (i === 0 || x > (a[i - 1] as number)))) return null
      weekdays = c.weekdays as number[]
    }
    if (c.skipHolidays !== undefined && typeof c.skipHolidays !== 'boolean') return null
    const skipHolidays = c.skipHolidays === true
    const title = c.title.trim()
    const body = (c.body as string | undefined) ?? ''
    const workflow = c.workflow === undefined || c.workflow === null ? null : parseWorkflow(c.workflow, [title, body], true)
    if (workflow === null && c.workflow !== undefined && c.workflow !== null) return null
    if (workflow === null && !tokensAllowed([title, body], [], true)) return null
    return { ...common, kind: 'cycle', cycle: { unit: c.unit, interval: c.interval, count: c.count, title, body, weekdays, skipHolidays, workflow } }
  }

  if (b.kind === 'list') {
    const l = b.list
    if (!isObj(l) || typeof l.format !== 'string' || !FORMATS.includes(l.format)) return null
    // 목록형에는 워크플로우를 붙이지 않는다.
    if (l.workflow !== undefined || (Array.isArray(l.items) && l.items.some((it) => isObj(it) && it.workflow !== undefined))) return null
    const format = l.format as ListFormat
    if (!int(l.perDay, 1, 100) || (l.sendMode !== 'each' && l.sendMode !== 'bundle')) return null
    let columns: string[]
    if (format === 'custom') {
      if (!Array.isArray(l.columns) || l.columns.length < 1 || l.columns.length > 3) return null
      if (!l.columns.every((x) => str(x, 1, 20))) return null
      columns = (l.columns as string[]).map((x) => x.trim())
    } else columns = [...LIST_COLUMNS[format]]
    if (!Array.isArray(l.items) || l.items.length < 1 || l.items.length > 1000) return null
    const items: string[][] = []
    for (const it of l.items) {
      if (!isObj(it) || !Array.isArray(it.fields) || it.fields.length < 1 || it.fields.length > columns.length) return null
      if (!it.fields.every((x) => typeof x === 'string' && x.length <= 200)) return null
      const fields = (it.fields as string[]).map((x) => x.trim())
      for (let i = 0; i < listRequired(format); i++) if ((fields[i] ?? '') === '') return null
      items.push(fields)
    }
    return { ...common, kind: 'list', list: { format, columns, perDay: l.perDay, sendMode: l.sendMode, items } }
  }
  return null
}

// 금칙어 검사 대상. 공개 경로에서만 쓴다.
export function bannedFieldOf(t: TemplateInput): string | null {
  const texts: Record<string, string | string[]> = {
    name: [t.name, t.emoji], description: t.description, sourceNote: t.sourceNote, buttonLabel: t.buttonLabel,
  }
  if (t.kind === 'date') {
    texts.dateLabel = t.dateLabel
    texts.items = t.items.flatMap((i) => [i.title, i.body, i.buttonLabel ?? '', ...workflowTexts(i.workflow)])
  } else if (t.kind === 'cycle') {
    texts.cycle = [t.cycle.title, t.cycle.body, ...workflowTexts(t.cycle.workflow)]
  } else {
    texts.list = [...t.list.columns, ...t.list.items.flat()]
  }
  return findBannedWord(texts)?.field ?? null
}

export type SaveResult = { templateId: string } | { error: 'invalid_template' } | { error: 'banned_word'; field: string }

// 템플릿 행의 입력 열. 새로 만들 때와 전체 수정할 때 같은 순서로 쓴다.
const COLUMNS = ['category_id', 'kind', 'name', 'emoji', 'description', 'button_label', 'date_label',
  'cycle_unit', 'cycle_interval', 'cycle_count', 'cycle_title', 'cycle_body', 'cycle_weekdays', 'skip_holidays', 'workflow',
  'list_per_day', 'list_send_mode', 'list_format', 'list_columns', 'published', 'source_note']

function columnValues(t: TemplateInput, catEmoji: string): unknown[] {
  const cy = t.kind === 'cycle' ? t.cycle : null
  const ls = t.kind === 'list' ? t.list : null
  return [t.categoryId, t.kind, t.name, t.emoji || catEmoji, t.description, t.buttonLabel,
    t.kind === 'date' ? t.dateLabel : null,
    cy?.unit ?? null, cy?.interval ?? null, cy?.count ?? null, cy?.title ?? null, cy?.body ?? null, cy?.weekdays ?? null, cy?.skipHolidays ?? false, cy?.workflow ?? null,
    ls?.perDay ?? null, ls?.sendMode ?? null, ls?.format ?? null, ls?.columns ?? null, t.published, t.sourceNote]
}

// 카테고리 존재, 워크플로우의 정한(fixed) 입력 코드, (공개일 때) 금칙어를 본다. 통과하면 카테고리 기본 이모지를 돌려준다.
async function check(c: PoolClient, t: TemplateInput): Promise<{ catEmoji: string } | Exclude<SaveResult, { templateId: string }>> {
  const cat = (await c.query<{ emoji: string }>('select emoji from categories where id = $1', [t.categoryId])).rows[0]
  if (!cat) return { error: 'invalid_template' }
  const workflows = t.kind === 'date' ? t.items.map((i) => i.workflow) : t.kind === 'cycle' ? [t.cycle.workflow] : []
  for (const w of workflows) if (w && !(await validateInputs(c, w, {}))) return { error: 'invalid_template' }
  if (t.published) {
    const field = bannedFieldOf(t)
    if (field) return { error: 'banned_word', field }
  }
  return { catEmoji: cat.emoji }
}

async function insertItems(c: PoolClient, id: string, t: TemplateInput): Promise<void> {
  if (t.kind === 'date') {
    for (const [i, it] of t.items.entries()) {
      await c.query(
        `insert into template_items (template_id, position, title, body, button_label, offset_days, workflow)
         values ($1,$2,$3,$4,$5,$6,$7)`, [id, i + 1, it.title, it.body, it.buttonLabel, it.offsetDays, it.workflow])
    }
  } else if (t.kind === 'list') {
    for (const [i, fields] of t.list.items.entries()) {
      const { title, body } = listItemText(t.list.format, fields)
      await c.query(
        `insert into template_items (template_id, position, title, body, fields) values ($1,$2,$3,$4,$5)`,
        [id, i + 1, title, body, fields])
    }
  }
}

export async function saveTemplate(
  c: PoolClient, authorId: string, t: TemplateInput, originTemplateId: string | null = null,
): Promise<SaveResult> {
  const ok = await check(c, t)
  if (!('catEmoji' in ok)) return ok
  const { rows } = await c.query<{ id: string }>(
    `insert into templates (author_id, is_official, origin_template_id, ${COLUMNS.join(', ')})
     values ($1, false, $2, ${COLUMNS.map((_, i) => `$${i + 3}`).join(', ')}) returning id`,
    [authorId, originTemplateId, ...columnValues(t, ok.catEmoji)])
  const id = rows[0]!.id
  await insertItems(c, id, t)
  if (t.published) await announceTemplate(c, id)
  return { templateId: id }
}

// 전체 수정: 행은 그대로 두고(id, 다운로드, 좋아요, 작성자, 출처, 만든 시각) 내용과 항목만 바꾼다.
// 작성자 확인과 숨김 확인은 호출한 쪽에서 한다.
export async function updateTemplate(c: PoolClient, id: string, t: TemplateInput): Promise<SaveResult> {
  const ok = await check(c, t)
  if (!('catEmoji' in ok)) return ok
  await c.query(
    `update templates set ${COLUMNS.map((col, i) => `${col} = $${i + 2}`).join(', ')}, updated_at = now() where id = $1`,
    [id, ...columnValues(t, ok.catEmoji)])
  await c.query('delete from template_items where template_id = $1', [id])
  await insertItems(c, id, t)
  if (t.published) await announceTemplate(c, id)
  return { templateId: id }
}

// 저장된 템플릿의 글을 금칙어 검사용 입력으로 되살린다. 비공개를 공개로 바꿀 때 쓴다.
export async function bannedFieldOfStored(c: PoolClient, id: string): Promise<string | null> {
  const t = (await c.query<{
    name: string; emoji: string; description: string; source_note: string; button_label: string; date_label: string | null
    cycle_title: string | null; cycle_body: string | null; list_columns: string[] | null; workflow: Workflow | null
  }>('select * from templates where id = $1', [id])).rows[0]
  if (!t) return null
  const items = (await c.query<{ title: string; body: string; button_label: string | null; fields: string[]; workflow: Workflow | null }>(
    'select title, body, button_label, fields, workflow from template_items where template_id = $1', [id])).rows
  const texts: Record<string, string | string[]> = {
    name: [t.name, t.emoji], description: t.description, sourceNote: t.source_note, buttonLabel: t.button_label,
    dateLabel: t.date_label ?? '', cycle: [t.cycle_title ?? '', t.cycle_body ?? '', ...workflowTexts(t.workflow)],
    items: items.flatMap((i) => [i.title, i.body, i.button_label ?? '', ...i.fields, ...workflowTexts(i.workflow)]),
    columns: t.list_columns ?? [],
  }
  return findBannedWord(texts)?.field ?? null
}
