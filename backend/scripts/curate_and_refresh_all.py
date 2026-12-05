"""全量校园数据去重脱敏、近 10 天至今日动态/评论补全与 116 地点 AI 此刻摘要全量重刷脚本。

覆盖范围：
1. 重命名含"测试账号"昵称的账号（保留登录手机号与密码不变）。
2. 移除 2026-11-25 之后跨校克隆的同文案帖子（除首校保留外，全部替换为各校独立生成的差异化动态），
   并用大模型批处理改写历史机械模板帖子与"说说我对...只记这一次的体验"式拼装地点评论。
3. 为全部 10 所高校、116 个地点各自独立生成贴合校情与地标功能的高多样性地点评论
   （2026-11-25 至 2026-12-05，含今日评价）及校园动态（2026-11-29 至 2026-12-05，含今日动态与评论/互证）。
4. 为每所学校补齐搜索高频场景（拾到招领/寻物、二手、组队、吐槽、夜间打印、自习插座、食堂美食、快递营业时间、校园卡补办），
   各校表述完全独立不重样。
5. 重新计算地点 post_count/review_count/rating_count/avg_score，补齐全部 512 维向量。
6. 归档积压/过期摘要版本，为全部 116 个地点重新调用 generate_location_summary 并审核发布最新 AI 此刻摘要。
"""
from __future__ import annotations

import asyncio
import json
import os
import random
import re
import sys
from datetime import datetime, timedelta
from decimal import Decimal, ROUND_HALF_UP
from typing import Any

from openai import AsyncOpenAI
from sqlalchemy import func, or_, select

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if BASE_DIR not in sys.path:
    sys.path.insert(0, BASE_DIR)

import app.db_compat  # noqa: F401
from app.config import settings
from app.core.tenant import TenantContext
from app.database import async_session_maker
from app.models.category import Category
from app.models.comment import Comment
from app.models.location import Location
from app.models.location_fact import LocationFact
from app.models.location_review import LocationReview
from app.models.location_summary import LocationSummaryVersion
from app.models.post import Post
from app.models.school import School
from app.models.user import User
from app.models.validation_record import ValidationRecord
from app.services.embedding_service import generate_post_embedding
from app.services.location_summary import approve_location_summary, generate_location_summary

RNG = random.Random(20261205)

NICKNAME_REPLACEMENTS = {
    599: "未名湖散步人",
    600: "望江自习猫",
    601: "康乐园晨跑君",
    602: "北洋园早八人",
    603: "珞珈山拍客",
    604: "兴庆梧桐客",
    605: "芙蓉湖慢跑者",
}

SCHOOL_TOPICS_EXTRA = [
    ("lost_found_found", "found", "在校区内刚捡到的校园卡、耳机或雨伞等（拾到招领，说明寄存地点）"),
    ("lost_found_lost", "lost", "昨晚在教学楼或体育馆遗落物品的寻物求助（与拾到帖呼应）"),
    ("service_print", None, "晚上十点后校内自助打印点实测（具体到哪个建筑几楼、价格、门禁提醒）"),
    ("dining_near_lib", None, "图书馆周边食堂近期冬季热食窗口实测与避峰时段推荐"),
    ("quiet_study_power", None, "期末月校内哪里自习最安静且电源插座密集（含具体楼层区域与吐槽避坑）"),
    ("courier_hours", None, "校内快递驿站或快递柜最新冬日营业时间（含周末能否取件、高峰时段）"),
    ("campus_card_guide", "other", "校园卡丢失挂失与自助补卡窗口实测攻略（费用与余额迁移说明）"),
    ("secondhand_trade", None, "期末或毕业前校园闲置二手物品转让（台灯/考研资料/计算器/自行车等）"),
    ("teamup_study_sport", None, "期末自习打卡搭子或周末羽毛球/夜跑运动约伴"),
]


def _get_llm_client() -> AsyncOpenAI:
    return AsyncOpenAI(
        api_key=settings.AI_API_KEY,
        base_url=settings.AI_API_BASE.rstrip("/"),
        timeout=60.0,
    )


def _extract_json(text: str) -> Any:
    raw = (text or "").strip()
    raw = re.sub(r"^```(?:json)?\s*", "", raw)
    raw = re.sub(r"\s*```$", "", raw)
    try:
        return json.loads(raw)
    except json.JSONDecodeError:
        m = re.search(r"(\{[\s\S]*\}|\[[\s\S]*\])", raw)
        if m:
            return json.loads(m.group(1))
        raise


async def _llm_json(
    client: AsyncOpenAI,
    sem: asyncio.Semaphore,
    prompt: str,
    retries: int = 3,
) -> Any:
    last_err: Exception | None = None
    for attempt in range(retries):
        async with sem:
            try:
                resp = await client.chat.completions.create(
                    model=settings.AI_MODEL or "deepseek-flash",
                    messages=[
                        {
                            "role": "system",
                            "content": (
                                "你是真实大学生校园社区的内容整理助手。"
                                "严格输出合法 JSON，不要任何 Markdown 代码块或额外解释。"
                                "绝对不要出现'模拟''测试''模板''demo''示例''占位'等词，日期口吻贴合 2026年12月初冬季校园。"
                            ),
                        },
                        {"role": "user", "content": prompt},
                    ],
                    temperature=0.85,
                    max_tokens=4000,
                    extra_body={"thinking": {"type": "disabled"}},
                )
                content = resp.choices[0].message.content or ""
                return _extract_json(content)
            except Exception as exc:  # noqa: BLE001
                last_err = exc
                await asyncio.sleep(0.8 * (attempt + 1))
    raise RuntimeError(f"LLM JSON failed after {retries} attempts: {last_err}")


async def phase1_clean_users_and_clones() -> None:
    now = datetime.now()
    async with async_session_maker() as db:
        # 1. 重命名含测试字样的用户昵称
        for uid, new_nick in NICKNAME_REPLACEMENTS.items():
            user = await db.get(User, uid)
            if user and ("测试" in (user.nickname or "") or "test" in (user.nickname or "").lower()):
                user.nickname = new_nick

        # 2. 清理昨日 240 条跨校雷同帖中的 school_id > 1 部分（软删除，稍后用每校定制独立文案补回并扩充）
        cloned_posts = list(
            (
                await db.execute(
                    select(Post).where(
                        Post.is_deleted == False,
                        Post.school_id > 1,
                        Post.created_at >= datetime(2026, 11, 25, 0, 0, 0),
                    )
                )
            )
            .scalars()
            .all()
        )
        for p in cloned_posts:
            p.is_deleted = True
            p.deleted_at = now

        # 3. 检查是否还有早期同标题大量克隆帖（如拼车重复帖保留少量、其余待改写）
        await db.commit()
        print(f"[Phase 1] Renamed test nicknames; soft-deleted {len(cloned_posts)} cloned cross-school recent posts")


async def phase2_rewrite_mechanical_templates(client: AsyncOpenAI, sem: asyncio.Semaphore) -> list[int]:
    """用 deepseek-flash 改写历史机械模板帖子与地点拼装评论，返回需重算向量的 post_id 列表。"""
    rewritten_post_ids: list[int] = []

    async with async_session_maker() as db:
        schools = {s.id: s.name for s in (await db.execute(select(School))).scalars().all()}
        locs = {l.id: l.name for l in (await db.execute(select(Location))).scalars().all()}

        mech_posts = list(
            (
                await db.execute(
                    select(Post)
                    .where(
                        Post.is_deleted == False,
                        or_(
                            Post.title.like("想聊聊：关于%"),
                            Post.content.like("%以前一忙起来就堆一份%"),
                            Post.content.like("%之前总是问到一半才发现%"),
                            Post.title.in_([
                                "打车去市区有没有一起的",
                                "拼车去地铁站",
                                "晚上拼车回学校有无",
                                "有没有人一起拼车去高铁站",
                                "周末拼车去市区",
                            ]),
                        ),
                    )
                    .order_by(Post.id)
                )
            )
            .scalars()
            .all()
        )

        mech_reviews = list(
            (
                await db.execute(
                    select(LocationReview)
                    .where(
                        LocationReview.is_deleted == False,
                        or_(
                            LocationReview.content.like("说说我对%"),
                            LocationReview.content.like("%第一次经过也没花太多时间弄清楚%"),
                            LocationReview.content.like("%只记这一次的体验%"),
                        ),
                    )
                    .order_by(LocationReview.id)
                )
            )
            .scalars()
            .all()
        )

    print(f"[Phase 2] Found {len(mech_posts)} mechanical posts, {len(mech_reviews)} mechanical reviews to rewrite")

    # 批量改写帖子（每批 10 条）
    async def rewrite_post_batch(batch: list[Post]) -> list[tuple[int, str, str]]:
        items = [
            {
                "id": p.id,
                "school": schools.get(p.school_id, "本校"),
                "location": locs.get(p.location_id, "校内"),
                "old_title": p.title,
                "old_content": p.content[:200],
            }
            for p in batch
        ]
        prompt = (
            "下面是若干条句式较为生硬重复的校园帖子。请保留每条原本的主题关键词、学校和地标语义，"
            "将它们改写为自然真实、口语化、各具个性的在校大学生发帖（不要套话）。\n"
            "返回 JSON 数组：[{\"id\": 数字, \"title\": \"12-28字标题\", \"content\": \"45-110字自然正文\"}]\n"
            f"输入：\n{json.dumps(items, ensure_ascii=False)}"
        )
        res = await _llm_json(client, sem, prompt)
        out: list[tuple[int, str, str]] = []
        if isinstance(res, list):
            for r in res:
                if isinstance(r, dict) and r.get("id") and r.get("title") and r.get("content"):
                    out.append((int(r["id"]), str(r["title"])[:100], str(r["content"])[:2000]))
        return out

    post_batches = [mech_posts[i : i + 10] for i in range(0, len(mech_posts), 10)]
    post_results = await asyncio.gather(*(rewrite_post_batch(b) for b in post_batches), return_exceptions=True)

    async with async_session_maker() as db:
        for res in post_results:
            if isinstance(res, Exception):
                print("Post batch rewrite warn:", res)
                continue
            for pid, new_t, new_c in res:
                p = await db.get(Post, pid)
                if p:
                    p.title = new_t
                    p.content = new_c
                    rewritten_post_ids.append(pid)
        await db.commit()

    # 批量改写地点评论（每批 18 条）
    async def rewrite_rev_batch(batch: list[LocationReview]) -> list[tuple[int, str]]:
        items = [
            {
                "id": r.id,
                "school": schools.get(r.school_id, "本校"),
                "location": locs.get(r.location_id, "校内地点"),
                "score": r.score,
                "old_content": (r.content or "")[:120],
            }
            for r in batch
        ]
        prompt = (
            "下面是若干条句式重复机械的校园地点评分评论。请根据对应的学校、地点名和评分(1-5分)，"
            "把每条改写成 20-75 字真实大学生短评，具体写出进门动线、座位插座、排队、照明或氛围等实际体验，彼此不要雷同。\n"
            "返回 JSON 数组：[{\"id\": 数字, \"content\": \"自然短评\"}]\n"
            f"输入：\n{json.dumps(items, ensure_ascii=False)}"
        )
        res = await _llm_json(client, sem, prompt)
        out: list[tuple[int, str]] = []
        if isinstance(res, list):
            for r in res:
                if isinstance(r, dict) and r.get("id") and r.get("content"):
                    out.append((int(r["id"]), str(r["content"])[:480]))
        return out

    rev_batches = [mech_reviews[i : i + 18] for i in range(0, len(mech_reviews), 18)]
    rev_results = await asyncio.gather(*(rewrite_rev_batch(b) for b in rev_batches), return_exceptions=True)

    rewritten_rev_cnt = 0
    async with async_session_maker() as db:
        for res in rev_results:
            if isinstance(res, Exception):
                print("Rev batch rewrite warn:", res)
                continue
            for rid, new_c in res:
                rv = await db.get(LocationReview, rid)
                if rv:
                    rv.content = new_c
                    rewritten_rev_cnt += 1
        await db.commit()

    print(f"[Phase 2] Rewrote {len(rewritten_post_ids)} posts and {rewritten_rev_cnt} mechanical reviews")
    return rewritten_post_ids


async def phase3_seed_fresh_diverse_content(client: AsyncOpenAI, sem: asyncio.Semaphore) -> list[int]:
    """为全部 10 校、116 个地点各自独立生成 2026-11-25 至 2026-12-05 最新多样化评论与校园动态。"""
    now = datetime.now().replace(second=0, microsecond=0)
    new_post_ids: list[int] = []

    async with async_session_maker() as db:
        schools = list((await db.execute(select(School).where(School.is_active == True).order_by(School.id))).scalars().all())
        all_locs = list((await db.execute(select(Location).where(Location.is_deleted == False).order_by(Location.school_id, Location.id))).scalars().all())
        all_cats = list((await db.execute(select(Category).where(Category.is_active == True))).scalars().all())
        all_users = list((await db.execute(select(User).where(User.is_deleted == False).order_by(User.id))).scalars().all())

        # 每个地点已评价过的 user_id 集合
        existing_pairs = set(
            (await db.execute(select(LocationReview.location_id, LocationReview.user_id))).all()
        )
        existing_facts = list((await db.execute(select(LocationFact).where(LocationFact.is_active == True))).scalars().all())

    school_map = {s.id: s for s in schools}
    cats_by_school: dict[int, dict[str, Category]] = {}
    for c in all_cats:
        cats_by_school.setdefault(c.school_id, {})[c.code] = c
    users_by_school: dict[int, list[User]] = {}
    for u in all_users:
        users_by_school.setdefault(u.school_id, []).append(u)
    facts_by_loc: dict[int, list[str]] = {}
    for f in existing_facts:
        facts_by_loc.setdefault(f.location_id, []).append(f"{f.label}: {f.value}")

    # ---- A. 为全部 116 个地点各自调用 1 次 LLM 生成 5 条最新评论 + 3 条贴合地标的近一周动态 ----
    async def gen_for_location(loc: Location) -> tuple[Location, dict[str, Any]]:
        sc = school_map[loc.school_id]
        fact_hints = facts_by_loc.get(loc.id, [])
        prompt = (
            f"请为【{sc.name}】的校园地点「{loc.name}」（类型：{loc.location_category or 'other'}，"
            f"简介：{loc.description or '校内常用地点'}，已有资料：{'; '.join(fact_hints) or '暂无'}）生成两批 2026年11月底至12月5日初冬期末月的真实校园内容：\n"
            f"1) reviews（5 条地点短评）：\n"
            f"   - 每条写具体细节（冬天室内温度、插座位置、高峰排队、照明、路线、器材/菜单或氛围等），有赞有弹（score 分布如 5,4,5,3,4）。\n"
            f"   - 长度 25-85 字，风格各异，像不同年级学生随手写的真实体验。\n"
            f"2) posts（3 条校园社区帖子）：\n"
            f"   - category 从 [\"share\", \"teamup\", \"trade\", \"lost_found\", \"other\"] 选择，其中若选 lost_found 请给 lost_type (\"lost\" 或 \"found\")，否则 lost_type 为 null。\n"
            f"   - 3 条各自不同主题，结合该地点在冬日/期末季的真实使用场景（如占座吐槽、自习/运动搭子、拾到校园卡/耳机招领、闲置转让、开放时间/窗口测评），"
            f"包含 title(14-30字)、content(65-140字) 与 comments(1-2条简短学生评论列表)。\n"
            "输出严格 JSON 对象：\n"
            "{\"reviews\": [{\"score\": 5, \"content\": \"...\"}], \"posts\": [{\"category\": \"share\", \"lost_type\": null, \"title\": \"...\", \"content\": \"...\", \"comments\": [\"...\"]}]}"
        )
        data = await _llm_json(client, sem, prompt)
        return loc, data if isinstance(data, dict) else {}

    loc_results = await asyncio.gather(*(gen_for_location(l) for l in all_locs), return_exceptions=True)

    # ---- B. 为 9 所新校（除 jiangnan 保留原有高频贴外，或 10 校各自补充今日焦点贴）独立生成各自特色的 9 类高频实用帖 ----
    locs_by_school: dict[int, list[Location]] = {}
    for l in all_locs:
        locs_by_school.setdefault(l.school_id, []).append(l)

    async def gen_school_essentials(school: School) -> tuple[School, list[dict[str, Any]]]:
        s_locs = [{"id": l.id, "name": l.name, "cat": l.location_category} for l in locs_by_school.get(school.id, [])]
        prompt = (
            f"请为【{school.name}】生成 9 条 2026年12月2日-12月5日发表的校园信息帖，必须紧扣该校下列真实地标（用返回的 location_id）：\n"
            f"{json.dumps(s_locs, ensure_ascii=False)}\n"
            "要求 9 条分别对应下面 9 个具体主题（不要与其他学校撞词撞细节，写出本校特有细节）：\n"
            + "\n".join(f"- key={k}: {desc}" for k, _, desc in SCHOOL_TOPICS_EXTRA)
            + "\n每条输出字段：key, category(share/teamup/trade/lost_found/other), lost_type(lost/found/other/null), location_id(必须来自上面列表), title(16-32字), content(70-150字，带价格/时间/窗口/具体楼层等可核验细节), comments(1-2条真实追评)。\n"
            "输出严格 JSON 数组：[{\"key\": \"...\", \"category\": \"...\", \"lost_type\": null, \"location_id\": 123, \"title\": \"...\", \"content\": \"...\", \"comments\": [\"...\"]}]"
        )
        data = await _llm_json(client, sem, prompt)
        return school, data if isinstance(data, list) else []

    essential_results = await asyncio.gather(
        *(gen_school_essentials(s) for s in schools if s.id != 1),
        return_exceptions=True,
    )

    # ---- 写入数据库（地点评论 + 地点动态 + 校级高频动态）----
    added_reviews = 0
    added_posts = 0
    updated_reviews = 0

    async with async_session_maker() as db:
        # 1) 写入 116 个地点的最新评论与 3 条动态
        for item in loc_results:
            if isinstance(item, Exception):
                print("Location gen warn:", item)
                continue
            loc, data = item
            s_users = [u for u in users_by_school.get(loc.school_id, []) if u.role != "super_admin"] or users_by_school.get(loc.school_id, [])
            if not s_users:
                continue
            cat_map = cats_by_school.get(loc.school_id, {})

            # 1a. 写入 5 条近期地点评论（days_ago 覆盖 0..10，前两条落在今天 2026-12-05 与 12-04）
            revs = data.get("reviews") or []
            free_users = [u for u in s_users if (loc.id, u.id) not in existing_pairs]
            RNG.shuffle(free_users)

            rev_day_offsets = [0, 1, 2, 4, 7, 9, 10]
            for r_idx, rv in enumerate(revs[:5]):
                content = str(rv.get("content") or "").strip()[:480]
                if not content:
                    continue
                score = int(rv.get("score") or RNG.choice([4, 5, 4, 3, 5]))
                score = max(3, min(5, score))
                d_off = rev_day_offsets[r_idx] if r_idx < len(rev_day_offsets) else RNG.randint(0, 10)
                if d_off == 0:
                    ts = now - timedelta(hours=RNG.randint(1, 10), minutes=RNG.randint(0, 50))
                else:
                    ts = (now - timedelta(days=d_off)).replace(
                        hour=RNG.randint(9, 22), minute=RNG.randint(0, 59)
                    )

                if free_users:
                    author = free_users.pop()
                    existing_pairs.add((loc.id, author.id))
                    db.add(
                        LocationReview(
                            location_id=loc.id,
                            user_id=author.id,
                            school_id=loc.school_id,
                            score=score,
                            content=content,
                            status="published",
                            created_at=ts,
                            updated_at=ts,
                            is_deleted=False,
                            is_anonymous=False,
                        )
                    )
                    added_reviews += 1
                else:
                    # 极端情况无空闲用户时，更新该地点最旧的一条评论为新评论
                    oldest_rev = await db.scalar(
                        select(LocationReview)
                        .where(LocationReview.location_id == loc.id, LocationReview.is_deleted == False)
                        .order_by(LocationReview.created_at.asc())
                        .limit(1)
                    )
                    if oldest_rev:
                        oldest_rev.content = content
                        oldest_rev.score = score
                        oldest_rev.created_at = ts
                        oldest_rev.updated_at = ts
                        updated_reviews += 1

            # 1b. 写入该地点的 3 条近 7 天动态（保证第 1 条在今天 2026-12-05 或昨天 2026-12-04）
            posts_data = data.get("posts") or []
            post_day_offsets = [0, 2, 5]
            for p_idx, pd in enumerate(posts_data[:3]):
                title = str(pd.get("title") or "").strip()[:100]
                content = str(pd.get("content") or "").strip()[:2000]
                if not title or not content:
                    continue
                cat_code = str(pd.get("category") or "share").strip()
                cat = cat_map.get(cat_code) or cat_map.get("share") or next(iter(cat_map.values()))
                lost_type = pd.get("lost_type") if cat.code == "lost_found" else None
                if cat.code == "lost_found" and lost_type not in ("lost", "found", "other"):
                    lost_type = "found" if "捡" in title or "拾" in title else "lost"
                d_off = post_day_offsets[p_idx] if p_idx < len(post_day_offsets) else RNG.randint(0, 6)
                if d_off == 0:
                    ts = now - timedelta(hours=RNG.randint(1, 11), minutes=RNG.randint(0, 50))
                else:
                    ts = (now - timedelta(days=d_off)).replace(hour=RNG.randint(9, 22), minute=RNG.randint(0, 59))

                author = RNG.choice(s_users)
                cmts = [str(x).strip()[:500] for x in (pd.get("comments") or []) if str(x).strip()][:2]
                v_cnt = RNG.randint(2, 5)
                post = Post(
                    user_id=author.id,
                    school_id=loc.school_id,
                    category_id=cat.id,
                    location_id=loc.id,
                    title=title,
                    content=content,
                    is_anonymous=False,
                    status="published",
                    view_count=RNG.randint(15, 78),
                    like_count=RNG.randint(3, 22),
                    comment_count=len(cmts),
                    valid_count=v_cnt,
                    invalid_count=0,
                    expire_at=now + timedelta(days=30),
                    lost_type=lost_type,
                    is_recommend=(p_idx == 0 and RNG.random() < 0.4),
                    created_at=ts,
                    updated_at=ts,
                    is_deleted=False,
                )
                db.add(post)
                await db.flush()
                new_post_ids.append(post.id)
                added_posts += 1

                other_users = [u for u in s_users if u.id != author.id] or s_users
                for c_idx, c_text in enumerate(cmts):
                    cu = other_users[c_idx % len(other_users)]
                    cts = min(now - timedelta(minutes=2), ts + timedelta(minutes=18 + c_idx * 25))
                    db.add(
                        Comment(
                            post_id=post.id,
                            user_id=cu.id,
                            content=c_text,
                            like_count=RNG.randint(0, 5),
                            status="published",
                            created_at=cts,
                            updated_at=cts,
                            is_deleted=False,
                        )
                    )
                for vu in RNG.sample(other_users, min(v_cnt, len(other_users))):
                    db.add(
                        ValidationRecord(
                            post_id=post.id,
                            user_id=vu.id,
                            validation_type="confirmation",
                            created_at=min(now - timedelta(minutes=1), ts + timedelta(minutes=30)),
                        )
                    )

        # 2) 写入 schools 2..10 的今日/近期 9 类专属高频贴（保证每校今日 2026-12-05 有充足实用帖）
        for item in essential_results:
            if isinstance(item, Exception):
                print("Essential gen warn:", item)
                continue
            school, arr = item
            s_users = [u for u in users_by_school.get(school.id, []) if u.role != "super_admin"] or users_by_school.get(school.id, [])
            s_loc_ids = {l.id for l in locs_by_school.get(school.id, [])}
            fallback_loc_id = next(iter(s_loc_ids), None)
            cat_map = cats_by_school.get(school.id, {})

            for idx, ep in enumerate(arr):
                if not isinstance(ep, dict):
                    continue
                title = str(ep.get("title") or "").strip()[:100]
                content = str(ep.get("content") or "").strip()[:2000]
                if not title or not content:
                    continue
                cat_code = str(ep.get("category") or "other").strip()
                cat = cat_map.get(cat_code) or cat_map.get("other") or next(iter(cat_map.values()))
                loc_id = ep.get("location_id")
                if not isinstance(loc_id, int) or loc_id not in s_loc_ids:
                    loc_id = fallback_loc_id
                lost_type = ep.get("lost_type") if cat.code == "lost_found" else None
                if cat.code == "lost_found" and lost_type not in ("lost", "found", "other"):
                    lost_type = "found" if "捡" in title or "拾" in title else "lost"
                d_off = 0 if idx < 5 else (1 if idx < 7 else 2)
                ts = (
                    now - timedelta(hours=RNG.randint(1, 9), minutes=RNG.randint(0, 50))
                    if d_off == 0
                    else (now - timedelta(days=d_off)).replace(hour=RNG.randint(10, 21), minute=RNG.randint(0, 59))
                )
                author = RNG.choice(s_users)
                cmts = [str(x).strip()[:500] for x in (ep.get("comments") or []) if str(x).strip()][:2]
                v_cnt = RNG.randint(3, 6)
                post = Post(
                    user_id=author.id,
                    school_id=school.id,
                    category_id=cat.id,
                    location_id=loc_id,
                    title=title,
                    content=content,
                    is_anonymous=False,
                    status="published",
                    view_count=RNG.randint(25, 95),
                    like_count=RNG.randint(6, 26),
                    comment_count=len(cmts),
                    valid_count=v_cnt,
                    invalid_count=0,
                    expire_at=now + timedelta(days=30),
                    lost_type=lost_type,
                    is_recommend=True,
                    created_at=ts,
                    updated_at=ts,
                    is_deleted=False,
                )
                db.add(post)
                await db.flush()
                new_post_ids.append(post.id)
                added_posts += 1

                other_users = [u for u in s_users if u.id != author.id] or s_users
                for c_idx, c_text in enumerate(cmts):
                    cu = other_users[c_idx % len(other_users)]
                    cts = min(now - timedelta(minutes=2), ts + timedelta(minutes=15 + c_idx * 20))
                    db.add(
                        Comment(
                            post_id=post.id,
                            user_id=cu.id,
                            content=c_text,
                            like_count=RNG.randint(1, 7),
                            status="published",
                            created_at=cts,
                            updated_at=cts,
                            is_deleted=False,
                        )
                    )
                for vu in RNG.sample(other_users, min(v_cnt, len(other_users))):
                    db.add(
                        ValidationRecord(
                            post_id=post.id,
                            user_id=vu.id,
                            validation_type="confirmation",
                            created_at=min(now - timedelta(minutes=1), ts + timedelta(minutes=25)),
                        )
                    )

        await db.commit()
    print(f"[Phase 3] Added {added_reviews} reviews (updated {updated_reviews}), {added_posts} fresh posts across all 116 locations")
    return new_post_ids


async def phase4_sync_stats_and_embeddings(post_ids: list[int]) -> None:
    # 1. 重算所有 locations 的 post_count / review_count / rating_count / avg_score，并标记 summary_dirty_at
    now = datetime.now()
    async with async_session_maker() as db:
        locs = list((await db.execute(select(Location).where(Location.is_deleted == False))).scalars().all())
        for loc in locs:
            p_cnt = await db.scalar(
                select(func.count(Post.id)).where(
                    Post.location_id == loc.id, Post.status == "published", Post.is_deleted == False
                )
            )
            r_stats = (
                await db.execute(
                    select(func.count(LocationReview.id), func.avg(LocationReview.score)).where(
                        LocationReview.location_id == loc.id, LocationReview.is_deleted == False
                    )
                )
            ).one()
            r_cnt = int(r_stats[0] or 0)
            avg_val = Decimal(str(r_stats[1] or 0)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
            loc.post_count = int(p_cnt or 0)
            loc.review_count = r_cnt
            loc.rating_count = r_cnt
            loc.avg_score = float(avg_val)
            loc.summary_dirty_at = now
        await db.commit()

        # 补充检查任何漏向量的已发布帖子
        missing = list(
            (
                await db.execute(
                    select(Post.id).where(
                        Post.status == "published", Post.is_deleted == False, Post.embedding.is_(None)
                    )
                )
            )
            .scalars()
            .all()
        )
    all_embed_ids = sorted(set(post_ids) | set(missing))
    print(f"[Phase 4] Embedding {len(all_embed_ids)} posts...")

    sem = asyncio.Semaphore(15)
    ok_cnt = 0

    async def _embed_one(pid: int) -> None:
        nonlocal ok_cnt
        async with sem:
            async with async_session_maker() as edb:
                p = await edb.get(Post, pid)
                if p is None or p.is_deleted:
                    return
                vec = await generate_post_embedding(p.title, p.content)
                if vec:
                    p.embedding = vec
                    await edb.commit()
                    ok_cnt += 1

    await asyncio.gather(*(_embed_one(pid) for pid in all_embed_ids))
    print(f"[Phase 4] Synced location metrics for {len(locs)} locations; embedded {ok_cnt}/{len(all_embed_ids)} posts")


async def phase5_regenerate_all_summaries() -> None:
    """清理旧待审核摘要，为全部 116 个地点重新生成并审核上线最新 AI 此刻摘要。"""
    now = datetime.now()
    async with async_session_maker() as db:
        # 归档历史残余 pending_review
        old_pending = list(
            (await db.execute(select(LocationSummaryVersion).where(LocationSummaryVersion.status == "pending_review")))
            .scalars()
            .all()
        )
        for row in old_pending:
            row.status = "archived"
            row.review_reason = "全量刷新前归档历史待审核版本"
            row.reviewed_at = now
        await db.commit()

        locs = list((await db.execute(select(Location).where(Location.is_deleted == False).order_by(Location.school_id, Location.id))).scalars().all())
        schools = {s.id: s for s in (await db.execute(select(School))).scalars().all()}
        reviewer = await db.scalar(
            select(User).where(User.role == "super_admin", User.is_deleted == False).order_by(User.id).limit(1)
        )
        if reviewer is None:
            reviewer = await db.scalar(select(User).where(User.is_deleted == False).order_by(User.id).limit(1))

    assert reviewer is not None
    sem = asyncio.Semaphore(8)
    ok = 0
    failed: list[int] = []

    async def _refresh_one(loc: Location) -> None:
        nonlocal ok
        sc = schools[loc.school_id]
        tenant = TenantContext(
            school_id=sc.id,
            school_code=sc.code,
            user=reviewer,
            effective_role="super_admin",
            is_guest=False,
            membership=None,
        )
        async with sem:
            for attempt in range(2):
                try:
                    async with async_session_maker() as sdb:
                        summary = await generate_location_summary(sdb, loc.id, tenant, user=reviewer)
                        if summary is None:
                            if attempt == 0:
                                continue
                            failed.append(loc.id)
                            return
                        await approve_location_summary(
                            sdb, summary.id, tenant, reviewer, reason="全量数据整理后刷新并审核上线"
                        )
                        ok += 1
                        return
                except Exception as exc:  # noqa: BLE001
                    print(f"Summary retry loc={loc.id} attempt={attempt+1}: {exc}")
                    if attempt == 1:
                        failed.append(loc.id)

    await asyncio.gather(*(_refresh_one(loc) for loc in locs))
    print(f"[Phase 5] Regenerated & approved {ok}/{len(locs)} location summaries; failed={failed}")


async def main() -> None:
    client = _get_llm_client()
    sem = asyncio.Semaphore(12)
    await phase1_clean_users_and_clones()
    rewritten_ids = await phase2_rewrite_mechanical_templates(client, sem)
    new_ids = await phase3_seed_fresh_diverse_content(client, sem)
    await phase4_sync_stats_and_embeddings(rewritten_ids + new_ids)
    await phase5_regenerate_all_summaries()


if __name__ == "__main__":
    asyncio.run(main())
