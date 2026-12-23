import { createHash } from 'node:crypto'

// snooze false: 미루기 버튼이 없는 카테고리(연결로 받은 알림). 기존 ID 뒤에 '.n'을 붙인다.
export function categoryIdFor(label: string, opts: { snooze?: boolean } = {}): string {
  const digest = createHash('sha256').update(label.trim().normalize('NFC'), 'utf8').digest('hex')
  return `nt.${digest.slice(0, 12)}${opts.snooze === false ? '.n' : ''}`
}
