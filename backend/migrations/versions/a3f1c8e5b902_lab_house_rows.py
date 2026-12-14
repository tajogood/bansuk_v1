"""lab house rows: 성적서 계사별 입추일·일령, 원문, 시료 계사

Revision ID: a3f1c8e5b902
Revises: 9e5a3c7d2f41
Create Date: 2026-12-14 17:00:00

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "a3f1c8e5b902"
down_revision: Union[str, Sequence[str], None] = "9e5a3c7d2f41"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    with op.batch_alter_table("lab_submission") as b:
        b.add_column(sa.Column("house_rows", sa.JSON()))
        b.add_column(sa.Column("placed_text", sa.String(300)))
        b.add_column(sa.Column("age_text", sa.String(200)))
    with op.batch_alter_table("lab_sample") as b:
        b.add_column(sa.Column("house", sa.String(60)))


def downgrade() -> None:
    with op.batch_alter_table("lab_sample") as b:
        b.drop_column("house")
    with op.batch_alter_table("lab_submission") as b:
        b.drop_column("age_text")
        b.drop_column("placed_text")
        b.drop_column("house_rows")
