import type { PoolClient } from 'pg'

// 사용자 행을 지운다. 비공개 템플릿은 함께 지우고(공개 템플릿은 작성자 없이 남는다),
// 좋아요는 cascade로 사라지므로 그 전에 likes 수를 되돌린다.
export async function deleteUser(c: PoolClient, userId: string): Promise<void> {
  await c.query('delete from templates where author_id = $1 and not published', [userId])
  await c.query(
    'update templates set likes = greatest(likes - 1, 0) where id in (select template_id from template_likes where user_id = $1)',
    [userId],
  )
  await c.query('delete from users where id = $1', [userId])
}
