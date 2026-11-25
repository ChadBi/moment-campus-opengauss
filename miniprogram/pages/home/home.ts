import { formatCount } from '../../utils/format'
import { authStore } from '../../store/auth'
import { campusStore } from '../../store/campus'
import { cachedFetch } from '../../utils/cache'
import { getRecommendations } from '../../services/schools'
import { listCategories, listHotPosts, listPosts } from '../../services/posts'
import { syncTabBarForPage } from '../../utils/tab-navigation'
import { requireLogin } from '../../utils/auth-guard'
import type { Category, Post } from '../../types'

const HOME_REFRESH_INTERVAL_MS = 60 * 1000
type HomeSection = 'feed' | 'hot' | 'recommended'

Page({
  data: {
    schoolName: '加载中...',
    section: 'feed' as HomeSection,
    categories: [{ id: 0, name: '全部' }] as Array<{ id: number; name: string }>,
    activeCategoryId: 0,
    sort: 'latest' as 'latest' | 'hottest',
    recommendations: [] as Post[],
    recommendationMode: null as { personalized: boolean } | null,
    recommendationLoading: false,
    recommendationError: false,
    hotPosts: [] as Post[],
    hotLoading: false,
    hotError: false,
    posts: [] as Post[],
    loading: false,
    loadingMore: false,
    feedError: '',
    page: 1,
    pageSize: 20,
    hasMore: true,
    totalPosts: 0,
    formattedTotal: '0',
    loadedAt: { feed: 0, hot: 0, recommended: 0 },
  },

  onLoad() {
    syncTabBarForPage('/pages/home/home')
    ;(this as any)._unsubscribeAuth = authStore.subscribe(state => {
      const identity = state.user?.id ?? null
      const previous = (this as any)._homeIdentity
      ;(this as any)._homeIdentity = identity
      if (previous === undefined || previous === identity) return
      ;(this as any)._recommendationRequest = ((this as any)._recommendationRequest || 0) + 1
      this.setData({ recommendations: [], recommendationMode: null, recommendationLoading: false, recommendationError: false, 'loadedAt.recommended': 0 })
      if (this.data.section === 'recommended') void this.loadRecommendations()
    })
    ;(this as any)._unsubscribeCampus = campusStore.subscribe(state => {
      const previousSchoolCode = (this as any)._homeSchoolCode as string | undefined
      ;(this as any)._homeSchoolCode = state.schoolCode
      this.setData({
        schoolName: (state.currentSchool && state.currentSchool.name) || state.schoolCode || '此刻校园',
      })
      if (previousSchoolCode && previousSchoolCode !== state.schoolCode) {
        ;(this as any)._schoolRevision = ((this as any)._schoolRevision || 0) + 1
        ;(this as any)._feedRequest = ((this as any)._feedRequest || 0) + 1
        this.setData({
          activeCategoryId: 0,
          categories: [{ id: 0, name: '全部' }],
          recommendations: [],
          recommendationMode: null,
          recommendationLoading: false,
          recommendationError: false,
          hotPosts: [],
          hotLoading: false,
          hotError: false,
          posts: [],
          totalPosts: 0,
          formattedTotal: '0',
          loading: false,
          loadingMore: false,
          feedError: '',
          loadedAt: { feed: 0, hot: 0, recommended: 0 },
          page: 1,
          hasMore: true,
        })
        void this.loadCategories()
        void this.refreshSection()
      }
    })
    this.loadCategories()
  },

  onUnload() {
    ;(this as any)._unsubscribeAuth?.()
    ;(this as any)._unsubscribeCampus?.()
    ;(this as any)._schoolRevision = ((this as any)._schoolRevision || 0) + 1
    ;(this as any)._feedRequest = ((this as any)._feedRequest || 0) + 1
  },

  onShow() {
    syncTabBarForPage('/pages/home/home')
    void this.refreshSection()
  },

  async loadCategories() {
    const schoolRevision = (this as any)._schoolRevision
    try {
      const schoolCode = campusStore.getState().schoolCode
      const cats = await cachedFetch<Category[]>(
        'categories',
        () => listCategories(),
        { schoolCode },
      )
      if (schoolRevision !== (this as any)._schoolRevision) return
      this.setData({
        categories: [{ id: 0, name: '全部' }, ...cats.filter(item => item.is_active !== false)],
      })
    } catch (e) {
      console.error('加载分类失败', e)
    }
  },

  async refreshSection(force = false) {
    const { section, loadedAt } = this.data
    if (!force && Date.now() - loadedAt[section] < HOME_REFRESH_INTERVAL_MS) return
    if (section === 'hot') return this.loadHotPosts()
    if (section === 'recommended') return this.loadRecommendations()
    if (!force && (this.data.loading || this.data.loadingMore)) return
    return this.loadFeed(true)
  },

  onSectionTap(e: any) {
    const section = e.currentTarget.dataset.section as HomeSection
    if (section === this.data.section) return
    this.setData({ section })
    wx.pageScrollTo({ scrollTop: 0, duration: 0 })
    void this.refreshSection()
  },

  async loadRecommendations() {
    if (this.data.recommendationLoading) return
    const schoolRevision = (this as any)._schoolRevision
    const request = ((this as any)._recommendationRequest || 0) + 1
    ;(this as any)._recommendationRequest = request
    const isCurrent = () => schoolRevision === (this as any)._schoolRevision && request === (this as any)._recommendationRequest
    this.setData({ recommendationLoading: true, recommendationError: false })
    try {
      const result = await getRecommendations({ page: 1, page_size: 5 })
      if (!isCurrent()) return
      this.setData({
        recommendations: result.items,
        recommendationMode: result.mode || null,
        'loadedAt.recommended': Date.now(),
      })
    } catch (e) {
      if (!isCurrent()) return
      console.error('加载推荐失败', e)
      this.setData({ recommendationError: true })
    } finally {
      if (isCurrent()) this.setData({ recommendationLoading: false })
    }
  },

  async loadHotPosts() {
    if (this.data.hotLoading) return
    const schoolRevision = (this as any)._schoolRevision
    this.setData({ hotLoading: true, hotError: false })
    try {
      const result = await listHotPosts(7, 10)
      if (schoolRevision !== (this as any)._schoolRevision) return
      this.setData({ hotPosts: result.items, 'loadedAt.hot': Date.now() })
    } catch (e) {
      if (schoolRevision !== (this as any)._schoolRevision) return
      console.error('加载校园热榜失败', e)
      this.setData({ hotError: true })
    } finally {
      if (schoolRevision === (this as any)._schoolRevision) this.setData({ hotLoading: false })
    }
  },

  async loadFeed(reset = false) {
    if (!reset && (this.data.loading || this.data.loadingMore)) return
    const requestVersion = ((this as any)._feedRequest || 0) + 1
    ;(this as any)._feedRequest = requestVersion
    const requestPage = reset ? 1 : this.data.page
    const isFirstPage = requestPage === 1
    this.setData({ loading: isFirstPage, loadingMore: !isFirstPage, feedError: '' })
    try {
      const { activeCategoryId, pageSize, sort } = this.data
      const result = await listPosts({
        page: requestPage,
        page_size: pageSize,
        category_id: activeCategoryId > 0 ? activeCategoryId : undefined,
        status: 'published',
        sort,
      })
      if (requestVersion !== (this as any)._feedRequest) return
      const total = result.total || ((reset ? 0 : this.data.posts.length) + result.items.length)
      this.setData({
        posts: [...(reset ? [] : this.data.posts), ...result.items],
        hasMore: result.has_more,
        page: requestPage + 1,
        totalPosts: total,
        formattedTotal: formatCount(total),
        'loadedAt.feed': isFirstPage ? Date.now() : this.data.loadedAt.feed,
      })
    } catch (e: any) {
      if (requestVersion === (this as any)._feedRequest) {
        this.setData({ feedError: e.message || '帖子加载失败' })
      }
    } finally {
      if (requestVersion === (this as any)._feedRequest) this.setData({ loading: false, loadingMore: false })
    }
  },

  retryRecommendations() {
    void this.loadRecommendations()
  },

  retryHotPosts() {
    void this.loadHotPosts()
  },

  onCategoryTap(e: any) {
    const id = Number(e.currentTarget.dataset.id)
    if (id === this.data.activeCategoryId) return
    this.setData({ activeCategoryId: id, page: 1, hasMore: true, posts: [], totalPosts: 0 })
    void this.loadFeed(true)
  },

  onSortTap(e: any) {
    const sort = e.currentTarget.dataset.sort as 'latest' | 'hottest'
    if (sort === this.data.sort) return
    this.setData({ sort, page: 1, hasMore: true, posts: [], totalPosts: 0 })
    void this.loadFeed(true)
  },

  retryFeed() {
    void this.loadFeed(this.data.page === 1)
  },

  onPullDownRefresh() {
    this.refreshSection(true).finally(() => wx.stopPullDownRefresh())
  },

  onReachBottom() {
    if (this.data.section === 'feed' && this.data.hasMore && !this.data.loading && !this.data.loadingMore && !this.data.feedError) {
      void this.loadFeed()
    }
  },

  onPostTap(e: any) {
    const id = Number(e.detail && e.detail.id)
    if (!id) return
    wx.navigateTo({ url: `/pages/post-detail/post-detail?id=${id}` })
  },

  onHotPostTap(e: any) {
    const id = Number(e.currentTarget.dataset.id)
    if (id) wx.navigateTo({ url: `/pages/post-detail/post-detail?id=${id}` })
  },

  goToHotRanking() {
    const url = '/pages/hot-ranking/hot-ranking'
    wx.navigateTo({
      url,
      fail: error => {
        console.error('打开校园热榜失败', error)
        // 页面栈已满时用 redirectTo 兜底，避免点击后完全没有反馈。
        wx.redirectTo({
          url,
          fail: redirectError => {
            console.error('重定向校园热榜失败', redirectError)
            wx.showToast({ title: '热榜页面暂时打不开', icon: 'none' })
          },
        })
      },
    })
  },

  goToSchoolSelect() {
    wx.navigateTo({ url: '/subpackages/pages/school-select/school-select?mode=switch' })
  },

  goToTopics() {
    wx.navigateTo({ url: '/pages/topics/topics' })
  },

  goToPublish() {
    if (requireLogin('登录后即可发布帖子')) wx.navigateTo({ url: '/pages/publish/publish' })
  },

  goToSearch() {
    wx.navigateTo({ url: '/pages/search/search' })
  },
})
