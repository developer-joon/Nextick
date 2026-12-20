// 보는 사람(me) 기준으로 차단·신고한 콘텐츠를 빼는 SQL 조각. 앞에 ' and '가 붙어 있다.
// - 내가 차단하거나 신고한 사용자(author)의 콘텐츠
// - 내가 신고한 루틴(template), 댓글(comment)
// 신고로 숨긴 것은 viewer_hides에서 읽는다(신고 기록은 처리 후 6개월이면 지워진다).
// 별칭과 me는 SQL 식이다(예: 't.author_id', '$2'). 사용자 입력을 넣지 않는다.
export function viewerFilter(alias: { template?: string; comment?: string; author: string }, me: string): string {
  const reported = (type: string, id: string) =>
    `not exists (select 1 from viewer_hides vf_h where vf_h.user_id = ${me} and vf_h.target_type = '${type}' and vf_h.target_id = ${id})`
  const parts = [
    `not exists (select 1 from blocks vf_b where vf_b.user_id = ${me} and vf_b.blocked_id = ${alias.author})`,
    reported('user', alias.author),
  ]
  if (alias.template) parts.push(reported('template', alias.template))
  if (alias.comment) parts.push(reported('comment', alias.comment))
  return ` and ${parts.join(' and ')}`
}
