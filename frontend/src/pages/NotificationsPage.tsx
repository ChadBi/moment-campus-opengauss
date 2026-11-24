import React, { useCallback, useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuthStore } from '../store/useAuthStore';
import { notificationsApi } from '../services/notifications';
import type { Notification } from '../types';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { EmptyState, ErrorState, LoadingState } from '../components/state';
import { Toast } from '../components/ui/Toast';
import { Bell, Check, CheckCheck, LogIn } from 'lucide-react';
import { logger } from '../utils/logger';
import { formatRelativeTime } from '../utils/date';
import { loginLink } from '../utils/returnNavigation';

const NotificationsPage: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { isAuthenticated } = useAuthStore();
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' | 'warning' | 'info' } | null>(null);

  // FND-01.4: 函数声明移到 useEffect 之前，避免 access-before-declaration
  const loadNotifications = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const response = await notificationsApi.getNotifications();
      setNotifications(response.items as Notification[]);
    } catch (err: unknown) {
      logger.error('加载通知失败:', err);
      const e = err as { response?: { data?: { detail?: string } } };
      setError(e?.response?.data?.detail || '加载通知失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isAuthenticated) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadNotifications();
  }, [isAuthenticated, loadNotifications]);

  if (!isAuthenticated) {
    return (
      <div className="mx-auto max-w-3xl py-3 sm:py-4">
        <header className="mb-5 px-1">
          <h1 className="font-display font-bold text-[24px] tracking-wide text-lake leading-tight">通知</h1>
          <p className="text-ink-muted text-sm mt-1">登录后查看通知消息</p>
        </header>
        <div className="bg-paper rounded-[16px] border border-line/60 p-10 text-center shadow-sm">
          <div className="w-20 h-20 mx-auto rounded-[16px] bg-mist grid place-items-center mb-5">
            <Bell size={40} className="text-lake" />
          </div>
          <h3 className="text-lg font-display font-bold text-ink mb-2">登录后查看通知消息</h3>
          <p className="text-ink-sub text-sm mb-6">登录账号，及时接收评论、点赞与系统通知</p>
          <Button
            variant="primary"
            icon={<LogIn size={16} />}
            onClick={() => navigate(loginLink(location))}
          >
            去登录
          </Button>
        </div>
      </div>
    );
  }

  const handleMarkAsRead = async (id: number) => {
    try {
      await notificationsApi.markAsRead(id);
      void loadNotifications();
      setToast({ message: '已标记为已读', type: 'success' });
    } catch {
      setToast({ message: '操作失败', type: 'error' });
    }
  };

  const handleMarkAllAsRead = async () => {
    try {
      await notificationsApi.markAllAsRead();
      void loadNotifications();
      setToast({ message: '已全部标记为已读', type: 'success' });
    } catch {
      setToast({ message: '操作失败', type: 'error' });
    }
  };

  const formatDate = (dateString: string) => formatRelativeTime(dateString);
  // P3-003: formatDate 已抽取到 utils/date，这里保留别名避免大范围改名

  const getNotificationIcon = (type: string) => {
    switch (type) {
      case 'comment':
        return '💬';
      case 'like':
        return '❤️';
      case 'system':
        return '🔔';
      case 'audit':
        return '📋';
      default:
        return '📩';
    }
  };

  const unreadCount = notifications.filter(n => !n.is_read).length;

  return (
    <div className="mx-auto max-w-3xl py-3 sm:py-4">
      <header className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display font-bold text-[24px] tracking-wide text-lake leading-tight">通知</h1>
          <p className="text-ink-muted text-sm mt-1">
            {unreadCount > 0 ? `${unreadCount} 条未读通知` : '暂无未读通知'}
          </p>
        </div>
        {unreadCount > 0 && (
          <Button
            variant="secondary"
            size="sm"
            onClick={handleMarkAllAsRead}
            icon={<CheckCheck size={14} />}
          >
            全部已读
          </Button>
        )}
      </header>

      {loading ? (
        <div className="bg-paper rounded-[16px] border border-line/60">
          <LoadingState title="正在加载通知" />
        </div>
      ) : error ? (
        <div className="bg-paper rounded-[16px] border border-line/60">
          <ErrorState description={error} onRetry={() => void loadNotifications()} />
        </div>
      ) : notifications.length === 0 ? (
        <div className="bg-paper rounded-[16px] border border-line/60 shadow-sm">
          <EmptyState
            title="暂无通知"
            description="新的评论、点赞与系统消息会在这里出现。"
            icon={<Bell size={24} />}
          />
        </div>
      ) : (
        <div className="bg-paper rounded-[16px] border border-line/60 shadow-sm overflow-hidden">
          {notifications.map((notification, idx) => {
            const postPath = notification.target_type === 'post' && notification.target_id
              ? `/posts/${notification.target_id}`
              : null;
            return (
              <div
                key={notification.id}
                className={`relative px-3.5 py-3.5 transition-colors sm:px-5 ${
                  idx > 0 ? 'border-t border-ink-divider/60' : ''
                } ${postPath ? 'hover:bg-paper-hover' : ''} ${!notification.is_read ? 'bg-lake/[0.02]' : ''}`}
              >
                {!notification.is_read && (
                  <span className="absolute left-0 top-0 bottom-0 w-1 bg-lake" />
                )}
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-[10px] bg-mist grid place-items-center text-lg flex-shrink-0">
                    {getNotificationIcon(notification.type)}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between mb-1 gap-2">
                      <h3 className="font-semibold text-ink text-sm truncate">
                        {postPath ? (
                          <Link
                            to={postPath}
                            className="rounded-sm hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-lake after:absolute after:inset-0"
                            onClick={() => { if (!notification.is_read) void handleMarkAsRead(notification.id); }}
                          >
                            {notification.title}
                          </Link>
                        ) : notification.title}
                      </h3>
                      {!notification.is_read && (
                        <Badge variant="info">未读</Badge>
                      )}
                    </div>
                    <p className="text-ink-sub text-[14px] mb-2 leading-[1.6]">
                      {notification.content}
                    </p>
                    <div className="flex items-center justify-between">
                      <span className="text-xs text-ink-muted font-data">
                        {formatDate(notification.created_at)}
                      </span>
                      {!notification.is_read && (
                        <Button
                          variant="text"
                          size="sm"
                          className="relative z-10"
                          onClick={() => void handleMarkAsRead(notification.id)}
                          icon={<Check size={13} />}
                        >
                          标记已读
                        </Button>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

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

export default NotificationsPage;
