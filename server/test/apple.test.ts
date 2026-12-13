import http from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { decodeJwt, decodeProtectedHeader, exportPKCS8, generateKeyPair } from 'jose'
import { appleClientSecret, createAppleClient } from '../src/accounts/apple.js'
import { InvalidCredentialError, ProviderDisabledError, ProviderUnavailableError } from '../src/accounts/providers.js'
import { fakeJwks } from './helpers.js'

const base = { clientId: 'com.example.app', teamId: 'TEAM123456' }
async function fullConfig() {
  const { privateKey } = await generateKeyPair('ES256', { extractable: true })
  return { ...base, keyId: 'KEY1234567', keyP8: await exportPKCS8(privateKey) }
}

type Seen = { url: string; form: URLSearchParams }
let closers: Array<() => Promise<void>> = []
afterEach(async () => {
  await Promise.all(closers.map((c) => c()))
  closers = []
})

async function fakeApple(status: number, body: unknown = {}) {
  const seen: Seen[] = []
  const server = http.createServer((req, res) => {
    let data = ''
    req.on('data', (c) => (data += c))
    req.on('end', () => {
      seen.push({ url: req.url ?? '', form: new URLSearchParams(data) })
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  closers.push(() => new Promise((r) => server.close(() => r())))
  const { port } = server.address() as { port: number }
  return { url: `http://127.0.0.1:${port}`, seen }
}

describe('apple client', () => {
  it('client secret의 헤더 kid와 클레임 iss·sub·aud가 맞다', async () => {
    const cfg = await fullConfig()
    const now = new Date('2026-12-13T00:00:00Z')
    const jwt = await appleClientSecret(cfg, now)
    expect(decodeProtectedHeader(jwt)).toMatchObject({ alg: 'ES256', kid: 'KEY1234567' })
    const c = decodeJwt(jwt)
    expect(c).toMatchObject({ iss: 'TEAM123456', sub: 'com.example.app', aud: 'https://appleid.apple.com' })
    expect(c.iat).toBe(now.getTime() / 1000)
    expect(c.exp).toBe(now.getTime() / 1000 + 300)
  })

  it('exchangeCode는 form 필드를 보내고 refresh_token을 돌려준다', async () => {
    const srv = await fakeApple(200, { refresh_token: 'r1', id_token: 'ignored' })
    const { jwks } = await fakeJwks()
    const client = createAppleClient(await fullConfig(), jwks, srv.url)
    expect(await client.exchangeCode('code1')).toEqual({ refreshToken: 'r1' })
    expect(srv.seen[0].url).toBe('/auth/token')
    expect(srv.seen[0].form.get('client_id')).toBe('com.example.app')
    expect(srv.seen[0].form.get('code')).toBe('code1')
    expect(srv.seen[0].form.get('grant_type')).toBe('authorization_code')
    expect(srv.seen[0].form.get('client_secret')).toBeTruthy()
  })

  it('exchangeCode가 invalid_grant면 InvalidCredentialError', async () => {
    const srv = await fakeApple(400, { error: 'invalid_grant' })
    const { jwks } = await fakeJwks()
    const client = createAppleClient(await fullConfig(), jwks, srv.url)
    await expect(client.exchangeCode('bad')).rejects.toBeInstanceOf(InvalidCredentialError)
  })

  it('exchangeCode가 500이면 ProviderUnavailableError', async () => {
    const srv = await fakeApple(500)
    const { jwks } = await fakeJwks()
    const client = createAppleClient(await fullConfig(), jwks, srv.url)
    await expect(client.exchangeCode('c')).rejects.toMatchObject({ constructor: ProviderUnavailableError, status: 500 })
  })

  it('revoke는 token_type_hint=refresh_token으로 보낸다', async () => {
    const srv = await fakeApple(200)
    const { jwks } = await fakeJwks()
    const client = createAppleClient(await fullConfig(), jwks, srv.url)
    await client.revoke('r1')
    expect(srv.seen[0].url).toBe('/auth/revoke')
    expect(srv.seen[0].form.get('token')).toBe('r1')
    expect(srv.seen[0].form.get('token_type_hint')).toBe('refresh_token')
    expect(srv.seen[0].form.get('client_id')).toBe('com.example.app')
  })

  it('revoke가 500이면 ProviderUnavailableError', async () => {
    const srv = await fakeApple(500)
    const { jwks } = await fakeJwks()
    const client = createAppleClient(await fullConfig(), jwks, srv.url)
    await expect(client.revoke('r1')).rejects.toMatchObject({ constructor: ProviderUnavailableError, status: 500 })
  })

  it('키가 없으면 exchangeCode가 ProviderDisabledError', async () => {
    const { jwks } = await fakeJwks()
    const client = createAppleClient(base, jwks, 'http://127.0.0.1:1')
    await expect(client.exchangeCode('c')).rejects.toBeInstanceOf(ProviderDisabledError)
  })

  it('verifyNotification은 events의 type과 sub를 돌려준다', async () => {
    const { jwks, sign } = await fakeJwks()
    const client = createAppleClient(base, jwks)
    const events = JSON.stringify({ type: 'account-delete', sub: 'a1', event_time: 0 })
    const jws = await sign({ iss: 'https://appleid.apple.com', aud: base.clientId, events })
    expect(await client.verifyNotification(jws)).toEqual({ type: 'account-delete', sub: 'a1' })
  })

  it('verifyNotification은 aud가 다르면 InvalidCredentialError', async () => {
    const { jwks, sign } = await fakeJwks()
    const client = createAppleClient(base, jwks)
    const events = JSON.stringify({ type: 'account-delete', sub: 'a1' })
    const jws = await sign({ iss: 'https://appleid.apple.com', aud: 'other', events })
    await expect(client.verifyNotification(jws)).rejects.toBeInstanceOf(InvalidCredentialError)
  })

  it('verifyNotification은 events가 객체가 아니면(null·숫자) InvalidCredentialError', async () => {
    const { jwks, sign } = await fakeJwks()
    const client = createAppleClient(base, jwks)
    for (const events of ['null', '5']) {
      const jws = await sign({ iss: 'https://appleid.apple.com', aud: base.clientId, events })
      await expect(client.verifyNotification(jws)).rejects.toBeInstanceOf(InvalidCredentialError)
    }
  })
})
