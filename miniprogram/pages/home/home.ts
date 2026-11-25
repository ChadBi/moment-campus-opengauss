import { formatCount } from '../../utils/format'
import { authStore } from '../../store/auth'
import { campusStore } from '../../store/campus'
import { cachedFetch } from '../../utils/cache'
import { getRecommendations } from '../../services/schools'
import { listCategories, listHotPosts, listPosts } from '../../services/posts'
import { navigateToTab, syncTabBarForPage } from '../../utils/tab-navigation'
import { requireLogin } from '../../utils/auth-guard'
import type { Category, Post } from '../../types'

const HOME_REFRESH_INTERVAL_MS = 60 * 1000

Page({
  data: {
    isLoggedIn: false,
    schoolName: '加载中...',
    categories: [{ id: 0, name: '全部' }] as Array<{ id: number; name: string }>,
    activeCategoryId: 0,
    sort: 'latest' as 'latest' | 'hottest',
    recommendations: [] as Post[],
    featuredRecommendation: null as Post | null,
    recommendationMode: null as any,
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
    homeLoaded: false,
    lastRefreshAt: 0,
  },

  onLoad() {
    syncTabBarForPage(0)
    ;(this as any)._unsubscribeAuth = authStore.subscribe(state => {
      this.setData({ isLoggedIn: state.isLoggedIn })
    })
    ;(this as any)._unsubscribeCampus = campusStore.subscribe(state => {
      const previousSchoolCode = (this as any)._homeSchoolCode as string | undefined
      ;(this as any)._homeSchoolCode = state.schoolCode
      this.setData({
        schoolName: (state.currentSchool && state.currentSchool.name) || state.schoolCode || '此刻校园',
      })
      if (previousSchoolCode && previousSchoolCode !== state.schoolCode) {
        ;(this as any)._feedRequest = ((this as any)._feedRequest || 0) + 1
        this.setData({
          activeCategoryId: 0,
          categories: [{ id: 0, name: '全部' }],
          recommendations: [],
          featuredRecommendation: null,
          hotPosts: [],
          posts: [],
          totalPosts: 0,
          formattedTotal: '0',
          loading: false,
          loadingMore: false,
          feedError: '',
          homeLoaded: false,
          lastRefreshAt: 0,
          page: 1,
          hasMore: true,
        })
        void this.loadCategories()
        void this.refreshHome()
      }
    })
    this.loadCategories()
  },

  onUnload() {
    ;(this as any)._unsubscribeAuth?.()
    ;(this as any)._unsubscribeCampus?.()
  },

  onShow() {
    syncTabBarForPage(0)
    const now = Date.now()
    const needsRefresh =
      !this.data.homeLoaded || now - this.data.lastRefreshAt >= HOME_REFRESH_INTERVAL_MS
    if (needsRefresh && !this.data.loading && !this.data.loadingMore) {
      void this.refreshHome()
    }
  },

  async loadCategories() {
    try {
      const schoolCode = campusStore.getState().schoolCode
      const cats = await cachedFetch<Category[]>(
        'categories',
        () => listCategories(),
        { schoolCode },
      )
      if (schoolCode !== campusStore.getState().schoolCode) return
      this.setData({
        categories: [{ id: 0, name: '全部' }, ...cats.filter(item => item.is_active !== false)],
      })
    } catch (e) {
      console.error('加载分类失败', e)
    }
  },

  async refreshHome() {
    // 保留旧列表到新数据返回，避免从帖子详情返回时先白屏再重绘。
    const schoolCode = campusStore.getState().schoolCode
    await Promise.all([
      this.loadRecommendations(),
      this.loadHotPosts(),
      this.loadFeed(true),
    ])
    if (schoolCode === campusStore.getState().schoolCode) {
      this.setData({ homeLoaded: true, lastRefreshAt: Date.now() })
    }
  },

  async loadRecommendations() {
    const schoolCode = campusStore.getState().schoolCode
    this.setData({ recommendationLoading: true, recommendationError: false })
    try {
      const result = await getRecommendations({ page: 1, page_size: 5 })
      if (schoolCode !== campusStore.getState().schoolCode) return
      this.setData({
        recommendations: result.items,
        featuredRecommendation: result.items[0] || null,
        recommendationMode: result.mode || null,
      })
    } catch (e) {
      if (schoolCode !== campusStore.getState().schoolCode) return
      console.error('加载推荐失败', e)
      this.setData({ recommendations: [], featuredRecommendation: null, recommendationMode: null, recommendationError: true })
    } finally {
      if (schoolCode === campusStore.getState().schoolCode) this.setData({ recommendationLoading: false })
    }
  },

  async loadHotPosts() {
    const schoolCode = campusStore.getState().schoolCode
    this.setData({ hotLoading: true, hotError: false })
    try {
      const result = await listHotPosts(7, 10)
      if (schoolCode !== campusStore.getState().schoolCode) return
      this.setData({ hotPosts: result.items })
    } catch (e) {
      if (schoolCode !== campusStore.getState().schoolCode) return
      console.error('加载校园热榜失败', e)
      this.setData({ hotPosts: [], hotError: true })
    } finally {
      if (schoolCode === campusStore.getState().schoolCode) this.setData({ hotLoading: false })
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
    this.refreshHome().finally(() => wx.stopPullDownRefresh())
  },

  onReachBottom() {
    if (this.data.hasMore && !this.data.loading && !this.data.loadingMore) {
      void this.loadFeed()
    }
  },

  onPostTap(e: any) {
    const id = Number(e.detail && e.detail.id)
    if (!id) return
    wx.navigateTo({ url: `/pages/post-detail/post-detail?id=${id}` })
  },

  onRecommendationTap(e: any) {
    const id = Number(e.currentTarget.dataset.id)
    if (id) wx.navigateTo({ url: `/pages/post-detail/post-detail?id=${id}` })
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

  goToMap() {
    navigateToTab('/pages/map/map')
  },

  goToSchoolSelect() {
    wx.navigateTo({ url: '/subpackages/pages/school-select/school-select?mode=switch' })
  },

  goToPublish() {
    if (requireLogin('登录后即可发布帖子')) navigateToTab('/pages/publish/publish')
  },

  goToProfile() {
    navigateToTab('/pages/profile/profile')
  },
})
