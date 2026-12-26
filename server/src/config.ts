export type Config = {
  databaseUrl: string
  port: number
  role: 'api' | 'worker'
  jwtSecret: string
  devAuthEnabled: boolean
  // 비어 있으면 관리자 경로(/admin/*)를 열지 않는다
  adminApiKey: string
  apns: {
    keyP8: string
    keyId: string
    teamId: string
    topic: string
    sandboxHost: string
    productionHost: string
  }
  auth: {
    termsVersion: string
    apple: { clientId: string; teamId: string; keyId?: string; keyP8?: string }
    googleClientId?: string
    kakaoAppId?: string
  }
  // 공식 데이터. 키는 로그·오류 메시지에 남기지 않는다.
  data: {
    sources: string[]
    keys: { dataGoKr?: string; koreaexim?: string; seoulSubway?: string; opinet?: string }
    bases: { koreaexim: string; dataGoKr: string; seoulSubway: string; seoulBus: string; opinet: string }
  }
  // 실시간 현황 카드의 자동 갱신: 갱신할 소스와 제공처별 하루 호출 상한
  live: { sources: string[]; limits: { seoulBus: number; gyeonggiBus: number; subway: number } }
}

const REQUIRED = ['DATABASE_URL', 'JWT_SECRET', 'APNS_KEY_P8', 'APNS_KEY_ID', 'APNS_TEAM_ID'] as const

// 빈 문자열은 설정하지 않은 것으로 본다
const optional = (v: string | undefined): string | undefined => (v ? v : undefined)

const dailyLimit = (env: NodeJS.ProcessEnv, name: string): number => {
  const n = Number(env[name] || '500')
  if (!Number.isInteger(n) || n < 0) throw new Error(`${name} must be a non-negative integer, got "${env[name]}"`)
  return n
}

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
    adminApiKey: env.ADMIN_API_KEY ?? '',
    apns: {
      keyP8: env.APNS_KEY_P8!,
      keyId: env.APNS_KEY_ID!,
      teamId: env.APNS_TEAM_ID!,
      topic: env.APNS_TOPIC ?? 'ai.breadlab.nextick',
      sandboxHost: env.APNS_SANDBOX_HOST ?? 'https://api.sandbox.push.apple.com',
      productionHost: env.APNS_PRODUCTION_HOST ?? 'https://api.push.apple.com',
    },
    auth: {
      termsVersion: env.TERMS_VERSION || '2026-12-06',
      apple: {
        clientId: env.APPLE_CLIENT_ID || 'ai.breadlab.nextick',
        teamId: env.APNS_TEAM_ID!,
        keyId: optional(env.SIWA_KEY_ID),
        keyP8: optional(env.SIWA_KEY_P8),
      },
      googleClientId: optional(env.GOOGLE_CLIENT_ID),
      kakaoAppId: optional(env.KAKAO_APP_ID),
    },
    data: {
      sources: (env.DATA_SOURCES || 'fx,weather,air,subway,bus,uv,pollen').split(',').map((s) => s.trim()).filter(Boolean),
      keys: {
        dataGoKr: optional(env.DATA_GO_KR_KEY),
        koreaexim: optional(env.KOREAEXIM_KEY),
        seoulSubway: optional(env.SEOUL_SUBWAY_KEY),
        opinet: optional(env.OPINET_KEY),
      },
      bases: {
        koreaexim: env.KOREAEXIM_BASE_URL || 'https://oapi.koreaexim.go.kr',
        dataGoKr: env.DATA_GO_KR_BASE_URL || 'https://apis.data.go.kr',
        seoulSubway: env.SEOUL_SUBWAY_BASE_URL || 'http://swopenapi.seoul.go.kr',
        seoulBus: env.SEOUL_BUS_BASE_URL || 'http://ws.bus.go.kr',
        opinet: env.OPINET_BASE_URL || 'https://www.opinet.co.kr',
      },
    },
    live: {
      sources: (env.LIVE_UPDATE_SOURCES || 'bus').split(',').map((s) => s.trim()).filter(Boolean),
      limits: {
        seoulBus: dailyLimit(env, 'LIVE_LIMIT_SEOUL_BUS'),
        gyeonggiBus: dailyLimit(env, 'LIVE_LIMIT_GYEONGGI_BUS'),
        subway: dailyLimit(env, 'LIVE_LIMIT_SUBWAY'),
      },
    },
  }
}
