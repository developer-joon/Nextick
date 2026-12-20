import http from 'node:http'
import http2 from 'node:http2'
import type { AddressInfo } from 'node:net'
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose'
import type { JWTPayload, JWTVerifyGetKey } from 'jose'
import pg from 'pg'
import type { Config } from '../src/config.js'
import { createPool } from '../src/db.js'
import { issueAccessToken } from '../src/auth.js'
import { runMigrations } from '../src/migrate.js'

export function testPool(): pg.Pool {
  return createPool(process.env.TEST_DATABASE_URL ?? 'postgres://nextick:nextick@localhost:54329/nextick_test')
}

export function testConfig(overrides: Partial<Config> = {}): Config {
  return {
    databaseUrl: process.env.TEST_DATABASE_URL ?? 'postgres://nextick:nextick@localhost:54329/nextick_test',
    port: 0,
    role: 'api',
    jwtSecret: 'test-secret',
    devAuthEnabled: true,
    adminApiKey: '',
    apns: {
      keyP8: '',
      keyId: 'TESTKEYID',
      teamId: 'TESTTEAMID',
      topic: 'ai.breadlab.nextick',
      sandboxHost: 'https://api.sandbox.push.apple.com',
      productionHost: 'https://api.push.apple.com',
    },
    auth: {
      termsVersion: '2026-12-06',
      apple: { clientId: 'ai.breadlab.nextick', teamId: 'TESTTEAMID' },
      googleClientId: 'test-google-client',
      kakaoAppId: '1234',
    },
    ...overrides,
  }
}

export async function resetDb(pool: pg.Pool): Promise<void> {
  await pool.query('drop schema public cascade; create schema public')
  await runMigrations(pool, 'migrations')
}

// 열린 세션을 추적해서 close()가 연결을 끊고 끝나는 평문 h2c 서버.
export function h2Server() {
  const server = http2.createServer()
  const sessions = new Set<http2.Http2Session>()
  server.on('session', (s) => {
    sessions.add(s)
    s.on('close', () => sessions.delete(s))
  })
  return {
    server,
    listen: async (port = 0): Promise<number> => {
      await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve))
      return (server.address() as AddressInfo).port
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve())
        for (const s of sessions) s.destroy()
      }),
  }
}

export type FakeApnsRequest = { path: string; headers: Record<string, string>; body: any }

// 평문 h2c 가짜 APNs. 테스트에서는 http://127.0.0.1:port 로 접속한다.
export async function startFakeApns(
  handler: (req: FakeApnsRequest) => { status: number; reason?: string },
): Promise<{ url: string; requests: FakeApnsRequest[]; close(): Promise<void> }> {
  const requests: FakeApnsRequest[] = []
  const { server, listen, close } = h2Server()
  server.on('stream', (stream: http2.ServerHttp2Stream, headers: http2.IncomingHttpHeaders) => {
    const chunks: Buffer[] = []
    stream.on('data', (c: Buffer) => chunks.push(c))
    stream.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8')
      let body: any = raw
      try { body = JSON.parse(raw) } catch { /* 본문이 JSON이 아니면 문자열 그대로 */ }
      const flat: Record<string, string> = {}
      for (const [k, v] of Object.entries(headers)) flat[k] = String(v)
      const req: FakeApnsRequest = { path: flat[':path'] ?? '', headers: flat, body }
      requests.push(req)
      const res = handler(req)
      stream.respond({ ':status': res.status, 'content-type': 'application/json' })
      stream.end(res.reason ? JSON.stringify({ reason: res.reason }) : '')
    })
  })
  const port = await listen()
  return { url: `http://127.0.0.1:${port}`, requests, close }
}

// RS256 키 한 쌍으로 만든 가짜 JWKS. sign()은 claims 그대로(iss·aud 포함) 서명한다.
export async function fakeJwks(): Promise<{
  jwks: JWTVerifyGetKey
  sign(claims: JWTPayload, opts?: { expiresIn?: string }): Promise<string>
}> {
  const { publicKey, privateKey } = await generateKeyPair('RS256')
  const jwk = { ...(await exportJWK(publicKey)), kid: 'test-kid', alg: 'RS256', use: 'sig' }
  return {
    jwks: createLocalJWKSet({ keys: [jwk] }),
    sign: (claims, opts = {}) =>
      new SignJWT(claims)
        .setProtectedHeader({ alg: 'RS256', kid: 'test-kid' })
        .setIssuedAt()
        .setExpirationTime(opts.expiresIn ?? '5m')
        .sign(privateKey),
  }
}

// GET 요청의 authorization 헤더를 handler에 넘기고 그 응답을 돌려주는 가짜 카카오 API 서버.
export async function startFakeKakao(
  handler: (authorization: string) => { status: number; body?: unknown },
): Promise<{ url: string; close(): Promise<void> }> {
  const server = http.createServer((req, res) => {
    const { status, body } = handler(req.headers.authorization ?? '')
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(body ?? {}))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  return {
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections()
      }),
  }
}

export async function createTestUser(
  pool: pg.Pool,
  secret = 'test-secret',
): Promise<{ userId: string; accessToken: string; auth: { authorization: string } }> {
  const nickname = `테스트${String(Math.floor(Math.random() * 1_000_000)).padStart(6, '0')}`
  const { rows } = await pool.query<{ id: string }>('insert into users (nickname) values ($1) returning id', [nickname])
  const userId = rows[0]!.id
  const accessToken = await issueAccessToken(userId, secret)
  return { userId, accessToken, auth: { authorization: `Bearer ${accessToken}` } }
}
