"""lab image marks: 겔 사진 위 레인 이름·밴드 크기 표시 (웹에서 맞춘 것)

Revision ID: b7d2e9f40c13
Revises: a3f1c8e5b902
Create Date: 2026-12-15 01:00:00

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "b7d2e9f40c13"
down_revision: Union[str, Sequence[str], None] = "a3f1c8e5b902"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    with op.batch_alter_table("lab_image") as b:
        b.add_column(sa.Column("marks", sa.JSON()))


def downgrade() -> None:
    with op.batch_alter_table("lab_image") as b:
        b.drop_column("marks")
