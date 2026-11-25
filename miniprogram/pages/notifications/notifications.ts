import { formatDate } from '../../utils/format'
import { listNotifications, markAsRead, markAllAsRead, getUnreadCount } from '../../services/notifications'
import { guardPageLogin } from '../../utils/auth-guard'
import { authStore } from '../../store/auth'

const TYPE_TABS = [
  { key: 'all', label: '全部' },
  { key: 'comment', label: '评论' },
  { key: 'like', label: '点赞' },
  { key: 'validation', label: '验证' },
  { key: 'report', label: '举报' },
  { key: 'system', label: '系统' },
]

const TYPE_LABELS: Record<string, string> = {
  comment: '评论',
  like: '点赞',
  validation: '验证',
  report: '举报',
  system: '系统',
}

const TYPE_ICONS: Record<string, string> = {
  comment: 'message-circle',
  like: 'heart',
  validation: 'check-circle',
  report: 'alert-circle',
  system: 'bell',
}

Page({
  data: {
    typeTabs: TYPE_TABS,
    activeType: 'all',
    unreadOnly: false,
    expandedId: 0,

    notifications: [] as any[],
    page: 1,
    pageSize: 20,
    hasMore: true,
    loading: false,
    loadingMore: false,
    loadError: '',

    unreadCount: 0,
    markingAllRead: false,
  },

  onLoad() {
    // 游客访问通知页时引导登录（Task 6）
    if (!guardPageLogin('请先登录后查看通知')) {
      return
    }
    this.refreshNotifications()
  },

  onShow() {
    if (!authStore.getState().isLoggedIn) return
    this.loadUnreadCount()
    // 登录跳转与页面生命周期可能交错：若 onLoad 在登录态写入前执行，
    // 这里只刷新未读数会留下空列表。首次展示且尚未推进分页时补加载列表。
    if (this.data.page === 1 && this.data.notifications.length === 0 && !this.data.loading) {
      this.refreshNotifications()
    }
  },

  // ============== 通知列表 ==============
  async refreshNotifications() {
    this.setData({ page: 1, hasMore: true, notifications: [], expandedId: 0 })
    await this.loadNotifications(true)
  },

  async loadNotifications(reset = false) {
    if (!reset && (this.data.loading || this.data.loadingMore)) return
    const requestVersion = ((this as any)._notificationRequest || 0) + 1
    ;(this as any)._notificationRequest = requestVersion
    const isFirstPage = this.data.page === 1
    this.setData({ loading: isFirstPage, loadingMore: !isFirstPage, loadError: '' })
    try {
      const { activeType, page, pageSize, unreadOnly } = this.data
      const res = await listNotifications({
        page,
        page_size: pageSize,
        type: activeType === 'all' ? undefined : activeType,
        is_read: unreadOnly ? false : undefined,
      })
      if (requestVersion !== (this as any)._notificationRequest) return
      const list = (res.items || []).map((n: any) => this.normalizeNotification(n))
      this.setData({
        notifications: [...this.data.notifications, ...list],
        hasMore: res.has_more,
        page: page + 1,
      })
    } catch (e: any) {
      if (requestVersion === (this as any)._notificationRequest) {
        this.setData({ loadError: e.message || '加载通知失败' })
      }
    } finally {
      if (requestVersion === (this as any)._notificationRequest) this.setData({ loading: false, loadingMore: false })
    }
  },

  normalizeNotification(n: any): any {
    if (!n) return n
    return {
      ...n,
      type_label: TYPE_LABELS[n.type] || n.type,
      type_icon: TYPE_ICONS[n.type] || 'bell',
      created_at_text: formatDate(n.created_at),
      href: n.target_id && n.target_type === 'post' ? `/pages/post-detail/post-detail?id=${n.target_id}`
        : n.target_id && n.target_type === 'location' ? `/subpackages/pages/locations/locations?id=${n.target_id}` : '',
    }
  },

  async loadUnreadCount() {
    const readVersion = (this as any)._readVersion
    try {
      const res = await getUnreadCount()
      if (readVersion === (this as any)._readVersion) this.setData({ unreadCount: Number(res.unread_count || 0) })
    } catch (e) {
      // 静默
    }
  },

  // ============== 类型筛选 ==============
  onTypeTabTap(e: any) {
    const key = e.currentTarget.dataset.key
    if (!key || key === this.data.activeType) return
    this.setData({ activeType: key })
    void this.refreshNotifications()
  },

  onReadFilterTap(e: any) {
    const unreadOnly = e.currentTarget.dataset.filter === 'unread'
    if (unreadOnly === this.data.unreadOnly) return
    this.setData({ unreadOnly })
    void this.refreshNotifications()
  },

  goToPreferences() {
    if (guardPageLogin('登录后即可设置通知偏好')) {
      wx.navigateTo({ url: '/pages/notification-preferences/notification-preferences' })
    }
  },

  // ============== 单条标记已读 ==============
  async onNotificationTap(e: any) {
    const id = Number(e.currentTarget.dataset.id)
    if (!id) return
    const item = this.data.notifications.find((n: any) => n.id === id)
    if (!item) return
    if (!item.href) this.setData({ expandedId: this.data.expandedId === id ? 0 : id })
    if (!item.is_read) {
      ;(this as any)._readVersion = ((this as any)._readVersion || 0) + 1
      // 先乐观更新
      this.updateItemInList(id, { is_read: true })
      this.setData({ unreadCount: Math.max(0, this.data.unreadCount - 1) })
      try {
        await markAsRead(Number(id))
        if (this.data.unreadOnly && item.href) void this.refreshNotifications()
      } catch (err: any) {
        // 失败回滚
        this.updateItemInList(id, { is_read: false })
        this.setData({ unreadCount: this.data.unreadCount + 1 })
      }
    }

    if (item.href) wx.navigateTo({ url: item.href })
  },

  // ============== 全部标记已读 ==============
  async onMarkAllRead() {
    if (this.data.markingAllRead || this.data.unreadCount === 0) return
    ;(this as any)._readVersion = ((this as any)._readVersion || 0) + 1
    this.setData({ markingAllRead: true })
    try {
      await markAllAsRead()
      const list = this.data.notifications.map((n: any) => ({ ...n, is_read: true }))
      this.setData({ notifications: list, unreadCount: 0 })
      if (this.data.unreadOnly) void this.refreshNotifications()
      wx.showToast({ title: '已全部标记为已读', icon: 'success' })
    } catch (e: any) {
      wx.showToast({ title: e.message || '操作失败', icon: 'none' })
    } finally {
      this.setData({ markingAllRead: false })
    }
  },

  // ============== 工具方法 ==============
  updateItemInList(id: number, patch: any) {
    const list = this.data.notifications.map((n: any) =>
      n.id === id ? { ...n, ...patch } : n
    )
    this.setData({ notifications: list })
  },

  onPullDownRefresh() {
    Promise.all([this.refreshNotifications(), this.loadUnreadCount()]).finally(() => wx.stopPullDownRefresh())
  },

  onReachBottom() {
    if (this.data.hasMore && !this.data.loading && !this.data.loadingMore && !this.data.loadError) {
      this.loadNotifications()
    }
  },

  retryMore() {
    void this.loadNotifications()
  },
})
