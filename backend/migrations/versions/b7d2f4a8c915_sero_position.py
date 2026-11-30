"""혈청 결과의 층·앞뒤 위치 (전파 판단용)

Revision ID: b7d2f4a8c915
Revises: a1c5e9f3b724
Create Date: 2026-11-30 21:40:00

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "b7d2f4a8c915"
down_revision: Union[str, Sequence[str], None] = "a1c5e9f3b724"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    with op.batch_alter_table("sero_result") as b:
        b.add_column(sa.Column("layer", sa.String(40), nullable=True))
        b.add_column(sa.Column("position", sa.String(8), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("sero_result") as b:
        b.drop_column("position")
        b.drop_column("layer")
