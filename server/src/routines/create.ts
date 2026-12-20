import type { PoolClient } from 'pg'
import { findBannedWord } from '../content/filter.js'
import { announceTemplate } from '../push/messages.js'
import { LIST_COLUMNS, listItemText, listRequired, type ListFormat } from './listText.js'

type DateItem = { title: string; body: string; buttonLabel: string | null; offsetDays: number }
type Common = {
  name: string; emoji: string; categoryId: string; description: string; sourceNote: string
  published: boolean; buttonLabel: string
}
export type TemplateInput = Common & (
  | { kind: 'date'; dateLabel: string; items: DateItem[] }
  | { kind: 'cycle'; cycle: { unit: 'day' | 'week' | 'month'; interval: number; count: number; title: string; body: string } }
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
      items.push({ title: it.title.trim(), body: (it.body as string | undefined) ?? '',
        buttonLabel: (it.buttonLabel as string | null | undefined)?.trim() ?? null, offsetDays: it.offsetDays })
    }
    return { ...common, kind: 'date', dateLabel: b.dateLabel.trim(), items }
  }

  if (b.kind === 'cycle') {
    const c = b.cycle
    if (!isObj(c) || !(c.unit === 'day' || c.unit === 'week' || c.unit === 'month')) return null
    if (!int(c.interval, 1, 365) || !int(c.count, 1, 1000) || !str(c.title, 1, 100) || !optStr(c.body, 500)) return null
    return { ...common, kind: 'cycle',
      cycle: { unit: c.unit, interval: c.interval, count: c.count, title: c.title.trim(), body: (c.body as string | undefined) ?? '' } }
  }

  if (b.kind === 'list') {
    const l = b.list
    if (!isObj(l) || typeof l.format !== 'string' || !FORMATS.includes(l.format)) return null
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
    texts.items = t.items.flatMap((i) => [i.title, i.body, i.buttonLabel ?? ''])
  } else if (t.kind === 'cycle') {
    texts.cycle = [t.cycle.title, t.cycle.body]
  } else {
    texts.list = [...t.list.columns, ...t.list.items.flat()]
  }
  return findBannedWord(texts)?.field ?? null
}

export type SaveResult = { templateId: string } | { error: 'invalid_template' } | { error: 'banned_word'; field: string }

export async function saveTemplate(
  c: PoolClient, authorId: string, t: TemplateInput, originTemplateId: string | null = null,
): Promise<SaveResult> {
  const cat = (await c.query<{ emoji: string }>('select emoji from categories where id = $1', [t.categoryId])).rows[0]
  if (!cat) return { error: 'invalid_template' }
  if (t.published) {
    const field = bannedFieldOf(t)
    if (field) return { error: 'banned_word', field }
  }
  const cy = t.kind === 'cycle' ? t.cycle : null
  const ls = t.kind === 'list' ? t.list : null
  const { rows } = await c.query<{ id: string }>(
    `insert into templates (author_id, is_official, category_id, kind, name, emoji, description, button_label, date_label,
       cycle_unit, cycle_interval, cycle_count, cycle_title, cycle_body,
       list_per_day, list_send_mode, list_format, list_columns, published, source_note, origin_template_id)
     values ($1,false,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) returning id`,
    [authorId, t.categoryId, t.kind, t.name, t.emoji || cat.emoji, t.description, t.buttonLabel,
      t.kind === 'date' ? t.dateLabel : null,
      cy?.unit ?? null, cy?.interval ?? null, cy?.count ?? null, cy?.title ?? null, cy?.body ?? null,
      ls?.perDay ?? null, ls?.sendMode ?? null, ls?.format ?? null, ls?.columns ?? null, t.published, t.sourceNote, originTemplateId])
  const id = rows[0]!.id
  if (t.kind === 'date') {
    for (const [i, it] of t.items.entries()) {
      await c.query(
        `insert into template_items (template_id, position, title, body, button_label, offset_days)
         values ($1,$2,$3,$4,$5,$6)`, [id, i + 1, it.title, it.body, it.buttonLabel, it.offsetDays])
    }
  } else if (ls) {
    for (const [i, fields] of ls.items.entries()) {
      const { title, body } = listItemText(ls.format, fields)
      await c.query(
        `insert into template_items (template_id, position, title, body, fields) values ($1,$2,$3,$4,$5)`,
        [id, i + 1, title, body, fields])
    }
  }
  if (t.published) await announceTemplate(c, id)
  return { templateId: id }
}
