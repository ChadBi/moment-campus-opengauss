import { api } from './api';
import { useAuthStore } from '../store/useAuthStore';
import { useCampusStore } from '../store/useCampusStore';
import type {
  AIAgentStep,
  AICitation,
  AISearchRequest,
  AISearchResponse,
  PaginatedResponse,
  Post,
} from '../types';

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || 'http://localhost:8000/api/v1';

export interface AISearchStreamCallbacks {
  onStep?: (step: AIAgentStep) => void;
  onResults?: (results: AISearchResponse) => void;
  onDelta?: (text: string) => void;
  onDone?: (payload: {
    answer?: string | null;
    suggestions?: string[];
    citations?: AICitation[];
    ai_log_id?: number | null;
  }) => void;
}

/**
 * DSC-01.1: 搜索筛选参数（与后端 app/api/search.py 对齐）
 *
 * 后端端点 GET /search 支持：
 *   keyword / category_id / location_id / post_type_id / tag
 *   / status（published|expired|valid） / date_from / date_to
 *   / sort（latest|hottest|active） / page / page_size
 *
 * 响应为 PaginatedResponse<Post>（含 total/total_pages/has_more）。
 * 所有 GET 依赖 Axios 拦截器注入的 X-School-Code 头实现租户隔离。
 *
 * AI-02.2: 额外提供 aiSearch 方法对应 POST /search/ai，
 * 支持自然语言查询、可编辑筛选 Chip、匹配理由展示、降级提示。
 */

/** 有效状态筛选 */
export type SearchStatusFilter = 'published' | 'expired' | 'valid';

/** 排序方式（与后端 pattern 对齐） */
export type SearchSort = 'latest' | 'hottest' | 'active';

interface SearchParams {
  keyword?: string;
  category_id?: number;
  location_id?: number;
  post_type_id?: number;
  tag?: string;
  status?: SearchStatusFilter;
  /** ISO 字符串，后端按 created_at >= date_from 过滤 */
  date_from?: string;
  /** ISO 字符串，后端按 created_at <= date_to 过滤 */
  date_to?: string;
  sort?: SearchSort;
  page?: number;
  page_size?: number;
}

export const searchApi = {
  /**
   * DSC-01.1: 普通搜索，支持多维度筛选 + 排序 + 分页
   * 返回 PaginatedResponse<Post>，前端可基于 has_more 判断是否可加载更多。
   */
  search: async (params: SearchParams = {}): Promise<PaginatedResponse<Post>> => {
    // 过滤掉 undefined 值，避免 axios 把 'undefined' 字符串作为参数发送
    const cleaned = Object.fromEntries(
      Object.entries(params).filter(
        ([, v]) => v !== undefined && v !== null && v !== ''
      )
    );
    const response = await api.get('/search', { params: cleaned });
    return response.data;
  },

  /**
   * AI-02.2: AI 结构化搜索
   *
   * 流程：
   * 1. 自然语言 query → 后端调用 AI Provider 解析为结构化意图
   * 2. 用户可在前端编辑筛选 Chip，编辑后通过 overrides 字段覆盖 AI 解析结果
   * 3. 失败时后端降级为普通搜索，返回 fallback=true 与降级原因
   *
   * 响应包含：意图（intent）、匹配理由（match_reasons）、确定性分数（scores）、
   * 降级标记（fallback）、降级原因（fallback_reason）。
   */
  aiSearch: async (payload: AISearchRequest): Promise<AISearchResponse> => {
    const response = await api.post('/search/ai', payload);
    return response.data;
  },

  /**
   * AI Agent 搜索（SSE 流式打字机输出）
   * 实时回调 Agent 检索步骤、命中结果列表、打字机回答增量及收尾引用建议。
   */
  aiSearchStream: async (
    payload: AISearchRequest,
    callbacks: AISearchStreamCallbacks,
    signal?: AbortSignal
  ): Promise<void> => {
    const token = useAuthStore.getState().accessToken;
    const schoolCode = useCampusStore.getState().currentSchoolCode;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (schoolCode) headers['X-School-Code'] = schoolCode;

    const res = await fetch(`${API_BASE_URL}/search/ai/stream`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal,
    });

    if (!res.ok || !res.body) {
      let detail = `AI 搜索请求失败 (${res.status})`;
      try {
        const errJson = (await res.json()) as { detail?: string };
        if (errJson?.detail) detail = errJson.detail;
      } catch {
        // ignore
      }
      throw new Error(detail);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';

    const dispatchBlock = (block: string) => {
      const lines = block.split(/\r?\n/);
      let eventName = 'message';
      const dataLines: string[] = [];
      for (const line of lines) {
        if (line.startsWith('event:')) {
          eventName = line.slice(6).trim();
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trimStart());
        }
      }
      if (dataLines.length === 0) return;
      const rawData = dataLines.join('\n');
      let parsed: unknown = rawData;
      try {
        parsed = JSON.parse(rawData);
      } catch {
        // keep raw
      }
      if (eventName === 'step') {
        callbacks.onStep?.(parsed as AIAgentStep);
      } else if (eventName === 'results') {
        callbacks.onResults?.(parsed as AISearchResponse);
      } else if (eventName === 'delta') {
        const text = (parsed as { text?: string })?.text ?? '';
        if (text) callbacks.onDelta?.(text);
      } else if (eventName === 'done') {
        callbacks.onDone?.(
          parsed as {
            answer?: string | null;
            suggestions?: string[];
            citations?: AICitation[];
            ai_log_id?: number | null;
          }
        );
      }
    };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split(/\r?\n\r?\n/);
      buffer = blocks.pop() ?? '';
      for (const block of blocks) {
        if (block.trim()) dispatchBlock(block);
      }
    }
    if (buffer.trim()) {
      dispatchBlock(buffer);
    }
  },
};
