import type { Pool } from 'pg'
import { withTx } from '../db.js'
import { loadActiveProgress } from './view.js'

const DAY_MS = 24 * 3600_000

// (a) 모든 단위 완료, 또는 (b) 열린 대기 행이 없고 마지막 단위로부터 24시간 지난 활성 루틴을 끝낸다.
export async function finishRoutines(pool: Pool, now: Date): Promise<number> {
  let n = 0
  for (const r of await loadActiveProgress(pool)) {
    const allDone = r.progress.total > 0 && r.progress.done === r.progress.total
    const expired = r.lastAt !== null && r.lastAt.getTime() + DAY_MS <= now.getTime()
    if (r.hasOpenPending || !(allDone || expired)) continue
    n += await withTx(pool, async (c) => {
      const res = await c.query(
        `update routines set status = 'finished', finished_at = $2, updated_at = $2 where id = $1 and status = 'active'`,
        [r.routineId, now])
      if (res.rowCount) await c.query(`update deliveries set status = 'cancelled' where routine_id = $1 and status = 'pending'`, [r.routineId])
      return res.rowCount ?? 0
    })
  }
  return n
}
