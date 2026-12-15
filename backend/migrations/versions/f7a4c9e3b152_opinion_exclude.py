"""opinion exclude: 소견 엔진에서 쓰지 않을 문장

Revision ID: f7a4c9e3b152
Revises: e6f3b8d2a041
Create Date: 2026-12-15 15:00:00

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "f7a4c9e3b152"
down_revision: Union[str, Sequence[str], None] = "e6f3b8d2a041"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "opinion_exclude",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("consultancy_id", sa.Integer(), sa.ForeignKey("consultancy.id"), index=True),
        sa.Column("kind", sa.String(20), nullable=False),
        sa.Column("antigen", sa.String(30)),
        sa.Column("text", sa.Text(), nullable=False),
        sa.Column("created_by", sa.Integer(), sa.ForeignKey("app_user.id")),
        sa.Column("created_at", sa.DateTime(), server_default=sa.func.now()),
    )


def downgrade() -> None:
    op.drop_table("opinion_exclude")
