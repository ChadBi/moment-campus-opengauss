"""Add and backfill normalized campus location categories."""

from alembic import op
import sqlalchemy as sa

from app.core.location_categories import infer_location_category_v1

revision = "q5r6s7t8u9v0"
down_revision = "p4q5r6s7t8u9"
branch_labels = None
depends_on = None

_VALUES = "'study', 'dining', 'sports', 'scenery', 'access', 'residence', 'services', 'public_space', 'other'"
_CONSTRAINT = "ck_locations_location_category"


def upgrade() -> None:
    op.add_column(
        "locations",
        sa.Column("location_category", sa.String(24), nullable=False, server_default="other"),
    )
    op.create_check_constraint(_CONSTRAINT, "locations", f"location_category IN ({_VALUES})")

    locations = sa.table(
        "locations",
        sa.column("id", sa.BigInteger),
        sa.column("name", sa.String),
        sa.column("description", sa.String),
        sa.column("location_category", sa.String),
    )
    connection = op.get_bind()
    last_id = 0
    while True:
        rows = connection.execute(
            sa.select(locations.c.id, locations.c.name, locations.c.description)
            .where(locations.c.id > last_id)
            .order_by(locations.c.id)
            .limit(1000)
        ).all()
        if not rows:
            return
        updates = []
        for row in rows:
            inferred = infer_location_category_v1(row.name, row.description)
            if inferred != "other":
                updates.append({"row_id": row.id, "category": inferred})
        if updates:
            connection.execute(
                locations.update()
                .where(locations.c.id == sa.bindparam("row_id"))
                .values(location_category=sa.bindparam("category")),
                updates,
            )
        last_id = rows[-1].id


def downgrade() -> None:
    op.drop_constraint(_CONSTRAINT, "locations", type_="check")
    op.drop_column("locations", "location_category")
