"""백신프로그램 엔진 규칙(점검·추천·기준값)과 변경 이력

Revision ID: e8b4c2d6f513
Revises: d7a3b9c1e402
Create Date: 2026-11-30 18:00:00

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "e8b4c2d6f513"
down_revision: Union[str, Sequence[str], None] = "d7a3b9c1e402"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "check_rule",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("code", sa.String(40), nullable=False, unique=True),
        sa.Column("kind", sa.String(10), nullable=False),
        sa.Column("template", sa.String(30), nullable=False),
        sa.Column("source", sa.String(10), nullable=False),
        sa.Column("level", sa.String(8), nullable=False),
        sa.Column("enabled", sa.Boolean(), nullable=False),
        sa.Column("title", sa.String(120), nullable=False),
        sa.Column("title_en", sa.String(160)),
        sa.Column("reason", sa.Text()),
        sa.Column("reason_en", sa.Text()),
        sa.Column("params", sa.JSON(), nullable=False),
        sa.Column("builtin", sa.Boolean(), nullable=False),
        sa.Column("sort_order", sa.Integer(), nullable=False),
        sa.Column("reviewed_by", sa.Integer(), sa.ForeignKey("app_user.id")),
        sa.Column("reviewed_at", sa.DateTime()),
        sa.Column("review_note", sa.String(500)),
        sa.Column("updated_by", sa.Integer(), sa.ForeignKey("app_user.id")),
        sa.Column("updated_at", sa.DateTime(), server_default=sa.func.now(), nullable=False),
        sa.Column("created_at", sa.DateTime(), server_default=sa.func.now(), nullable=False),
    )
    op.create_table(
        "check_rule_change",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("rule_id", sa.Integer(), sa.ForeignKey("check_rule.id"), nullable=False),
        sa.Column("action", sa.String(12), nullable=False),
        sa.Column("before", sa.JSON()),
        sa.Column("after", sa.JSON()),
        sa.Column("reason", sa.Text()),
        sa.Column("created_by", sa.Integer(), sa.ForeignKey("app_user.id")),
        sa.Column("created_at", sa.DateTime(), server_default=sa.func.now(), nullable=False),
    )
    op.create_index("ix_check_rule_change_rule_id", "check_rule_change", ["rule_id"])


def downgrade() -> None:
    op.drop_index("ix_check_rule_change_rule_id", "check_rule_change")
    op.drop_table("check_rule_change")
    op.drop_table("check_rule")
