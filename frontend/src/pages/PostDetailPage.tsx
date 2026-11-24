import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams, useNavigate, useLocation } from 'react-router-dom';
import { loginLink, returnToPosts } from '../utils/returnNavigation';
import { postsApi } from '../services/posts';
import { commentsApi } from '../services/comments';
import { interactionsApi } from '../services/interactions';
import type {
  Post,
  Comment,
  ReportType,
  ValidationType,
  GovernanceSummary,
} from '../types';
import { Avatar } from '../components/ui/Avatar';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { Toast } from '../components/ui/Toast';
import { EmptyState, ErrorState, LoadingState } from '../components/state';
import { PostStatusBadge } from '../components/PostStatusBadge';
import { VerifiedBadge } from '../components/VerifiedBadge';
import { useAuthStore } from '../store/useAuthStore';
import { useCampusStore } from '../store/useCampusStore';
import { canWriteInCurrentSchool, isRegistrationSchool } from '../utils/campus-permission';
import {
  Heart,
  MessageCircle,
  Eye,
  MapPin,
  Clock,
  Flag,
  CheckCircle2,
  XCircle,
  X,
  Image as ImageIcon,
  Phone,
  ChevronLeft,
  ChevronRight,
  CornerDownRight,
  Share2,
  Link2,
  Copy,
  Check,
  ArrowLeft,
  MoreHorizontal,
  ShieldCheck,
} from 'lucide-react';
import { logger } from '../utils/logger';
import { formatDateTime, formatRelativeTime as formatDate } from '../utils/date';

// FND-01.1: 举报类型与后端 ReportType 枚举对齐
const REPORT_OPTIONS: Array<{ value: ReportType; label: string }> = [
  { value: 'spam', label: '垃圾信息' },
  { value: 'abuse', label: '滥用' },
  { value: 'harassment', label: '骚扰' },
  { value: 'false_info', label: '虚假信息' },
  { value: 'expired_info', label: '信息过期' },
  { value: 'other', label: '其他' },
];

const VALIDATION_OPTIONS: Array<{
  type: ValidationType;
  label: string;
  activeLabel: string;
  icon: React.ReactNode;
  color: string;
  activeClass: string;
}> = [
  {
    type: 'confirmation',
    label: '证实',
    activeLabel: '已证实',
    icon: <CheckCircle2 size={14} />,
    color: 'text-grass',
    activeClass: 'bg-grass text-white border-grass',
  },
  {
    type: 'refutation',
    label: '证伪',
    activeLabel: '已证伪',
    icon: <XCircle size={14} />,
    color: 'text-danger',
    activeClass: 'bg-danger text-white border-danger',
  },
];

const LOST_TYPE_LABELS: Record<string, string> = {
  lost: '丢失',
  found: '招领',
};

// 计算距离过期还剩多久（用于有效期倒计时展示）
function formatExpireCountdown(expireAt?: string): { text: string; expired: boolean } | null {
  if (!expireAt) return null;
  const target = new Date(expireAt);
  if (Number.isNaN(target.getTime())) return null;
  const now = new Date();
  const diff = target.getTime() - now.getTime();
  if (diff <= 0) return { text: '已过期', expired: true };
  const days = Math.floor(diff / 86400000);
  const hours = Math.floor((diff % 86400000) / 3600000);
  const minutes = Math.floor((diff % 3600000) / 60000);
  if (days > 0) return { text: `${days}天 ${hours}小时后过期`, expired: false };
  if (hours > 0) return { text: `${hours}小时 ${minutes}分钟后过期`, expired: false };
  return { text: `${minutes}分钟后过期`, expired: false };
}

const controlFocus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-lake focus-visible:ring-offset-2';

function CommentComposer({
  value, onChange, onSubmit, onCancel, targetName, submitting, disabled,
}: {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onCancel?: () => void;
  targetName?: string;
  submitting: boolean;
  disabled?: boolean;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!targetName) return;
    inputRef.current?.focus({ preventScroll: true });
    formRef.current?.scrollIntoView({ block: 'nearest' });
  }, [targetName]);

  return (
    <form
      ref={formRef}
      onSubmit={(event) => {
        event.preventDefault();
        if (!submitting && !disabled && value.trim()) onSubmit();
      }}
      className={`scroll-mb-24 scroll-mt-32 rounded-[12px] border border-line bg-mist/60 p-3 focus-within:border-lake/60 md:scroll-mb-6 ${targetName ? 'mt-2' : ''}`}
    >
      <label className="block text-sm font-medium text-ink">
        <span className="block break-words pb-1.5">{targetName ? `回复 ${targetName}` : '发表评论'}</span>
        <textarea
          ref={inputRef}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={targetName ? '写下你的回复…' : '写下你的评论…'}
          className={`block w-full min-w-0 resize-y rounded-[8px] border border-line bg-paper px-3 py-2 text-base text-ink placeholder:text-ink-muted ${controlFocus}`}
          rows={2}
        />
      </label>
      <div className="mt-2 flex flex-wrap justify-end gap-2">
        {onCancel && (
          <Button type="button" variant="text" size="sm" className="min-h-11 whitespace-nowrap" disabled={submitting} onClick={onCancel}>
            取消
          </Button>
        )}
        <Button type="submit" size="sm" variant="info" className="min-h-11 whitespace-nowrap" loading={submitting} disabled={disabled || !value.trim()}>
          {targetName ? '发送回复' : '发送评论'}
        </Button>
      </div>
    </form>
  );
}

const PostDetailPage: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const commentsHeadingRef = useRef<HTMLHeadingElement>(null);
  const postMenuRef = useRef<HTMLDetailsElement>(null);
  const reportDescriptionRef = useRef<HTMLTextAreaElement>(null);
  const replyTriggerRef = useRef<HTMLButtonElement>(null);
  const { isAuthenticated, user } = useAuthStore();
  const currentSchoolId = useCampusStore((s) => s.currentSchoolId);
  const campusVerified = canWriteInCurrentSchool(user, currentSchoolId);
  const canInteract = isAuthenticated && campusVerified;
  const readOnlyOtherSchool = isAuthenticated && !isRegistrationSchool(user, currentSchoolId);
  const [post, setPost] = useState<Post | null>(null);
  const [comments, setComments] = useState<Comment[]>([]);
  const [loading, setLoading] = useState(true);
  const [postError, setPostError] = useState<string | null>(null);
  const [commentsLoading, setCommentsLoading] = useState(true);
  const [commentsError, setCommentsError] = useState<string | null>(null);
  const [commentText, setCommentText] = useState('');
  const [submitting, setSubmitting] = useState<'comment' | 'reply' | null>(null);
  const [liking, setLiking] = useState(false);
  const [validating, setValidating] = useState(false);
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' | 'warning' | 'info' } | null>(null);
  const [showReportForm, setShowReportForm] = useState(false);
  const [reportType, setReportType] = useState<ReportType>('spam');
  const [reportDescription, setReportDescription] = useState('');
  const [reporting, setReporting] = useState(false);
  // DSC-02.1: 图片轮播
  const [activeImageIndex, setActiveImageIndex] = useState(0);
  // DSC-02.1: 图片加载失败 fallback 记录（key = image_url）
  const [brokenImgUrls, setBrokenImgUrls] = useState<Set<string>>(new Set());
  const handleImgError = (src: string) => {
    setBrokenImgUrls((prev) => (prev.has(src) ? prev : new Set(prev).add(src)));
  };
  // DSC-02.1: 评论回复表单（按 comment.id 维护一个输入框；为 null 表示未在回复任何评论）
  const [replyTarget, setReplyTarget] = useState<Comment | null>(null);
  const [replyText, setReplyText] = useState('');
  // UX-01.2 / UX-01.3: 复制成功反馈态
  const [copiedField, setCopiedField] = useState<'address' | 'link' | null>(null);
  // UX-01.3: 是否支持原生分享
  const canNativeShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';
  // 当前学校 code（用于构造分享 URL 含 school_code）
  const currentSchoolCode = useCampusStore((s) => s.currentSchoolCode);
  const permissionLink = !isAuthenticated
    ? loginLink(location)
    : readOnlyOtherSchool ? '/profile#campus' : '/profile#verification';
  const permissionAction = !isAuthenticated ? '去登录' : readOnlyOtherSchool ? '切换学校' : '去认证';

  const openCommentSection = () => {
    commentsHeadingRef.current?.focus({ preventScroll: true });
    commentsHeadingRef.current?.scrollIntoView({ block: 'start' });
  };

  const startReply = (target: Comment, trigger: HTMLButtonElement) => {
    if (submitting) return;
    if (replyTarget?.id !== target.id) setReplyText('');
    replyTriggerRef.current = trigger;
    setReplyTarget(target);
  };

  const finishReply = () => {
    setReplyTarget(null);
    setReplyText('');
    replyTriggerRef.current?.focus();
  };

  useEffect(() => {
    if (showReportForm) reportDescriptionRef.current?.focus();
  }, [showReportForm]);

  const closeReport = () => {
    setShowReportForm(false);
    postMenuRef.current?.querySelector('summary')?.focus();
  };

  /**
   * 加载帖子详情。
   *
   * @param skipViewCount 是否跳过增加浏览量（用户在详情页内操作时不应重复 +1）
   * @param silent 是否静默刷新（为 true 时不切换 loading 状态，
   *               避免点击证实/证伪后 setLoading(true) 触发 Early Return
   *               导致整页骨架屏「闪一下」——用户感知为页面重新加载）
   */
  const loadPost = async (skipViewCount = false, silent = false) => {
    try {
      if (!silent) setLoading(true);
      setPostError(null);
      const response = await postsApi.getPost(Number(id), !skipViewCount);
      setPost(response as Post);
    } catch (err: unknown) {
      logger.error('加载帖子失败:', err);
      const e = err as { response?: { data?: { detail?: string } } };
      if (!silent) setPostError(e?.response?.data?.detail || '加载帖子失败');
    } finally {
      if (!silent) setLoading(false);
    }
  };

  const loadComments = async (silent = false) => {
    try {
      if (!silent) setCommentsLoading(true);
      setCommentsError(null);
      const response = await commentsApi.getComments(Number(id));
      setComments(response.items || []);
    } catch (err: unknown) {
      logger.error('加载评论失败:', err);
      const e = err as { response?: { data?: { detail?: string } } };
      setCommentsError(e?.response?.data?.detail || '加载评论失败');
    } finally {
      if (!silent) setCommentsLoading(false);
    }
  };

  // DSC-02.1: 评论接口本身不要求登录（公开可见），游客也可调用
  // 验证统计 / 问题报告列表 已聚合在 post.governance 中（postsApi.getPost 返回），无需单独请求
  useEffect(() => {
    if (id) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      void loadPost();
      void loadComments();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  // DSC-02.1: 从 post.governance 取聚合数据（游客/登录用户均可读，无需额外请求）
  const governance: GovernanceSummary | null = post?.governance ?? null;
  const userValidationType = governance?.user_validation_type ?? null;
  const totalValidations = governance?.total_validation_count ?? 0;
  const confirmCount = governance?.confirmation_count ?? 0;
  const refuteCount = governance?.refutation_count ?? 0;
  const confirmPercent = totalValidations > 0 ? Math.round((confirmCount / totalValidations) * 100) : 0;
  const refutePercent = totalValidations > 0 ? Math.round((refuteCount / totalValidations) * 100) : 0;

  const expireCountdown = useMemo(() => formatExpireCountdown(post?.expire_at), [post?.expire_at]);

  const handleValidate = async (type: ValidationType) => {
    if (!canInteract || validating) return;
    const current = userValidationType;
    setValidating(true);
    try {
      await interactionsApi.validatePost(Number(id), type);
      if (current === type) {
        setToast({ message: '已取消验证', type: 'info' });
      } else if (current) {
        setToast({ message: '已切换验证', type: 'success' });
      } else {
        setToast({ message: '验证已提交', type: 'success' });
      }
      await loadPost(true, true);
    } catch {
      setToast({ message: '验证失败，请重试', type: 'error' });
    } finally {
      setValidating(false);
    }
  };

  const handleLike = async () => {
    if (!canInteract || liking) return;
    setLiking(true);
    try {
      const resp = await interactionsApi.likePost(Number(id));
      setPost((prev) => (prev ? {
        ...prev,
        like_count: resp.like_count,
        is_liked: resp.is_liked,
      } : prev));
      setToast({ message: resp.is_liked ? '点赞成功' : '已取消点赞', type: 'success' });
    } catch {
      setToast({ message: '操作失败，请重试', type: 'error' });
    } finally {
      setLiking(false);
    }
  };

  const handleComment = async () => {
    if (!canInteract || submitting) return;
    if (!commentText.trim()) {
      setToast({ message: '请输入评论内容', type: 'warning' });
      return;
    }
    try {
      setSubmitting('comment');
      await commentsApi.createComment(Number(id), commentText);
      setCommentText('');
      void loadComments(true);
      setPost((prev) => (prev ? { ...prev, comment_count: prev.comment_count + 1 } : prev));
      setToast({ message: '评论成功', type: 'success' });
    } catch {
      setToast({ message: '评论发送失败，请重试', type: 'error' });
    } finally {
      setSubmitting(null);
    }
  };

  // DSC-02.1: 回复评论（嵌套回复，统一挂在父评论下）
  const handleReply = async (parent: Comment) => {
    if (!canInteract || submitting) return;
    if (!replyText.trim()) {
      setToast({ message: '请输入回复内容', type: 'warning' });
      return;
    }
    try {
      setSubmitting('reply');
      await commentsApi.createComment(
        Number(id),
        replyText,
        parent.parent_id ?? parent.id, // 已是子评论时仍挂在同一顶级父评论下
        parent.user_id ?? undefined // 被回复者：匿名评论没有可回复的用户 ID
      );
      finishReply();
      void loadComments(true);
      setPost((prev) => (prev ? { ...prev, comment_count: prev.comment_count + 1 } : prev));
      setToast({ message: '回复成功', type: 'success' });
    } catch {
      setToast({ message: '回复发送失败，请重试', type: 'error' });
    } finally {
      setSubmitting(null);
    }
  };

  const handleReport = async () => {
    if (!canInteract || reporting) return;
    if (!reportDescription.trim()) {
      setToast({ message: '请填写举报描述', type: 'warning' });
      return;
    }
    try {
      setReporting(true);
      await interactionsApi.reportPost(Number(id), reportType, reportDescription.trim());
      setToast({ message: '举报已提交，管理员将尽快处理', type: 'success' });
      closeReport();
      setReportDescription('');
      setReportType('spam');
    } catch (error: unknown) {
      const err = error as { response?: { data?: { detail?: string } } };
      const msg = err?.response?.data?.detail || '举报失败，请稍后重试';
      setToast({ message: msg, type: 'error' });
    } finally {
      setReporting(false);
    }
  };

  // ============ UX-01.2 / UX-01.3: 复制地址 / 深链接 / 原生分享 ============

  // UX-01.2: 复制地点名称（带建筑物/楼层信息）到剪贴板
  const handleCopyAddress = async () => {
    if (!post?.location) {
      setToast({ message: '该帖子未关联地点', type: 'warning' });
      return;
    }
    const parts: string[] = [post.location.name];
    if (post.location.building) parts.push(post.location.building);
    if (post.location.floor) parts.push(`${post.location.floor} 层`);
    const text = parts.join(' · ');
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField('address');
      setToast({ message: '地点已复制到剪贴板', type: 'success' });
      setTimeout(() => setCopiedField(null), 2000);
    } catch {
      setToast({ message: '复制失败，请手动选择文本复制', type: 'error' });
    }
  };

  // UX-01.2 / UX-01.3: 构造含 school_code + post_id 的深链接（用于分享与复制）
  const buildShareUrl = () => {
    if (!post) return '';
    const schoolCode = currentSchoolCode ?? 'default';
    const base = window.location.origin;
    return `${base}/posts/${post.id}?school=${encodeURIComponent(schoolCode)}`;
  };

  // UX-01.2: 复制深链接
  const handleCopyLink = async () => {
    const url = buildShareUrl();
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedField('link');
      setToast({ message: '深链接已复制，可粘贴到其他应用', type: 'success' });
      setTimeout(() => setCopiedField(null), 2000);
    } catch {
      setToast({ message: '复制失败，请手动复制地址栏', type: 'error' });
    }
  };

  // UX-01.3: 系统原生分享（canShare 检测通过后调用），失败回退复制链接
  const handleNativeShare = async () => {
    const url = buildShareUrl();
    if (!url || !post) return;
    const shareData: ShareData = {
      title: post.title,
      text: post.content.slice(0, 80) + (post.content.length > 80 ? '…' : ''),
      url,
    };
    try {
      if (canNativeShare && typeof navigator.share === 'function') {
        const canShareResult = (navigator as Navigator & { canShare?: (data?: ShareData) => boolean }).canShare?.(shareData);
        if (canShareResult === false) {
          // 浏览器判定不可分享此数据：回退复制链接
          await handleCopyLink();
          return;
        }
        await navigator.share(shareData);
        setToast({ message: '已通过系统分享', type: 'success' });
      } else {
        // 不支持原生分享：回退复制链接
        await handleCopyLink();
      }
    } catch (err: unknown) {
      const e = err as { name?: string };
      // 用户主动取消分享不提示错误
      if (e?.name === 'AbortError') return;
      // 其他错误回退复制链接
      await handleCopyLink();
    }
  };

  if (loading) {
    return (
      <div className="max-w-2xl mx-auto py-16">
        <div className="bg-paper border border-line/60 rounded-[16px]">
          <LoadingState title="正在加载校园信息" />
        </div>
      </div>
    );
  }

  if (postError) {
    return (
      <div className="max-w-2xl mx-auto py-16">
        <div className="bg-paper border border-line/60 rounded-[16px]">
          <ErrorState description={postError} onRetry={() => void loadPost()} />
        </div>
      </div>
    );
  }

  if (!post) {
    return (
      <div className="max-w-2xl mx-auto py-16">
        <EmptyState
          title="这条信息不存在或已失效"
          description="可能已被发布者删除，或链接有误。"
        />
      </div>
    );
  }

  // DSC-02.1: 图片轮播
  const images = post.images ?? [];
  const activeImage = images[activeImageIndex];
  const validityStatus = governance?.validity_status;
  const renderReplyActions = (target: Comment) => {
    if (!canInteract) return null;
    const isOpen = replyTarget?.id === target.id;

    return (
      <>
        <button
          type="button"
          aria-expanded={isOpen}
          className={`inline-flex min-h-11 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-lake hover:bg-paper-hover ${controlFocus}`}
          onClick={(event) => startReply(target, event.currentTarget)}
        >
          <CornerDownRight size={13} aria-hidden="true" />
          回复
        </button>
        {isOpen && (
          <CommentComposer
            targetName={target.author?.nickname || '匿名用户'}
            value={replyText}
            onChange={setReplyText}
            onSubmit={() => void handleReply(target)}
            onCancel={finishReply}
            submitting={submitting === 'reply'}
            disabled={submitting === 'comment'}
          />
        )}
      </>
    );
  };

  return (
    <div className="mx-auto max-w-3xl py-3 sm:py-4">
      <button
        onClick={() => returnToPosts(navigate, new URLSearchParams(location.search).get('school') ?? currentSchoolCode)}
        className={`mb-2 inline-flex min-h-10 items-center gap-1 rounded-md px-1.5 text-sm text-ink-muted hover:text-lake ${controlFocus}`}
      >
        <ArrowLeft size={16} /> 返回
      </button>

      {/* 长卷主容器 */}
      <article className="overflow-hidden rounded-[16px] border border-line bg-paper">
        {/* 标题区 */}
        <header className="px-4 pb-3 pt-4 sm:px-6 sm:pt-5">
          <div className="flex items-center gap-2 mb-3 flex-wrap">
            <Badge>{post.category?.name || '未分类'}</Badge>
            {post.status && <PostStatusBadge status={post.status} />}
            {post.lost_type && LOST_TYPE_LABELS[post.lost_type] && (
              <Badge variant="warning">{LOST_TYPE_LABELS[post.lost_type]}</Badge>
            )}
            <span className="text-xs text-ink-muted flex items-center gap-1 ml-auto">
              <Clock size={12} />
              {formatDate(post.created_at)}
            </span>
          </div>

          <h1 className="font-display font-bold text-[24px] md:text-[28px] leading-[1.3] text-ink mb-4">
            {post.title}
          </h1>

          <div className="flex items-center gap-3">
            <Avatar
              src={post.author?.avatar_url}
              fallback={post.author?.nickname?.[0] || '?'}
              size="sm"
            />
            <div className="flex-1 min-w-0">
              <div className="text-sm font-medium text-ink flex items-center gap-1.5">
                {post.author?.nickname || '匿名用户'}
                {post.author?.is_verified && <VerifiedBadge />}
                {post.is_anonymous && (
                  <span className="bg-neutral-100 text-neutral-500 text-[10px] px-2 py-0.5 rounded-full border border-neutral-200">
                    匿名
                  </span>
                )}
              </div>
              {post.location && (
                <div className="flex flex-wrap items-center gap-x-2 text-xs text-ink-muted">
                  <Link
                    to={`/locations/${post.location.id}`}
                    className={`inline-flex min-h-9 min-w-0 items-center gap-1 rounded-md text-lake hover:underline ${controlFocus}`}
                  >
                    <MapPin size={13} className="shrink-0" aria-hidden="true" />
                    <span className="break-words">{post.location.name}</span>
                  </Link>
                  <Button type="button" variant="text" size="sm" className="!px-2 whitespace-nowrap" onClick={handleCopyAddress}
                    icon={copiedField === 'address' ? <Check size={13} /> : <Copy size={13} />}>
                    {copiedField === 'address' ? '地址已复制' : '复制地址'}
                  </Button>
                </div>
              )}
            </div>
          </div>
        </header>

        {/* DSC-02.1: 元信息条：有效期倒计时 + 活动时间 + 联系方式 */}
        <div className="space-y-2 px-4 pb-1 pt-2 sm:px-6">
          {expireCountdown && (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
              <Clock size={14} className={expireCountdown.expired ? 'text-ink-muted' : 'text-[#b89230]'} />
              <span className="text-ink-muted">有效期：</span>
              <span className={`font-medium ${expireCountdown.expired ? 'text-ink-muted' : 'text-[#b89230]'}`}>
                {expireCountdown.text}
              </span>
              {post.expire_at && (
                <span className="text-xs text-ink-muted font-data">
                  （{formatDateTime(post.expire_at)}）
                </span>
              )}
            </div>
          )}
          {/* DSC-02.1: 联系方式仅登录用户可见（后端对游客返回 null） */}
          {post.contact_info && (
            <div className="flex items-center gap-2 text-sm">
              <Phone size={14} className="text-grass" />
              <span className="text-ink-muted">联系方式：</span>
              <span className="font-data text-ink break-all">{post.contact_info}</span>
            </div>
          )}
        </div>

        {/* 正文内容 */}
        <div className="px-4 pb-4 pt-2 sm:px-6">
          <p className="whitespace-pre-wrap break-words text-[15px] leading-[1.8] text-ink">{post.content}</p>
        </div>

        {/* DSC-02.1: 图片轮播 */}
        {images.length > 0 && (
          <>
            <div className="px-4 pb-4 sm:px-6">
              <div className="relative rounded-[12px] overflow-hidden border border-line/60 bg-paper-hover">
                <div className="flex min-h-16 items-center justify-center bg-mist">
                  {activeImage && !brokenImgUrls.has(activeImage.image_url) ? (
                    <a href={activeImage.image_url} target="_blank" rel="noreferrer" className="flex w-full justify-center" aria-label={`打开第 ${activeImageIndex + 1} 张原图`}>
                      <img
                        key={activeImage.id}
                        src={activeImage.image_url}
                        alt={`${post.title} 图片 ${activeImageIndex + 1}`}
                        loading="lazy"
                        onError={() => handleImgError(activeImage.image_url)}
                        className="max-h-[65dvh] max-w-full object-contain"
                      />
                    </a>
                  ) : (
                    <ImageIcon size={40} className="text-ink-muted" />
                  )}
                </div>
                {images.length > 1 && (
                  <>
                    <button
                      type="button"
                      onClick={() => setActiveImageIndex((idx) => (idx - 1 + images.length) % images.length)}
                      className="absolute left-2 top-1/2 -translate-y-1/2 p-2 rounded-full bg-paper/80 border border-line/60 text-ink hover:bg-paper transition-colors"
                      aria-label="上一张"
                    >
                      <ChevronLeft size={16} />
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveImageIndex((idx) => (idx + 1) % images.length)}
                      className="absolute right-2 top-1/2 -translate-y-1/2 p-2 rounded-full bg-paper/80 border border-line/60 text-ink hover:bg-paper transition-colors"
                      aria-label="下一张"
                    >
                      <ChevronRight size={16} />
                    </button>
                    <div className="absolute bottom-2 left-1/2 -translate-x-1/2 px-2.5 py-1 rounded-full bg-ink/60 text-paper text-xs font-data">
                      {activeImageIndex + 1} / {images.length}
                    </div>
                  </>
                )}
              </div>
              {images.length > 1 && (
                <div className="flex gap-2 mt-3 overflow-x-auto pb-1">
                  {images.map((img, idx) => {
                    const thumbSrc = img.thumbnail_url || img.image_url;
                    const broken = brokenImgUrls.has(img.image_url) || brokenImgUrls.has(thumbSrc);
                    return (
                      <button
                        key={img.id}
                        type="button"
                        onClick={() => setActiveImageIndex(idx)}
                        className={`flex-shrink-0 w-16 h-16 rounded-[8px] overflow-hidden border-2 transition-all bg-mist ${
                          idx === activeImageIndex ? 'border-lake' : 'border-line/40 hover:border-line'
                        }`}
                        aria-label={`查看第 ${idx + 1} 张图片`}
                        aria-pressed={idx === activeImageIndex}
                      >
                        {broken ? (
                          <div className="w-full h-full flex items-center justify-center">
                            <ImageIcon size={20} className="text-ink-muted" />
                          </div>
                        ) : (
                          <img
                            src={thumbSrc}
                            alt=""
                            loading="lazy"
                            onError={() => handleImgError(thumbSrc)}
                            className="w-full h-full object-cover"
                          />
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </>
        )}

        <div className="flex flex-wrap items-center gap-x-1 gap-y-1 border-t border-line px-3 py-2 text-sm sm:px-5">
          <span className="inline-flex min-h-11 items-center gap-1.5 px-2 text-xs text-ink-muted">
            <Eye size={15} aria-hidden="true" />
            <span className="font-data">{post.view_count || 0}</span>
            <span className="sr-only">次浏览</span>
          </span>
          {canInteract ? (
            <Button type="button" variant="text" size="sm" className={`min-h-11 !px-2 whitespace-nowrap ${post.is_liked ? '!text-lamp' : ''}`}
              onClick={handleLike} disabled={liking} aria-pressed={Boolean(post.is_liked)}
              icon={<Heart size={15} fill={post.is_liked ? 'currentColor' : 'none'} aria-hidden="true" />}>
              {post.is_liked ? '已点赞' : '点赞'} <span className="font-data">{post.like_count || 0}</span>
            </Button>
          ) : (
            <span className="inline-flex min-h-11 items-center gap-1.5 px-2 text-xs text-ink-muted">
              <Heart size={15} aria-hidden="true" />
              <span className="font-data">{post.like_count || 0}</span>
              <span className="sr-only">次点赞</span>
            </span>
          )}
          <Button type="button" variant="text" size="sm" className="min-h-11 !px-2 whitespace-nowrap"
            onClick={openCommentSection} icon={<MessageCircle size={15} aria-hidden="true" />}>
            评论 <span className="font-data">{post.comment_count || 0}</span>
          </Button>
          <div className="ml-auto flex items-center gap-1">
            <Button type="button" variant="text" size="sm" className="min-h-11 !px-2 whitespace-nowrap" onClick={handleNativeShare}
              icon={copiedField === 'link' ? <Check size={15} /> : canNativeShare ? <Share2 size={15} /> : <Link2 size={15} />}>
              {copiedField === 'link' ? '链接已复制' : canNativeShare ? '分享' : '复制链接'}
            </Button>
            {canInteract && (
              <details
                ref={postMenuRef}
                className="relative"
                onBlur={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
                }}
                onKeyDown={(event) => {
                  if (event.key !== 'Escape' || !event.currentTarget.open) return;
                  event.currentTarget.open = false;
                  event.currentTarget.querySelector('summary')?.focus();
                }}
              >
                <summary aria-label="更多操作" className={`grid h-11 w-11 cursor-pointer list-none place-items-center rounded-lg text-ink-sub hover:bg-paper-hover [&::-webkit-details-marker]:hidden ${controlFocus}`}>
                  <MoreHorizontal size={18} aria-hidden="true" />
                </summary>
                <div className="absolute right-0 top-full z-10 min-w-28 rounded-[10px] border border-line bg-paper p-1 shadow-sm">
                  <Button type="button" variant="text" size="sm" className="min-h-11 w-full whitespace-nowrap" icon={<Flag size={14} />}
                    onClick={() => {
                      if (postMenuRef.current) postMenuRef.current.open = false;
                      setShowReportForm(true);
                    }}>
                    举报
                  </Button>
                </div>
              </details>
            )}
          </div>
        </div>

        <section aria-labelledby="post-validation-heading" className="border-t border-line bg-mist/45 px-4 py-4 sm:px-6">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <h2 id="post-validation-heading" className="flex items-center gap-1.5 text-sm font-semibold text-ink">
              <ShieldCheck size={16} className="text-lake" aria-hidden="true" /> 协同验证
            </h2>
            <div className="flex items-center gap-2 text-xs text-ink-muted">
              <span className="font-data">{totalValidations} 人参与</span>
              {validityStatus === 'valid' && <Badge variant="success">有效</Badge>}
              {validityStatus === 'invalid' && <Badge variant="danger">无效</Badge>}
              {validityStatus === 'uncertain' && <Badge variant="warning">待定</Badge>}
            </div>
          </div>
          {totalValidations > 0 ? (
            <div className="mb-2 mt-3">
              <div aria-hidden="true" className="flex h-1.5 overflow-hidden rounded-full bg-line">
                <div className="h-full bg-grass" style={{ width: `${confirmPercent}%` }} />
                <div className="h-full bg-danger" style={{ width: `${refutePercent}%` }} />
              </div>
              <div className="mt-2 flex justify-between text-xs font-medium">
                <span className="text-grass">证实 <span className="font-data">{confirmCount}</span></span>
                <span className="text-danger">证伪 <span className="font-data">{refuteCount}</span></span>
              </div>
            </div>
          ) : (
            <p className="mt-2 text-xs text-ink-muted">还没有人验证这条信息。</p>
          )}
          {canInteract && (
            <div className="mt-3 flex flex-wrap items-center gap-2" aria-label="我的验证">
              {VALIDATION_OPTIONS.map((opt) => {
                const isActive = userValidationType === opt.type;
                return (
                  <button
                    key={opt.type}
                    type="button"
                    aria-pressed={isActive}
                    disabled={validating}
                    onClick={() => void handleValidate(opt.type)}
                    className={`inline-flex min-h-11 items-center gap-1.5 whitespace-nowrap rounded-[9px] border px-3 text-xs font-medium transition-colors disabled:opacity-60 ${controlFocus} ${
                      isActive ? opt.activeClass : `border-line bg-paper ${opt.color} hover:bg-paper-hover`
                    }`}
                  >
                    {opt.icon}
                    {isActive ? opt.activeLabel : opt.label}
                  </button>
                );
              })}
              {(userValidationType || validating) && <span className="text-xs text-ink-muted">{validating ? '正在更新…' : '再次点击可取消'}</span>}
            </div>
          )}
        </section>

        {/* 举报表单 */}
        {showReportForm && canInteract && (
          <div className="m-4 rounded-[12px] border border-line bg-paper-hover p-4 sm:mx-6" onKeyDown={(event) => { if (event.key === 'Escape' && !reporting) closeReport(); }}>
            <div className="flex items-center justify-between mb-3">
              <h3 className="font-display font-bold text-sm text-lake">举报这条信息</h3>
              <button
                onClick={closeReport}
                disabled={reporting}
                className="text-ink-muted hover:text-ink transition-colors"
                aria-label="关闭举报表单"
              >
                <X size={16} />
              </button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="block text-xs text-ink-muted mb-1.5">举报类型</label>
                <div className="flex flex-wrap gap-2">
                  {REPORT_OPTIONS.map(opt => (
                    <button
                      key={opt.value}
                      type="button"
                      aria-pressed={reportType === opt.value}
                      onClick={() => setReportType(opt.value)}
                      className={`px-3 py-1.5 rounded-[10px] text-xs font-medium border transition-all ${
                        reportType === opt.value
                          ? 'bg-lake text-white border-lake'
                          : 'bg-paper border-line text-ink-sub hover:bg-paper-hover'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label htmlFor="report-description" className="mb-1.5 block text-xs text-ink-muted">举报描述</label>
                <textarea
                  id="report-description"
                  ref={reportDescriptionRef}
                  value={reportDescription}
                  onChange={(e) => setReportDescription(e.target.value)}
                  placeholder="请详细描述举报原因..."
                  className="w-full px-3 py-2 text-sm bg-paper border border-line rounded-[10px] resize-none focus:outline-none focus:border-lake transition-colors"
                  rows={3}
                  maxLength={500}
                />
              </div>
              <div className="flex justify-end gap-2">
                <Button
                  variant="text"
                  size="sm"
                  onClick={closeReport}
                  disabled={reporting}
                >
                  取消
                </Button>
                <Button
                  variant="danger"
                  size="sm"
                  onClick={handleReport}
                  loading={reporting}
                  disabled={!reportDescription.trim()}
                >
                  提交举报
                </Button>
              </div>
            </div>
          </div>
        )}
      </article>

      <section aria-labelledby="post-comments-heading" className="mt-4 rounded-[16px] border border-line bg-paper">
        <div className="px-4 pb-3 pt-4 sm:px-6">
          <h2
            id="post-comments-heading"
            ref={commentsHeadingRef}
            tabIndex={-1}
            className={`scroll-mt-32 rounded-md font-display text-lg font-bold text-lake ${controlFocus}`}
          >
            评论 <span className="ml-1 font-data text-sm text-ink-muted">{post.comment_count ?? comments.length}</span>
          </h2>
        </div>

        <div className="px-4 pb-4 sm:px-6">
          {canInteract ? (
            <CommentComposer
              value={commentText}
              onChange={setCommentText}
              onSubmit={() => void handleComment()}
              submitting={submitting === 'comment'}
              disabled={submitting === 'reply'}
            />
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-[12px] border border-line bg-mist/60 px-3 py-2">
              <p className="flex min-w-0 flex-1 basis-36 items-start gap-2 text-xs leading-relaxed text-ink-sub">
                <ShieldCheck size={16} className="mt-0.5 shrink-0 text-lake" aria-hidden="true" />
                {readOnlyOtherSchool
                  ? '当前学校仅可浏览。切回注册学校后可评论、点赞与验证。'
                  : isAuthenticated
                    ? '完成学校认证后可评论、点赞与验证。'
                    : '登录并完成学校认证后可评论、点赞与验证。'}
              </p>
              <Link to={permissionLink} className={`inline-flex min-h-11 items-center rounded-md px-2 text-sm font-medium text-lake hover:underline ${controlFocus}`}>
                {permissionAction}
              </Link>
            </div>
          )}
        </div>

        <div className="border-t border-ink-divider">
          {commentsLoading ? (
            <LoadingState title="正在加载评论" compact />
          ) : commentsError ? (
            <ErrorState
              title="评论暂时无法加载"
              description={commentsError}
              onRetry={() => void loadComments()}
              compact
            />
          ) : comments.length === 0 ? (
            <EmptyState
              title="还没有评论"
              description="留下第一条回应，补充这条校园信息。"
              icon={<MessageCircle size={20} />}
              compact
            />
          ) : (
            <div>
              {comments.map((comment, idx) => (
                <div
                  key={comment.id}
                  className={`px-4 py-4 sm:px-6 ${idx > 0 ? 'border-t border-ink-divider/60' : ''}`}
                >
                  {/* 顶级评论 */}
                  <div className="flex gap-3">
                    <Avatar
                      src={comment.author?.avatar_url}
                      fallback={comment.author?.nickname?.[0] || '?'}
                      size="sm"
                      className="flex-shrink-0"
                    />
                    <div className="flex-1 min-w-0">
                      <div className="mb-1 flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="font-medium text-ink text-sm flex items-center gap-1">
                          {comment.author?.nickname || '匿名用户'}
                          {comment.author?.is_verified && <VerifiedBadge />}
                          {comment.is_anonymous && (
                            <span className="bg-neutral-100 text-neutral-500 text-[10px] px-2 py-0.5 rounded-full border border-neutral-200">
                              匿名
                            </span>
                          )}
                        </span>
                        <span className="text-xs text-ink-muted font-data">
                          {formatDate(comment.created_at)}
                        </span>
                      </div>
                      <p className="whitespace-pre-wrap break-words text-ink text-[14px] leading-[1.7]">{comment.content}</p>
                      {renderReplyActions(comment)}

                      {/* 嵌套回复列表 */}
                      {comment.replies && comment.replies.length > 0 && (
                        <div className="mt-3 space-y-3 pl-3 border-l-2 border-line/40">
                          {comment.replies.map(reply => (
                            <div key={reply.id} className="flex gap-2.5">
                              <Avatar
                                src={reply.author?.avatar_url}
                                fallback={reply.author?.nickname?.[0] || '?'}
                                size="sm"
                                className="flex-shrink-0"
                              />
                              <div className="flex-1 min-w-0">
                                <div className="flex items-center gap-2 mb-0.5 flex-wrap">
                                  <span className="font-medium text-ink text-[13px] flex items-center gap-1">
                                    {reply.author?.nickname || '匿名用户'}
                                    {reply.author?.is_verified && <VerifiedBadge />}
                                    {reply.is_anonymous && (
                                      <span className="bg-neutral-100 text-neutral-500 text-[10px] px-2 py-0.5 rounded-full border border-neutral-200">
                                        匿名
                                      </span>
                                    )}
                                  </span>
                                  {reply.reply_to_user && reply.reply_to_user.id !== reply.user_id && (
                                    <span className="text-xs text-ink-muted">
                                      回复 <span className="text-lake">@{reply.reply_to_user.nickname}</span>
                                    </span>
                                  )}
                                  <span className="text-xs text-ink-muted font-data ml-auto">
                                    {formatDate(reply.created_at)}
                                  </span>
                                </div>
                                <p className="whitespace-pre-wrap break-words text-ink text-[13px] leading-[1.6]">{reply.content}</p>
                                {renderReplyActions(reply)}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      {toast && (
        <Toast
          message={toast.message}
          type={toast.type}
          onClose={() => setToast(null)}
        />
      )}
    </div>
  );
};

export default PostDetailPage;
