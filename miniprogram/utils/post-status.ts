export const POST_STATUS_LABELS: Partial<Record<string, string>> = {
  draft: '草稿',
  pending: '待审核',
  published: '已发布',
  expired: '已过期',
  conflict: '冲突中',
  archived: '已归档',
}

export const VALIDITY_LABELS: Partial<Record<string, string>> = {
  valid: '有效',
  invalid: '无效',
  uncertain: '存疑',
}
