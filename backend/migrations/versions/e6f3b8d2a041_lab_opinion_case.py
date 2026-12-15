"""lab opinion case: 자동 소견 가이드용 지난 소견 사례

Revision ID: e6f3b8d2a041
Revises: d5e2a7c19f30
Create Date: 2026-12-15 14:30:00

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "e6f3b8d2a041"
down_revision: Union[str, Sequence[str], None] = "d5e2a7c19f30"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "lab_opinion_case",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("consultancy_id", sa.Integer(), sa.ForeignKey("consultancy.id"), index=True),
        sa.Column("kind", sa.String(20), nullable=False),
        sa.Column("source", sa.String(10), server_default="report"),
        sa.Column("submission_id", sa.Integer(), sa.ForeignKey("lab_submission.id"), index=True),
        sa.Column("key", sa.String(64), nullable=False, index=True),
        sa.Column("file_name", sa.String(200)),
        sa.Column("sheet", sa.String(80)),
        sa.Column("farm_label", sa.String(120)),
        sa.Column("house_label", sa.String(120)),
        sa.Column("sampled_on", sa.Date()),
        sa.Column("age_days", sa.Integer()),
        sa.Column("target", sa.String(120)),
        sa.Column("disease", sa.String(40)),
        sa.Column("positive", sa.Boolean()),
        sa.Column("opinion", sa.Text(), nullable=False),
        sa.Column("segments", sa.JSON()),
        sa.Column("features", sa.JSON()),
        sa.Column("created_at", sa.DateTime(), server_default=sa.func.now()),
    )


def downgrade() -> None:
    op.drop_table("lab_opinion_case")
