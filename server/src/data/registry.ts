import type { Config } from '../config.js'
import { air } from './sources/air.js'
import { bus } from './sources/bus.js'
import { fx } from './sources/fx.js'
import { fuel } from './sources/fuel.js'
import { stock } from './sources/stock.js'
import { pollen } from './sources/pollen.js'
import { subway } from './sources/subway.js'
import { uv } from './sources/uv.js'
import { weather } from './sources/weather.js'
import type { DataEnv, Source, SourceId } from './types.js'

const IDS: SourceId[] = ['fx', 'weather', 'air', 'subway', 'bus', 'uv', 'pollen', 'stock', 'fuel']

export const SOURCES: Record<SourceId, Source> = { fx, weather, air, subway, bus, uv, pollen, stock, fuel }

// 소스마다 필요한 키. 키가 없으면 꺼진 것으로 본다.
const KEY: Record<SourceId, keyof DataEnv['keys']> = {
  fx: 'koreaexim', weather: 'dataGoKr', air: 'dataGoKr', subway: 'seoulSubway', bus: 'dataGoKr', uv: 'dataGoKr', pollen: 'dataGoKr', stock: 'dataGoKr', fuel: 'opinet',
}

export function enabledSources(env: DataEnv): Source[] {
  return IDS.filter((id) => env.enabled.includes(id) && env.keys[KEY[id]])
    .map((id) => SOURCES[id])
}

export function dataEnvFromConfig(config: Config): DataEnv {
  return {
    bases: config.data.bases,
    keys: config.data.keys,
    enabled: IDS.filter((id) => config.data.sources.includes(id)),
    timeoutMs: 3000,
  }
}
