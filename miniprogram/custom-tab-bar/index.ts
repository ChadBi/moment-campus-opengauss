import { getCurrentPageTabBarIndex, getPreparedTabBarPath, getTabBarIndex, getTabBarPath, prepareTabBarSwitch, setPreparedTabBarPath, setTabBarIndex } from '../utils/tab-navigation'
import { requireLogin } from '../utils/auth-guard'

Component({
  data: {
    selected: 0,
    entries: [
      { key: 'map', index: 1, path: '/pages/map/map', label: '地图', icon: 'map' },
      { key: 'posts', index: 0, path: '/pages/home/home', label: '帖子', icon: 'home' },
      { key: 'locations', index: -1, path: '/subpackages/pages/locations/locations', label: '地点', icon: 'map-pin' },
      { key: 'search', index: 2, path: '/pages/search/search', label: '搜索', icon: 'search' },
      { key: 'notifications', index: -1, path: '/pages/notifications/notifications', label: '通知', icon: 'bell' },
      { key: 'profile', index: 4, path: '/pages/profile/profile', label: '我的', icon: 'user' },
    ]
  },

  lifetimes: {
    attached() {
      const preparedPath = getPreparedTabBarPath()
      const currentPageSelected = getCurrentPageTabBarIndex()
      const selected = currentPageSelected ?? (preparedPath ? getTabBarIndex(preparedPath) : getTabBarIndex())
      if (currentPageSelected !== null) {
        setTabBarIndex(currentPageSelected)
        setPreparedTabBarPath(getTabBarPath(currentPageSelected))
      }
      if (selected !== null && selected !== this.data.selected) {
        this.setData({ selected })
      }
    },
  },

  methods: {
    switchTab(e: any) {
      const entry = this.data.entries.find(item => item.key === e.currentTarget.dataset.key)
      if (!entry || (this as any)._switching) return
      const { path, index } = entry
      if (index < 0) {
        if (entry.key === 'notifications' && !requireLogin('登录后即可查看通知')) return
        ;(this as any)._switching = true
        wx.navigateTo({
          url: path,
          fail: () => wx.showToast({ title: '页面打开失败，请稍后再试', icon: 'none' }),
          complete: () => { (this as any)._switching = false },
        })
        return
      }

      if (this.data.selected === index) return

      const previousSelected = this.data.selected
      const previousPath = getTabBarPath(previousSelected)
      // 源页面保持原高亮；目标页面显示后，由自己的 onShow 一次性同步高亮。
      ;(this as any)._switching = true
      prepareTabBarSwitch(path)
      wx.switchTab({
        url: path,
        success: () => undefined,
        fail: error => {
          setTabBarIndex(previousSelected)
          setPreparedTabBarPath(previousPath)
          console.error('切换底部页面失败', { path, index, error })
          wx.showToast({ title: '页面切换失败，请稍后再试', icon: 'none' })
        },
        complete: () => {
          ;(this as any)._switching = false
        },
      })
    }
  }
})
