export const LOCATION_CATEGORIES = {
  study: { label: '学习', path: 'M12 6c-3-2-6-2-9-1v14c3-1 6-1 9 1 3-2 6-2 9-1V5c-3-1-6-1-9 1v14' },
  dining: { label: '餐饮', path: 'M4 3v5a3 3 0 0 0 6 0V3M7 3v18m11 0V3c-3 2-4 5-4 9h4' },
  sports: { label: '运动', path: 'M5 5l14 14M3 8l5-5m1 10 4-4m3 12 5-5M2 6l4-4m12 20 4-4' },
  scenery: { label: '风景', path: 'M9 3 4 10h2l-3 5h12l-3-5h2L9 3Zm0 12v6m8-15 4 6h-2l2 4h-4v5' },
  access: { label: '出入', path: 'M3 9h18L12 3 3 9Zm2 3v6m5-6v6m4-6v6m5-6v6M3 21h18' },
  residence: { label: '住宿', path: 'm3 11 9-8 9 8v10h-6v-6H9v6H3V11Z' },
  services: { label: '生活服务', path: 'M3 8h13v6a5 5 0 0 1-5 5H8a5 5 0 0 1-5-5V8Zm13 1h3a2 2 0 0 1 0 4h-3M7 3v2m5-2v2' },
  public_space: { label: '公共空间', path: 'M10 10a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm-6 9v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2m0-14a3 3 0 0 1 0 6m1 2a4 4 0 0 1 4 4v2' },
  other: { label: '其他', path: 'M20 10c0 5-8 11-8 11S4 15 4 10a8 8 0 1 1 16 0Zm-5 0a3 3 0 1 0-6 0 3 3 0 0 0 6 0Z' },
}

export type LocationCategory = keyof typeof LOCATION_CATEGORIES

export const LOCATION_CATEGORY_OPTIONS = (Object.keys(LOCATION_CATEGORIES) as LocationCategory[])
  .map(key => ({ key, label: LOCATION_CATEGORIES[key].label, icon: `location-${key}` }))

export const ALL_LOCATIONS = { key: 'all', label: '全部', icon: 'layers' } as const

const LEGACY_TYPES: Record<string, LocationCategory> = {
  教学楼: 'study', 食堂: 'dining', 运动场: 'sports', 宿舍: 'residence', 服务点: 'services',
}

export function resolveLocationCategory(value: unknown, description?: string): LocationCategory {
  if (typeof value === 'string' && Object.prototype.hasOwnProperty.call(LOCATION_CATEGORIES, value)) {
    return value as LocationCategory
  }
  const legacy = typeof description === 'string'
    ? description.match(/^\s*场所类型[：:]\s*([^\r\n，、；;]+)/)?.[1].trim()
    : undefined
  if (!legacy) return 'other'
  return LEGACY_TYPES[legacy] || LOCATION_CATEGORY_OPTIONS.find(item => item.label === legacy)?.key || 'other'
}
