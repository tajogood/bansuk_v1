"""백신 제품별 반석 메모: 기본 용량·용법·특성

Revision ID: d7a3b9c1e402
Revises: c4e1f7a2b801
Create Date: 2026-11-30 17:00:00

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "d7a3b9c1e402"
down_revision: Union[str, Sequence[str], None] = "c4e1f7a2b801"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    with op.batch_alter_table("vaccine") as b:
        b.add_column(sa.Column("dose_default", sa.String(40), nullable=True))
        b.add_column(sa.Column("usage_note", sa.Text(), nullable=True))
        b.add_column(sa.Column("traits_note", sa.Text(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("vaccine") as b:
        for c in ("traits_note", "usage_note", "dose_default"):
            b.drop_column(c)
