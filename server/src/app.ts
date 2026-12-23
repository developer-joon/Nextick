import Fastify, { type FastifyInstance } from 'fastify'
import type pg from 'pg'
import type { Config } from './config.js'
import { requireUser } from './auth.js'
import { dataEnvFromConfig } from './data/registry.js'
import { createAppleClient, type AppleClient } from './accounts/apple.js'
import { defaultProviderEndpoints, type ProviderEndpoints } from './accounts/providers.js'
import { registerAdminRoutes } from './routes/admin.js'
import { registerAuthRoutes } from './routes/auth.js'
import { registerCatalogRoutes } from './routes/catalog.js'
import { registerCommunityRoutes } from './routes/community.js'
import { registerCompletionRoutes } from './routes/completions.js'
import { registerConnectionRoutes } from './routes/connections.js'
import { registerCreationRoutes } from './routes/creation.js'
import { registerDataRoutes } from './routes/data.js'
import { registerDeliveryRoutes } from './routes/deliveries.js'
import { registerDeviceRoutes } from './routes/devices.js'
import { registerDevRoutes } from './routes/dev.js'
import { registerHealthRoutes } from './routes/health.js'
import { registerMeRoutes } from './routes/me.js'
import { registerRoutineRoutes } from './routes/routines.js'

export type AppDeps = { config: Config; pool: pg.Pool; providers?: ProviderEndpoints; apple?: AppleClient }

export function buildApp(deps: AppDeps): FastifyInstance {
  const app = Fastify({
    logger: process.env.VITEST
      ? false
      : {
          // IP와 authorization 헤더는 로그에 남기지 않는다.
          serializers: {
            req: (req) => ({ method: req.method, url: req.url }),
          },
        },
  })
  registerHealthRoutes(app, deps.pool)
  const auth = requireUser(deps.config.jwtSecret, deps.pool)
  const providers = deps.providers ?? defaultProviderEndpoints()
  const apple = deps.apple ?? createAppleClient(deps.config.auth.apple, providers.appleJwks)
  registerAuthRoutes(app, deps.pool, deps.config, providers, apple, auth)
  registerDeviceRoutes(app, deps.pool, auth)
  registerMeRoutes(app, deps.pool, auth, apple)
  registerCompletionRoutes(app, deps.pool, auth)
  registerDeliveryRoutes(app, deps.pool, auth)
  registerCatalogRoutes(app, deps.pool, auth)
  registerCommunityRoutes(app, deps.pool, auth)
  registerConnectionRoutes(app, deps.pool, auth)
  registerRoutineRoutes(app, deps.pool, auth, dataEnvFromConfig(deps.config))
  registerCreationRoutes(app, deps.pool, auth)
  registerDataRoutes(app, deps.pool, dataEnvFromConfig(deps.config), auth)
  registerAdminRoutes(app, deps.pool, deps.config.adminApiKey, auth)
  if (deps.config.devAuthEnabled) registerDevRoutes(app, deps.pool, auth)
  return app
}
