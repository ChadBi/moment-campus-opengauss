import { api } from './api';
import type { LocationType } from '../constants/locationTypes';

/**
 * PUB-01.1: 发布表单动态数据来源
 *
 * 后端端点（app/api/categories.py）：
 *   GET /categories      当前学校启用的分类
 *   GET /locations       当前学校地点（含 is_verified 字段）
 *   POST /locations      创建新地点（is_verified=false，进核验队列）
 *
 * 所有 GET 接口依赖 Axios 拦截器注入的 X-School-Code 头实现租户隔离。
 *
 * Task 1.2 调整：移除 GET /post-types 与 PostTypeListItem（PostType 模型已删除，
 * 分类与类型合并为由后端动态提供的统一「信息分类」）
 */

/** 分类列表项（后端 CategoryResponse） */
export interface CategoryListItem {
  id: number;
  name: string;
  code: string;
  icon: string;
  description?: string | null;
  sort_order: number;
}

/** 地点列表项（后端 LocationResponse） */
export interface LocationListItem {
  id: number;
  school_id: number;
  location_category: LocationType;
  name: string;
  latitude: number;
  longitude: number;
  description?: string | null;
  building?: string | null;
  floor?: string | null;
  /** PUB-01.2：是否已核验（用户自建地点为 false，进核验队列） */
  is_verified: boolean;
  /** REV-01：评分汇总 */
  avg_score: number;
  rating_count: number;
  review_count: number;
  post_count: number;
}

/** 新建地点请求体 */
export interface CreateLocationRequest {
  name: string;
  location_category?: LocationType;
  latitude: number;
  longitude: number;
  description?: string;
  building?: string;
  floor?: string;
}

/** 创建地点响应 */
export interface CreateLocationResponse {
  location: LocationListItem;
  message: string;
  needs_review: boolean;
}

// 注：PostTemplateListItem 与 listPublicTemplates 已随发布主体功能移除
// （后端 /categories/templates 接口与 post_templates 表已删除）。

export const categoriesApi = {
  /** 获取当前学校启用的分类列表 */
  listCategories: async (): Promise<CategoryListItem[]> => {
    const response = await api.get('/categories');
    return response.data;
  },

  /** 获取当前学校已核验通过的地点列表 */
  listLocations: async (): Promise<LocationListItem[]> => {
    const response = await api.get('/locations');
    return response.data;
  },

  /** 创建新地点：管理员直接通过，普通用户提交后待审核 */
  createLocation: async (data: CreateLocationRequest): Promise<CreateLocationResponse> => {
    const response = await api.post('/locations', data);
    return response.data;
  },
};
