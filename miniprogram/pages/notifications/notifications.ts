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
    this.setData({ page: 1, hasMore: true, notifications: [] })
    await this.loadNotifications(true)
  },

  async loadNotifications(reset = false) {
    if (!reset && (this.data.loading || this.data.loadingMore)) return
    const requestVersion = ((this as any)._notificationRequest || 0) + 1
    ;(this as any)._notificationRequest = requestVersion
    const isFirstPage = this.data.page === 1
    this.setData({ loading: isFirstPage, loadingMore: !isFirstPage, loadError: '' })
    try {
      const { activeType, page, pageSize } = this.data
      const params: any = { page, page_size: pageSize }
      if (activeType && activeType !== 'all') {
        params.type = activeType
      }
      const res: any = await listNotifications(params)
      if (requestVersion !== (this as any)._notificationRequest) return
      const list = (res.items || []).map((n: any) => this.normalizeNotification(n))
      this.setData({
        notifications: [...this.data.notifications, ...list],
        hasMore: res.has_more !== undefined ? !!res.has_more : list.length >= pageSize,
        page: page + 1,
        unreadCount: res.unread_count !== undefined ? Number(res.unread_count) : this.data.unreadCount,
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
    }
  },

  async loadUnreadCount() {
    try {
      const res: any = await getUnreadCount()
      this.setData({ unreadCount: Number(res.unread_count || 0) })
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

  // ============== 单条标记已读 ==============
  async onNotificationTap(e: any) {
    const id = e.currentTarget.dataset.id
    if (!id) return
    const item = this.data.notifications.find((n: any) => n.id === id)
    if (item && !item.is_read) {
      // 先乐观更新
      this.updateItemInList(id, { is_read: true })
      this.setData({ unreadCount: Math.max(0, this.data.unreadCount - 1) })
      try {
        await markAsRead(Number(id))
      } catch (err: any) {
        // 失败回滚
        this.updateItemInList(id, { is_read: false })
        this.setData({ unreadCount: this.data.unreadCount + 1 })
      }
    }

    // 跳转相关帖子
    if (item && item.target_type === 'post' && item.target_id) {
      wx.navigateTo({ url: `/pages/post-detail/post-detail?id=${item.target_id}` })
    }
  },

  // ============== 全部标记已读 ==============
  async onMarkAllRead() {
    if (this.data.markingAllRead || this.data.unreadCount === 0) return
    this.setData({ markingAllRead: true })
    try {
      await markAllAsRead()
      const list = this.data.notifications.map((n: any) => ({ ...n, is_read: true }))
      this.setData({ notifications: list, unreadCount: 0 })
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
    this.refreshNotifications().finally(() => wx.stopPullDownRefresh())
  },

  onReachBottom() {
    if (this.data.hasMore && !this.data.loading && !this.data.loadingMore) {
      this.loadNotifications()
    }
  },
})
