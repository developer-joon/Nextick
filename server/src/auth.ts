import type { FastifyReply, FastifyRequest } from 'fastify'
import type pg from 'pg'
import { SignJWT, jwtVerify } from 'jose'

declare module 'fastify' {
  interface FastifyRequest {
    userId: string
  }
}

const key = (secret: string) => new TextEncoder().encode(secret)

export function issueAccessToken(userId: string, secret: string): Promise<string> {
  return new SignJWT({})
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(userId)
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(key(secret))
}

export function requireUser(secret: string, pool: pg.Pool) {
  return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const header = request.headers.authorization
    const token = header?.startsWith('Bearer ') ? header.slice(7) : undefined
    try {
      if (!token) throw new Error('missing token')
      const { payload } = await jwtVerify(token, key(secret), { algorithms: ['HS256'] })
      if (!payload.sub) throw new Error('missing sub')
      const { rowCount } = await pool.query('select 1 from users where id = $1', [payload.sub])
      if (!rowCount) throw new Error('unknown user')
      request.userId = payload.sub
    } catch {
      await reply.code(401).send({ error: 'unauthorized' })
    }
  }
}

export type AuthHook = ReturnType<typeof requireUser>
