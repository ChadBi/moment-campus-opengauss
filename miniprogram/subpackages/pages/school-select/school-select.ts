import { getCurrentSchool, joinSchool, listSchools } from '../../../services/schools'
import { authStore } from '../../../store/auth'
import { campusStore } from '../../../store/campus'
import { resolveImageUrl } from '../../../services/request'
import { clearSchoolCache } from '../../../utils/school-cache'
import { isRegistrationSchool } from '../../../utils/campus-permission'

interface SchoolView {
  id: number
  code: string
  name: string
  description?: string
  province?: string
  city?: string
  center_lat: number
  center_lng: number
  map_zoom: number
  is_active: boolean
  logoUrl: string
  logoText: string
  region: string
  selected: boolean
}

function getSchoolLogoText(name: string, code: string): string {
  const compactName = String(name || '').replace(/大学|学院|学校/g, '')
  if (compactName) return compactName.slice(0, 2)
  return String(code || '校').slice(0, 3).toUpperCase()
}

Page({
  data: {
    schools: [] as SchoolView[],
    filteredSchools: [] as SchoolView[],
    searchQuery: '' as string,
    selectedId: 0 as number,
    selectedCode: '' as string,
    selectedName: '' as string,
    currentCode: '',
    currentName: '',
    readOnlySelection: false,
    loading: true,
    loadError: '',
    submitting: false,
  },

  async onLoad(options?: { mode?: string }) {
    if (options?.mode === 'switch') wx.setNavigationBarTitle({ title: '切换学校' })
    await this.loadSchools()
  },

  async loadSchools() {
    this.setData({ loading: true, loadError: '' })
    try {
      const res = await listSchools()
      const currentCode = campusStore.getState().schoolCode
      const schools: SchoolView[] = res.filter(school => school.is_active).map(s => ({
        ...s,
        logoUrl: resolveImageUrl(s.logo_url),
        logoText: getSchoolLogoText(s.name, s.code),
        region: [...new Set([s.province, s.city].filter(Boolean))].join(' · '),
        selected: s.code === currentCode,
      }))
      const current = schools.find(school => school.code === currentCode)
      this.setData({
        schools,
        filteredSchools: schools,
        searchQuery: '',
        currentCode,
        currentName: current?.name || '',
        selectedId: current?.id || 0,
        selectedCode: (current && current.code) || '',
        selectedName: (current && current.name) || '',
      })
    } catch (e: any) {
      this.setData({ loadError: e.message || '加载学校失败' })
    } finally {
      this.setData({ loading: false })
    }
  },

  onSearchInput(e: any) {
    const searchQuery = String(e?.detail?.value || '')
    const filteredSchools = this.filterSchools(searchQuery)
    this.setData({ searchQuery, filteredSchools })
  },

  filterSchools(searchQuery: string, schools = this.data.schools): SchoolView[] {
    const terms = searchQuery.toLowerCase().trim().split(/\s+/).filter(Boolean)
    if (!terms.length) return schools
    return schools.filter(school => {
      const searchable = [school.name, school.code, school.province, school.city, school.description]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
      return terms.every(term => searchable.includes(term))
    })
  },

  clearSearch() {
    this.setData({ searchQuery: '', filteredSchools: this.data.schools })
  },

  onEmptyAction() {
    if (this.data.searchQuery) this.clearSearch()
    else void this.loadSchools()
  },

  onSelectSchool(e: any) {
    if (this.data.submitting) return
    wx.hideKeyboard({ fail: () => {} })
    const id = Number(e.currentTarget.dataset.id)
    const schools = this.data.schools.map(s => ({
      ...s,
      selected: s.id === id,
    }))
    const selected = schools.find(s => s.id === id)
    const user = authStore.getState().user
    this.setData({
      schools,
      filteredSchools: this.filterSchools(this.data.searchQuery, schools),
      selectedId: id,
      selectedCode: selected?.code || '',
      selectedName: selected?.name || '',
      readOnlySelection: Boolean(selected && user && user.role !== 'super_admin' && !isRegistrationSchool(user, selected.id)),
    })
  },

  async onConfirm() {
    const code = this.data.selectedCode
    if (!code) {
      wx.showToast({ title: '请先选择学校', icon: 'none' })
      return
    }
    if (this.data.submitting) return
    if (code === this.data.currentCode) {
      wx.navigateBack({ delta: 1 })
      return
    }
    this.setData({ submitting: true })
    try {
      const oldState = campusStore.getState()
      const selected = this.data.schools.find(item => item.code === code)
      if (!selected) throw new Error('学校信息不存在，请重新选择')

      // 游客切换的是本地浏览租户，不创建/修改账号学校绑定。
      const authState = authStore.getState()
      if (!authState.isLoggedIn) {
        clearSchoolCache(oldState.schoolCode)
        campusStore.setSchool(selected)
        wx.showToast({ title: '浏览学校已切换', icon: 'success' })
        wx.navigateBack({ delta: 1 })
        return
      }

      await joinSchool(code)
      const school = await getCurrentSchool(code).catch(() => selected)
      clearSchoolCache(oldState.schoolCode)
      campusStore.setSchool(school)
      const user = authState.user
      if (user) authStore.setUser({ ...user, school_id: school.id })
      wx.showToast({ title: '切换成功', icon: 'success' })
      wx.navigateBack({ delta: 1 })
    } catch (e: any) {
      wx.showToast({ title: e.message || '切换失败', icon: 'none' })
    } finally {
      this.setData({ submitting: false })
    }
  },
})
