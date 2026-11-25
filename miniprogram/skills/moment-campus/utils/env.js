const ONLINE_HOST = 'https://campus.chaina1.com';
const DEV_LAN_HOST = '192.168.3.10';
const DEFAULT_SCHOOL_CODE = 'pku';

// 小程序技能在独立分包中运行，不能引用主包的环境模块。
function resolveApiHost() {
  if (typeof wx === 'undefined') return ONLINE_HOST;

  try {
    const account = typeof wx.getAccountInfoSync === 'function' && wx.getAccountInfoSync();
    if (!account || !account.miniProgram || account.miniProgram.envVersion !== 'develop') {
      return ONLINE_HOST;
    }
  } catch {
    return ONLINE_HOST;
  }

  const device = typeof wx.getDeviceInfo === 'function' ? wx.getDeviceInfo() : wx.getSystemInfoSync?.();
  const host = device?.platform === 'devtools' ? '127.0.0.1' : DEV_LAN_HOST;
  return `http://${host}:8000`;
}

module.exports = { API_HOST: resolveApiHost(), DEFAULT_SCHOOL_CODE };
