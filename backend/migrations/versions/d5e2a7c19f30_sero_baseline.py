"""sero baseline: 혈청 분포 등급 비교 기준 (이력 포함) + 발행 때 고정한 등급

Revision ID: d5e2a7c19f30
Revises: c4a8d1f6e207
Create Date: 2026-12-15 13:00:00

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "d5e2a7c19f30"
down_revision: Union[str, Sequence[str], None] = "c4a8d1f6e207"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "sero_baseline",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("consultancy_id", sa.Integer(), sa.ForeignKey("consultancy.id"), index=True),
        sa.Column("level", sa.String(4), nullable=False),
        sa.Column("antigen", sa.String(30), nullable=False),
        sa.Column("band", sa.String(8), nullable=False),
        sa.Column("values", sa.JSON()),
        sa.Column("n", sa.Integer(), server_default="0"),
        sa.Column("lo", sa.Float()),
        sa.Column("hi", sa.Float()),
        sa.Column("period_from", sa.Date()),
        sa.Column("period_to", sa.Date()),
        sa.Column("computed_at", sa.DateTime(), server_default=sa.func.now()),
        sa.Column("current", sa.Boolean(), server_default=sa.true(), index=True),
        sa.Column("data_mark", sa.String(80)),
    )
    op.add_column("lab_submission", sa.Column("sero_snapshot", sa.JSON()))


def downgrade() -> None:
    op.drop_column("lab_submission", "sero_snapshot")
    op.drop_table("sero_baseline")
