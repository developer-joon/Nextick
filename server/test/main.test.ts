import type http2 from 'node:http2'
import net from 'node:net'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import pg from 'pg'
import { exportPKCS8, generateKeyPair } from 'jose'
import { start } from '../src/main.js'
import { h2Server, resetDb, testConfig, testPool } from './helpers.js'

let pool: pg.Pool

beforeEach(async () => {
  pool = testPool()
  await resetDb(pool)
})
afterEach(async () => {
  await pool.end()
})

async function freePort(): Promise<number> {
  const s = net.createServer()
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r))
  const port = (s.address() as net.AddressInfo).port
  await new Promise((r) => s.close(r))
  return port
}

const baseEnv = (extra: NodeJS.ProcessEnv): NodeJS.ProcessEnv => ({
  DATABASE_URL: testConfig().databaseUrl,
  JWT_SECRET: 'test-secret',
  APNS_KEY_ID: 'TESTKEYID',
  APNS_TEAM_ID: 'TESTTEAMID',
  APNS_KEY_P8: 'unused',
  ...extra,
})

describe('start', () => {
  it('ROLE=api로 시작하면 /healthz가 200이고 stop 후 포트가 닫힌다', async () => {
    const port = await freePort()
    const running = await start(baseEnv({ ROLE: 'api', PORT: String(port) }))
    const res = await fetch(`http://127.0.0.1:${port}/healthz`)
    expect(res.status).toBe(200)
    await running.stop()
    await expect(fetch(`http://127.0.0.1:${port}/healthz`)).rejects.toThrow()
  })

  it('ROLE=worker로 시작하고 stop하면 진행 중인 runOnce를 기다린다', async () => {
    // 응답을 0.4초 늦추는 가짜 APNs
    const fake = h2Server()
    let received: () => void
    const gotRequest = new Promise<void>((r) => (received = r))
    fake.server.on('stream', (stream: http2.ServerHttp2Stream) => {
      received()
      stream.resume()
      setTimeout(() => {
        stream.respond({ ':status': 200 })
        stream.end()
      }, 400)
    })
    const apnsPort = await fake.listen()
    const { privateKey } = await generateKeyPair('ES256', { extractable: true })
    const keyP8 = await exportPKCS8(privateKey)

    const userId = (await pool.query('insert into users default values returning id')).rows[0].id
    const routineId = (await pool.query('insert into routines (user_id, name) values ($1, $2) returning id', [userId, 'r'])).rows[0].id
    await pool.query(`insert into devices (user_id, apns_token, environment) values ($1, 'tok', 'production')`, [userId])
    const d = await pool.query(
      `insert into deliveries (routine_id, user_id, title, body, button_label, send_at, next_attempt_at)
       values ($1,$2,'t','b','완료', now(), now()) returning id`,
      [routineId, userId],
    )

    const running = await start(
      baseEnv({ ROLE: 'worker', APNS_KEY_P8: keyP8, APNS_PRODUCTION_HOST: `http://127.0.0.1:${apnsPort}` }),
    )
    await gotRequest
    await running.stop()
    const status = (await pool.query('select status from deliveries where id = $1', [d.rows[0].id])).rows[0].status
    expect(status).toBe('sent')
    await fake.close()
  })
})
