"""official outbreak: 나라 공식 가축전염병 발생

Revision ID: 8d4f2b6c1e30
Revises: 7c3e1d5a9b20
Create Date: 2026-12-10 17:30:00

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "8d4f2b6c1e30"
down_revision: Union[str, Sequence[str], None] = "7c3e1d5a9b20"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "official_outbreak",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("outbreak_no", sa.String(40), nullable=False, unique=True),
        sa.Column("disease_name", sa.String(100), nullable=False),
        sa.Column("disease", sa.String(30)),
        sa.Column("species", sa.String(100)),
        sa.Column("poultry", sa.Boolean(), nullable=False),
        sa.Column("sido", sa.String(10)),
        sa.Column("sigungu", sa.String(30)),
        sa.Column("place", sa.String(120)),
        sa.Column("legaldong", sa.String(12)),
        sa.Column("occurred_on", sa.Date(), nullable=False),
        sa.Column("heads", sa.Integer()),
        sa.Column("agency", sa.String(100)),
        sa.Column("ceased_on", sa.Date()),
        sa.Column("fetched_at", sa.DateTime(), nullable=False),
    )
    for c in ("disease_name", "disease", "poultry", "sido", "occurred_on"):
        op.create_index(f"ix_official_outbreak_{c}", "official_outbreak", [c])


def downgrade() -> None:
    for c in ("disease_name", "disease", "poultry", "sido", "occurred_on"):
        op.drop_index(f"ix_official_outbreak_{c}", "official_outbreak")
    op.drop_table("official_outbreak")
