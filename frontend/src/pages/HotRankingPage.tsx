import React from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, ChevronRight, Eye, Heart, MessageCircle } from 'lucide-react';
import { postsApi } from '../services/posts';
import type { Post } from '../types';
import { Avatar } from '../components/ui/Avatar';
import { VerifiedBadge } from '../components/VerifiedBadge';
import { EmptyState, ErrorState, LoadingState } from '../components/state';
import { returnToPosts } from '../utils/returnNavigation';
import { useCampusStore } from '../store/useCampusStore';
import { useSchoolQueryKey } from '../hooks/useSchoolQueryKey';
import { formatRelativeTime } from '../utils/date';

function getHotSince(): string {
  const date = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    + `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

const HotRankingPage: React.FC = () => {
  const navigate = useNavigate();
  const school = useCampusStore((state) => state.currentSchoolCode);
  const schoolKey = useSchoolQueryKey();
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: [...schoolKey, 'posts', 'hot-ranking', '7d', 'full'],
    queryFn: () => postsApi.getPosts({
      page: 1,
      page_size: 10,
      status: 'published',
      sort: 'views',
      date_from: getHotSince(),
    }),
    staleTime: 60 * 1000,
  });
  const posts = (data?.items ?? []) as Post[];

  return (
    <div className="mx-auto min-w-0 max-w-2xl space-y-4 py-3 sm:py-5">
      <header className="rounded-[16px] border border-line bg-paper px-4 py-4 sm:px-6">
        <button type="button" className="inline-flex min-h-10 items-center gap-2 rounded-lg px-2 text-sm text-lake hover:bg-paper-hover focus-visible:outline focus-visible:outline-lake" onClick={() => returnToPosts(navigate, school)}>
          <ArrowLeft size={16} aria-hidden="true" /> 返回
        </button>
        <h1 className="mt-2 font-display text-[28px] font-bold text-lake">十大榜单</h1>
        <p className="mt-1 text-sm text-ink-sub">近 7 天浏览量最高的校园帖子</p>
      </header>

      <section aria-label="校园热榜">
        {isLoading && <div className="rounded-[12px] border border-line bg-paper"><LoadingState title="正在翻阅校园热度" compact /></div>}
        {isError && <div className="rounded-[12px] border border-line bg-paper"><ErrorState title="校园热榜加载失败" onRetry={() => void refetch()} compact /></div>}
        {!isLoading && !isError && posts.length === 0 && <div className="rounded-[12px] border border-line bg-paper"><EmptyState title="近 7 天还没有形成热榜" /></div>}

        {!isLoading && !isError && posts.length > 0 && (
          <>
            <div className="mb-3 flex items-center gap-2 px-1 text-sm text-ink-sub"><span className="h-2 w-2 rounded-full bg-lamp" /><span>按浏览量排序</span><span className="ml-auto font-data text-ink-muted">共 {posts.length} 条</span></div>
            {posts.map((post, index) => (
              <Link key={post.id} to={`/posts/${post.id}`} className="mb-3 block min-w-0 rounded-[12px] border border-line bg-paper p-4 hover:border-lake/40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-lake">
                <div className="flex items-center gap-2.5">
                  <span className={`flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-[11px] text-xs font-bold font-data ${index < 3 ? 'bg-lamp/10 text-lamp' : 'bg-mist text-ink-sub'}`}>{String(index + 1).padStart(2, '0')}</span>
                  <Avatar src={post.author?.avatar_url} fallback={post.author?.nickname?.[0] || '?'} size="sm" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5"><span className="truncate text-sm font-semibold text-ink">{post.author?.nickname || '校园用户'}</span>{post.author?.is_verified && <VerifiedBadge />}</div>
                    <span className="block mt-0.5 text-[11px] text-ink-muted font-data">{formatRelativeTime(post.created_at)}</span>
                  </div>
                  {post.category?.name && <span className="max-w-[120px] truncate rounded-full bg-lamp/10 px-2 py-0.5 text-[10px] text-lamp">#{post.category.name}</span>}
                </div>
                <h2 className="mt-3 line-clamp-2 text-[16px] font-bold leading-[1.5] text-ink">{post.title}</h2>
                <p className="mt-1 line-clamp-2 text-sm leading-[1.65] text-ink-sub">{post.content}</p>
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-2.5 text-[11px] text-ink-muted font-data">
                  <span className="truncate max-w-[180px]">{post.location?.name || '校园动态'}</span>
                  <span className="flex items-center gap-3"><span className="flex items-center gap-1 text-lamp" title="浏览量"><Eye size={12} />{post.view_count || 0}</span><span className="flex items-center gap-1"><Heart size={12} />{post.like_count || 0}</span><span className="flex items-center gap-1"><MessageCircle size={12} />{post.comment_count || 0}</span><ChevronRight size={13} /></span>
                </div>
              </Link>
            ))}
          </>
        )}
      </section>
    </div>
  );
};

export default HotRankingPage;
