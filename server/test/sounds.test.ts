import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import type pg from 'pg'
import { resolve } from 'node:path'
import { buildApp } from '../src/app.js'
import type { ApnsClient } from '../src/push/apns.js'
import { pickSound, SOUND_IDS } from '../src/push/sounds.js'
import { runOnce } from '../src/push/worker.js'
import { seedOfficial } from '../src/seed.js'
import { createTestUser, noDataEnv, resetDb, testConfig, testPool } from './helpers.js'

let pool: pg.Pool
beforeAll(() => { pool = testPool() })
afterAll(async () => { await pool.end() })
beforeEach(async () => {
  await resetDb(pool)
  await seedOfficial(pool, resolve(import.meta.dirname, '../content/official'))
})

const build = () => buildApp({ config: testConfig(), pool })
const tplId = async (slug: string) => (await pool.query('select id from templates where slug = $1', [slug])).rows[0].id as string
const soundOf = async (id: string) => (await pool.query('select sound from routines where id = $1', [id])).rows[0].sound

async function start(app: ReturnType<typeof build>, auth: Record<string, string>): Promise<string> {
  const r = await app.inject({
    method: 'POST', url: `/v1/templates/${await tplId('home-savings-10y')}/start`, headers: auth,
    payload: { startDate: '2099-01-01', notifyTime: '09:00', timeZone: 'Asia/Seoul' },
  })
  expect(r.statusCode).toBe(201)
  return r.json().routineId
}

describe('소리 고르기', () => {
  it('새 루틴 8개는 소리가 모두 다르고 9번째도 목록 안에서 정해진다', async () => {
    const app = build()
    const me = await createTestUser(pool)
    const sounds: string[] = []
    for (let i = 0; i < 9; i++) sounds.push(await soundOf(await start(app, me.auth)))
    expect(new Set(sounds.slice(0, 8))).toEqual(new Set(SOUND_IDS))
    expect(SOUND_IDS).toContain(sounds[8])
  })

  it('가장 적게 쓰는 소리에서 고르고, 끝난 루틴과 남의 루틴은 세지 않는다', async () => {
    const me = await createTestUser(pool)
    const other = await createTestUser(pool)
    const add = (userId: string, sound: string, status = 'active') =>
      pool.query(`insert into routines (user_id, name, sound, status) values ($1, 'r', $2, $3)`, [userId, sound, status])
    for (const s of SOUND_IDS) await add(me.userId, s)
    for (const s of SOUND_IDS.filter((x) => x !== 'harp' && x !== 'bell')) await add(me.userId, s)
    await add(me.userId, 'harp', 'finished')
    await add(other.userId, 'bell')
    const c = await pool.connect()
    try {
      expect(await pickSound(c, me.userId, () => 0)).toBe('bell')
      expect(await pickSound(c, me.userId, () => 0.999)).toBe('harp')
    } finally { c.release() }
  })
})

describe('소리 바꾸기', () => {
  it('상세에 나오고, 바꾸거나 기본음(null)으로 돌리며, 대기 행은 다시 만들지 않는다', async () => {
    const app = build()
    const me = await createTestUser(pool)
    const id = await start(app, me.auth)
    const ids = async () => (await pool.query('select id from deliveries where routine_id = $1 order by id', [id])).rows
    const before = await ids()
    const patch = (payload: object) => app.inject({ method: 'PATCH', url: `/v1/routines/${id}`, headers: me.auth, payload })
    const got = await app.inject({ method: 'GET', url: `/v1/routines/${id}`, headers: me.auth })
    expect(got.json().sound).toBe(await soundOf(id))
    expect((await patch({ sound: 'harp' })).json().sound).toBe('harp')
    expect((await patch({ sound: null })).json().sound).toBeNull()
    expect(await ids()).toEqual(before)
    for (const sound of ['nope', 'harp.caf', '', 3]) expect((await patch({ sound })).statusCode).toBe(400)
    expect(await soundOf(id)).toBeNull()
  })

  it('다시 하기는 이전 루틴의 소리를 이어받는다', async () => {
    const app = build()
    const me = await createTestUser(pool)
    const id = await start(app, me.auth)
    for (const sound of ['knock', null]) {
      await pool.query('update routines set sound = $2 where id = $1', [id, sound])
      const r = await app.inject({ method: 'POST', url: `/v1/routines/${id}/restart`, headers: me.auth,
        payload: { startDate: '2099-02-01', notifyTime: '09:00', timeZone: 'Asia/Seoul' } })
      expect(await soundOf(r.json().routineId)).toBe(sound)
    }
  })
})

describe('기기별 발송', () => {
  const NOW = new Date('2026-12-26T03:00:00Z')

  async function send(userId: string, sound: string | null): Promise<Record<string, string>> {
    const got: Record<string, string> = {}
    const apns = {
      send: async (token: string, _env: string, payload: { aps: { sound: string } }) => {
        got[token] = payload.aps.sound
        return { kind: 'ok' }
      },
      close: async () => {},
    } as unknown as ApnsClient
    const routineId = (await pool.query(`insert into routines (user_id, name, sound) values ($1, 'r', $2) returning id`, [userId, sound])).rows[0].id
    await pool.query(
      `insert into deliveries (routine_id, user_id, title, body, button_label, send_at, next_attempt_at)
       values ($1, $2, 't', 'b', '완료', $3, $3)`, [routineId, userId, NOW])
    await runOnce({ pool, apns, data: noDataEnv() }, NOW)
    return got
  }

  it('소리를 지원하는 기기에만 파일 이름을 보내고 옛 앱에는 default를 보낸다', async () => {
    const app = build()
    const me = await createTestUser(pool)
    const register = async (payload: object) =>
      expect((await app.inject({ method: 'POST', url: '/v1/devices', headers: me.auth, payload })).statusCode).toBe(204)
    await register({ apnsToken: 'new', environment: 'production', sounds: true })
    await register({ apnsToken: 'old', environment: 'production' })
    expect(await send(me.userId, 'harp')).toEqual({ new: 'harp.caf', old: 'default' })
    expect(await send(me.userId, null)).toEqual({ new: 'default', old: 'default' })
    // 옛 앱으로 돌아가 다시 등록하면 기본음이 된다.
    await register({ apnsToken: 'new', environment: 'production' })
    expect(await send(me.userId, 'harp')).toEqual({ new: 'default', old: 'default' })
  })

  it('내 소리는 그 파일을 가진 기기에만 보낸다', async () => {
    const app = build()
    const me = await createTestUser(pool)
    const mine = 'my-0b3c1d2e-1111-4222-8333-444455556666'
    const register = (payload: object) => app.inject({ method: 'POST', url: '/v1/devices', headers: me.auth, payload })
    expect((await register({ apnsToken: 'has', environment: 'production', sounds: true, customSounds: [mine] })).statusCode).toBe(204)
    await register({ apnsToken: 'other', environment: 'production', sounds: true })
    expect(await send(me.userId, mine)).toEqual({ has: `${mine}.caf`, other: 'default' })
    // 지우고 다시 등록하면 기본음이 된다.
    await register({ apnsToken: 'has', environment: 'production', sounds: true, customSounds: [] })
    expect(await send(me.userId, mine)).toEqual({ has: 'default', other: 'default' })
    expect((await register({ apnsToken: 'has', environment: 'production', customSounds: ['../x'] })).statusCode).toBe(400)

    const id = await start(app, me.auth)
    const patch = (sound: string) => app.inject({ method: 'PATCH', url: `/v1/routines/${id}`, headers: me.auth, payload: { sound } })
    expect((await patch(mine)).json().sound).toBe(mine)
    expect((await patch('my-../../x')).statusCode).toBe(400)
  })
})
