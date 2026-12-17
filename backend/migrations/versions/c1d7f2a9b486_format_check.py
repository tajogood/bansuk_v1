"""format check: 농장 엑셀 양식 점검 기록 (플랫폼 관리자 콘솔)

Revision ID: c1d7f2a9b486
Revises: b9c6e1a5d374
Create Date: 2026-12-17 12:00:00

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "c1d7f2a9b486"
down_revision: Union[str, Sequence[str], None] = "b9c6e1a5d374"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "format_check",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("farm_id", sa.Integer(), sa.ForeignKey("farm.id", ondelete="CASCADE"), nullable=False),
        sa.Column("importer", sa.String(40), nullable=False),
        sa.Column("filename", sa.String(255), nullable=False),
        sa.Column("batch_id", sa.Integer()),
        sa.Column("file_key", sa.String(300)),
        sa.Column("level", sa.String(10), nullable=False),
        sa.Column("findings", sa.JSON()),
        sa.Column("fingerprint", sa.JSON()),
        sa.Column("error", sa.Text()),
        sa.Column("base_id", sa.Integer()),
        sa.Column("accepted", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("uploaded_by", sa.Integer()),
        sa.Column("resolved_at", sa.DateTime()),
        sa.Column("resolved_by", sa.Integer()),
        sa.Column("resolution", sa.String(20)),
    )
    op.create_index("ix_format_check_farm_id", "format_check", ["farm_id"])
    op.create_index("ix_format_check_level", "format_check", ["level"])
    op.create_index("ix_format_check_created_at", "format_check", ["created_at"])


def downgrade() -> None:
    op.drop_table("format_check")
