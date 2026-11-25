const UPDATE_MESSAGE: Record<string, string> = {
  checking: '微信正在检查更新',
  downloading: '正在下载新版本',
  current: '已是最新版本',
  failed: '更新下载失败，请稍后重新打开小程序',
  unavailable: '当前微信版本不支持自动更新',
}

Page({
  data: { version: '' },

  onLoad() {
    const info = wx.getAccountInfoSync().miniProgram
    const label = info.envVersion === 'release' ? '正式版' : info.envVersion === 'trial' ? '体验版' : '开发版'
    this.setData({ version: info.version ? label + ' ' + info.version : label })
  },

  checkUpdate() {
    const { updateStatus } = getApp().globalData
    if (updateStatus === 'ready') {
      wx.showModal({
        title: '新版本已下载',
        content: '重启小程序后应用更新。',
        confirmText: '立即重启',
        success: result => {
          if (result.confirm) wx.getUpdateManager().applyUpdate()
        },
      })
      return
    }
    wx.showToast({ title: UPDATE_MESSAGE[updateStatus] || UPDATE_MESSAGE.checking, icon: 'none' })
  },

  goToAgreement() {
    wx.navigateTo({ url: '/pages/agreement/agreement' })
  },

  goToPrivacy() {
    wx.navigateTo({ url: '/pages/privacy/privacy' })
  },
})
