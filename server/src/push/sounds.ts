import type { PoolClient } from 'pg'

// 앱 번들의 <id>.caf와 같아야 한다(ios/NextickApp/Sounds, NextickKit RoutineSound).
export const SOUND_IDS = ['drop', 'bell', 'marimba', 'chirp', 'knock', 'harp', 'pulse', 'rise'] as const
export type SoundId = (typeof SOUND_IDS)[number]

// 사용자가 기기에 가져온 소리. 파일은 그 기기에만 있고 서버는 이름만 안다.
export type CustomSound = `my-${string}`
export const CUSTOM_SOUND = /^my-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/

export const isSound = (v: unknown): v is SoundId | CustomSound =>
  (SOUND_IDS as readonly unknown[]).includes(v) || (typeof v === 'string' && CUSTOM_SOUND.test(v))

// 이 기기에 파일이 있을 때만 소리 파일 이름. 없으면 undefined(기본음).
export function soundFile(dev: { sounds: boolean; custom_sounds: string[] }, sound: string | null): string | undefined {
  if (!sound) return undefined
  return (sound.startsWith('my-') ? dev.custom_sounds.includes(sound) : dev.sounds) ? `${sound}.caf` : undefined
}

// 진행 중인 루틴이 가장 적게 쓰는 소리들 중에서 무작위로 고른다.
export async function pickSound(c: PoolClient, userId: string, random: () => number = Math.random): Promise<SoundId> {
  const { rows } = await c.query<{ sound: string; n: number }>(
    `select sound, count(*)::int as n from routines
      where user_id = $1 and status = 'active' and sound is not null group by sound`, [userId])
  const used = new Map(rows.map((r) => [r.sound, r.n]))
  const count = (id: SoundId) => used.get(id) ?? 0
  const least = Math.min(...SOUND_IDS.map(count))
  const candidates = SOUND_IDS.filter((id) => count(id) === least)
  return candidates[Math.floor(random() * candidates.length)]!
}
