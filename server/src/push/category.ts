import { createHash } from 'node:crypto'

export function categoryIdFor(label: string): string {
  const digest = createHash('sha256').update(label.trim().normalize('NFC'), 'utf8').digest('hex')
  return `nt.${digest.slice(0, 12)}`
}
