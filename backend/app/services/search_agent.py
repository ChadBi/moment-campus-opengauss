"""AI 搜索自主检索 Agent 与 SSE 流式回答服务。

架构流程：
1. 输入安全校验（敏感词拦截）→ 命中直接降级普通搜索。
2. 受控多步 Agent 工具调用（最多 3 轮，非思考模式 thinking=False）：
   - search_locations: 检索校内地点档案（坐标/核验状态/评分）
   - search_posts: 混合检索校内有效且未证伪帖子（512 维向量 + 关键词）
   - get_location_knowledge: 读取地点稳定资料、已审此刻摘要与评价
   - get_post_detail_and_comments: 读取高相关帖完整正文与最新评论
3. 汇总全量混合检索列表（保证分页、分数、匹配理由完整且实时过滤过期/证伪）。
4. 基于真实工具证据流式生成 AI 回答与行动建议（SSE token 级打字机输出），
   所有引用 ID 严格校验自本次检索到的真实站内实体，杜绝编造。
5. 若处于测试 Mock 模式、overrides 编辑模式或 Agent 异常，无缝降级到单轮 AI 搜索或普通搜索。
"""
from __future__ import annotations

import hashlib
import json
import logging
import re
import time
from datetime import datetime
from typing import Any, AsyncIterator, Optional

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import joinedload, selectinload

from app.ai.exceptions import OUTPUT_STATUS_SUCCESS
from app.ai.provider import AIProvider
from app.config import settings
from app.core.tenant import TenantContext
from app.database import async_session_maker
from app.models.ai_invocation_log import AIInvocationLog
from app.models.category import Category
from app.models.comment import Comment
from app.models.location import Location
from app.models.location_fact import LocationFact
from app.models.location_review import LocationReview
from app.models.location_summary import LocationSummaryVersion
from app.models.post import Post
from app.models.search_history import SearchHistory
from app.models.user import User
from app.schemas.search import (
    AIAgentStep,
    AICitation,
    AISearchIntent,
    AISearchIntentFilters,
    AISearchOverrides,
    AISearchRequest,
    AISearchResponse,
)
from app.services.ai_search import (
    _check_sensitive,
    _compute_score,
    _fallback_search,
    _load_semantic_scores,
    _load_whitelists,
    _paginate,
    _query_posts,
    _sort_posts,
    _to_post_list_response,
    _validate_intent,
    execute_ai_search,
)
from app.services.embedding_service import generate_embedding

logger = logging.getLogger(__name__)

_MAX_AGENT_STEPS = 3
_SUGGESTIONS_DELIMITER = "\n---SUGGESTIONS---\n"

_AGENT_TOOLS: list[dict[str, Any]] = [
    {
        "type": "function",
        "function": {
            "name": "search_locations",
            "description": "检索当前学校内的校园地点档案（如打印店、图书馆、食堂、教学楼等），返回地点ID、名称、楼栋和评分。",
            "parameters": {
                "type": "object",
                "properties": {
                    "keyword": {
                        "type": "string",
                        "description": "地点关键词，如'打印'、'图书馆'、'南门'",
                    },
                },
                "required": ["keyword"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "search_posts",
            "description": "在当前学校内进行语义与关键词混合检索（自动过滤已过期和已证伪帖子），返回最相关的校园帖子列表。",
            "parameters": {
                "type": "object",
                "properties": {
                    "query": {
                        "type": "string",
                        "description": "用于语义匹配的检索描述",
                    },
                    "keyword": {
                        "type": ["string", "null"],
                        "description": "核心关键词（2-6字），可为空",
                    },
                    "category": {
                        "type": ["string", "null"],
                        "description": "分类名称（需匹配校内可用分类，不确定时传 null）",
                    },
                    "sort": {
                        "type": "string",
                        "enum": ["relevance", "latest", "hottest", "active"],
                        "description": "排序方式，默认 relevance",
                    },
                    "limit": {
                        "type": "integer",
                        "description": "返回条数，建议 6-12",
                    },
                },
                "required": ["query"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "get_location_knowledge",
            "description": "获取指定地点的官方核验/稳定资料、已审核AI此刻摘要及近期用户评价。适合核实营业时间、位置细节或口碑。",
            "parameters": {
                "type": "object",
                "properties": {
                    "location_id": {
                        "type": "integer",
                        "description": "地点 ID（来自 search_locations 或 search_posts 结果）",
                    },
                },
                "required": ["location_id"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "get_post_detail_and_comments",
            "description": "读取指定帖子的完整正文与最新评论，用于核对细节、营业状态变化或经验补充。",
            "parameters": {
                "type": "object",
                "properties": {
                    "post_id": {
                        "type": "integer",
                        "description": "帖子 ID（来自 search_posts 结果）",
                    },
                },
                "required": ["post_id"],
            },
        },
    },
]


def _get_openai_client():
    from openai import AsyncOpenAI

    kwargs: dict[str, Any] = {
        "api_key": settings.AI_API_KEY,
        "timeout": min(float(settings.AI_TIMEOUT or 30.0), 45.0),
    }
    if settings.AI_API_BASE:
        kwargs["base_url"] = settings.AI_API_BASE
    return AsyncOpenAI(**kwargs)


def _is_deepseek() -> bool:
    return (
        settings.AI_MODEL.lower().startswith("deepseek-")
        or "deepseek.com" in (settings.AI_API_BASE or "").lower()
    )


def _sse_event(event: str, data: Any) -> str:
    payload = json.dumps(data, ensure_ascii=False, default=str)
    return f"event: {event}\ndata: {payload}\n\n"


def _build_deterministic_summary(resp: AISearchResponse, query: str) -> tuple[str, list[str], list[AICitation]]:
    """为 Mock/overrides/降级场景构造简洁可靠的本地总结与引用，不虚构内容。"""
    citations: list[AICitation] = []
    if not resp.items:
        return (
            f"暂时没有找到与「{query}」直接匹配的校内有效动态，建议尝试换个更简短的关键词，或查看相关地点档案。",
            ["换用更短的核心词再搜一次", "切换到普通搜索按分类筛选"],
            [],
        )

    lines = [f"共为你检索到 {resp.total} 条校内有效相关信息，重点参考如下："]
    for item in resp.items[:3]:
        pid = getattr(item, "id", None) if not isinstance(item, dict) else item.get("id")
        title = getattr(item, "title", None) if not isinstance(item, dict) else item.get("title")
        loc = getattr(item, "location", None) if not isinstance(item, dict) else item.get("location")
        loc_name = (getattr(loc, "name", None) if not isinstance(loc, dict) else loc.get("name")) if loc else None
        if pid and title:
            citations.append(AICitation(type="post", id=int(pid), title=str(title)))
            prefix = f"「{loc_name}」" if loc_name else ""
            lines.append(f"- {prefix}{title} [帖子#{pid}]")

    suggestions = ["查看排在前面的原帖详情与评论", "按地点或分类进一步筛选"]
    return "\n".join(lines), suggestions, citations


class _SearchAgentToolbox:
    """强绑定 TenantContext 的 Agent 只读工具集。"""

    def __init__(
        self,
        db: AsyncSession,
        tenant: TenantContext,
        categories: list[Category],
        locations: list[Location],
    ) -> None:
        self.db = db
        self.tenant = tenant
        self.categories = categories
        self.locations = locations
        self.evidence_posts: dict[int, Post] = {}
        self.evidence_locations: dict[int, Location] = {}
        self.evidence_knowledge: dict[int, dict[str, Any]] = {}
        self.evidence_post_details: dict[int, dict[str, Any]] = {}
        self.last_keyword: Optional[str] = None
        self.last_category: Optional[str] = None
        self.last_sort: str = "relevance"
        self.query_embedding_cache: dict[str, list[float] | None] = {}

    async def _get_embedding(self, text: str) -> list[float] | None:
        key = text.strip()
        if key not in self.query_embedding_cache:
            self.query_embedding_cache[key] = await generate_embedding(key)
        return self.query_embedding_cache[key]

    async def search_locations(self, keyword: str) -> tuple[dict[str, Any], str]:
        kw = (keyword or "").strip()[:60]
        if not kw:
            return {"locations": []}, "关键词为空"
        stmt = (
            select(Location)
            .where(
                Location.school_id == self.tenant.school_id,
                Location.is_deleted == False,
                or_(
                    Location.name.ilike(f"%{kw}%"),
                    Location.building.ilike(f"%{kw}%"),
                    Location.description.ilike(f"%{kw}%"),
                ),
            )
            .order_by(Location.is_verified.desc(), Location.post_count.desc())
            .limit(8)
        )
        locs = list((await self.db.execute(stmt)).scalars().all())
        if not locs:
            # 退回全部常用地点（前 8 个）供参考
            fallback_stmt = (
                select(Location)
                .where(Location.school_id == self.tenant.school_id, Location.is_deleted == False)
                .order_by(Location.post_count.desc())
                .limit(5)
            )
            locs = list((await self.db.execute(fallback_stmt)).scalars().all())

        out = []
        for loc in locs:
            self.evidence_locations[loc.id] = loc
            out.append({
                "location_id": loc.id,
                "name": loc.name,
                "building": loc.building,
                "floor": loc.floor,
                "description": (loc.description or "")[:120],
                "is_verified": loc.is_verified,
                "avg_score": float(loc.avg_score or 0),
                "post_count": loc.post_count,
            })
        return {"locations": out}, f"关键词「{kw}」命中 {len(out)} 个地点"

    async def search_posts(
        self,
        query: str,
        keyword: Optional[str] = None,
        category: Optional[str] = None,
        sort: str = "relevance",
        limit: int = 10,
    ) -> tuple[dict[str, Any], str]:
        q_text = (query or keyword or "").strip()[:150]
        kw = (keyword or "").strip()[:60] or None
        if kw:
            self.last_keyword = kw
        if category:
            self.last_category = category
        if sort in {"relevance", "latest", "hottest", "active"}:
            self.last_sort = sort

        cat_id = None
        if category:
            matched = next(
                (c for c in self.categories if c.name == category or c.code == category),
                None,
            )
            if matched:
                cat_id = matched.id

        intent = AISearchIntent(
            intent=q_text or "校园信息检索",
            filters=AISearchIntentFilters(
                keyword=kw,
                category_id=cat_id,
                category_name=category if cat_id else None,
                sort=self.last_sort,
            ),
            reasons=[],
        )
        q_emb = await self._get_embedding(q_text or (kw or ""))
        posts = await _query_posts(self.db, self.tenant, intent, None, q_emb)
        sem_scores = await _load_semantic_scores(self.db, posts, q_emb)
        scored = _sort_posts(posts, kw, self.last_sort, datetime.now(), sem_scores)

        top_n = max(1, min(int(limit or 10), 15))
        hits = []
        for sp in scored[:top_n]:
            p = sp.post
            self.evidence_posts[p.id] = p
            if p.location is not None:
                self.evidence_locations[p.location.id] = p.location
            hits.append({
                "post_id": p.id,
                "title": p.title,
                "content_excerpt": (p.content or "")[:220],
                "location_id": p.location_id,
                "location_name": p.location.name if p.location else None,
                "category_name": p.category.name if p.category else None,
                "valid_count": p.valid_count,
                "like_count": p.like_count,
                "comment_count": p.comment_count,
                "created_at": p.created_at.strftime("%Y-%m-%d %H:%M"),
                "score": sp.score,
                "match_reasons": sp.match_reasons,
            })
        kw_hint = f"「{kw}」" if kw else "语义检索"
        return {"total_candidates": len(scored), "posts": hits}, f"{kw_hint}召回 {len(scored)} 条有效帖子"

    async def get_location_knowledge(self, location_id: int) -> tuple[dict[str, Any], str]:
        loc = await self.db.scalar(
            select(Location).where(
                Location.id == location_id,
                Location.school_id == self.tenant.school_id,
                Location.is_deleted == False,
            )
        )
        if loc is None:
            return {"error": "地点不存在或无权访问"}, f"地点 #{location_id} 不存在"

        self.evidence_locations[loc.id] = loc
        facts = list((await self.db.execute(
            select(LocationFact)
            .where(
                LocationFact.location_id == loc.id,
                LocationFact.school_id == self.tenant.school_id,
                LocationFact.is_active == True,
            )
            .order_by(LocationFact.sort_order, LocationFact.id)
            .limit(12)
        )).scalars().all())

        summary_ver = None
        if loc.current_summary_id:
            summary_ver = await self.db.scalar(
                select(LocationSummaryVersion).where(
                    LocationSummaryVersion.id == loc.current_summary_id,
                    LocationSummaryVersion.school_id == self.tenant.school_id,
                )
            )
        if summary_ver is None:
            summary_ver = await self.db.scalar(
                select(LocationSummaryVersion)
                .where(
                    LocationSummaryVersion.location_id == loc.id,
                    LocationSummaryVersion.school_id == self.tenant.school_id,
                    LocationSummaryVersion.status == "approved",
                )
                .order_by(LocationSummaryVersion.version.desc())
                .limit(1)
            )

        reviews = list((await self.db.execute(
            select(LocationReview)
            .where(
                LocationReview.location_id == loc.id,
                LocationReview.school_id == self.tenant.school_id,
                LocationReview.status == "published",
                LocationReview.is_deleted == False,
            )
            .order_by(LocationReview.created_at.desc())
            .limit(5)
        )).scalars().all())

        payload = {
            "location_id": loc.id,
            "name": loc.name,
            "building": loc.building,
            "floor": loc.floor,
            "avg_score": float(loc.avg_score or 0),
            "facts": [{"label": f.label, "value": f.value} for f in facts],
            "ai_summary": summary_ver.summary_text if summary_ver else None,
            "summary_confidence": summary_ver.confidence_level if summary_ver else None,
            "recent_reviews": [
                {"score": r.score, "content": (r.content or "")[:140]}
                for r in reviews if r.content
            ],
        }
        self.evidence_knowledge[loc.id] = payload
        return payload, f"已读取「{loc.name}」资料 {len(facts)} 项、评价 {len(reviews)} 条"

    async def get_post_detail_and_comments(self, post_id: int) -> tuple[dict[str, Any], str]:
        now = datetime.now()
        post = await self.db.scalar(
            select(Post)
            .where(
                Post.id == post_id,
                Post.school_id == self.tenant.school_id,
                Post.is_deleted == False,
                Post.status == "published",
                or_(Post.expire_at.is_(None), Post.expire_at > now),
                Post.invalid_count <= Post.valid_count,
            )
            .options(joinedload(Post.location), joinedload(Post.category))
        )
        if post is None:
            return {"error": "帖子不存在、已过期或已证伪"}, f"帖子 #{post_id} 不可用"

        self.evidence_posts[post.id] = post
        comments = list((await self.db.execute(
            select(Comment)
            .where(
                Comment.post_id == post.id,
                Comment.is_deleted == False,
                Comment.status == "published",
            )
            .order_by(Comment.like_count.desc(), Comment.created_at.desc())
            .limit(8)
        )).scalars().all())

        payload = {
            "post_id": post.id,
            "title": post.title,
            "content": (post.content or "")[:1200],
            "location_name": post.location.name if post.location else None,
            "category_name": post.category.name if post.category else None,
            "valid_count": post.valid_count,
            "created_at": post.created_at.strftime("%Y-%m-%d %H:%M"),
            "comments": [
                {"content": (c.content or "")[:200], "like_count": c.like_count}
                for c in comments
            ],
        }
        self.evidence_post_details[post.id] = payload
        return payload, f"已核对帖子 #{post.id} 正文与 {len(comments)} 条评论"


async def _run_agent_tool_loop(
    client: Any,
    query: str,
    toolbox: _SearchAgentToolbox,
) -> tuple[list[AIAgentStep], AISearchIntent]:
    """执行最多 3 轮工具调用，收集校内多源证据并解析最终检索意图。"""
    now_str = datetime.now().strftime("%Y-%m-%d")
    cat_list = "、".join(c.name for c in toolbox.categories[:25]) or "无"
    loc_list = "、".join(l.name for l in toolbox.locations[:25]) or "无"

    system_prompt = (
        "你是「此刻校园」智能检索 Agent。你必须通过调用工具从校内真实数据库获取信息，绝不能凭空编造。\n"
        f"当前日期：{now_str}；本校可用分类：{cat_list}；本校部分地标：{loc_list}。\n"
        "工作策略（最多 3 轮工具调用）：\n"
        "1. 第一轮通常同时调用 search_locations（提取核心地标/服务词）和 search_posts（传自然语言 query 与精炼 2-6 字 keyword，除非用户明确要求最新/最热，否则 sort 用 relevance）。\n"
        "2. 若命中相关地点或高分帖子，第二轮可按需调用 get_location_knowledge / get_post_detail_and_comments 核对营业时间、评价与评论细节；若首轮命中较少，换同义关键词再次调用 search_posts。\n"
        "3. 证据收集足够后，停止调用工具并输出一段紧凑 JSON：{\"intent\": \"一句话概括\", \"keyword\": \"核心词或null\", \"category\": \"分类或null\", \"sort\": \"relevance|latest|hottest|active\", \"reasons\": [\"理由1\"]}"
    )

    messages: list[dict[str, Any]] = [
        {"role": "system", "content": system_prompt},
        {"role": "user", "content": query},
    ]
    steps: list[AIAgentStep] = []
    parsed_intent_raw: dict[str, Any] = {}

    extra_body = {"thinking": {"type": "disabled"}} if _is_deepseek() else None

    for round_idx in range(1, _MAX_AGENT_STEPS + 1):
        kwargs: dict[str, Any] = {
            "model": settings.AI_MODEL,
            "messages": messages,
            "tools": _AGENT_TOOLS,
            "tool_choice": "auto" if round_idx < _MAX_AGENT_STEPS else "none",
            "temperature": 0.1,
            "max_tokens": settings.AI_MAX_TOKENS,
        }
        if extra_body is not None:
            kwargs["extra_body"] = extra_body

        resp = await client.chat.completions.create(**kwargs)
        msg = resp.choices[0].message
        tool_calls = getattr(msg, "tool_calls", None) or []

        assistant_entry: dict[str, Any] = {
            "role": "assistant",
            "content": msg.content or "",
        }
        if tool_calls:
            assistant_entry["tool_calls"] = [
                {
                    "id": tc.id,
                    "type": "function",
                    "function": {
                        "name": tc.function.name,
                        "arguments": tc.function.arguments or "{}",
                    },
                }
                for tc in tool_calls
            ]
        messages.append(assistant_entry)

        if not tool_calls:
            content = (msg.content or "").strip()
            if content:
                try:
                    m = re.search(r"\{.*\}", content, re.DOTALL)
                    if m:
                        parsed_intent_raw = json.loads(m.group(0))
                except Exception:
                    pass
            break

        for tc in tool_calls:
            fn_name = tc.function.name
            try:
                args = json.loads(tc.function.arguments or "{}")
            except json.JSONDecodeError:
                args = {}

            label_map = {
                "search_locations": "检索校内地点档案",
                "search_posts": "语义与关键词检索校内帖子",
                "get_location_knowledge": "核对地点资料与此刻摘要",
                "get_post_detail_and_comments": "核对帖子正文与最新评论",
            }
            if fn_name == "search_locations":
                result_obj, detail = await toolbox.search_locations(args.get("keyword", ""))
            elif fn_name == "search_posts":
                result_obj, detail = await toolbox.search_posts(
                    query=args.get("query") or query,
                    keyword=args.get("keyword"),
                    category=args.get("category"),
                    sort=args.get("sort") or "relevance",
                    limit=args.get("limit") or 10,
                )
            elif fn_name == "get_location_knowledge":
                loc_id = int(args.get("location_id") or 0)
                result_obj, detail = await toolbox.get_location_knowledge(loc_id)
            elif fn_name == "get_post_detail_and_comments":
                post_id = int(args.get("post_id") or 0)
                result_obj, detail = await toolbox.get_post_detail_and_comments(post_id)
            else:
                result_obj, detail = {"error": "unknown tool"}, fn_name

            steps.append(
                AIAgentStep(
                    step=len(steps) + 1,
                    tool=fn_name,
                    label=label_map.get(fn_name, fn_name),
                    detail=detail,
                    status="done",
                )
            )
            messages.append({
                "role": "tool",
                "tool_call_id": tc.id,
                "content": json.dumps(result_obj, ensure_ascii=False),
            })

    # 如果模型没有按默认给出 sort，智能确定默认排序（除非用户显式问最新/最热）
    raw_sort = parsed_intent_raw.get("sort") or toolbox.last_sort or "relevance"
    if raw_sort == "latest" and not any(w in query for w in ("最新", "刚发", "刚刚", "近期", "今天")):
        raw_sort = "relevance"

    intent_payload = {
        "intent": parsed_intent_raw.get("intent") or f"查找「{query}」相关的校内实用信息",
        "filters": {
            "keyword": parsed_intent_raw.get("keyword") or toolbox.last_keyword,
            "category": parsed_intent_raw.get("category") or toolbox.last_category,
            "sort": raw_sort,
            "date_from": parsed_intent_raw.get("date_from"),
            "date_to": parsed_intent_raw.get("date_to"),
            "map_bounds": None,
        },
        "reasons": parsed_intent_raw.get("reasons") or [
            f"Agent 完成 {len(steps)} 步校内多源检索（地点档案 + 512 维语义召回）"
        ],
    }
    intent = _validate_intent(intent_payload, toolbox.categories, toolbox.locations, None)
    return steps, intent


def _build_synthesis_prompt(
    query: str,
    toolbox: _SearchAgentToolbox,
    scored_posts: list[Any],
) -> list[dict[str, str]]:
    """构造严格基于检索证据的回答与建议生成提示词。"""
    loc_lines: list[str] = []
    for loc_id, loc in list(toolbox.evidence_locations.items())[:5]:
        k = toolbox.evidence_knowledge.get(loc_id)
        if k:
            facts_str = "；".join(f"{f['label']}:{f['value']}" for f in k.get("facts", [])[:5])
            summary_str = k.get("ai_summary") or "暂无已审摘要"
            rev_str = "；".join(f"({r['score']}分){r['content']}" for r in k.get("recent_reviews", [])[:3])
            loc_lines.append(
                f"[地点#{loc_id}] {loc.name}（楼栋:{loc.building or '-'} 评分:{k.get('avg_score', 0)}）"
                f" | 稳定资料:{facts_str or '无'} | 此刻摘要:{summary_str} | 评价:{rev_str or '无'}"
            )
        else:
            loc_lines.append(
                f"[地点#{loc_id}] {loc.name}（楼栋:{loc.building or '-'} 评分:{float(loc.avg_score or 0)} 帖子数:{loc.post_count}）"
            )

    post_lines: list[str] = []
    seen_ids: set[int] = set()
    # 优先把 Agent 精读过的帖子与综合排名前 6 条合起来作为证据
    for sp in scored_posts[:6]:
        p = sp.post
        seen_ids.add(p.id)
        detail = toolbox.evidence_post_details.get(p.id)
        if detail:
            cmt_str = "；".join(c["content"] for c in detail.get("comments", [])[:4])
            post_lines.append(
                f"[帖子#{p.id}] 标题:{p.title} | 地点:{detail.get('location_name') or '无'} | 证实:{p.valid_count} | "
                f"正文:{detail['content'][:450]} | 评论:{cmt_str or '无'}"
            )
        else:
            loc_name = p.location.name if p.location else "无"
            post_lines.append(
                f"[帖子#{p.id}] 标题:{p.title} | 地点:{loc_name} | 证实:{p.valid_count} | "
                f"时间:{p.created_at.strftime('%Y-%m-%d')} | 内容:{(p.content or '')[:260]}"
            )

    evidence_text = (
        "【校内地点证据】\n" + ("\n".join(loc_lines) if loc_lines else "（暂无匹配地点档案）")
        + "\n\n【校内帖子证据】\n" + ("\n".join(post_lines) if post_lines else "（暂无匹配校内帖子）")
    )

    system = (
        "你是「此刻校园」AI 助手。请严格依据下方检索到的校内真实数据直接回答用户问题并给出实用建议。\n"
        "严格要求：\n"
        "1. 使用清晰的 Markdown 排版回答：先给出一句加粗的核心结论（**...**），再用条理分明的无序/有序列表分点总结具体地点、经验与注意事项（控制在 140-320 字内）。\n"
        "2. 涉及具体地点或帖子经验时，可在句末附带格式如 [地点#12] 或 [帖子#1502] 的引用标记（前端会自动渲染为可点击跳转链接）。\n"
        "3. 严禁编造任何未在证据中出现的营业时间、电话、地点或事实；若证据未覆盖具体营业时间/细节，请坦诚说明“校内现有记录暂未明确该细节，建议结合下方原帖核实或到现场确认”。\n"
        "4. 正文结束后，换行输出一行分隔符 `---SUGGESTIONS---`，再输出一个 JSON 字符串数组（2-3 条简短可点击的后续追问或行动建议，如 [\"查看相关地点详情\", \"搜一下附近自习室\"]）。"
    )
    user = f"用户问题：{query}\n\n{evidence_text}"
    return [{"role": "system", "content": system}, {"role": "user", "content": user}]


def _extract_citations_and_suggestions(
    answer_text: str,
    suggestions_raw: str,
    toolbox: _SearchAgentToolbox,
    scored_posts: list[Any],
) -> tuple[list[AICitation], list[str]]:
    """解析建议列表，并严格校验引用 ID 必须来自本次检索证据。"""
    citations: list[AICitation] = []
    seen_cites: set[tuple[str, int]] = set()

    # 1) 提取正文中显式引用的 [地点#id] 和 [帖子#id]
    for kind_label, kind in (("地点", "location"), ("帖子", "post")):
        for m in re.finditer(rf"\[{kind_label}#(\d+)\]", answer_text):
            cid = int(m.group(1))
            if (kind, cid) in seen_cites:
                continue
            if kind == "location" and cid in toolbox.evidence_locations:
                seen_cites.add((kind, cid))
                citations.append(AICitation(type="location", id=cid, title=toolbox.evidence_locations[cid].name))
            elif kind == "post" and cid in toolbox.evidence_posts:
                seen_cites.add((kind, cid))
                citations.append(AICitation(type="post", id=cid, title=toolbox.evidence_posts[cid].title))

    # 2) 若正文未带显式标记，自动补充前 2 条证据来源方便点击溯源
    if not citations:
        for sp in scored_posts[:2]:
            p = sp.post
            if ("post", p.id) not in seen_cites:
                seen_cites.add(("post", p.id))
                citations.append(AICitation(type="post", id=p.id, title=p.title))

    # 3) 解析 suggestions JSON
    suggestions: list[str] = []
    if suggestions_raw.strip():
        try:
            m = re.search(r"\[.*\]", suggestions_raw, re.DOTALL)
            if m:
                arr = json.loads(m.group(0))
                if isinstance(arr, list):
                    suggestions = [str(s).strip()[:40] for s in arr if str(s).strip()][:3]
        except Exception:
            pass
    if not suggestions:
        suggestions = ["查看相关地点档案与评价", "按最新动态排序核对现场变化"]

    return citations, suggestions


async def _prepare_ranked_items(
    db: AsyncSession,
    tenant: TenantContext,
    intent: AISearchIntent,
    toolbox: _SearchAgentToolbox,
    query: str,
    page: int,
    page_size: int,
) -> tuple[list[Any], int, int, bool, dict[int, list[str]], dict[int, float], list[Any]]:
    """执行全量混合检索并与 Agent 证据帖合并打分排序。"""
    q_emb = await toolbox._get_embedding(query)
    posts = await _query_posts(db, tenant, intent, None, q_emb)

    # 合并 Agent 额外召回但未被 LIMIT 截断进来的高价值帖子
    post_map = {p.id: p for p in posts}
    for pid, ep in toolbox.evidence_posts.items():
        if pid not in post_map:
            post_map[pid] = ep
    merged_posts = list(post_map.values())

    for p in merged_posts:
        toolbox.evidence_posts[p.id] = p
        if p.location is not None:
            toolbox.evidence_locations[p.location.id] = p.location

    semantic_scores = await _load_semantic_scores(db, merged_posts, q_emb)
    scored_posts = _sort_posts(
        merged_posts,
        intent.filters.keyword,
        intent.filters.sort,
        datetime.now(),
        semantic_scores,
    )
    total = len(scored_posts)
    page_items, _, total_pages, has_more = _paginate(scored_posts, page, page_size)

    items = [_to_post_list_response(sp.post) for sp in page_items]
    match_reasons = {sp.post.id: sp.match_reasons for sp in page_items}
    scores = {sp.post.id: sp.score for sp in page_items}
    return items, total, total_pages, has_more, match_reasons, scores, scored_posts


async def _log_agent_invocation(
    db: AsyncSession,
    tenant: TenantContext,
    user: Optional[User],
    query: str,
    latency_ms: int,
    candidate_count: int,
    result_count: int,
    trace_id: Optional[str],
    output_status: str = OUTPUT_STATUS_SUCCESS,
    fallback_reason: Optional[str] = None,
) -> Optional[int]:
    try:
        log = AIInvocationLog(
            school_id=tenant.school_id,
            user_id=user.id if user else None,
            scene="search_agent",
            model=settings.AI_MODEL,
            provider=settings.AI_PROVIDER,
            latency_ms=latency_ms,
            input_length=len(query),
            input_hash=hashlib.sha256(query.encode("utf-8")).hexdigest(),
            output_status=output_status,
            fallback_reason=fallback_reason,
            candidate_count=candidate_count,
            result_count=result_count,
            trace_id=trace_id,
        )
        db.add(log)
        await db.commit()
        await db.refresh(log)
        return log.id
    except Exception:
        await db.rollback()
        return None


def _should_use_legacy_single_pass(
    request: AISearchRequest,
    provider: Optional[AIProvider],
) -> bool:
    if provider is not None:
        return True
    if (settings.AI_PROVIDER or "mock").lower() != "openai" or not settings.AI_API_KEY:
        return True
    if request.overrides is not None and (
        request.overrides.keyword is not None
        or request.overrides.category_id is not None
        or request.overrides.location_id is not None
        or request.overrides.sort is not None
        or request.overrides.date_from is not None
        or request.overrides.date_to is not None
    ):
        return True
    if request.page > 1:
        return True
    return False


async def execute_agent_search(
    request: AISearchRequest,
    tenant: TenantContext,
    db: AsyncSession,
    user: Optional[User] = None,
    trace_id: Optional[str] = None,
    provider: Optional[AIProvider] = None,
) -> AISearchResponse:
    """非流式 Agent 搜索入口（兼容 Web overrides/分页与微信小程序）。"""
    query = request.query.strip()
    sensitive_hit = _check_sensitive(query)
    if sensitive_hit is not None:
        return await _fallback_search(
            db, tenant, query, request.overrides, request.page, request.page_size,
            fallback_reason=sensitive_hit,
            ai_log_id=None,
        )

    if _should_use_legacy_single_pass(request, provider):
        resp = await execute_ai_search(
            request=request, tenant=tenant, db=db, user=user, trace_id=trace_id, provider=provider,
        )
        if not resp.fallback and not resp.answer:
            ans, sugs, cites = _build_deterministic_summary(resp, query)
            resp.answer = ans
            resp.suggestions = sugs
            resp.citations = cites
        return resp

    t0 = time.monotonic()
    try:
        categories, locations = await _load_whitelists(db, tenant.school_id)
        toolbox = _SearchAgentToolbox(db, tenant, categories, locations)
        client = _get_openai_client()

        steps, intent = await _run_agent_tool_loop(client, query, toolbox)
        items, total, total_pages, has_more, match_reasons, scores, scored_posts = await _prepare_ranked_items(
            db, tenant, intent, toolbox, query, request.page, request.page_size,
        )

        # 生成 grounded 回答与建议
        synth_msgs = _build_synthesis_prompt(query, toolbox, scored_posts)
        synth_kwargs: dict[str, Any] = {
            "model": settings.AI_MODEL,
            "messages": synth_msgs,
            "temperature": 0.2,
            "max_tokens": settings.AI_MAX_TOKENS,
        }
        if _is_deepseek():
            synth_kwargs["extra_body"] = {"thinking": {"type": "disabled"}}
        synth_resp = await client.chat.completions.create(**synth_kwargs)
        full_text = synth_resp.choices[0].message.content or ""

        if "---SUGGESTIONS---" in full_text:
            ans_part, sug_part = full_text.split("---SUGGESTIONS---", 1)
        else:
            ans_part, sug_part = full_text, ""

        answer_clean = ans_part.strip()
        citations, suggestions = _extract_citations_and_suggestions(
            answer_clean, sug_part, toolbox, scored_posts,
        )
        latency_ms = int((time.monotonic() - t0) * 1000)
        ai_log_id = await _log_agent_invocation(
            db, tenant, user, query, latency_ms, total, len(items), trace_id,
        )

        return AISearchResponse(
            items=items,
            page=request.page,
            page_size=request.page_size,
            total=total,
            total_pages=total_pages,
            has_more=has_more,
            intent=intent,
            match_reasons=match_reasons,
            scores=scores,
            answer=answer_clean,
            suggestions=suggestions,
            citations=citations,
            agent_steps=steps,
            fallback=False,
            fallback_reason=None,
            ai_log_id=ai_log_id,
        )
    except Exception as exc:
        logger.warning("search_agent_failed fallback_to_single_pass school_id=%s err=%s", tenant.school_id, exc)
        resp = await execute_ai_search(
            request=request, tenant=tenant, db=db, user=user, trace_id=trace_id, provider=provider,
        )
        if not resp.fallback and not resp.answer:
            ans, sugs, cites = _build_deterministic_summary(resp, query)
            resp.answer = ans
            resp.suggestions = sugs
            resp.citations = cites
        return resp


async def _save_search_history_safe(
    db: AsyncSession,
    user: Optional[User],
    keyword: Optional[str],
    result_count: int,
) -> None:
    if not user or not keyword:
        return
    try:
        db.add(SearchHistory(user_id=user.id, keyword=keyword[:100], result_count=result_count))
        await db.commit()
    except Exception:
        await db.rollback()


async def stream_agent_search(
    request: AISearchRequest,
    tenant: TenantContext,
    user: Optional[User] = None,
    trace_id: Optional[str] = None,
) -> AsyncIterator[str]:
    """SSE 流式 Agent 搜索生成器（内部独立持有数据库会话，确保流式生命周期安全）。

    事件类型：
    - step: Agent 检索轨迹实时进展
    - results: 帖子列表、意图与评分（到达后前端立即渲染）
    - delta: AI 回答打字机增量文本
    - done: 收尾元数据（完整 answer、suggestions、citations、ai_log_id）
    """
    query = request.query.strip()
    async with async_session_maker() as db:
        sensitive_hit = _check_sensitive(query)
        if sensitive_hit is not None:
            resp = await _fallback_search(
                db, tenant, query, request.overrides, request.page, request.page_size,
                fallback_reason=sensitive_hit, ai_log_id=None,
            )
            yield _sse_event("results", resp.model_dump(mode="json"))
            yield _sse_event("done", {
                "answer": None,
                "suggestions": [],
                "citations": [],
                "ai_log_id": resp.ai_log_id,
            })
            return

        if _should_use_legacy_single_pass(request, None):
            yield _sse_event("step", {
                "step": 1,
                "tool": "hybrid_search",
                "label": "正在按当前条件检索校内帖子...",
                "detail": query,
                "status": "done",
            })
            resp = await execute_ai_search(
                request=request, tenant=tenant, db=db, user=user, trace_id=trace_id,
            )
            ans, sugs, cites = _build_deterministic_summary(resp, query)
            resp.answer = ans if not resp.fallback else None
            resp.suggestions = sugs if not resp.fallback else []
            resp.citations = cites if not resp.fallback else []
            if resp.intent and resp.intent.filters.keyword:
                await _save_search_history_safe(db, user, resp.intent.filters.keyword, resp.total)
            yield _sse_event("results", resp.model_dump(mode="json"))
            if resp.answer:
                yield _sse_event("delta", {"text": resp.answer})
            yield _sse_event("done", {
                "answer": resp.answer,
                "suggestions": resp.suggestions,
                "citations": [c.model_dump(mode="json") for c in resp.citations],
                "ai_log_id": resp.ai_log_id,
            })
            return

        t0 = time.monotonic()
        results_sent = False
        try:
            categories, locations = await _load_whitelists(db, tenant.school_id)
            toolbox = _SearchAgentToolbox(db, tenant, categories, locations)
            client = _get_openai_client()

            # ---- 阶段 1：实时推进 Agent 检索步骤 ----
            yield _sse_event("step", {
                "step": 1,
                "tool": "agent_plan",
                "label": "Agent 正在理解问题并检索校内地点与动态...",
                "detail": query,
                "status": "running",
            })

            steps, intent = await _run_agent_tool_loop(client, query, toolbox)
            for st in steps:
                yield _sse_event("step", st.model_dump(mode="json"))

            items, total, total_pages, has_more, match_reasons, scores, scored_posts = await _prepare_ranked_items(
                db, tenant, intent, toolbox, query, request.page, request.page_size,
            )
            results_payload = AISearchResponse(
                items=items,
                page=request.page,
                page_size=request.page_size,
                total=total,
                total_pages=total_pages,
                has_more=has_more,
                intent=intent,
                match_reasons=match_reasons,
                scores=scores,
                agent_steps=steps,
                fallback=False,
                fallback_reason=None,
                ai_log_id=None,
            )
            yield _sse_event("results", results_payload.model_dump(mode="json"))
            results_sent = True

            # ---- 阶段 2：SSE 流式打字机生成 AI 回答 ----
            synth_msgs = _build_synthesis_prompt(query, toolbox, scored_posts)
            synth_kwargs: dict[str, Any] = {
                "model": settings.AI_MODEL,
                "messages": synth_msgs,
                "temperature": 0.2,
                "max_tokens": settings.AI_MAX_TOKENS,
                "stream": True,
            }
            if _is_deepseek():
                synth_kwargs["extra_body"] = {"thinking": {"type": "disabled"}}

            stream = await client.chat.completions.create(**synth_kwargs)

            marker = "---SUGGESTIONS---"
            tail_hold = len(marker) + 2
            buf = ""
            in_suggestions = False
            answer_chunks: list[str] = []
            suggestions_chunks: list[str] = []

            async for chunk in stream:
                delta_obj = chunk.choices[0].delta if chunk.choices else None
                piece = getattr(delta_obj, "content", None) or ""
                if not piece:
                    continue
                if in_suggestions:
                    suggestions_chunks.append(piece)
                    continue

                buf += piece
                if marker in buf:
                    before, after = buf.split(marker, 1)
                    if before:
                        answer_chunks.append(before)
                        yield _sse_event("delta", {"text": before})
                    suggestions_chunks.append(after)
                    buf = ""
                    in_suggestions = True
                elif len(buf) > tail_hold:
                    emit = buf[:-tail_hold]
                    buf = buf[-tail_hold:]
                    answer_chunks.append(emit)
                    yield _sse_event("delta", {"text": emit})

            if buf and not in_suggestions:
                answer_chunks.append(buf)
                yield _sse_event("delta", {"text": buf})

            answer_full = "".join(answer_chunks).strip()
            suggestions_raw = "".join(suggestions_chunks)
            citations, suggestions = _extract_citations_and_suggestions(
                answer_full, suggestions_raw, toolbox, scored_posts,
            )

            latency_ms = int((time.monotonic() - t0) * 1000)
            ai_log_id = await _log_agent_invocation(
                db, tenant, user, query, latency_ms, total, len(items), trace_id,
            )
            await _save_search_history_safe(db, user, intent.filters.keyword, total)
            yield _sse_event("done", {
                "answer": answer_full,
                "suggestions": suggestions,
                "citations": [c.model_dump(mode="json") for c in citations],
                "ai_log_id": ai_log_id,
            })
        except Exception as exc:
            logger.warning("stream_agent_search_failed school_id=%s err=%s", tenant.school_id, exc)
            if not results_sent:
                resp = await execute_ai_search(
                    request=request, tenant=tenant, db=db, user=user, trace_id=trace_id,
                )
                ans, sugs, cites = _build_deterministic_summary(resp, query)
                if not resp.fallback:
                    resp.answer = ans
                    resp.suggestions = sugs
                    resp.citations = cites
                yield _sse_event("results", resp.model_dump(mode="json"))
                if resp.answer:
                    yield _sse_event("delta", {"text": resp.answer})
                yield _sse_event("done", {
                    "answer": resp.answer,
                    "suggestions": resp.suggestions,
                    "citations": [c.model_dump(mode="json") for c in resp.citations],
                    "ai_log_id": resp.ai_log_id,
                })
            else:
                fallback_note = "\n\n（回答生成超时，请直接参考上方检索到的校内帖子与地点。）"
                yield _sse_event("delta", {"text": fallback_note})
                yield _sse_event("done", {
                    "answer": fallback_note.strip(),
                    "suggestions": ["查看排在前面的原帖详情"],
                    "citations": [],
                    "ai_log_id": None,
                })
