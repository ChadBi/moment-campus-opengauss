import { http, resolveImageUrl, getAccessToken } from './request'
import { BASE_URL } from '../config/env'
import { DEFAULT_SCHOOL_CODE } from '../config/default-school'

export async function uploadImage(filePath: string): Promise<{ url: string; thumbnail_url?: string }> {
  return new Promise((resolve, reject) => {
    const token = getAccessToken()
    const schoolCode = wx.getStorageSync('school_code') || DEFAULT_SCHOOL_CODE

    wx.uploadFile({
      url: `${BASE_URL}/upload/image`,
      filePath,
      name: 'file',
      header: {
        'Authorization': `Bearer ${token}`,
        'X-School-Code': schoolCode,
      },
      success: res => {
        try {
          const data = JSON.parse(res.data)
          const url = data.url || data.path
          resolve({ url: resolveImageUrl(url), thumbnail_url: data.thumbnail_url ? resolveImageUrl(data.thumbnail_url) : undefined })
        } catch {
          reject(new Error('上传响应解析失败'))
        }
      },
      fail: err => reject(err),
    })
  })
}

export async function uploadAvatar(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const token = getAccessToken()
    const schoolCode = wx.getStorageSync('school_code') || DEFAULT_SCHOOL_CODE

    wx.uploadFile({
      url: `${BASE_URL}/users/me/avatar`,
      filePath,
      name: 'file',
      header: {
        Authorization: token ? `Bearer ${token}` : '',
        'X-School-Code': schoolCode,
      },
      success: res => {
        try {
          const data = JSON.parse(res.data)
          if (res.statusCode < 200 || res.statusCode >= 300) {
            reject(new Error(data.detail || data.message || '头像上传失败'))
            return
          }
          const avatarUrl = data.data?.avatar_url || data.avatar_url
          if (!avatarUrl) {
            reject(new Error('头像上传响应缺少地址'))
            return
          }
          resolve(resolveImageUrl(avatarUrl))
        } catch {
          reject(new Error('头像上传响应解析失败'))
        }
      },
      fail: err => reject(err),
    })
  })
}

export async function chooseAndUploadImage(count: number = 1): Promise<Array<{ image_url: string; thumbnail_url?: string }>> {
  // 与后端校验一致：单张 ≤5MB、仅 jpg/png/gif、总张数上限 9
  const MAX_IMAGE_SIZE = 5 * 1024 * 1024
  const ALLOWED_IMAGE_TYPES = /\.(jpe?g|png|gif)$/i
  const safeCount = Math.max(1, Math.min(Math.floor(count), 9))

  const res = await new Promise<any>((resolve, reject) => {
    wx.chooseMedia({
      count: safeCount,
      mediaType: ['image'],
      sourceType: ['album', 'camera'],
      maxDuration: 30,
      camera: 'back',
      success: resolve,
      fail: reject,
    })
  })

  const images: Array<{ image_url: string; thumbnail_url?: string }> = []
  for (const file of res.tempFiles) {
    if (file.size > MAX_IMAGE_SIZE) {
      wx.showToast({ title: '图片不能超过5MB', icon: 'none' })
      continue
    }
    if (!ALLOWED_IMAGE_TYPES.test(file.tempFilePath || '')) {
      wx.showToast({ title: '仅支持 jpg/png/gif 图片', icon: 'none' })
      continue
    }
    try {
      const { url, thumbnail_url } = await uploadImage(file.tempFilePath)
      images.push({ image_url: url, thumbnail_url })
    } catch (e) {
      console.error('图片上传失败', e)
    }
  }
  return images
}
