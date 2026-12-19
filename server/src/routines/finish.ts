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
      // 읽은 뒤 편집으로 대기 행이 생겼을 수 있으니 루틴 행을 잠그고 다시 확인한다(편집도 같은 행을 잠근다).
      const live = await c.query(`select 1 from routines where id = $1 and status = 'active' for update`, [r.routineId])
      if (!live.rowCount) return 0
      const open = await c.query(
        `select 1 from deliveries d where d.routine_id = $1 and d.status = 'pending'
            and not exists (select 1 from completions k join deliveries x on x.id = k.delivery_id
                             where k.delivery_id = d.id
                                or (d.unit_key is not null and x.routine_id = d.routine_id and x.unit_key = d.unit_key))
          limit 1`, [r.routineId])
      if (open.rowCount) return 0
      const res = await c.query(
        `update routines set status = 'finished', finished_at = $2, updated_at = $2 where id = $1 and status = 'active'`,
        [r.routineId, now])
      if (res.rowCount) await c.query(`update deliveries set status = 'cancelled' where routine_id = $1 and status = 'pending'`, [r.routineId])
      return res.rowCount ?? 0
    })
  }
  return n
}
