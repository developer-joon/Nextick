import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import type pg from 'pg'
import { buildApp } from '../src/app.js'
import { createTestUser, resetDb, testConfig, testPool } from './helpers.js'

let pool: pg.Pool
beforeAll(() => {
  pool = testPool()
})
afterAll(async () => {
  await pool.end()
})
beforeEach(async () => {
  await resetDb(pool)
})

// testConfig: fx·weather·air·subway 켜짐(가짜 키), stock 꺼짐. 외부 API는 부르지 않는다.
const app = () => buildApp({ config: testConfig(), pool })

const fx = (over: Record<string, unknown> = {}) => ({
  source: 'fx',
  inputs: { currency: { mode: 'fixed', value: 'USD' } },
  values: [{ key: 'rate', label: '환율' }, { key: 'change', label: '변동' }],
  condition: { key: 'rate', op: 'lte', threshold: 1350, enabled: true },
  fallback: { title: '환율 확인', body: '오늘 환율을 받지 못했어요' },
  detail: '오늘 환율은 {{환율}}원이에요',
  ...over,
})
const pickFx = (over: Record<string, unknown> = {}) => fx({ inputs: { currency: { mode: 'pick', value: null } }, ...over })

const dateBody = (workflow: unknown, item: Record<string, unknown> = {}, over: Record<string, unknown> = {}) => ({
  kind: 'date', name: '환전', categoryId: 'travel', published: true, dateLabel: '출국일',
  items: [
    { title: '환율 {{환율}}원', body: '전날보다 {{변동}}', offsetDays: 3, workflow, ...item },
    { title: '짐 싸기', offsetDays: 1 },
  ],
  ...over,
})
const cycleBody = (cycle: Record<string, unknown>) => ({
  kind: 'cycle', name: '날씨', categoryId: 'travel', published: true,
  cycle: { unit: 'day', interval: 1, count: 5, title: '{{회차}}일째 {{기온}}도', body: '', ...cycle },
})
const weather = (over: Record<string, unknown> = {}) => ({
  source: 'weather',
  inputs: { region: { mode: 'pick', value: null } },
  values: [{ key: 'temp', label: '기온' }, { key: 'sky', label: '하늘' }],
  condition: null,
  fallback: { title: '날씨 확인', body: '' },
  detail: '',
  ...over,
})

const start = (extra: Record<string, unknown> = {}) => ({ baseDate: '2099-03-10', notifyTime: '09:00', timeZone: 'Asia/Seoul', ...extra })

async function seedRegion() {
  await pool.query(`insert into data_options (source, input, code, name) values ('weather', 'region', '1111000000', '서울특별시 종로구')`)
}

async function post(a: ReturnType<typeof app>, auth: Record<string, string>, payload: object) {
  return a.inject({ method: 'POST', url: '/v1/templates', headers: auth, payload })
}

describe('템플릿 저장', () => {
  it('환율 워크플로우: 상세에 그대로, 허브 요약 hasData·conditional', async () => {
    const a = app()
    const u = await createTestUser(pool)
    const r = await post(a, u.auth, dateBody(fx()))
    expect(r.statusCode).toBe(201)
    const id = r.json().templateId
    const d = (await a.inject({ method: 'GET', url: `/v1/templates/${id}`, headers: u.auth })).json()
    expect(d.items[0].workflow).toEqual(fx())
    expect(d.items[1].workflow).toBeNull()
    expect(d.hasData).toBe(true)
    expect(d.conditional).toBe(true)
    const edit = (await a.inject({ method: 'GET', url: `/v1/templates/${id}?edit=1`, headers: u.auth })).json()
    expect(edit.items[0].workflow).toEqual(fx())

    const hub = (await a.inject({ method: 'GET', url: '/v1/templates?sort=latest', headers: u.auth })).json().templates
    expect(hub.find((t: { id: string }) => t.id === id)).toMatchObject({ hasData: true, conditional: true, sourceName: '환율' })

    // 조건이 꺼져 있으면 conditional false, 워크플로우가 없으면 hasData false
    const off = await post(a, u.auth, dateBody(fx({ condition: { key: 'rate', op: 'lte', threshold: 1350, enabled: false } })))
    const none = await post(a, u.auth, { ...dateBody(undefined), items: [{ title: '짐 싸기', offsetDays: 1 }] })
    const hub2 = (await a.inject({ method: 'GET', url: '/v1/templates?sort=latest', headers: u.auth })).json().templates
    expect(hub2.find((t: { id: string }) => t.id === off.json().templateId)).toMatchObject({ hasData: true, conditional: false })
    expect(hub2.find((t: { id: string }) => t.id === none.json().templateId)).toMatchObject({ hasData: false, conditional: false, sourceName: null })
  })

  it.each([
    ['문구에 정의 안 된 {{기온}}', dateBody(fx(), { title: '오늘 {{기온}}' })],
    ['이름 중복', dateBody(fx({ values: [{ key: 'rate', label: '환율' }, { key: 'change', label: '환율' }], detail: '' }))],
    ['이름 21자', dateBody(fx({ values: [{ key: 'rate', label: '가'.repeat(21) }], condition: null, detail: '' }), { title: 't', body: '' })],
    ['이름에 중괄호', dateBody(fx({ values: [{ key: 'rate', label: '환{율' }], condition: null, detail: '' }), { title: 't', body: '' })],
    ['값 6개', dateBody(fx({ values: ['a', 'b', 'c', 'd', 'e', 'f'].map((l) => ({ key: 'rate', label: l })), condition: null, detail: '' }), { title: 't', body: '' })],
    ['값 0개', dateBody(fx({ values: [], condition: null, detail: '' }), { title: 't', body: '' })],
    ['숫자 아닌 값에 조건', cycleBody({ workflow: weather({ condition: { key: 'sky', op: 'gte', threshold: 1, enabled: true } }) })],
    ['고르지 않은 값에 조건', dateBody(fx({ values: [{ key: 'rate', label: '환율' }], condition: { key: 'change', op: 'gte', threshold: 1, enabled: true } }), { body: '' })],
    ['잘못된 op', dateBody(fx({ condition: { key: 'rate', op: 'eq', threshold: 1, enabled: true } }))],
    ['fallback에 {{환율}}', dateBody(fx({ fallback: { title: '환율 {{환율}}', body: '' } }))],
    ['fallback 제목 없음', dateBody(fx({ fallback: { title: '', body: '' } }))],
    ['detail에 정의 안 된 이름', dateBody(fx({ detail: '{{기온}}' }))],
    ['없는 소스', dateBody(fx({ source: 'gold' }))],
    ['없는 값 key', dateBody(fx({ values: [{ key: 'price', label: '환율' }], condition: null, detail: '' }), { body: '' })],
    ['fixed 입력 value 없음', dateBody(fx({ inputs: { currency: { mode: 'fixed', value: null } } }))],
    ['pick 입력에 value', dateBody(fx({ inputs: { currency: { mode: 'pick', value: 'USD' } } }))],
    ['입력 빠짐', dateBody(fx({ inputs: {} }))],
    ['선택지에 없는 fixed 코드', dateBody(fx({ inputs: { currency: { mode: 'fixed', value: 'XXX' } } }))],
    ['선택지에 없는 fixed 지역(table)', cycleBody({ workflow: weather({ inputs: { region: { mode: 'fixed', value: '9999' } } }) })],
    ['워크플로우 없는 단계에 {{환율}}', { ...dateBody(undefined), items: [{ title: '환율 {{환율}}원', offsetDays: 1 }] }],
    ['워크플로우 없는 주기형에 {{기온}}', cycleBody({})],
    ['목록형에 workflow', {
      kind: 'list', name: '단어', categoryId: 'travel', published: true,
      list: { format: 'vocab', perDay: 1, sendMode: 'each', items: [{ fields: ['a', 'b'] }], workflow: fx() },
    }],
    ['목록형 항목에 workflow', {
      kind: 'list', name: '단어', categoryId: 'travel', published: true,
      list: { format: 'vocab', perDay: 1, sendMode: 'each', items: [{ fields: ['a', 'b'], workflow: fx() }] },
    }],
  ])('%s → 400', async (_name, body) => {
    await seedRegion()
    const u = await createTestUser(pool)
    const r = await post(app(), u.auth, body)
    expect(r.statusCode).toBe(400)
  })

  it('주기형 문구의 {{회차}}는 허용, fixed 지역은 선택지에 있으면 된다', async () => {
    await seedRegion()
    const u = await createTestUser(pool)
    const a = app()
    const r = await post(a, u.auth, cycleBody({ workflow: weather({ detail: '{{회차}}일째 {{하늘}}' }) }))
    expect(r.statusCode).toBe(201)
    const fixed = await post(a, u.auth, cycleBody({ workflow: weather({ inputs: { region: { mode: 'fixed', value: '1111000000' } } }) }))
    expect(fixed.statusCode).toBe(201)
    const d = (await a.inject({ method: 'GET', url: `/v1/templates/${r.json().templateId}`, headers: u.auth })).json()
    expect(d.cycle.workflow).toEqual(weather({ detail: '{{회차}}일째 {{하늘}}' }))
    // 기준 날짜형 문구에서 {{회차}}는 안 된다.
    expect((await post(a, u.auth, dateBody(fx(), { title: '{{회차}} {{환율}}' }))).statusCode).toBe(400)
    // 워크플로우 없는 주기형은 {{회차}}만 된다.
    expect((await post(a, u.auth, cycleBody({ title: '{{회차}}일째' }))).statusCode).toBe(201)
    // 허브 요약의 소스 이름(주기형)
    const hub = (await a.inject({ method: 'GET', url: '/v1/templates?sort=latest', headers: u.auth })).json().templates
    expect(hub.find((t: { id: string }) => t.id === r.json().templateId).sourceName).toBe('날씨')
  })

  it('금칙어: 공개 저장에서 fallback 본문·이름·설명에 금칙어 → 422', async () => {
    const u = await createTestUser(pool)
    const a = app()
    const r = await post(a, u.auth, dateBody(fx({ fallback: { title: '환율', body: '씨발' } })))
    expect(r.statusCode).toBe(422)
    expect(r.json()).toEqual({ error: 'banned_word', field: 'items' })
    const c = await post(a, u.auth, cycleBody({ workflow: weather({ detail: '씨발 {{기온}}' }) }))
    expect(c.json()).toEqual({ error: 'banned_word', field: 'cycle' })
    // 비공개 저장 뒤 공개 전환도 저장된 workflow를 검사한다.
    const p = await post(a, u.auth, dateBody(fx({ values: [{ key: 'rate', label: '씨발' }, { key: 'change', label: '변동' }], condition: null, detail: '' }),
      { title: '{{씨발}}' }, { published: false }))
    expect(p.statusCode).toBe(201)
    const pub = await a.inject({ method: 'PATCH', url: `/v1/templates/${p.json().templateId}`, headers: u.auth, payload: { published: true } })
    expect(pub.statusCode).toBe(422)
    expect(pub.json()).toEqual({ error: 'banned_word', field: 'items' })
  })
})

describe('템플릿 시작', () => {
  it('pick 입력: dataInputs 없음 422, 선택지에 없는 코드 400, 맞으면 사본에 채워진다', async () => {
    const a = app()
    const u = await createTestUser(pool)
    const tid = (await post(a, u.auth, dateBody(pickFx()))).json().templateId
    const go = (payload: object) => a.inject({ method: 'POST', url: `/v1/templates/${tid}/start`, headers: u.auth, payload })

    const old = await go(start())
    expect(old.statusCode).toBe(422)
    expect(old.json()).toEqual({ error: 'data_inputs_required' })
    const missing = await go(start({ dataInputs: {} }))
    expect(missing.statusCode).toBe(422)
    expect(missing.json()).toEqual({ error: 'data_inputs_required', target: '1' })
    expect((await go(start({ dataInputs: { 1: { currency: 'XXX' } } }))).statusCode).toBe(400)
    expect((await go(start({ dataInputs: { 1: { currency: 'XXX' } } }))).json()).toEqual({ error: 'invalid_input' })
    expect((await go(start({ dataInputs: { 1: 'USD' } }))).statusCode).toBe(400)

    const ok = await go(start({ dataInputs: { 1: { currency: 'JPY(100)' } } }))
    expect(ok.statusCode).toBe(201)
    const items = (await pool.query('select position, workflow from routine_items where routine_id = $1 order by position', [ok.json().routineId])).rows
    expect(items[0].workflow).toEqual(pickFx({ inputs: { currency: { mode: 'pick', value: 'JPY(100)' } } }))
    expect(items[1].workflow).toBeNull()
  })

  it('fixed 입력만 있어도 옛 앱(dataInputs 키 없음)은 422, 새 앱({})은 시작된다', async () => {
    const a = app()
    const u = await createTestUser(pool)
    const tid = (await post(a, u.auth, dateBody(fx()))).json().templateId
    const go = (payload: object) => a.inject({ method: 'POST', url: `/v1/templates/${tid}/start`, headers: u.auth, payload })
    expect((await go(start())).json()).toEqual({ error: 'data_inputs_required' })
    const ok = await go(start({ dataInputs: {} }))
    expect(ok.statusCode).toBe(201)
    expect((await pool.query('select workflow from routine_items where routine_id = $1 and position = 1', [ok.json().routineId])).rows[0].workflow)
      .toEqual(fx())
  })

  it('워크플로우 없는 템플릿은 dataInputs 없이 시작된다', async () => {
    const a = app()
    const u = await createTestUser(pool)
    const tid = (await post(a, u.auth, { ...dateBody(undefined), items: [{ title: '짐 싸기', offsetDays: 1 }] })).json().templateId
    const r = await a.inject({ method: 'POST', url: `/v1/templates/${tid}/start`, headers: u.auth, payload: start() })
    expect(r.statusCode).toBe(201)
  })

  it('꺼진 소스(stock)의 워크플로우 → 422 data_source_unavailable', async () => {
    await pool.query(`insert into data_options (source, input, code, name) values ('stock', 'stock', '005930', '삼성전자 (005930)')`)
    const a = app()
    const u = await createTestUser(pool)
    const body = dateBody({
      source: 'stock', inputs: { stock: { mode: 'fixed', value: '005930' } }, values: [{ key: 'close', label: '종가' }],
      condition: null, fallback: { title: '주가', body: '' }, detail: '',
    }, { title: '종가 {{종가}}', body: '' })
    const tid = (await post(a, u.auth, body)).json().templateId
    const r = await a.inject({ method: 'POST', url: `/v1/templates/${tid}/start`, headers: u.auth, payload: start({ dataInputs: {} }) })
    expect(r.statusCode).toBe(422)
    expect(r.json()).toEqual({ error: 'data_source_unavailable' })
  })

  it('지하철: 역(table)·노선(fromParent)·방향(static) 선택지를 부모 코드로 검사한다', async () => {
    await pool.query(
      `insert into data_options (source, input, code, name, extra) values ('subway', 'station', '강남', '강남', $1)`,
      [JSON.stringify({ lines: [{ id: '1002', name: '2호선' }, { id: '1077', name: '신분당선' }] })])
    const a = app()
    const u = await createTestUser(pool)
    const wf = {
      source: 'subway',
      inputs: { station: { mode: 'pick', value: null }, line: { mode: 'pick', value: null }, direction: { mode: 'pick', value: null } },
      values: [{ key: 'next', label: '다음 열차' }], condition: null, fallback: { title: '지하철', body: '' }, detail: '',
    }
    const tid = (await post(a, u.auth, dateBody(wf, { title: '{{다음 열차}}분 뒤', body: '' }))).json().templateId
    const go = (inputs: Record<string, string>) =>
      a.inject({ method: 'POST', url: `/v1/templates/${tid}/start`, headers: u.auth, payload: start({ dataInputs: { 1: inputs } }) })
    expect((await go({ station: '강남', line: '1002' })).json()).toEqual({ error: 'data_inputs_required', target: '1' })
    expect((await go({ station: '역삼', line: '1002', direction: '내선' })).statusCode).toBe(400)
    expect((await go({ station: '강남', line: '1004', direction: '상행' })).statusCode).toBe(400)
    expect((await go({ station: '강남', line: '1077', direction: '내선' })).statusCode).toBe(400)
    expect((await go({ station: '강남', line: '1077', direction: '상행' })).statusCode).toBe(201)
    expect((await go({ station: '강남', line: '1002', direction: '내선' })).statusCode).toBe(201)

    // 부모가 pick인데 자식이 fixed면 저장할 수 없다(부모 코드를 알 수 없다).
    const bad = { ...wf, inputs: { ...wf.inputs, line: { mode: 'fixed', value: '1002' } } }
    expect((await post(a, u.auth, dateBody(bad, { title: '{{다음 열차}}분 뒤', body: '' }))).statusCode).toBe(400)
  })
})

describe('루틴 상세·수정·공유·다시 하기', () => {
  async function started(a: ReturnType<typeof app>, auth: Record<string, string>, wf = pickFx()) {
    const tid = (await post(a, auth, dateBody(wf))).json().templateId
    const r = await a.inject({ method: 'POST', url: `/v1/templates/${tid}/start`, headers: auth,
      payload: start({ dataInputs: { 1: { currency: 'USD' } } }) })
    expect(r.statusCode).toBe(201)
    const rid = r.json().routineId as string
    const itemId = (await pool.query('select id from routine_items where routine_id = $1 and position = 1', [rid])).rows[0].id as string
    return { rid, itemId }
  }

  it('상세: 단위마다 hasData·conditional, workflows 편집 정보', async () => {
    const a = app()
    const u = await createTestUser(pool)
    const { rid, itemId } = await started(a, u.auth)
    const d = (await a.inject({ method: 'GET', url: `/v1/routines/${rid}`, headers: u.auth })).json()
    const unit = (id: string) => d.units.find((x: { unitKey: string }) => x.unitKey === `item:${id}`)
    expect(unit(itemId)).toMatchObject({ hasData: true, conditional: true })
    expect(d.units.filter((x: { hasData: boolean }) => !x.hasData)).toHaveLength(1)
    expect(d.workflows).toEqual([{
      target: itemId, source: 'fx', sourceName: '환율',
      inputs: [{ name: 'currency', label: '통화', mode: 'pick', code: 'USD', display: '미국 달러' }],
      condition: { key: 'rate', label: '환율', op: 'lte', threshold: 1350, enabled: true },
    }])
  })

  it('PATCH: pick 입력·기준값·조건 끄기 OK, fixed 입력·없는 target·조건 없는 threshold는 400', async () => {
    const a = app()
    const u = await createTestUser(pool)
    const { rid, itemId } = await started(a, u.auth)
    const patch = (payload: object) => a.inject({ method: 'PATCH', url: `/v1/routines/${rid}`, headers: u.auth, payload })
    const before = (await pool.query('select id, send_at from deliveries where routine_id = $1 order by id', [rid])).rows

    expect((await patch({ workflows: [{ target: itemId, inputs: { currency: 'EUR' } }] })).statusCode).toBe(200)
    expect((await patch({ workflows: [{ target: itemId, threshold: 1300 }] })).statusCode).toBe(200)
    const off = await patch({ workflows: [{ target: itemId, conditionEnabled: false }] })
    expect(off.statusCode).toBe(200)
    expect(off.json().workflows[0]).toMatchObject({
      inputs: [{ name: 'currency', code: 'EUR', display: '유로' }],
      condition: { threshold: 1300, enabled: false },
    })
    expect(off.json().units.find((x: { unitKey: string }) => x.unitKey === `item:${itemId}`)).toMatchObject({ hasData: true, conditional: false })
    // 재계획하지 않는다.
    expect((await pool.query('select id, send_at from deliveries where routine_id = $1 order by id', [rid])).rows).toEqual(before)

    expect((await patch({ workflows: [{ target: itemId, inputs: { currency: 'XXX' } }] })).statusCode).toBe(400)
    expect((await patch({ workflows: [{ target: itemId, inputs: { region: 'x' } }] })).statusCode).toBe(400)
    expect((await patch({ workflows: [{ target: 'cycle', threshold: 1 }] })).statusCode).toBe(400)
    expect((await patch({ workflows: [{ target: '00000000-0000-0000-0000-000000000000', threshold: 1 }] })).statusCode).toBe(400)
    expect((await patch({ workflows: [{ target: itemId, threshold: 'x' }] })).statusCode).toBe(400)

    const fixed = await started(a, u.auth, fx())
    const fp = (payload: object) => a.inject({ method: 'PATCH', url: `/v1/routines/${fixed.rid}`, headers: u.auth, payload })
    expect((await fp({ workflows: [{ target: fixed.itemId, inputs: { currency: 'EUR' } }] })).statusCode).toBe(400)

    const noCond = await started(a, u.auth, pickFx({ condition: null }))
    const np = (payload: object) => a.inject({ method: 'PATCH', url: `/v1/routines/${noCond.rid}`, headers: u.auth, payload })
    expect((await np({ workflows: [{ target: noCond.itemId, threshold: 1300 }] })).statusCode).toBe(400)
    expect((await np({ workflows: [{ target: noCond.itemId, conditionEnabled: true }] })).statusCode).toBe(400)
  })

  it('④로 단계 추가 → 새 단계 workflow 없음, 기존 단계 workflow는 그대로', async () => {
    const a = app()
    const u = await createTestUser(pool)
    const { rid, itemId } = await started(a, u.auth)
    const r = await a.inject({ method: 'PATCH', url: `/v1/routines/${rid}`, headers: u.auth, payload: {
      items: [{ id: itemId, title: '환율 {{환율}}원', offsetDays: 3 }, { title: '새 단계', offsetDays: 0 }],
    } })
    expect(r.statusCode).toBe(200)
    const rows = (await pool.query('select id, workflow from routine_items where routine_id = $1 order by position', [rid])).rows
    expect(rows).toHaveLength(2)
    expect(rows[0].workflow.inputs.currency.value).toBe('USD')
    expect(rows[1].workflow).toBeNull()
  })

  it('PATCH: 바꾼 문구의 {{이름}}은 워크플로우 값 이름(주기형은 회차도)만, 아니면 400 invalid_edit', async () => {
    await seedRegion()
    const a = app()
    const u = await createTestUser(pool)
    const { rid, itemId } = await started(a, u.auth)
    const other = (await pool.query('select id from routine_items where routine_id = $1 and position = 2', [rid])).rows[0].id as string
    const patch = (id: string, payload: object) => a.inject({ method: 'PATCH', url: `/v1/routines/${id}`, headers: u.auth, payload })
    const items = (a1: object, a2: object) => ({ items: [{ id: other, title: '짐 싸기', offsetDays: 1, ...a2 }, { id: itemId, title: '환율', offsetDays: 3, ...a1 }] })
    expect((await patch(rid, items({ title: '오늘 {{환율}}원', body: '{{변동}}' }, {}))).statusCode).toBe(200)
    const bad = await patch(rid, items({ title: '{{기온}}' }, {}))
    expect([bad.statusCode, bad.json()]).toEqual([400, { error: 'invalid_edit' }])
    expect((await patch(rid, items({}, { title: '{{환율}}' }))).statusCode).toBe(400)
    expect((await patch(rid, { items: [...items({}, {}).items, { title: '{{환율}}', offsetDays: 0 }] })).statusCode).toBe(400)
    expect((await patch(rid, items({ title: '{{회차}}' }, {}))).statusCode).toBe(400)

    const tid = (await post(a, u.auth, cycleBody({ workflow: weather({ inputs: { region: { mode: 'fixed', value: '1111000000' } } }) }))).json().templateId
    const c = (await a.inject({ method: 'POST', url: `/v1/templates/${tid}/start`, headers: u.auth,
      payload: { startDate: '2099-03-10', notifyTime: '09:00', timeZone: 'Asia/Seoul', dataInputs: {} } })).json().routineId
    expect((await patch(c, { cycle: { title: '{{회차}}일째 {{하늘}}' } })).statusCode).toBe(200)
    expect((await patch(c, { cycle: { body: '{{환율}}' } })).statusCode).toBe(400)

    const plain = (await post(a, u.auth, cycleBody({ title: '{{회차}}일째' }))).json().templateId
    const pc = (await a.inject({ method: 'POST', url: `/v1/templates/${plain}/start`, headers: u.auth,
      payload: { startDate: '2099-03-10', notifyTime: '09:00', timeZone: 'Asia/Seoul' } })).json().routineId
    expect((await patch(pc, { cycle: { title: '{{회차}}번째' } })).statusCode).toBe(200)
    expect((await patch(pc, { cycle: { title: '{{기온}}' } })).statusCode).toBe(400)
  })

  it('공유: 고른 값은 지우고(pick, null) 기준값은 사본의 현재 값. 다시 하기는 그대로 복사', async () => {
    const a = app()
    const u = await createTestUser(pool)
    const { rid, itemId } = await started(a, u.auth)
    await a.inject({ method: 'PATCH', url: `/v1/routines/${rid}`, headers: u.auth,
      payload: { workflows: [{ target: itemId, inputs: { currency: 'EUR' }, threshold: 1300, conditionEnabled: false }] } })
    const share = await a.inject({ method: 'POST', url: `/v1/routines/${rid}/share`, headers: u.auth, payload: { name: '내 환전', categoryId: 'travel' } })
    expect(share.statusCode).toBe(201)
    const t = (await pool.query('select workflow from template_items where template_id = $1 order by position', [share.json().templateId])).rows
    expect(t[0].workflow).toEqual(pickFx({ condition: { key: 'rate', op: 'lte', threshold: 1300, enabled: false } }))
    expect(t[1].workflow).toBeNull()

    await pool.query(`update routines set status = 'finished' where id = $1`, [rid])
    const re = await a.inject({ method: 'POST', url: `/v1/routines/${rid}/restart`, headers: u.auth, payload: start() })
    expect(re.statusCode).toBe(201)
    const w = (await pool.query('select workflow from routine_items where routine_id = $1 and position = 1', [re.json().routineId])).rows[0].workflow
    expect(w.inputs.currency).toEqual({ mode: 'pick', value: 'EUR' })
    expect(w.condition).toEqual({ key: 'rate', op: 'lte', threshold: 1300, enabled: false })
  })

  it('주기형: 시작·상세·PATCH·공유·다시 하기', async () => {
    await seedRegion()
    const a = app()
    const u = await createTestUser(pool)
    const wf = weather({ condition: { key: 'temp', op: 'lte', threshold: 0, enabled: true } })
    const tid = (await post(a, u.auth, cycleBody({ workflow: wf }))).json().templateId
    const go = (dataInputs: object) => a.inject({ method: 'POST', url: `/v1/templates/${tid}/start`, headers: u.auth,
      payload: { startDate: '2099-03-10', notifyTime: '09:00', timeZone: 'Asia/Seoul', dataInputs } })
    expect((await go({})).json()).toEqual({ error: 'data_inputs_required', target: 'cycle' })
    expect((await go({ cycle: { region: '9999' } })).statusCode).toBe(400)
    const s = await go({ cycle: { region: '1111000000' } })
    expect(s.statusCode).toBe(201)
    const rid = s.json().routineId
    const d = (await a.inject({ method: 'GET', url: `/v1/routines/${rid}`, headers: u.auth })).json()
    expect(d.units.every((x: { hasData: boolean; conditional: boolean }) => x.hasData && x.conditional)).toBe(true)
    expect(d.workflows).toEqual([{
      target: 'cycle', source: 'weather', sourceName: '날씨',
      inputs: [{ name: 'region', label: '지역', mode: 'pick', code: '1111000000', display: '서울특별시 종로구' }],
      condition: { key: 'temp', label: '기온', op: 'lte', threshold: 0, enabled: true },
    }])
    const p = await a.inject({ method: 'PATCH', url: `/v1/routines/${rid}`, headers: u.auth, payload: { workflows: [{ target: 'cycle', threshold: -5 }] } })
    expect(p.statusCode).toBe(200)
    expect(p.json().workflows[0].condition.threshold).toBe(-5)

    const share = await a.inject({ method: 'POST', url: `/v1/routines/${rid}/share`, headers: u.auth, payload: { name: '내 날씨', categoryId: 'travel' } })
    expect(share.statusCode).toBe(201)
    expect((await pool.query('select workflow from templates where id = $1', [share.json().templateId])).rows[0].workflow)
      .toEqual(weather({ condition: { key: 'temp', op: 'lte', threshold: -5, enabled: true } }))

    await pool.query(`update routines set status = 'finished' where id = $1`, [rid])
    const re = await a.inject({ method: 'POST', url: `/v1/routines/${rid}/restart`, headers: u.auth,
      payload: { startDate: '2099-06-01', notifyTime: '09:00', timeZone: 'Asia/Seoul' } })
    expect(re.statusCode).toBe(201)
    expect((await pool.query('select workflow from routines where id = $1', [re.json().routineId])).rows[0].workflow.inputs.region.value)
      .toBe('1111000000')
  })

  it('내 데이터 받기에 cycleWeekdays와 workflow가 들어간다', async () => {
    await seedRegion()
    const a = app()
    const u = await createTestUser(pool)
    const tid = (await post(a, u.auth, cycleBody({ unit: 'week', weekdays: [1, 3], workflow: weather() }))).json().templateId
    await a.inject({ method: 'POST', url: `/v1/templates/${tid}/start`, headers: u.auth,
      payload: { startDate: '2099-03-10', notifyTime: '09:00', timeZone: 'Asia/Seoul', dataInputs: { cycle: { region: '1111000000' } } } })
    await post(a, u.auth, dateBody(fx()))
    const e = (await a.inject({ method: 'GET', url: '/v1/me/export', headers: u.auth })).json()
    expect(e.routines[0]).toMatchObject({ cycleWeekdays: [1, 3], workflow: { source: 'weather', inputs: { region: { mode: 'pick', value: '1111000000' } } } })
    const ct = e.templates.find((t: { kind: string }) => t.kind === 'cycle')
    expect(ct).toMatchObject({ cycleWeekdays: [1, 3], workflow: weather() })
    const dt = e.templates.find((t: { kind: string }) => t.kind === 'date')
    expect(dt.items[0].workflow).toEqual(fx())
    expect(dt.items[1].workflow).toBeNull()
  })
})
