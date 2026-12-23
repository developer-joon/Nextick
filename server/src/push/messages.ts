import type pg from 'pg'
import { viewerFilter } from '../community/viewer.js'

export type PushKind = 'comment' | 'new_routine' | 'new_follower' | 'moderation'
  | 'connection_new' | 'connection_done' | 'connection_missed'

// 푸시 대기열에 한 줄을 넣는다. 보내는 일은 워커가 한다. actorId는 알림을 일으킨 사용자(운영 알림은 없음).
export async function enqueuePush(
  c: pg.PoolClient | pg.Pool, userId: string, kind: PushKind, title: string, body: string, link: object,
  actorId: string | null = null,
): Promise<void> {
  await c.query(
    'insert into push_messages (user_id, kind, title, body, link, actor_id) values ($1, $2, $3, $4, $5, $6)',
    [userId, kind, title, body, JSON.stringify(link), actorId],
  )
}

// 템플릿이 처음 공개될 때 작성자의 팔로워에게 한 번 알린다. 공개 저장·공유·공개 전환의 트랜잭션 안에서 부른다.
// announced_at을 조건부로 채워서 동시에 불려도 한 번만 넣는다. 작성자가 없거나 공개가 아니면 아무것도 하지 않는다.
// 받는 사람: 알림을 켰고 작성자를 차단·신고로 숨기지 않은 팔로워.
export async function announceTemplate(c: pg.PoolClient, templateId: string): Promise<void> {
  const t = (await c.query<{ author_id: string; name: string; emoji: string; nickname: string | null }>(
    `update templates t set announced_at = now() from users u
      where t.id = $1 and t.announced_at is null and t.published and t.hidden_at is null and u.id = t.author_id
      returning t.author_id, t.name, t.emoji, u.nickname`, [templateId])).rows[0]
  if (!t) return
  await c.query(
    `insert into push_messages (user_id, kind, title, body, link, actor_id)
     select f.user_id, 'new_routine', $2, $3, $4, $1
       from follows f join users u on u.id = f.user_id
      where f.target_id = $1 and u.notify_follow_new${viewerFilter({ author: '$1' }, 'f.user_id')}`,
    [t.author_id, `${t.nickname ?? ''}님의 새 루틴`, `${t.emoji} ${t.name}`, JSON.stringify({ type: 'template', id: templateId })])
}
