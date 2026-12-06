import { describe, it, expect, afterEach, vi } from 'vitest'
import http2 from 'node:http2'
import { exportPKCS8, generateKeyPair } from 'jose'
import { createApnsClient } from '../src/push/apns.js'
import { h2Server, startFakeApns, testConfig } from './helpers.js'

type Fake = Awaited<ReturnType<typeof startFakeApns>>
const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  vi.useRealTimers()
  for (const c of cleanups.splice(0).reverse()) await c()
})

async function setup(handler: Parameters<typeof startFakeApns>[0] = () => ({ status: 200 })) {
  const { privateKey } = await generateKeyPair('ES256', { extractable: true })
  const keyP8 = await exportPKCS8(privateKey)
  const sandbox = await startFakeApns(handler)
  const production = await startFakeApns(handler)
  const client = createApnsClient({ ...testConfig().apns, keyP8, sandboxHost: sandbox.url, productionHost: production.url })
  cleanups.push(() => client.close(), sandbox.close, production.close)
  return { client, sandbox, production }
}
const opts = () => ({ collapseId: 'd1', expiration: new Date(1_800_000_000_000) })

describe('apns client', () => {
  it('헤더와 경로가 규칙대로다', async () => {
    const { client, sandbox } = await setup()
    const r = await client.send('tok', 'sandbox', { aps: { alert: 'x' } }, opts())
    expect(r).toEqual({ kind: 'ok' })
    const req = sandbox.requests[0]
    expect(req.path).toBe('/3/device/tok')
    expect(req.headers['apns-collapse-id']).toBe('d1')
    expect(req.headers['apns-push-type']).toBe('alert')
    expect(req.headers['apns-priority']).toBe('10')
    expect(req.headers['apns-topic']).toBe('ai.breadlab.nextick')
    expect(req.headers['apns-expiration']).toBe('1800000000')
    expect(req.headers.authorization.startsWith('bearer ')).toBe(true)
    expect(req.body).toEqual({ aps: { alert: 'x' } })
  })

  it.each([
    [410, 'Unregistered', 'invalid-token'],
    [400, 'BadDeviceToken', 'invalid-token'],
    [400, 'DeviceTokenNotForTopic', 'invalid-token'],
    [400, 'BadCollapseId', 'fail'],
    [429, 'TooManyRequests', 'retry'],
    [500, 'InternalServerError', 'retry'],
    [503, 'ServiceUnavailable', 'retry'],
  ])('%i %s → %s', async (status, reason, kind) => {
    const { client } = await setup(() => ({ status, reason }))
    const r = await client.send('tok', 'sandbox', {}, opts())
    expect(r.kind).toBe(kind)
    if (r.kind !== 'ok') expect(r.reason).toContain(reason)
  })

  it('sandbox 기기는 sandboxHost로, production 기기는 productionHost로 보낸다', async () => {
    const { client, sandbox, production } = await setup()
    await client.send('a', 'sandbox', {}, opts())
    await client.send('b', 'production', {}, opts())
    expect(sandbox.requests.map((r) => r.path)).toEqual(['/3/device/a'])
    expect(production.requests.map((r) => r.path)).toEqual(['/3/device/b'])
  })

  it('JWT를 50분 동안 재사용한다', async () => {
    const { client, sandbox } = await setup()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-06T00:00:00Z'))
    await client.send('t', 'sandbox', {}, opts())
    vi.setSystemTime(new Date('2026-12-06T00:49:00Z'))
    await client.send('t', 'sandbox', {}, opts())
    vi.setSystemTime(new Date('2026-12-06T00:51:00Z'))
    await client.send('t', 'sandbox', {}, opts())
    const [a, b, c] = sandbox.requests.map((r) => r.headers.authorization)
    expect(b).toBe(a)
    expect(c).not.toBe(a)
  })

  it('연결 오류는 retry이고 throw하지 않으며 다음 전송에서 다시 연결한다', async () => {
    const { client, sandbox } = await setup()
    await client.send('t', 'sandbox', {}, opts())
    const url = sandbox.url
    const port = Number(new URL(url).port)
    await sandbox.close()
    const r = await client.send('t', 'sandbox', {}, opts())
    expect(r.kind).toBe('retry')
    // 같은 포트에 서버를 다시 띄우면 복구된다
    const again = await startFakeApnsOn(port)
    cleanups.push(again.close)
    const r2 = await client.send('t', 'sandbox', {}, opts())
    expect(r2).toEqual({ kind: 'ok' })
  })

  it('인증 키가 잘못되면 fail(auth-key)이고, 실패한 키 읽기를 캐시하지 않는다', async () => {
    const { privateKey } = await generateKeyPair('ES256', { extractable: true })
    const sandbox = await startFakeApns(() => ({ status: 200 }))
    const cfg = { ...testConfig().apns, keyP8: 'not a key', sandboxHost: sandbox.url }
    const client = createApnsClient(cfg)
    cleanups.push(() => client.close(), sandbox.close)
    expect(await client.send('t', 'sandbox', {}, opts())).toEqual({ kind: 'fail', reason: 'auth-key' })
    expect(sandbox.requests).toHaveLength(0)
    cfg.keyP8 = await exportPKCS8(privateKey)
    expect(await client.send('t', 'sandbox', {}, opts())).toEqual({ kind: 'ok' })
  })

  it('5초 안에 응답이 없으면 retry', async () => {
    const { privateKey } = await generateKeyPair('ES256', { extractable: true })
    const hung = h2Server()
    hung.server.on('stream', () => { /* 응답하지 않음 */ })
    const port = await hung.listen()
    const client = createApnsClient({ ...testConfig().apns, keyP8: await exportPKCS8(privateKey), sandboxHost: `http://127.0.0.1:${port}` })
    cleanups.push(() => client.close(), hung.close)
    const t0 = Date.now()
    const r = await client.send('t', 'sandbox', {}, opts())
    expect(r.kind).toBe('retry')
    expect(Date.now() - t0).toBeGreaterThanOrEqual(4900)
    expect(Date.now() - t0).toBeLessThan(7000)
  }, 10_000)
})

async function startFakeApnsOn(port: number) {
  const again = h2Server()
  again.server.on('stream', (s: http2.ServerHttp2Stream) => { s.respond({ ':status': 200 }); s.end() })
  await again.listen(port)
  return again
}
