export type SourceId = 'fx' | 'weather' | 'air' | 'subway' | 'bus' | 'uv' | 'pollen' | 'stock' | 'fuel'
export type Inputs = Record<string, string> // 입력 이름 → 코드
export type Value = number | string
export type Fetched = Record<string, Value> // 값 key → 원값(숫자 또는 등급 숫자·하늘 상태 문자열)
// fromParent: 부모 입력의 data_options 행 extra[fromParent] 배열({id, name})이 선택지다(지하철 노선). refresh면 부모 행의 목록을 제공처에서 24시간마다 다시 받는다(버스 노선)
export type InputSpec = { name: string; label: string; parent?: string; options: 'static' | 'table' | { fromParent: string; refresh?: true } }
export type ValueSpec = { key: string; label: string; numeric: boolean; unit: string; sample: string; grade?: boolean }
export type DataEnv = {
  bases: { koreaexim: string; dataGoKr: string; seoulSubway: string; seoulBus: string; opinet: string }
  keys: { dataGoKr?: string; koreaexim?: string; seoulSubway?: string; opinet?: string }
  enabled: SourceId[]
  timeoutMs: number
}
export type Source = {
  id: SourceId; name: string; attribution: string; ttlMs: number; maxAgeMs: number; prefetch: boolean
  inputs: InputSpec[]; values: ValueSpec[]
  staticOptions?: (input: string, parent: string | null) => { code: string; name: string }[]
  // extras[입력 이름] = 고른 코드의 data_options.extra('table' 입력만). null = 제공처가 값 없음(빈 응답)
  // fromParent refresh 입력의 선택지({id, name})를 제공처에서 받는다. 결과 없음이면 빈 목록
  listChildren?: (env: DataEnv, input: string, parentCode: string) => Promise<{ id: string; name: string }[]>
  fetch(env: DataEnv, inputs: Inputs, now: Date, extras: Record<string, Record<string, unknown>>): Promise<Fetched | null>
}
