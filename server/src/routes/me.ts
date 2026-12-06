import type { FastifyInstance } from 'fastify'
import type pg from 'pg'
import type { AuthHook } from '../auth.js'
import { categoryIdFor } from '../push/category.js'

const DEFAULT_LABEL = '완료'

export function registerMeRoutes(
  app: FastifyInstance,
  pool: pg.Pool,
  auth: AuthHook,
): void {
  app.get('/v1/me/button-labels', { preHandler: auth }, async (req) => {
    // 카테고리 등록은 전체 교체라서, 이미 도착한 알림(최근 24시간 발송분)의 버튼도 남겨야 한다.
    const { rows } = await pool.query<{ button_label: string }>(
      `select distinct button_label from deliveries
        where user_id = $1
          and (status = 'pending' or (status = 'sent' and sent_at > now() - interval '24 hours'))`,
      [req.userId],
    )
    // 같은 카테고리 ID(공백·정규화 차이)는 하나만 남긴다. "완료"가 맨 앞.
    const byCategory = new Map<string, string>()
    for (const label of [DEFAULT_LABEL, ...rows.map((r) => r.button_label)]) {
      const categoryId = categoryIdFor(label)
      if (!byCategory.has(categoryId)) byCategory.set(categoryId, label)
    }
    return { labels: [...byCategory].map(([categoryId, label]) => ({ label, categoryId })) }
  })
}
