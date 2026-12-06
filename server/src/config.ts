export type Config = {
  databaseUrl: string
  port: number
  role: 'api' | 'worker'
  jwtSecret: string
  devAuthEnabled: boolean
  apns: {
    keyP8: string
    keyId: string
    teamId: string
    topic: string
    sandboxHost: string
    productionHost: string
  }
}

const REQUIRED = ['DATABASE_URL', 'JWT_SECRET', 'APNS_KEY_P8', 'APNS_KEY_ID', 'APNS_TEAM_ID'] as const

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const missing = REQUIRED.filter((name) => !env[name])
  if (missing.length > 0) {
    throw new Error(`Missing required environment variables: ${missing.join(', ')}`)
  }
  const role = env.ROLE ?? 'api'
  if (role !== 'api' && role !== 'worker') {
    throw new Error(`ROLE must be "api" or "worker", got "${role}"`)
  }
  const port = Number(env.PORT ?? '8080')
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`PORT must be a valid port number, got "${env.PORT}"`)
  }
  return {
    databaseUrl: env.DATABASE_URL!,
    port,
    role,
    jwtSecret: env.JWT_SECRET!,
    devAuthEnabled: env.DEV_AUTH_ENABLED === 'true',
    apns: {
      keyP8: env.APNS_KEY_P8!,
      keyId: env.APNS_KEY_ID!,
      teamId: env.APNS_TEAM_ID!,
      topic: env.APNS_TOPIC ?? 'ai.breadlab.nextick',
      sandboxHost: env.APNS_SANDBOX_HOST ?? 'https://api.sandbox.push.apple.com',
      productionHost: env.APNS_PRODUCTION_HOST ?? 'https://api.push.apple.com',
    },
  }
}
