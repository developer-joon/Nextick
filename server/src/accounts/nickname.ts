import type pg from 'pg'

const ADJECTIVES = [
  '성실한', '부지런한', '차분한', '느긋한', '꾸준한', '씩씩한', '든든한', '상냥한', '영리한', '다정한', '활기찬', '튼튼한',
]
const ANIMALS = [
  '수달', '다람쥐', '고양이', '강아지', '토끼', '고래', '펭귄', '여우', '부엉이', '판다', '사슴', '오리',
]

export function generateNickname(random: () => number = Math.random): string {
  const pick = <T>(items: T[]): T => items[Math.floor(random() * items.length)]!
  const digits = String(Math.floor(random() * 10000)).padStart(4, '0')
  return `${pick(ADJECTIVES)}${pick(ANIMALS)}${digits}`
}

export function normalizeNickname(input: string): string | null {
  const nickname = input.trim()
  return /^[가-힣A-Za-z0-9]{2,12}$/.test(nickname) ? nickname : null
}

export async function insertUserWithNickname(
  c: pg.PoolClient,
  fields: { termsVersion: string },
): Promise<{ id: string; nickname: string }> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const nickname = generateNickname()
    const { rows } = await c.query<{ id: string; nickname: string }>(
      `insert into users (nickname, terms_version, terms_agreed_at, age_confirmed_at)
       values ($1, $2, now(), now())
       on conflict (nickname) do nothing
       returning id, nickname`,
      [nickname, fields.termsVersion],
    )
    if (rows[0]) return rows[0]
  }
  throw new Error('could not generate a unique nickname')
}
