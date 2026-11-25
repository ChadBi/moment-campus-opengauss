import { TAB_BAR_ENTRIES, getCurrentPageTabBarIndex, getPreparedTabBarPath, getTabBarIndex, getTabBarPath, prepareTabBarSwitch, setPreparedTabBarPath, setTabBarIndex } from '../utils/tab-navigation'

Component({
  properties: {
    activePath: { type: String, value: '' },
  },
  data: {
    selected: 0,
    entries: TAB_BAR_ENTRIES.map((entry, index) => ({ ...entry, index })),
  },

  lifetimes: {
    attached() {
      if (this.data.activePath) {
        this.setData({ selected: getTabBarIndex(this.data.activePath) ?? 0 })
        return
      }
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
      if (!this.data.activePath && this.data.selected === index) return

      const previousSelected = getTabBarIndex() ?? this.data.selected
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
