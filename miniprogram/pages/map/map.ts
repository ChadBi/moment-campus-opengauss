import { campusStore } from '../../store/campus'
import { getLocations, getDetail, getReviews, submitReview, withdrawReview } from '../../services/locations'
import { listPosts } from '../../services/posts'
import { authStore } from '../../store/auth'
import { requireLogin } from '../../utils/auth-guard'
import { navigateToTab, syncTabBarForPage } from '../../utils/tab-navigation'
import { canWriteInCurrentSchool } from '../../utils/campus-permission'
import type { LocationItem, LocationReview, MapLocationPanel, MapMarker } from '../../types'
import { ALL_LOCATIONS, LOCATION_CATEGORY_OPTIONS, type LocationCategory } from '../../utils/location-categories'
import { DEFAULT_SCHOOL_VIEW } from '../../config/default-school'

interface WxMarker extends MapMarker {
  width: number
  height: number
  labelIcon: string
  selected: boolean
  zIndex: number
  anchor?: { x: number; y: number }
  customCallout?: { display: 'ALWAYS'; anchorY: number }
  callout?: {
    content: string
    color: string
    fontSize: number
    borderRadius: number
    bgColor: string
    padding: number
    display: 'ALWAYS'
  }
}

const { lat: DEFAULT_LAT, lng: DEFAULT_LNG, zoom: DEFAULT_ZOOM } = DEFAULT_SCHOOL_VIEW
const SELECTED_MARKER = '/assets/map-marker-selected.svg'
const TRANSPARENT_MARKER = '/assets/map-categories/anchor.png'

function supportsMapLabels(): boolean {
  const platform = wx as typeof wx & { getAppBaseInfo?: () => { SDKVersion: string } }
  const version = (platform.getAppBaseInfo?.() ?? wx.getSystemInfoSync()).SDKVersion || ''
  const [major, minor] = version.split('.').map(Number)
  return major >= 3 || (major === 2 && minor >= 12)
}

function formatStars(score: number): string {
  const full = Math.max(0, Math.min(5, Math.round(score || 0)))
  return '★'.repeat(full) + '☆'.repeat(5 - full)
}

function buildMarker(location: LocationItem, selected: boolean, customLabels: boolean): WxMarker {
  const assetBase = `/assets/map-categories/${location.location_category}`
  const marker: WxMarker = {
    id: location.id,
    location_id: location.id,
    latitude: location.latitude,
    longitude: location.longitude,
    title: location.name,
    width: customLabels ? 1 : (selected ? 34 : 26),
    height: customLabels ? 1 : (selected ? 38 : 29),
    iconPath: customLabels ? TRANSPARENT_MARKER : `${assetBase}.svg`,
    labelIcon: `${assetBase}.png`,
    selected,
    zIndex: selected ? 10 : 1,
    selectedIconPath: SELECTED_MARKER,
    anchor: { x: 0.5, y: 1 },
  }
  if (customLabels) {
    marker.customCallout = { display: 'ALWAYS', anchorY: 4 }
  } else {
    marker.callout = {
      content: location.name,
      color: selected ? '#174d5e' : '#152629',
      fontSize: 12,
      borderRadius: 14,
      bgColor: selected ? '#e7f0f1' : '#fafcfb',
      padding: 5,
      display: 'ALWAYS',
    }
  }
  return marker
}

Page({
  data: {
    latitude: DEFAULT_LAT,
    longitude: DEFAULT_LNG,
    scale: DEFAULT_ZOOM,
    markers: [] as WxMarker[],
    customLabels: false,
    mapFailed: false,
    rawLocations: [] as LocationItem[],
    categoryFilters: [ALL_LOCATIONS] as Array<typeof ALL_LOCATIONS | typeof LOCATION_CATEGORY_OPTIONS[number]>,
    activeCategory: 'all' as LocationCategory | 'all',
    schoolName: '加载中...',
    locationsLoading: false,
    locationsError: false,
    selectedLocation: null as MapLocationPanel | null,
    sheetExpanded: false,
    sheetDragging: false,
    sheetDragOffset: 0,
    isLoggedIn: false,
    campusVerified: false,
    myReview: null as LocationReview | null,
    score: 5,
    content: '',
    submitting: false,
    editingReview: false,
    starOptions: [1, 2, 3, 4, 5],
    averageStarsText: '☆☆☆☆☆',
  },

  onLoad() {
    syncTabBarForPage('/pages/map/map')
    this.setData({ customLabels: supportsMapLabels() })
    ;(this as any)._locationRequestVersion = 0
    ;(this as any)._locationsLoadingVersion = null
    ;(this as any)._locationSchoolCode = ''
    ;(this as any)._selectedRequestVersion = 0
    ;(this as any)._hasLoadedLocations = false
    ;(this as any)._sheetScrollTop = 0
    ;(this as any)._unsubscribeAuth = authStore.subscribe(state => {
      const schoolId = campusStore.getState().currentSchool?.id
      this.setData({
        isLoggedIn: state.isLoggedIn,
        campusVerified: canWriteInCurrentSchool(state.user, schoolId),
      })
    })
    ;(this as any)._unsubscribeCampus = campusStore.subscribe(state => {
      const school = state.currentSchool
      const schoolName = (school && school.name) || state.schoolCode
      const user = authStore.getState().user
      const campusVerified = canWriteInCurrentSchool(user, school?.id)
      const schoolChanged = (this as any)._locationSchoolCode !== state.schoolCode
      ;(this as any)._locationSchoolCode = state.schoolCode

      if (!schoolChanged) {
        this.setData({
          schoolName,
          campusVerified,
          latitude: school?.center_lat || DEFAULT_LAT,
          longitude: school?.center_lng || DEFAULT_LNG,
          scale: school?.map_zoom || DEFAULT_ZOOM,
        })
        return
      }

      const version = ((this as any)._locationRequestVersion || 0) + 1
      ;(this as any)._locationRequestVersion = version
      ;(this as any)._hasLoadedLocations = false
      ;(this as any)._sheetScrollTop = 0
      this.setData({
        schoolName,
        campusVerified,
        latitude: school?.center_lat || DEFAULT_LAT,
        longitude: school?.center_lng || DEFAULT_LNG,
        scale: school?.map_zoom || DEFAULT_ZOOM,
        selectedLocation: null,
        sheetExpanded: false,
        sheetDragging: false,
        sheetDragOffset: 0,
        markers: [],
        rawLocations: [],
        categoryFilters: [ALL_LOCATIONS],
        activeCategory: 'all',
      })
      void this.loadLocations(version)
    })
  },

  onUnload() {
    const unsubscribe = (this as any)._unsubscribeCampus
    if (unsubscribe) unsubscribe()
    ;(this as any)._unsubscribeAuth?.()
    ;(this as any)._locationRequestVersion += 1
    ;(this as any)._locationsLoadingVersion = null
    ;(this as any)._selectedRequestVersion += 1
  },

  onShow() {
    syncTabBarForPage('/pages/map/map')
    if ((this as any)._hasLoadedLocations) this.openPendingLocation()
    if (!(this as any)._hasLoadedLocations && (this as any)._locationsLoadingVersion === null) {
      void this.loadLocations((this as any)._locationRequestVersion || 0)
    }
  },

  async loadLocations(version?: number) {
    const requestVersion = version ?? ((this as any)._locationRequestVersion || 0)
    if ((this as any)._locationsLoadingVersion === requestVersion) return

    const schoolCode = campusStore.getState().schoolCode
    ;(this as any)._locationsLoadingVersion = requestVersion
    this.setData({ locationsLoading: true, locationsError: false })
    try {
      const locations = await getLocations(schoolCode)
      if (schoolCode !== campusStore.getState().schoolCode || requestVersion !== ((this as any)._locationRequestVersion || 0)) return
      const available = new Set(locations.map(location => location.location_category))
      const activeCategory = this.data.activeCategory
      const nextCategory = activeCategory === 'all' || available.has(activeCategory) ? activeCategory : 'all'
      this.setData({
        markers: this.buildVisibleMarkers(locations, nextCategory),
        rawLocations: locations,
        categoryFilters: [ALL_LOCATIONS, ...LOCATION_CATEGORY_OPTIONS.filter(item => available.has(item.key))],
        activeCategory: nextCategory,
        selectedLocation: null,
        locationsError: false,
      })
      ;(this as any)._hasLoadedLocations = true
      this.openPendingLocation()
    } catch (e: any) {
      if (schoolCode !== campusStore.getState().schoolCode || requestVersion !== ((this as any)._locationRequestVersion || 0)) return
      console.error('加载地点标记失败', e)
      this.setData({ locationsError: true })
    } finally {
      if ((this as any)._locationsLoadingVersion !== requestVersion) return
      ;(this as any)._locationsLoadingVersion = null
      if (schoolCode === campusStore.getState().schoolCode && requestVersion === ((this as any)._locationRequestVersion || 0)) {
        this.setData({ locationsLoading: false })
      }
    }
  },

  buildVisibleMarkers(locations: LocationItem[], category: LocationCategory | 'all', selectedId?: number) {
    return locations.filter(location => category === 'all' || location.location_category === category)
      .map(location => buildMarker(location, location.id === selectedId, this.data.customLabels))
  },

  onCategoryTap(e: any) {
    const category = e.currentTarget.dataset.category as LocationCategory | 'all'
    if (category === this.data.activeCategory) return
    this.setData({ activeCategory: category })
    this.closeLocationCard()
  },

  openPendingLocation() {
    const target = wx.getStorageSync('map_location_focus')
    if (!target || target.schoolCode !== campusStore.getState().schoolCode) return
    wx.removeStorageSync('map_location_focus')
    const location = this.data.rawLocations.find(item => item.id === target.id)
    if (!location) return
    this.setData({ activeCategory: 'all', latitude: location.latitude, longitude: location.longitude })
    void this.openLocation(location)
  },

  async onMarkerTap(e: any) {
    const markerId = Number(e.detail?.markerId ?? e.currentTarget?.dataset?.id)
    const location = this.data.rawLocations.find(item => item.id === markerId)
    if (location) await this.openLocation(location)
  },

  async openLocation(location: LocationItem) {
    if (this.data.selectedLocation?.location.id === location.id && !this.data.selectedLocation.error) return
    const requestVersion = ((this as any)._selectedRequestVersion || 0) + 1
    ;(this as any)._selectedRequestVersion = requestVersion
    ;(this as any)._sheetScrollTop = 0
    this.setData({
      markers: this.buildVisibleMarkers(this.data.rawLocations, this.data.activeCategory, location.id),
      selectedLocation: {
        location,
        scoreText: location.avg_score > 0 ? location.avg_score.toFixed(1) : '暂无',
        relatedPostCount: Number(location.post_count || 0),
        relatedPosts: [],
        loading: true,
        postsLoading: true,
      },
      averageStarsText: formatStars(location.avg_score || 0),
      myReview: null,
      score: 5,
      content: '',
      submitting: false,
      editingReview: false,
      sheetExpanded: false,
      sheetDragging: false,
      sheetDragOffset: 0,
    })

    const schoolCode = campusStore.getState().schoolCode
    const [detailResult, reviewsResult, postsResult] = await Promise.allSettled([
      getDetail(location.id, schoolCode),
      getReviews(location.id, { page: 1, page_size: 20 }),
      listPosts({ location_id: location.id, status: 'published', sort: 'latest', page: 1, page_size: 5 }),
    ])

    if (
      schoolCode !== campusStore.getState().schoolCode ||
      requestVersion !== ((this as any)._selectedRequestVersion || 0) ||
      !this.data.selectedLocation ||
      this.data.selectedLocation.location.id !== location.id
    ) return

    const detail = detailResult.status === 'fulfilled' ? detailResult.value : undefined
    const postsResponse = postsResult.status === 'fulfilled' ? postsResult.value : undefined
    const posts = postsResponse ? postsResponse.items : []
    const detailError = detailResult.status === 'rejected' ? '地点详情加载失败' : undefined
    const postsError = postsResult.status === 'rejected' ? '相关帖子加载失败' : undefined
    const normalizedLocation = detail?.location || location
    const myReview = detail?.my_review ?? null

    this.setData({
      selectedLocation: {
        location: normalizedLocation,
        scoreText: normalizedLocation.avg_score > 0 ? normalizedLocation.avg_score.toFixed(1) : '暂无',
        relatedPostCount: postsResponse ? postsResponse.total : Number(normalizedLocation.post_count || 0),
        detail,
        relatedPosts: posts,
        loading: false,
        postsLoading: false,
        reviewsLoading: false,
        error: detailError,
        postsError,
      },
      averageStarsText: formatStars(normalizedLocation.avg_score || 0),
      myReview,
      score: myReview ? myReview.score : 5,
      content: myReview ? (myReview.content || '') : '',
      editingReview: false,
    })
  },

  closeLocationCard() {
    ;(this as any)._selectedRequestVersion += 1
    ;(this as any)._sheetScrollTop = 0
    this.setData({
      selectedLocation: null,
      sheetExpanded: false,
      sheetDragging: false,
      sheetDragOffset: 0,
      markers: this.buildVisibleMarkers(this.data.rawLocations, this.data.activeCategory),
    })
  },

  onSheetScroll(e: any) {
    ;(this as any)._sheetScrollTop = Math.max(0, Number(e.detail?.scrollTop || 0))
  },

  onSheetTouchStart(e: any) {
    const touch = e.touches && e.touches[0]
    if (!touch) return
    const startY = touch.clientY ?? touch.pageY
    const expanded = this.data.sheetExpanded
    ;(this as any)._sheetTouchStartY = startY
    ;(this as any)._sheetTouchLastY = startY
    ;(this as any)._sheetTouchStartOffset = Number(this.data.sheetDragOffset || 0)
    ;(this as any)._sheetTouchMode = expanded ? 'expanded' : 'half'
    ;(this as any)._sheetPullFromExpanded = expanded && Number((this as any)._sheetScrollTop || 0) <= 1
    ;(this as any)._sheetGestureBlocked = false
    if (!expanded) this.setData({ sheetDragging: true })
  },

  onSheetTouchMove(e: any) {
    const touch = e.touches && e.touches[0]
    const startY = (this as any)._sheetTouchStartY
    if (!touch || typeof startY !== 'number') return
    const currentY = touch.clientY ?? touch.pageY
    const lastY = Number((this as any)._sheetTouchLastY ?? startY)
    ;(this as any)._sheetTouchLastY = currentY

    if ((this as any)._sheetTouchMode === 'expanded') {
      const scrollTop = Number((this as any)._sheetScrollTop || 0)
      const movingDown = currentY > lastY

      if (scrollTop > 1) {
        ;(this as any)._sheetPullFromExpanded = false
        ;(this as any)._sheetGestureBlocked = true
        return
      }
      if (!(this as any)._sheetPullFromExpanded) {
        if (!movingDown) {
          ;(this as any)._sheetGestureBlocked = true
          return
        }
        ;(this as any)._sheetPullFromExpanded = true
        ;(this as any)._sheetTouchStartY = currentY
        ;(this as any)._sheetGestureBlocked = false
        return
      }

      const pullDelta = currentY - Number((this as any)._sheetTouchStartY)
      const maxDrag = this.getSheetMaxDrag()
      const offset = Math.max(0, Math.min(maxDrag, pullDelta))
      if (offset === 0 && !this.data.sheetDragging) {
        ;(this as any)._sheetGestureBlocked = true
        return
      }
      ;(this as any)._sheetGestureBlocked = false
      this.setData({
        sheetDragging: true,
        sheetDragOffset: offset,
      })
      return
    }

    const deltaY = currentY - startY
    const startOffset = Number((this as any)._sheetTouchStartOffset || 0)
    const maxDrag = this.getSheetMaxDrag()
    const offset = Math.max(-maxDrag, Math.min(150, startOffset + deltaY))
    ;(this as any)._sheetGestureBlocked = startOffset === 0 && offset === 0 && Math.abs(deltaY) < 2
    this.setData({ sheetDragOffset: offset })
  },

  onSheetTouchEnd(e: any) {
    const touch = e.changedTouches && e.changedTouches[0]
    const startY = (this as any)._sheetTouchStartY
    const touchMode = (this as any)._sheetTouchMode
    const blocked = !!(this as any)._sheetGestureBlocked
    if (typeof startY !== 'number') {
      this.setData({ sheetDragging: false, sheetDragOffset: 0 })
      return
    }
    const offset = Number(this.data.sheetDragOffset || 0)
    const endY = touch ? (touch.clientY ?? touch.pageY) : startY + offset
    const deltaY = endY - startY
    ;(this as any)._sheetTouchStartY = undefined
    ;(this as any)._sheetTouchLastY = undefined
    ;(this as any)._sheetTouchMode = undefined
    ;(this as any)._sheetPullFromExpanded = false
    ;(this as any)._sheetGestureBlocked = false
    const maxDrag = this.getSheetMaxDrag()

    if (blocked) {
      this.setData({ sheetDragging: false, sheetDragOffset: 0 })
      return
    }

    if (touchMode === 'expanded') {
      if (!this.data.sheetDragging) return
      this.setData({ sheetDragging: false })
      if (offset >= Math.max(72, maxDrag * 0.18) || deltaY >= 72) {
        ;(this as any)._sheetScrollTop = 0
        this.setData({ sheetExpanded: false, sheetDragOffset: 0 })
        return
      }
      this.setData({ sheetDragOffset: 0 })
      return
    }

    this.setData({ sheetDragging: false })

    if (offset <= -Math.max(72, maxDrag * 0.22) || deltaY <= -72) {
      this.setData({ sheetExpanded: true, sheetDragOffset: 0 })
      return
    }
    if (offset >= 100 || deltaY >= 100) {
      this.closeLocationCard()
      return
    }
    this.setData({ sheetDragOffset: 0 })
  },

  getSheetMaxDrag() {
    try {
      const info = wx.getSystemInfoSync()
      return Math.max(220, Math.round(info.windowHeight * 0.42))
    } catch (e) {
      return 320
    }
  },

  onZoomIn() {
    this.setData({ scale: Math.min(19, this.data.scale + 1) })
  },

  onZoomOut() {
    this.setData({ scale: Math.max(12, this.data.scale - 1) })
  },

  goToLocationsPage() {
    navigateToTab('/pages/locations/locations')
  },

  goToSchoolSelect() {
    wx.navigateTo({ url: '/subpackages/pages/school-select/school-select?mode=switch' })
  },

  retryLocations() {
    void this.loadLocations()
  },

  onMapError() {
    this.closeLocationCard()
    this.setData({ mapFailed: true })
  },

  retryMap() {
    this.setData({ mapFailed: false })
  },

  goToCreateLocation() {
    wx.navigateTo({ url: '/subpackages/pages/locations/locations?mode=create' })
  },

  goToLocationDetail() {
    const panel = this.data.selectedLocation
    if (!panel) return
    wx.navigateTo({ url: `/subpackages/pages/locations/locations?id=${panel.location.id}` })
  },

  goToFactProposal() {
    const panel = this.data.selectedLocation
    if (!panel) return
    wx.navigateTo({ url: `/subpackages/pages/locations/locations?id=${panel.location.id}` })
  },

  onRelatedPostTap(e: any) {
    const id = Number(e.detail.id)
    if (!id) return
    wx.navigateTo({ url: `/pages/post-detail/post-detail?id=${id}` })
  },

  // ============== 评分表单 ==============
  onScoreTap(e: any) {
    const score = Number(e.currentTarget.dataset.score)
    this.setData({ score })
  },

  onContentInput(e: any) {
    this.setData({ content: e.detail.value || '' })
  },

  onStartEditReview() {
    const review = this.data.myReview
    if (review) {
      this.setData({ score: review.score, content: review.content || '', editingReview: true })
    }
  },

  onCancelEditReview() {
    this.setData({ editingReview: false })
  },

  async submitReview() {
    if (!requireLogin('登录后即可评价地点')) return
    if (!this.data.campusVerified) {
      wx.showToast({ title: '请先完成校园认证', icon: 'none' })
      return
    }
    const panel = this.data.selectedLocation
    const id = panel?.location.id
    if (!id) return
    if (!this.data.score) {
      wx.showToast({ title: '请选择评分', icon: 'none' })
      return
    }
    this.setData({ submitting: true })
    try {
      const review = await submitReview(id, {
        score: this.data.score,
        content: (this.data.content || '').trim() || undefined,
      })
      wx.showToast({ title: this.data.myReview ? '评价已更新' : '评价已提交', icon: 'success' })
      const schoolCode = campusStore.getState().schoolCode
      const [detailRes, reviewsRes] = await Promise.all([
        getDetail(id, schoolCode),
        getReviews(id, { page: 1, page_size: 20 }),
      ])
      const normalizedLocation = detailRes.location || panel.location
      const totalReviews = reviewsRes.total ?? normalizedLocation.review_count
      this.setData({
        myReview: review,
        editingReview: false,
        'selectedLocation.location': normalizedLocation,
        'selectedLocation.location.review_count': totalReviews,
        'selectedLocation.scoreText': normalizedLocation.avg_score > 0 ? normalizedLocation.avg_score.toFixed(1) : '暂无',
        averageStarsText: formatStars(normalizedLocation.avg_score || 0),
      })
    } catch (e: any) {
      wx.showToast({ title: e.message || '提交失败', icon: 'none' })
    } finally {
      this.setData({ submitting: false })
    }
  },

  withdrawReview() {
    const panel = this.data.selectedLocation
    const id = panel?.location.id
    if (!id) return
    wx.showModal({
      title: '提示',
      content: '确定撤回这条评价？',
      success: async res => {
        if (!res.confirm) return
        this.setData({ submitting: true })
        try {
          await withdrawReview(id)
          wx.showToast({ title: '评价已撤回', icon: 'success' })
          const schoolCode = campusStore.getState().schoolCode
          const [detailRes, reviewsRes] = await Promise.all([
            getDetail(id, schoolCode),
            getReviews(id, { page: 1, page_size: 20 }),
          ])
          const normalizedLocation = detailRes.location || panel.location
          const totalReviews = reviewsRes.total ?? normalizedLocation.review_count
          this.setData({
            myReview: null,
            editingReview: false,
            score: 5,
            content: '',
            'selectedLocation.location': normalizedLocation,
            'selectedLocation.location.review_count': totalReviews,
            'selectedLocation.scoreText': normalizedLocation.avg_score > 0 ? normalizedLocation.avg_score.toFixed(1) : '暂无',
            averageStarsText: formatStars(normalizedLocation.avg_score || 0),
          })
        } catch (e: any) {
          wx.showToast({ title: e.message || '撤回失败', icon: 'none' })
        } finally {
          this.setData({ submitting: false })
        }
      },
    })
  },

  goToLogin() {
    wx.navigateTo({ url: '/pages/login/login' })
  },
})
