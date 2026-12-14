"""lab letterhead: 성적서 아래쪽 발행 기관 정보 (로고·직인·상호·주소·연락처·안내 문구)

Revision ID: c4a8d1f6e207
Revises: b7d2e9f40c13
Create Date: 2026-12-15 02:00:00

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "c4a8d1f6e207"
down_revision: Union[str, Sequence[str], None] = "b7d2e9f40c13"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "lab_letterhead",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("consultancy_id", sa.Integer(), sa.ForeignKey("consultancy.id"), nullable=False, unique=True),
        sa.Column("name", sa.String(120)),
        sa.Column("name_en", sa.String(160)),
        sa.Column("address", sa.String(200)),
        sa.Column("contact", sa.String(200)),
        sa.Column("note", sa.String(300)),
        sa.Column("logo_key", sa.String(200)),
        sa.Column("stamp_key", sa.String(200)),
        sa.Column("updated_at", sa.DateTime(), server_default=sa.func.now()),
    )


def downgrade() -> None:
    op.drop_table("lab_letterhead")
