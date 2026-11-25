Page({
  data: { redirectFailed: false },

  onLoad() {
    this.goToLogin()
  },

  goToLogin() {
    this.setData({ redirectFailed: false })
    wx.redirectTo({
      url: '/pages/login/login',
      fail: () => this.setData({ redirectFailed: true }),
    })
  },
})
