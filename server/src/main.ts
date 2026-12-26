import { fileURLToPath } from 'node:url'
import { buildApp } from './app.js'
import { loadConfig } from './config.js'
import { createPool } from './db.js'
import { dataEnvFromConfig } from './data/registry.js'
import { createApnsClient } from './push/apns.js'
import { startLive } from './push/live.js'
import { startWorker } from './push/worker.js'

export async function start(env: NodeJS.ProcessEnv): Promise<{ stop(): Promise<void> }> {
  const config = loadConfig(env)
  const pool = createPool(config.databaseUrl)

  if (config.role === 'worker') {
    const apns = createApnsClient(config.apns)
    const data = dataEnvFromConfig(config)
    const worker = startWorker({ pool, apns, data })
    // 카드 푸시의 타임아웃이 일반 알림 연결을 끊지 않게 연결을 따로 쓴다.
    const liveApns = createApnsClient(config.apns)
    const live = startLive({ pool, apns: liveApns, data, live: config.live })
    return {
      async stop() {
        await Promise.all([worker.stop(), live.stop()])
        await Promise.all([apns.close(), liveApns.close()])
        await pool.end()
      },
    }
  }

  const app = buildApp({ config, pool })
  try {
    await app.listen({ host: '0.0.0.0', port: config.port })
  } catch (err) {
    await pool.end()
    throw err
  }
  return {
    async stop() {
      await app.close()
      await pool.end()
    },
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const running = await start(process.env)
  let stopping = false
  const shutdown = (signal: string) => {
    if (stopping) return
    stopping = true
    console.log(`received ${signal}, shutting down`)
    running.stop().then(
      () => process.exit(0),
      (err) => {
        console.error('shutdown failed', err instanceof Error ? err.message : 'unknown')
        process.exit(1)
      },
    )
  }
  process.on('SIGTERM', () => shutdown('SIGTERM'))
  process.on('SIGINT', () => shutdown('SIGINT'))
}
