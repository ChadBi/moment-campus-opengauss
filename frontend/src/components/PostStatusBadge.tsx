import type { PostStatus } from '../types';
import { Badge } from './ui/Badge';

export const POST_STATUS_LABEL: Record<PostStatus, string> = {
  draft: '草稿',
  pending: '待审核',
  published: '已发布',
  expired: '已过期',
  conflict: '冲突中',
  archived: '已归档',
};

const variants = {
  draft: 'default',
  pending: 'warning',
  published: 'success',
  expired: 'default',
  conflict: 'danger',
  archived: 'default',
} as const satisfies Record<PostStatus, string>;

export function PostStatusBadge({ status }: { status: string }) {
  const knownStatus = status as PostStatus;

  return <Badge variant={variants[knownStatus] ?? 'default'}>{POST_STATUS_LABEL[knownStatus] ?? status}</Badge>;
}
