import { chooseAndUploadImage } from '../../services/upload'
import { requireLogin } from '../../utils/auth-guard'
import { cachedFetch } from '../../utils/cache'
import { campusStore } from '../../store/campus'
import { authStore } from '../../store/auth'
import { createPost, listCategories, suggestPost } from '../../services/posts'
import { getSchoolSettings } from '../../services/schools'
import { navigateToTab } from '../../utils/tab-navigation'
import type { Category, PostImage, User } from '../../types'
import { canWriteInCurrentSchool } from '../../utils/campus-permission'

const DRAFT_KEY_PREFIX = 'publish_draft'
const EMPTY_DRAFT = {
  title: '',
  content: '',
  images: [] as PostImage[],
  locationName: '',
  locationId: null as number | null,
  locationLat: 0,
  locationLng: 0,
  hasLocation: false,
  expiryIndex: 0,
  isCustomExpiry: false,
  customDays: '',
  isAnonymous: false,
  contactInfo: '',
  lostType: '' as '' | 'lost' | 'found',
  lostTypeIndex: 0,
  draftRestored: false,
  showAiSuggestion: false,
  aiSuggestion: null,
}

function getDraftKey(): string {
  const schoolCode = campusStore.getState().schoolCode
  const userId = authStore.getState().user?.id || 'guest'
  return `${DRAFT_KEY_PREFIX}:${schoolCode}:${userId}`
}

function getPublishRestriction(user: User | null, schoolId?: number): string {
  if (!user) return '暂未获取校园身份，请打开「我的」后重试。'
  if (!user.campus_verified) return '请先在「我的」完成校园身份认证，再发布帖子。'
  return canWriteInCurrentSchool(user, schoolId) ? '' : '当前学校仅支持浏览，切回注册学校后即可发布。'
}

/**
 * 分类名映射到分类色板 CSS 类名（与 post-card 组件保持一致）
 * 美食/食物/餐饮→food, 活动/事件→event, 服务→service,
 * 学习/学术→study, 失物招领/失物→lostFound, 社团→club, 其他→default
 */
function mapCategoryToClass(name: string): string {
  if (!name) return 'default'
  const n = String(name).trim()
  if (/(美食|食物|餐饮|食品|吃饭)/.test(n)) return 'food'
  if (/(活动|事件)/.test(n)) return 'event'
  if (/(服务)/.test(n)) return 'service'
  if (/(学习|学术|学习交流|课程|考研)/.test(n)) return 'study'
  if (/(失物招领|失物)/.test(n)) return 'lostFound'
  if (/(社团)/.test(n)) return 'club'
  return 'default'
}

Page({
  data: {
    ...EMPTY_DRAFT,
    categories: [] as Array<Category & { cls: string }>,
    selectedCategoryId: 0,
    maxImages: 9,
    titleMaxLen: 100,
    contentMaxLen: 5000,
    allowAnonymous: true,
    lostTypeVisible: false,
    lostTypeOptions: ['请选择', '丢失', '拾获'],

    // 有效期
    expiryOptions: ['1天', '3天', '7天', '30天', '自定义'],

    // 状态
    submitting: false,
    loadingCategories: true,
    uploadingImage: false,
    publishRestriction: '',

    // AI 助手
    aiLoading: false,
    aiSuggestion: null as any,
  },

  onLoad() {
    ;(this as any)._unsubscribeAuth = authStore.subscribe(state => {
      this.setData({ publishRestriction: getPublishRestriction(state.user, campusStore.getState().currentSchool?.id) })
    })
    ;(this as any)._unsubscribeCampus = campusStore.subscribe(state => {
      this.setData({ publishRestriction: getPublishRestriction(authStore.getState().user, state.currentSchool?.id) })
    })
  },

  onShow() {
    // 游客打开发布页时立即提醒，并返回首页，不让游客停留在写操作表单中。
    if (!authStore.getState().isLoggedIn) {
      if ((this as any)._guestRedirecting) return
      ;(this as any)._guestRedirecting = true
      wx.showModal({
        title: '请先登录',
        content: '登录后才能发布帖子',
        showCancel: false,
        confirmText: '知道了',
        success: () => navigateToTab('/pages/home/home'),
        fail: () => navigateToTab('/pages/home/home'),
      })
      return
    }
    this.syncDraftContext()
    this.consumeSelectedLocation()
  },

  onHide() {
    this.saveDraftSilent()
  },

  onUnload() {
    const unsubscribeAuth = (this as any)._unsubscribeAuth
    const unsubscribeCampus = (this as any)._unsubscribeCampus
    if (unsubscribeAuth) unsubscribeAuth()
    if (unsubscribeCampus) unsubscribeCampus()
    // 离开页面时自动保存草稿（仅在表单有内容时）
    this.saveDraftSilent()
  },

  syncDraftContext() {
    const current = getDraftKey()
    const previous = (this as any)._draftKey as string | undefined
    if (previous === current) return
    this.saveDraftSilent()
    ;(this as any)._draftKey = current
    this.setData({
      ...EMPTY_DRAFT,
      categories: [],
      selectedCategoryId: 0,
      allowAnonymous: true,
      maxImages: 9,
      lostTypeVisible: false,
      aiLoading: false,
      uploadingImage: false,
    })
    this.restoreDraft()
    void this.loadCategories()
  },

  // ============== 分类 ==============
  async loadCategories() {
    const draftKey = (this as any)._draftKey
    this.setData({ loadingCategories: true })
    try {
      // 分类为低频数据，走本地缓存 + 过期刷新（Task 10）
      const schoolCode = campusStore.getState().schoolCode
      const list = await cachedFetch<Category[]>('categories', () => listCategories(), { schoolCode })
      if (draftKey !== (this as any)._draftKey) return
      const cats = list
        .filter(c => c.is_active !== false)
        .map(c => ({ ...c, cls: mapCategoryToClass(c.name) }))
      let selectedCategoryId = this.data.selectedCategoryId
      if (!cats.some(item => item.id === selectedCategoryId)) {
        selectedCategoryId = cats[0]?.id || 0
      }
      this.setData({ categories: cats, selectedCategoryId, loadingCategories: false })
      this.updateLostTypeVisibility(selectedCategoryId, cats)
      try {
        const settings = await cachedFetch<any>('school-settings', () => getSchoolSettings(), { schoolCode })
        if (draftKey !== (this as any)._draftKey) return
        const limit = Number(settings?.image_limit)
        const allowAnonymous = settings?.allow_anonymous !== false
        this.setData({
          allowAnonymous,
          isAnonymous: allowAnonymous && this.data.isAnonymous,
          maxImages: Number.isFinite(limit) && limit > 0 ? Math.min(limit, 9) : 9,
        })
      } catch {
        // 学校设置不可用时沿用安全默认值。
      }
    } catch (e: any) {
      if (draftKey !== (this as any)._draftKey) return
      this.setData({ loadingCategories: false })
      wx.showToast({ title: e.message || '分类加载失败', icon: 'none' })
    }
  },

  onCategoryTap(e: any) {
    const id = e.currentTarget.dataset.id
    if (!id || id === this.data.selectedCategoryId) return
    this.setData({ selectedCategoryId: id })
    this.updateLostTypeVisibility(id)
  },

  updateLostTypeVisibility(categoryId: number, categories = this.data.categories) {
    const category = categories.find(item => item.id === categoryId)
    const visible = category?.code === 'lost_found' || /失物/.test(category?.name || '')
    this.setData({ lostTypeVisible: visible })
    if (!visible && this.data.lostType) this.setData({ lostType: '' })
  },

  // ============== 表单输入 ==============
  onTitleInput(e: any) {
    let value: string = (e.detail.value || '').slice(0, this.data.titleMaxLen)
    this.setData({ title: value })
  },

  onContentInput(e: any) {
    let value: string = (e.detail.value || '').slice(0, this.data.contentMaxLen)
    this.setData({ content: value })
  },

  onContactInput(e: any) {
    this.setData({ contactInfo: String(e.detail.value || '').slice(0, 255) })
  },

  onAnonymousChange(e: any) {
    if (!this.data.allowAnonymous) return
    this.setData({ isAnonymous: !!e.detail.value })
  },

  onLostTypeChange(e: any) {
    const index = Number(e.detail.value)
    this.setData({
      lostTypeIndex: index,
      lostType: index === 1 ? 'lost' : (index === 2 ? 'found' : ''),
    })
  },

  // ============== 图片 ==============
  async onChooseImage() {
    if (this.data.uploadingImage) return
    const remain = this.data.maxImages - this.data.images.length
    if (remain <= 0) {
      wx.showToast({ title: `最多${this.data.maxImages}张图片`, icon: 'none' })
      return
    }
    const draftKey = (this as any)._draftKey
    this.setData({ uploadingImage: true })
    try {
      const urls = await chooseAndUploadImage(remain)
      if (draftKey !== (this as any)._draftKey) return
      if (urls && urls.length > 0) {
        this.setData({ images: [...this.data.images, ...urls] })
      }
    } catch (e: any) {
      if (draftKey !== (this as any)._draftKey) return
      const msg = (e && e.errMsg && e.errMsg.includes('cancel')) ? '' : (e.message || '图片上传失败')
      if (msg) wx.showToast({ title: msg, icon: 'none' })
    } finally {
      if (draftKey === (this as any)._draftKey) this.setData({ uploadingImage: false })
    }
  },

  onRemoveImage(e: any) {
    const index = Number(e.currentTarget.dataset.index)
    if (isNaN(index)) return
    const images = this.data.images.slice()
    images.splice(index, 1)
    this.setData({ images })
  },

  onPreviewImage(e: any) {
    const url = e.currentTarget.dataset.url
    if (!url || this.data.images.length === 0) return
    wx.previewImage({ current: url, urls: this.data.images.map((item: PostImage) => item.image_url) })
  },

  // ============== 位置 ==============
  onChooseLocation() {
    wx.navigateTo({ url: '/subpackages/pages/locations/locations?mode=select' })
  },

  consumeSelectedLocation() {
    try {
      const selected: any = wx.getStorageSync('selected_location')
      if (!selected) return
      wx.removeStorageSync('selected_location')
      const schoolId = campusStore.getState().currentSchool?.id
      if (schoolId && selected.school_id && Number(selected.school_id) !== schoolId) return
      this.setData({
        locationId: selected.id || null,
        locationName: selected.name || '',
        locationLat: Number(selected.latitude || 0),
        locationLng: Number(selected.longitude || 0),
        hasLocation: !!selected.id,
      })
    } catch {
      // ignore malformed selection
    }
  },

  onClearLocation() {
    this.setData({
      locationName: '',
      locationId: null,
      locationLat: 0,
      locationLng: 0,
      hasLocation: false,
    })
  },

  // ============== 有效期 ==============
  onExpiryChange(e: any) {
    const index = Number(e.detail.value)
    const isCustom = index === this.data.expiryOptions.length - 1
    this.setData({
      expiryIndex: index,
      isCustomExpiry: isCustom,
      customDays: isCustom ? this.data.customDays : '',
    })
  },

  onCustomDaysInput(e: any) {
    let value: string = (e.detail.value || '').replace(/[^\d]/g, '').slice(0, 4)
    this.setData({ customDays: value })
  },

  computeExpiresAt(): string | undefined {
    const DAY_MS = 86400000
    const presetDays = [1, 3, 7, 30]
    let days = 0
    if (this.data.isCustomExpiry) {
      days = parseInt(this.data.customDays, 10)
      if (!days || days <= 0) return undefined
    } else {
      days = presetDays[this.data.expiryIndex] || 1
    }
    const expires = new Date(Date.now() + days * DAY_MS)
    return expires.toISOString()
  },

  // ============== 草稿 ==============
  buildDraftData() {
    return {
      title: this.data.title,
      content: this.data.content,
      selectedCategoryId: this.data.selectedCategoryId,
      images: this.data.images,
      locationName: this.data.locationName,
      locationId: this.data.locationId,
      locationLat: this.data.locationLat,
      locationLng: this.data.locationLng,
      hasLocation: this.data.hasLocation,
      expiryIndex: this.data.expiryIndex,
      isCustomExpiry: this.data.isCustomExpiry,
      customDays: this.data.customDays,
      isAnonymous: this.data.isAnonymous,
      contactInfo: this.data.contactInfo,
      lostType: this.data.lostType,
      savedAt: Date.now(),
    }
  },

  hasFormContent(): boolean {
    return !!(
      this.data.title.trim() ||
      this.data.content.trim() ||
      this.data.images.length > 0 ||
      this.data.hasLocation
    )
  },

  saveDraftSilent() {
    const draftKey = (this as any)._draftKey as string | undefined
    if (!draftKey || !this.hasFormContent()) return
    try {
      wx.setStorageSync(draftKey, this.buildDraftData())
    } catch (e) {
      // 静默
    }
  },

  restoreDraft() {
    try {
      const draft: any = wx.getStorageSync(getDraftKey())
      if (!draft) return
      // 草稿超过 7 天则丢弃
      if (draft.savedAt && Date.now() - draft.savedAt > 7 * 86400000) {
        wx.removeStorageSync(getDraftKey())
        return
      }
      this.setData({
        title: draft.title || '',
        content: draft.content || '',
        selectedCategoryId: draft.selectedCategoryId || this.data.selectedCategoryId,
        images: Array.isArray(draft.images)
          ? draft.images.map((item: any) => typeof item === 'string' ? { image_url: item } : item)
          : [],
        locationName: draft.locationName || '',
        locationId: draft.locationId || null,
        locationLat: draft.locationLat || draft.latitude || 0,
        locationLng: draft.locationLng || draft.longitude || 0,
        hasLocation: !!draft.hasLocation,
        expiryIndex: draft.expiryIndex || 0,
        isCustomExpiry: !!draft.isCustomExpiry,
        customDays: draft.customDays || '',
        isAnonymous: this.data.allowAnonymous && !!draft.isAnonymous,
        contactInfo: draft.contactInfo || '',
        lostType: draft.lostType || '',
        lostTypeIndex: draft.lostType === 'lost' ? 1 : (draft.lostType === 'found' ? 2 : 0),
        draftRestored: true,
      })
      if (this.hasFormContent()) {
        wx.showToast({ title: '已恢复草稿', icon: 'none', duration: 1200 })
      }
    } catch (e) {
      // 静默
    }
  },

  onClearDraft() {
    wx.showModal({
      title: '清空草稿',
      content: '确定清空当前表单内容吗？',
      confirmColor: '#e53935',
      success: (res: any) => {
        if (!res.confirm) return
        try { wx.removeStorageSync(getDraftKey()) } catch (e) {}
        this.setData(EMPTY_DRAFT)
        wx.showToast({ title: '已清空', icon: 'success' })
      },
    })
  },

  // ============== 提交 ==============
  validate(): string | null {
    const title = this.data.title.trim()
    const content = this.data.content.trim()
    if (!title) return '请输入标题'
    if (title.length < 5 || title.length > this.data.titleMaxLen) return '标题长度必须在 5-100 字符之间'
    if (!content) return '请输入正文'
    if (content.length < 10 || content.length > this.data.contentMaxLen) return '正文长度必须在 10-5000 字符之间'
    if (!this.data.selectedCategoryId) return '请选择分类'
    if (this.data.isCustomExpiry) {
      const days = parseInt(this.data.customDays, 10)
      if (!days || days <= 0) return '请输入自定义有效天数'
    }
    if (this.isLostFoundCategory() && !this.data.lostType) return '请选择失物类型'
    return null
  },

  isLostFoundCategory(): boolean {
    const category = this.data.categories.find(item => item.id === this.data.selectedCategoryId)
    return category?.code === 'lost_found' || /失物/.test(category?.name || '')
  },

  buildPostPayload(status: 'draft' | 'pending') {
    const payload: any = {
      title: this.data.title.trim(),
      content: this.data.content.trim(),
      category_id: this.data.selectedCategoryId,
      is_anonymous: this.data.allowAnonymous && this.data.isAnonymous,
      contact_info: this.data.contactInfo.trim() || undefined,
      lost_type: this.isLostFoundCategory() ? (this.data.lostType || undefined) : undefined,
      images: this.data.images.length > 0 ? this.data.images : undefined,
      expire_at: this.computeExpiresAt(),
      status,
    }
    if (this.data.hasLocation && this.data.locationId) {
      payload.location_id = this.data.locationId
    } else if (this.data.hasLocation) {
      payload.location_name = this.data.locationName
      payload.location_lat = this.data.locationLat
      payload.location_lng = this.data.locationLng
    }
    return payload
  },

  async onSaveDraft() {
    await this.submitPost('draft')
  },

  async onSubmit() {
    await this.submitPost('pending')
  },

  async submitPost(status: 'draft' | 'pending') {
    if (!requireLogin(status === 'draft' ? '登录后即可保存草稿' : '登录后即可提交审核')) return
    if (this.data.publishRestriction) {
      wx.showToast({ title: this.data.publishRestriction, icon: 'none' })
      return
    }
    if (this.data.submitting) return
    if (this.data.uploadingImage) {
      wx.showToast({ title: '请等待图片上传完成', icon: 'none' })
      return
    }
    const err = this.validate()
    if (err) {
      wx.showToast({ title: err, icon: 'none' })
      return
    }
    this.setData({ submitting: true })
    const draftKey = getDraftKey()
    let finished = false
    try {
      await createPost(this.buildPostPayload(status))
      finished = true
      try { wx.removeStorageSync(draftKey) } catch (e) {}
      if (draftKey !== (this as any)._draftKey) {
        this.setData({ submitting: false })
        return
      }
      this.setData(EMPTY_DRAFT)
      wx.showToast({
        title: status === 'draft' ? '草稿已保存' : '已提交审核',
        icon: 'success',
        duration: 1200,
      })
      setTimeout(() => {
        if (getCurrentPages().slice(-1)[0]?.route !== 'pages/publish/publish') {
          this.setData({ submitting: false })
          return
        }
        wx.navigateBack({
          success: () => this.setData({ submitting: false }),
          fail: () => navigateToTab('/pages/home/home', { complete: () => this.setData({ submitting: false }) }),
        })
      }, 1000)
    } catch (e: any) {
      wx.showToast({ title: e.message || '操作失败', icon: 'none' })
    } finally {
      if (!finished) this.setData({ submitting: false })
    }
  },

  // ============== AI 助手 ==============
  async onAiSuggest() {
    if (this.data.aiLoading) return
    const title = this.data.title.trim()
    const content = this.data.content.trim()
    if (!title && !content) {
      wx.showToast({ title: '请先输入标题或内容', icon: 'none' })
      return
    }
    const draftKey = (this as any)._draftKey
    this.setData({ aiLoading: true, showAiSuggestion: true, aiSuggestion: null })
    try {
      const res = await suggestPost({
        title,
        content,
        category_id: this.data.selectedCategoryId || undefined,
        location_id: this.data.hasLocation && this.data.locationId
          ? this.data.locationId
          : undefined,
        contact_info: this.data.contactInfo.trim() || undefined,
        lost_type: this.isLostFoundCategory() ? (this.data.lostType || undefined) : undefined,
        expire_at: this.computeExpiresAt(),
      })
      if (draftKey !== (this as any)._draftKey) return
      this.setData({ aiSuggestion: res || {}, aiLoading: false })
    } catch (e: any) {
      if (draftKey !== (this as any)._draftKey) return
      this.setData({ aiLoading: false, showAiSuggestion: false })
      wx.showToast({ title: e.message || 'AI建议获取失败', icon: 'none' })
    }
  },

  onApplyAiSuggestion() {
    const s = this.data.aiSuggestion
    if (!s || !s.suggestions) {
      wx.showToast({ title: '暂无可应用的建议', icon: 'none' })
      return
    }
    const sug = s.suggestions
    const updates: any = {}
    const optimizedTitle = sug.optimized_title || sug.title
    if (optimizedTitle && optimizedTitle.trim()) {
      updates.title = optimizedTitle.trim().slice(0, this.data.titleMaxLen)
    }
    if (sug.optimized_content && sug.optimized_content.trim()) {
      updates.content = sug.optimized_content.trim().slice(0, this.data.contentMaxLen)
    }
    if (sug.category_id) {
      const exists = this.data.categories.find((c: any) => c.id === sug.category_id)
      if (exists) updates.selectedCategoryId = sug.category_id
    }
    if (Object.keys(updates).length === 0) {
      wx.showToast({ title: '暂无可应用的建议', icon: 'none' })
      return
    }
    this.setData(updates)
    if (updates.selectedCategoryId) this.updateLostTypeVisibility(updates.selectedCategoryId)
    wx.showToast({ title: '已应用标题/正文建议', icon: 'success' })
  },

  onCloseAiSuggestion() {
    this.setData({ showAiSuggestion: false })
  },
})
