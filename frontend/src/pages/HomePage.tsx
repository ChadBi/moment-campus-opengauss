import { useState } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import { ChevronRight, Eye, FilePlus2, Flame, Heart, MapPin, MessageCircle, Sparkles } from 'lucide-react';
import { categoriesApi } from '../services/categories';
import { postsApi, type PostListSort } from '../services/posts';
import { recommendationsApi } from '../services/recommendations';
import type { Post } from '../types';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { EmptyState, ErrorState, LoadingState } from '../components/state';
import { VerifiedBadge } from '../components/VerifiedBadge';
import { useSchoolQueryKey } from '../hooks/useSchoolQueryKey';
import { useCampusStore } from '../store/useCampusStore';
import { formatRelativeTime } from '../utils/date';
import { getCategoryVisual } from '../utils/categoryVisual';

function getHotSince() {
  const date = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function PostRow({ post }: { post: Post }) {
  const image = post.images?.[0];
  const thumbnail = image?.thumbnail_url || image?.image_url || post.cover_image;
  const visual = getCategoryVisual(post.category?.code);
  return (
    <article className="rounded-[12px] border border-line bg-paper transition-colors hover:border-lake/40">
      <Link to={`/posts/${post.id}`} className="block rounded-[12px] px-3.5 py-3 sm:px-4">
        <div className="flex items-center gap-3">
          <div className="min-w-0 flex-1">
            <div className="mb-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-muted">
              <Badge style={{ backgroundColor: visual.background, color: visual.text }}>{post.category?.name || '未分类'}</Badge>
              <time dateTime={post.created_at}>{formatRelativeTime(post.created_at)}</time>
            </div>
            <h2 className="mb-1 line-clamp-2 text-base font-bold leading-snug text-ink">{post.title}</h2>
            <p className="line-clamp-2 text-sm leading-relaxed text-ink-sub">{post.content}</p>
          </div>
          {thumbnail && (
            <img src={thumbnail} alt="" loading="lazy"
              className="h-14 w-[4.5rem] shrink-0 rounded-[8px] object-cover sm:h-[72px] sm:w-28"
              onError={(event) => {
                const target = event.currentTarget;
                if (image?.thumbnail_url && target.getAttribute('src') === image.thumbnail_url && image.image_url !== image.thumbnail_url) {
                  target.setAttribute('src', image.image_url);
                } else {
                  target.hidden = true;
                }
              }}
            />
          )}
        </div>
        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11px] text-ink-muted">
          <span className="inline-flex min-w-0 items-center gap-1">
            <MapPin size={13} className="shrink-0" />
            <span className="truncate">{post.location?.name || '未知地点'}</span>
          </span>
          <div className="flex flex-wrap items-center gap-2.5 font-data">
            <span className="inline-flex items-center gap-1" aria-label={`浏览 ${post.view_count || 0}`}><Eye size={13} />{post.view_count || 0}</span>
            <span className="inline-flex items-center gap-1" aria-label={`点赞 ${post.like_count || 0}`}><Heart size={13} />{post.like_count || 0}</span>
            <span className="inline-flex items-center gap-1" aria-label={`评论 ${post.comment_count || 0}`}><MessageCircle size={13} />{post.comment_count || 0}</span>
          </div>
        </div>
      </Link>
    </article>
  );
}

function HomePage() {
  const navigate = useNavigate();
  const schoolKey = useSchoolQueryKey();
  const schoolId = useCampusStore((state) => state.currentSchoolId);
  const schoolCode = useCampusStore((state) => state.currentSchoolCode);
  const [selection, setSelection] = useState<{ schoolId: number; categoryId: number } | null>(null);
  const [sort, setSort] = useState<PostListSort>('latest');
  const ready = schoolId !== null;

  const categories = useQuery({
    queryKey: [...schoolKey, 'categories', 'home'],
    queryFn: categoriesApi.listCategories,
    enabled: ready,
  });
  const categoryId = selection?.schoolId === schoolId && categories.data?.some((category) => category.id === selection.categoryId)
    ? selection.categoryId : undefined;

  const feed = useInfiniteQuery({
    queryKey: [...schoolKey, 'posts', 'feed', categoryId, sort],
    queryFn: ({ pageParam }) => postsApi.getPosts({ page: pageParam, page_size: 20, category_id: categoryId, sort }),
    initialPageParam: 1,
    getNextPageParam: (lastPage) => lastPage.page < lastPage.total_pages ? lastPage.page + 1 : undefined,
    enabled: ready,
  });
  const hot = useQuery({
    queryKey: [...schoolKey, 'posts', 'hot-ranking', '7d'],
    queryFn: () => postsApi.getPosts({
      page: 1, page_size: 10, status: 'published', sort: 'views', date_from: getHotSince(),
    }),
    staleTime: 60_000,
    enabled: ready,
  });
  const rec = useQuery({
    queryKey: [...schoolKey, 'recommendations', 'home'],
    queryFn: () => recommendationsApi.getRecommendations(1, 5),
    staleTime: 60_000,
    enabled: ready,
  });
  const posts = feed.data?.pages.flatMap((page) => page.items) ?? [];
  const recommendation = rec.data?.items[0];
  const mode = rec.data?.mode;

  return (
    <div className="mx-auto max-w-[1056px] py-3 sm:py-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <h1 className="font-display text-[24px] font-bold tracking-wide text-lake md:text-[28px]">校园帖子</h1>
        <Link
          to={{ pathname: '/topics', search: schoolCode ? new URLSearchParams({ school: schoolCode }).toString() : '' }}
          className="inline-flex min-h-10 items-center gap-1 rounded-md px-2 text-sm font-medium text-lake hover:bg-paper-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-lake"
        >
          校园专题 <ChevronRight size={15} aria-hidden="true" />
        </Link>
      </div>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_280px] lg:items-start">
        <section aria-label="帖子列表" className="min-w-0">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div role="group" aria-label="帖子分类" className="flex min-w-0 flex-wrap gap-1.5">
              {[{ id: undefined, name: '全部' }, ...(categories.data ?? [])].map((category) => (
                <button key={category.id ?? 'all'} type="button" aria-pressed={categoryId === category.id}
                  onClick={() => setSelection(schoolId !== null && category.id !== undefined ? { schoolId, categoryId: category.id } : null)}
                  className="min-h-9 rounded-[8px] border border-line bg-paper px-2.5 text-xs text-ink-sub hover:bg-paper-hover aria-pressed:border-lake aria-pressed:bg-lake aria-pressed:text-white">
                  {category.name}
                </button>
              ))}
              {categories.isError && <Button size="sm" variant="text" onClick={() => void categories.refetch()}>重试分类</Button>}
            </div>
            <select aria-label="排序帖子" value={sort} onChange={(event) => setSort(event.currentTarget.value === 'hottest' ? 'hottest' : 'latest')}
              className="min-h-9 rounded-[8px] border border-line bg-paper px-2.5 text-xs text-ink-sub">
              <option value="latest">最新发布</option><option value="hottest">按热度</option>
            </select>
          </div>
          <div className="grid gap-2.5">{posts.map((post) => <PostRow key={post.id} post={post} />)}</div>
          {(!ready || feed.isLoading) && <div className="rounded-[12px] border border-line bg-paper"><LoadingState title="正在加载帖子" /></div>}
          {feed.isError && posts.length === 0 && (
            <div className="rounded-[12px] border border-line bg-paper"><ErrorState title="帖子加载失败" onRetry={() => void feed.refetch()} /></div>
          )}
          {ready && !feed.isLoading && !feed.isError && posts.length === 0 && (
            <div className="rounded-[12px] border border-line bg-paper">
              <EmptyState title={categoryId ? '这个分类暂无帖子' : '当前学校暂无帖子'} icon={<FilePlus2 size={24} />}
                actionLabel={categoryId ? '查看全部' : '发布此刻'} onAction={() => categoryId ? setSelection(null) : navigate('/publish')} />
            </div>
          )}
          {feed.hasNextPage && (
            <div className="mt-4 text-center">
              <Button variant="secondary" onClick={() => void feed.fetchNextPage()} loading={feed.isFetchingNextPage}>
                {feed.isFetchNextPageError ? '重试加载更多' : '加载更多'}
              </Button>
            </div>
          )}
        </section>
        <aside aria-label="校园热榜与推荐" className="grid gap-3">
          <section className="rounded-[12px] border border-line bg-paper p-4">
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <h2 className="flex items-center gap-1.5 font-display text-lg font-bold text-lake"><Flame size={17} className="text-lamp" /> 校园热榜</h2>
              <Link to="/hot-ranking" className="inline-flex items-center gap-0.5 text-xs text-lake hover:underline">查看榜单 <ChevronRight size={13} /></Link>
            </div>
            {!ready || hot.isLoading ? <LoadingState title="正在加载热榜" compact /> :
              hot.isError ? <ErrorState title="热榜加载失败" onRetry={() => void hot.refetch()} compact /> :
                hot.data?.items.length ? (
                  <ol className="mt-2 list-decimal divide-y divide-line pl-5 text-sm font-semibold marker:text-lamp">
                    {hot.data.items.slice(0, 3).map((post) => (
                      <li className="py-2.5" key={post.id}>
                        <Link to={`/posts/${post.id}`} className="line-clamp-2 leading-relaxed text-ink hover:text-lake hover:underline">{post.title}</Link>
                      </li>
                    ))}
                  </ol>
                ) : <p className="mt-2 text-xs text-ink-muted">近 7 天暂无热榜帖子</p>}
          </section>
          <section className="rounded-[12px] border border-line bg-paper p-4">
            <h2 className="flex items-center gap-1.5 font-display text-lg font-bold text-lake"><Sparkles size={17} /> 为你推荐</h2>
            {!ready || rec.isLoading ? <LoadingState title="正在加载推荐" compact /> :
              rec.isError ? <ErrorState title="推荐加载失败" onRetry={() => void rec.refetch()} compact /> :
                recommendation ? (
                  <Link to={`/posts/${recommendation.id}`} className="mt-2 block text-sm text-ink hover:text-lake hover:underline">
                    <p className="mb-1 text-xs text-ink-muted">{recommendation.reason || recommendation.category?.name}</p>
                    <p className="line-clamp-2 font-semibold">{recommendation.title}</p>
                    <p className="mt-1 flex items-center gap-1 text-xs text-ink-muted">
                      {recommendation.author?.nickname || '匿名用户'}
                      {recommendation.author?.is_verified && <VerifiedBadge />}
                    </p>
                  </Link>
                ) : <p className="mt-2 text-xs text-ink-muted">暂无推荐帖子</p>}
            {mode?.personalized && <p className="mt-2 text-xs text-ink-muted">基于你的浏览和搜索偏好</p>}
            {mode?.reason_code === 'cold_start_guest' && <p className="mt-2 text-xs text-ink-muted">登录后可开启个性化推荐</p>}
            {mode?.reason_code === 'cold_start_disabled' && <p className="mt-2 text-xs text-ink-muted">个性化推荐已关闭，当前展示本校内容</p>}
          </section>
        </aside>
      </div>
    </div>
  );
}

export default HomePage;
