import { authStore } from '../../store/auth'
import { getPreferences, updatePreferences } from '../../services/notification-preferences'
import type { NotificationPreferences } from '../../services/notification-preferences'

const PREF_ITEMS = [
  { key: 'instant_enabled', label: '站内即时', desc: '接收重要动态的站内提醒' },
  { key: 'interaction_enabled', label: '互动', desc: '点赞、评论和关注提醒' },
  { key: 'audit_enabled', label: '审核', desc: '内容审核状态与结果' },
  { key: 'governance_enabled', label: '治理', desc: '举报和其他内容处理结果' },
  { key: 'system_enabled', label: '系统', desc: '系统公告与账号安全提醒' },
] as const

type PreferenceItem = typeof PREF_ITEMS[number] & { value: boolean }

Page({
  data: {
    isLoggedIn: false,
    loading: true,
    saving: false,
    loadError: '',
    saveError: '',
    items: PREF_ITEMS.map(it => ({ ...it, value: false })) as PreferenceItem[],
  },

  goLogin() {
    wx.navigateTo({ url: '/pages/login/login?from=notifications' })
  },

  onShow() {
    const { isLoggedIn } = authStore.getState()
    this.setData({ isLoggedIn, loading: isLoggedIn })
    if (isLoggedIn) void this.load()
  },

  async load() {
    this.setData({ loading: true, loadError: '', saveError: '' })
    try {
      const prefs = await getPreferences()
      this.setData({ items: PREF_ITEMS.map(it => ({ ...it, value: !!prefs[it.key] })) })
    } catch (error: any) {
      this.setData({ loadError: error?.message || '稍后重试' })
    } finally {
      this.setData({ loading: false })
    }
  },

  async onToggle(e: WechatMiniprogram.SwitchChange) {
    if (this.data.saving) return
    const previous = this.data.items
    const key = e.currentTarget.dataset.key
    const items: PreferenceItem[] = previous.map((it: PreferenceItem) =>
      it.key === key ? { ...it, value: e.detail.value } : it
    )
    const payload = Object.fromEntries(items.map(it => [it.key, it.value])) as Record<keyof NotificationPreferences, boolean>
    if (!payload.system_enabled && !payload.audit_enabled && !payload.instant_enabled) {
      this.setData({ items: previous, saveError: '站内即时、审核和系统通知至少保留一项。' })
      return
    }

    this.setData({ items, saving: true, saveError: '' })
    try {
      await updatePreferences(payload)
      wx.showToast({ title: '已保存', icon: 'success' })
    } catch (error: any) {
      this.setData({ items: previous, saveError: error?.message || '保存失败，请重试' })
    } finally {
      this.setData({ saving: false })
    }
  },
})
