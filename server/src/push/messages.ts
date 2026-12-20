import type pg from 'pg'

export type PushKind = 'comment' | 'new_routine' | 'new_follower' | 'moderation'

// 푸시 대기열에 한 줄을 넣는다. 보내는 일은 워커가 한다.
export async function enqueuePush(
  c: pg.PoolClient | pg.Pool, userId: string, kind: PushKind, title: string, body: string, link: object,
): Promise<void> {
  await c.query(
    'insert into push_messages (user_id, kind, title, body, link) values ($1, $2, $3, $4, $5)',
    [userId, kind, title, body, JSON.stringify(link)],
  )
}
