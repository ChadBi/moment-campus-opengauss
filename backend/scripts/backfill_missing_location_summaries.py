"""Generate missing campus summaries, or publish an explicitly reviewed list of version IDs."""

import argparse
import asyncio
import json
import logging
import sys
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND))

import app.db_compat  # noqa: E402,F401
from sqlalchemy import func, select, text  # noqa: E402

from app.ai.provider import AIProvider, get_provider  # noqa: E402
from app.core.tenant import TenantContext  # noqa: E402
from app.database import async_session_maker, engine  # noqa: E402
from app.jobs.location_summary_worker import ADVISORY_LOCK_KEY  # noqa: E402
from app.models import AdminOperationLog, Location, School, User  # noqa: E402
from app.models.location_summary import LocationSummaryVersion  # noqa: E402
from app.services.location_summary import (  # noqa: E402
    approve_location_summary,
    generate_location_summary,
    load_summary_sources,
)

logger = logging.getLogger(__name__)


class BackfillProvider(AIProvider):
    def __init__(self, provider: AIProvider):
        self.provider = provider
        self.name = provider.name

    async def complete(self, prompt, schema=None, options=None):
        instructions = (
            "\n【输出检查】只概述所引资料中的地点相关体验。不要复述作者昵称，不要猜测校方安排。"
            "不同评分、找路感受不是事实冲突，可以在摘要中写体验有差异。"
            "conflicts 只列出同一项事实的相反说法；每项必须含 text 和 source_refs，无冲突时为 []。"
        )
        return await self.provider.complete(prompt + instructions, schema, options)


def scope(school_id, code):
    return TenantContext(school_id=school_id, school_code=code, user=None, effective_role="super_admin",
                         is_guest=False, membership=None)


def has_public_summary():
    return (select(LocationSummaryVersion.id)
            .where(LocationSummaryVersion.id == Location.current_summary_id,
                   LocationSummaryVersion.location_id == Location.id,
                   LocationSummaryVersion.school_id == Location.school_id,
                   LocationSummaryVersion.status == "approved",
                   func.length(func.trim(LocationSummaryVersion.summary_text)) > 0,
                   LocationSummaryVersion.source_count > 0)
            .correlate(Location).exists())


def emit(**values):
    print(json.dumps(values, ensure_ascii=False), flush=True)


async def generate_missing(school_code, workers, limit):
    async with async_session_maker() as db:
        query = (select(Location.id, Location.name, School.id, School.code)
                 .join(School, School.id == Location.school_id)
                 .where(~has_public_summary(), Location.is_deleted.is_(False),
                        Location.is_verified.is_(True), School.is_active.is_(True))
                 .order_by(School.code, Location.id))
        if school_code:
            query = query.where(School.code == school_code)
        targets = (await db.execute(query.limit(limit))).all()

    provider = BackfillProvider(await get_provider()) if targets else None
    gate = asyncio.Semaphore(workers)

    async def generate_one(location_id, name, school_id, code):
        async with gate, async_session_maker() as db:
            try:
                summary = await generate_location_summary(db, location_id, scope(school_id, code), provider=provider)
                if summary is None:
                    emit(location_id=location_id, school=code, name=name, status="unavailable")
                    return
                emit(location_id=location_id, school=code, name=name, version=summary.id,
                     status=summary.status, confidence=summary.confidence_level,
                     sources=summary.source_count,
                     claims=[claim["text"] for claim in summary.claims_json if claim.get("text")],
                     conflicts=[conflict["text"] for conflict in summary.conflicts_json if conflict.get("text")])
            except Exception:
                logger.exception("Summary generation failed for location %s", location_id)
                emit(location_id=location_id, school=code, name=name, status="error")

    await asyncio.gather(*(generate_one(*row) for row in targets))


async def publish_reviewed(version_ids):
    async with async_session_maker() as db:
        reviewer = await db.scalar(select(User).where(
            User.role == "super_admin", User.is_active.is_(True), User.is_deleted.is_(False)
        ).order_by(User.id).limit(1))
        if reviewer is None:
            raise RuntimeError("No active platform reviewer found")
        for version_id in version_ids:
            row = (await db.execute(
                select(LocationSummaryVersion, Location, School)
                .join(Location, Location.id == LocationSummaryVersion.location_id)
                .join(School, School.id == LocationSummaryVersion.school_id)
                .where(LocationSummaryVersion.id == version_id, Location.school_id == School.id,
                       Location.is_deleted.is_(False), Location.is_verified.is_(True),
                       School.is_active.is_(True))
                .with_for_update(of=[Location, LocationSummaryVersion])
            )).one_or_none()
            if row is None:
                raise ValueError(f"Invalid summary version {version_id}")
            summary, location, school = row
            if await db.scalar(select(has_public_summary()).select_from(Location).where(Location.id == location.id)):
                await db.commit()
                emit(version=version_id, status="already_published")
                continue

            tenant = scope(school.id, school.code)
            sources = await load_summary_sources(db, summary, tenant)
            source_keys = {(source["source_type"], source["source_id"]) for source in sources}
            expected_sources = {(ref["source_type"], ref["source_id"]) for ref in summary.source_refs_json}
            claims = [claim["text"].strip() for claim in summary.claims_json if (claim.get("text") or "").strip()]
            if (summary.status != "pending_review" or not claims or not expected_sources
                    or source_keys != expected_sources or summary.conflicts_json):
                raise ValueError(f"Version {version_id} does not have a publishable reviewed summary")
            # Restrict the public overview to the AI-written claims that passed source validation.
            summary.summary_text = " ".join(claims)
            db.add(AdminOperationLog(
                admin_id=reviewer.id, action="approve_location_summary",
                target_type="location_summary", target_id=version_id,
                detail=json.dumps({"location_id": location.id, "reason": "补齐缺失地点摘要，保留经核对的来源"}, ensure_ascii=False),
            ))
            await approve_location_summary(db, version_id, tenant, reviewer, "补齐缺失地点摘要，保留经核对的来源")
            emit(version=version_id, school=school.code, location_id=location.id, status="approved")


async def main(args):
    try:
        async with engine.connect() as connection:
            lock = {"key": ADVISORY_LOCK_KEY}
            if not await connection.scalar(text("SELECT pg_try_advisory_lock(:key)"), lock):
                raise RuntimeError("The location summary worker is already active")
            await connection.commit()
            try:
                if args.approval_file:
                    ids = json.loads(args.approval_file.read_text(encoding="utf-8"))
                    if not isinstance(ids, list) or not ids or any(type(i) is not int or i <= 0 for i in ids):
                        raise ValueError("Approval input must be a non-empty list of positive version IDs")
                    await publish_reviewed(dict.fromkeys(ids))
                else:
                    await generate_missing(args.school, args.workers, args.limit)
            finally:
                await connection.execute(text("SELECT pg_advisory_unlock(:key)"), lock)
                await connection.commit()
    finally:
        await engine.dispose()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--school")
    parser.add_argument("--limit", type=int, default=120)
    parser.add_argument("--workers", type=int, choices=range(1, 5), default=3)
    parser.add_argument("--approval-file", type=Path, help="JSON list of reviewed version IDs; never generates summaries")
    asyncio.run(main(parser.parse_args()))
