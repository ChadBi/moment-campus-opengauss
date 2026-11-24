"""Add a reproducible, tenant-scoped campus activity batch without reseeding the database."""

import argparse
import asyncio
import json
import re
import sys
from collections import Counter
from datetime import datetime, timedelta
from pathlib import Path
from random import Random

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import app.db_compat  # noqa: E402,F401
from sqlalchemy import func, insert, select, text  # noqa: E402
from app.api.locations import _recalc_location_rating  # noqa: E402
from app.core.location_categories import LocationCategory  # noqa: E402
from app.database import async_session_maker, engine  # noqa: E402
from app.models import (  # noqa: E402
    Category, Comment, Like, Location, LocationReview, Notification, Post,
    School, SchoolMembership, TopicCollection, TopicCollectionPost, User, ValidationRecord,
)
from app.services.location_summary import mark_location_summary_dirty  # noqa: E402
from campus_activity_content import (  # noqa: E402
    COMMENT_PROMPTS, NICK_PREFIXES, NICK_SUFFIXES, REPLY_LINES, SCENARIOS, post_copy, review_copy,
)

WINDOW = timedelta(days=60)
LOCATION_MINIMUM = 10
ACTORS = 36
ADVISORY_LOCK = 392284211
TOPICS = (
    ("校内通行与办事笔记", "一起整理校园路线、学习空间和临时办事时容易漏问的小事。", ("share", "other")),
    ("课外搭子与物品互助", "收录校园搭子、闲置交流和寻找失物时的互助经验。", ("teamup", "trade", "lost_found")),
)
LOCATION_CHOICE = {
    "share": {"study", "dining", "scenery", "public_space"},
    "teamup": {"study", "sports", "public_space", "scenery"},
    "trade": {"public_space", "residence", "access", "services"},
    "lost_found": {"study", "dining", "access", "public_space"},
    "other": {"services", "study", "access", "public_space"},
}


async def bulk_write(session, model, rows):
    for start in range(0, len(rows), 500):
        await session.execute(insert(model.__table__), rows[start:start + 500])


def dated(rng, start, stop, index, count):
    fraction = (index + rng.random()) / max(1, count)
    return start + (stop - start) * fraction


async def visible_count(session, school_id, at):
    query = select(func.count(Post.id)).where(
        Post.school_id == school_id,
        Post.status == "published",
        Post.is_deleted.is_(False),
        Post.created_at >= at - WINDOW,
        Post.created_at <= at,
        (Post.expire_at.is_(None) | (Post.expire_at > at)),
    )
    return (await session.execute(query)).scalar_one()


async def school_inventory(session, school, atlas):
    categories = (await session.scalars(select(Category).where(
        Category.school_id == school.id, Category.is_active.is_(True),
    ))).all()
    category_ids = {row.code: row.id for row in categories}
    if set(SCENARIOS) - category_ids.keys():
        raise ValueError(f"{school.code}: missing an active post category")
    places = list((await session.scalars(select(Location).where(
        Location.school_id == school.id,
        Location.is_verified.is_(True),
        Location.is_deleted.is_(False),
    ).order_by(Location.id))).all())
    existing_names = {row.name.strip() for row in places}
    for entry in atlas.get("locations", []):
        if entry["name"] in existing_names:
            continue
        if (abs(float(school.center_lat) - entry["latitude"]) > .035 or
                abs(float(school.center_lng) - entry["longitude"]) > .035):
            raise ValueError(f"{school.code}: POI outside registered campus bounds: {entry['name']}")
        places.append(Location(
            school_id=school.id, name=entry["name"], description=atlas["campus"] + "内的校园地点。",
            latitude=entry["latitude"], longitude=entry["longitude"], is_verified=True,
            location_category=LocationCategory(entry["category"]).value,
        ))
    if len(places) < LOCATION_MINIMUM:
        raise ValueError(f"{school.code}: only {len(places)} sourced locations")
    return category_ids, places


async def create_actors(session, school, batch, start, rng):
    aliases = [a + b for a in NICK_PREFIXES for b in NICK_SUFFIXES]
    actors = [
        User(
            # Historical compatibility field, which is not a login identifier.
            email=f"{school.code}.{index:02d}@{batch}.example.invalid",
            nickname=nickname, school_id=school.id, registration_school_id=school.id,
            role="user", onboarding_completed=True, campus_verified=False,
            created_at=start, updated_at=start,
        )
        for index, nickname in enumerate(rng.sample(aliases, ACTORS), start=1)
    ]
    session.add_all(actors)
    await session.flush()
    await bulk_write(session, SchoolMembership, [
        dict(user_id=user.id, school_id=school.id, joined_at=start, created_at=start, updated_at=start)
        for user in actors
    ])
    return [actor.id for actor in actors]


async def publish_posts(session, school, categories, places, author_ids, count, at, rng):
    if not count:
        return []
    seen = set((await session.scalars(select(Post.title).where(Post.school_id == school.id))).all())
    bodies = set()
    codes = list(SCENARIOS)
    mix = [codes[i % len(codes)] for i in range(count)]
    rng.shuffle(mix)
    results = []
    for i, code in enumerate(mix):
        relevant = [place for place in places if place.location_category in LOCATION_CHOICE[code]]
        place = rng.choice(relevant or places)
        title, body, context = post_copy(rng, code, place.name, seen, bodies)
        created = dated(rng, at - WINDOW, at, i, count)
        is_lost_post = code == "lost_found"
        post = Post(
            school_id=school.id, user_id=rng.choice(author_ids), category_id=categories[code],
            location_id=place.id if place.name in title or is_lost_post or rng.random() < .48 else None,
            title=title, content=body, status="published",
            is_anonymous=rng.random() < .12, is_recommend=rng.random() < .04,
            lost_type=("found" if "落下的" in title else "lost") if is_lost_post else None,
            expire_at=at + timedelta(days=rng.randint(18, 48)) if is_lost_post or rng.random() < .25 else None,
            view_count=rng.randint(1, 25) + round(rng.expovariate(.013)),
            created_at=created, updated_at=created,
        )
        results.append((post, code, context))
    session.add_all([post for post, _, _ in results])
    await session.flush()
    return results


async def add_interactions(session, posts, authors, at, rng):
    comments, replies, likes, validations, notices = [], [], [], [], []
    for post, code, context in posts:
        others = [user for user in authors if user != post.user_id]
        elapsed = at - post.created_at

        def time_after(min_fraction=0):
            return post.created_at + elapsed * rng.uniform(min_fraction, 1)

        like_count = min(len(others), int(rng.expovariate(.16)))
        for user_id in rng.sample(others, like_count):
            likes.append(dict(post_id=post.id, user_id=user_id, created_at=time_after()))
        post.like_count = like_count

        prompts = list(COMMENT_PROMPTS[code])
        rng.shuffle(prompts)
        threads = rng.choices((0, 1, 2, 3, 4), weights=(2, 3, 4, 3, 1))[0]
        post.comment_count = threads
        for prompt in prompts[:threads]:
            user_id = rng.choice(others)
            comment_at = time_after()
            data = dict(
                post_id=post.id, user_id=user_id, parent_id=None, reply_to_user_id=None,
                content=prompt.format(**context), status="published",
                created_at=comment_at, updated_at=comment_at,
            )
            if rng.random() < .22:
                parent = Comment(**data)
                session.add(parent)
                replies.append((parent, post.user_id))
                post.comment_count += 1
            else:
                comments.append(data)
            if prompt == prompts[0] and not post.is_anonymous and rng.random() < .25:
                notices.append(dict(
                    user_id=post.user_id, actor_id=user_id, type="comment",
                    target_type="post", target_id=post.id, title="你的帖子有新回复",
                    content=data["content"], created_at=comment_at, is_read=rng.random() < .6,
                ))
        for user_id in rng.sample(others, rng.choices((0, 1, 2, 3, 4), (3, 3, 2, 1, 1))[0]):
            confirmation = rng.random() < .81
            validations.append(dict(
                post_id=post.id, user_id=user_id,
                validation_type="confirmation" if confirmation else "refutation",
                created_at=time_after(),
            ))
            if confirmation:
                post.valid_count += 1
            else:
                post.invalid_count += 1
    await session.flush()
    reply_rows = []
    for parent, author in replies:
        reply_at = parent.created_at + (at - parent.created_at) * rng.random()
        reply_rows.append(dict(
            post_id=parent.post_id, user_id=author, parent_id=parent.id, reply_to_user_id=parent.user_id,
            status="published", content=rng.choice(REPLY_LINES), created_at=reply_at, updated_at=reply_at,
        ))
    for model, rows in ((Comment, comments), (Comment, reply_rows), (Like, likes),
                        (ValidationRecord, validations), (Notification, notices)):
        await bulk_write(session, model, rows)
    return dict(comments=len(comments) + len(replies) + len(reply_rows), replies=len(reply_rows),
                likes=len(likes), validations=len(validations), notifications=len(notices))


async def review_locations(session, school, places, authors, at, rng):
    rows = []
    for place in places:
        num = rng.randint(14, 24)
        seen = set()
        for i, author in enumerate(rng.sample(authors, num)):
            score = rng.choices((1, 2, 3, 4, 5), (1, 5, 15, 40, 39))[0]
            content = review_copy(rng, place, score)
            while content in seen:
                content = review_copy(rng, place, score)
            seen.add(content)
            created = dated(rng, at - timedelta(days=45), at, i, num)
            rows.append(dict(
                school_id=school.id, location_id=place.id, user_id=author, score=score,
                content=content, status="published", is_anonymous=rng.random() < .04,
                created_at=created, updated_at=created,
            ))
    await bulk_write(session, LocationReview, rows)
    for place in places:
        await _recalc_location_rating(session, place)
        await mark_location_summary_dirty(session, place.id)
        place.post_count = (await session.execute(select(func.count(Post.id)).where(
            Post.school_id == school.id, Post.location_id == place.id,
            Post.status == "published", Post.is_deleted.is_(False),
            (Post.expire_at.is_(None) | (Post.expire_at > at)),
        ))).scalar_one()
    return len(rows)


async def add_topics(session, school, posts, creator, at, rng):
    if not posts:
        return 0
    for title, description, codes in TOPICS:
        relevant = [post for post, category, _ in posts if category in codes]
        picks = rng.sample(relevant, min(len(relevant), 12))
        topic = TopicCollection(
            title=title, description=description, school_id=school.id, creator_id=creator,
            status="published", published_at=at, created_at=at, updated_at=at, post_count=len(picks),
        )
        session.add(topic)
        await session.flush()
        await bulk_write(session, TopicCollectionPost, [
            dict(topic_collection_id=topic.id, post_id=post.id, sort_order=index, created_at=at)
            for index, post in enumerate(picks)
        ])
    return len(TOPICS)


async def refresh(args):
    atlas = json.loads(Path(__file__).with_name("campus_points.json").read_text(encoding="utf-8"))
    at = datetime.now().replace(microsecond=0)
    async with async_session_maker() as session, session.begin():
        if args.apply:
            locked = (await session.execute(text("SELECT pg_try_advisory_xact_lock(:key)"), {"key": ADVISORY_LOCK})).scalar_one()
            if not locked:
                raise RuntimeError("another campus activity refresh is already running")
        schools = (await session.scalars(select(School).where(School.is_active.is_(True)).order_by(School.code))).all()
        if args.school:
            schools = [school for school in schools if school.code in args.school]
            if set(args.school) != {school.code for school in schools}:
                raise ValueError("selected school missing from active directory")
        if not schools:
            raise ValueError("no active schools")
        for school in schools:
            marker = f"{school.code}.01@{args.batch}.example.invalid"
            if (await session.scalar(select(User.id).where(User.email == marker))) is not None:
                print(json.dumps({"school": school.code, "already_applied": True}, ensure_ascii=False), flush=True)
                continue
            categories, places = await school_inventory(session, school, atlas.get(school.code, {}))
            existing = await visible_count(session, school.id, at)
            missing = max(0, args.target - existing)
            new_places = [place for place in places if place.id is None]
            stats = dict(school=school.code, previous_recent=existing, posts=missing,
                         locations=len(places), added_locations=len(new_places))
            if args.apply:
                rng = Random(f"{args.batch}:{school.code}")
                start = at - WINDOW - timedelta(days=1)
                for place in new_places:
                    place.created_at, place.updated_at = start, at
                session.add_all(new_places)
                await session.flush()
                actors = await create_actors(session, school, args.batch, start, rng)
                posts = await publish_posts(session, school, categories, places, actors, missing, at, rng)
                stats.update(await add_interactions(session, posts, actors, at, rng))
                stats["reviews"] = await review_locations(session, school, places, actors, at, rng)
                stats["topics"] = await add_topics(session, school, posts, actors[0], at, rng)
                stats["categories"] = dict(Counter(code for _, code, _ in posts))
                stats["recent_after"] = await visible_count(session, school.id, at)
                if stats["recent_after"] < args.target:
                    raise RuntimeError(f"{school.code}: failed to reach the recent post target")
            print(json.dumps(stats, ensure_ascii=False), flush=True)
    if args.apply:
        print("Campus activity transaction committed.", flush=True)


async def main(args):
    try:
        await refresh(args)
    finally:
        await engine.dispose()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--batch", required=True, help="Unique lowercase batch label used to trace new synthetic actors")
    parser.add_argument("--target", type=int, default=1000, help="Minimum public posts in the last 60 days for each school")
    parser.add_argument("--school", action="append", help="Limit to selected school codes, repeat for multiple schools")
    parser.add_argument("--apply", action="store_true", help="Write changes. The default only prints the plan.")
    args = parser.parse_args()
    if not re.fullmatch(r"[a-z0-9-]{3,40}", args.batch):
        parser.error("batch must be 3 to 40 lowercase letters, digits, or hyphens")
    if not 1 <= args.target <= 5000:
        parser.error("target must be between 1 and 5000")
    asyncio.run(main(args))
