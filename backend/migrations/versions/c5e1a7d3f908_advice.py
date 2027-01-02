"""아침 조언: 규칙과 농장에 나간 조언

Revision ID: c5e1a7d3f908
Revises: b3d8f1a6c924
"""
import sqlalchemy as sa
from alembic import op

revision = "c5e1a7d3f908"
down_revision = "b3d8f1a6c924"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "advice_rule",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("consultancy_id", sa.Integer(), sa.ForeignKey("consultancy.id"), index=True),
        sa.Column("code", sa.String(40), nullable=False),
        sa.Column("rule_group", sa.String(8), nullable=False),
        sa.Column("kind", sa.String(20), nullable=False),
        sa.Column("level", sa.String(8), nullable=False),
        sa.Column("title", sa.String(120), nullable=False),
        sa.Column("why", sa.Text(), nullable=False),
        sa.Column("todo", sa.Text(), nullable=False),
        sa.Column("house_kind", sa.String(10), nullable=False),
        sa.Column("months", sa.JSON(), nullable=False),
        sa.Column("conditions", sa.JSON(), nullable=False),
        sa.Column("min_days", sa.Integer(), nullable=False),
        sa.Column("quiet_days", sa.Integer(), nullable=False),
        sa.Column("check_days", sa.Integer(), nullable=False),
        sa.Column("origin", sa.String(12), nullable=False),
        sa.Column("source", sa.String(200), nullable=False),
        sa.Column("source_url", sa.String(300), nullable=False),
        sa.Column("builtin", sa.Boolean(), nullable=False),
        sa.Column("enabled", sa.Boolean(), nullable=False),
        sa.Column("sort_order", sa.Integer(), nullable=False),
        sa.Column("reviewed_by", sa.Integer(), sa.ForeignKey("app_user.id")),
        sa.Column("reviewed_at", sa.DateTime()),
        sa.Column("updated_by", sa.Integer(), sa.ForeignKey("app_user.id")),
        sa.Column("updated_at", sa.DateTime(), server_default=sa.func.now(), nullable=False),
        sa.UniqueConstraint("consultancy_id", "code", name="uq_advice_rule_code"),
    )
    op.create_table(
        "advice_note",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("farm_id", sa.Integer(), sa.ForeignKey("farm.id"), nullable=False, index=True),
        sa.Column("consultancy_id", sa.Integer(), sa.ForeignKey("consultancy.id"), index=True),
        sa.Column("rule_id", sa.Integer(), sa.ForeignKey("advice_rule.id", ondelete="SET NULL"), index=True),
        sa.Column("code", sa.String(50), nullable=False),
        sa.Column("day", sa.Date(), nullable=False, index=True),
        sa.Column("as_of", sa.Date()),
        sa.Column("first_on", sa.Date(), nullable=False),
        sa.Column("note_group", sa.String(8), nullable=False),
        sa.Column("kind", sa.String(20), nullable=False),
        sa.Column("level", sa.String(8), nullable=False),
        sa.Column("rank", sa.Integer(), nullable=False),
        sa.Column("title", sa.String(120), nullable=False),
        sa.Column("why", sa.Text(), nullable=False),
        sa.Column("todo", sa.JSON(), nullable=False),
        sa.Column("houses", sa.JSON(), nullable=False),
        sa.Column("source", sa.String(200), nullable=False),
        sa.Column("source_url", sa.String(300), nullable=False),
        sa.Column("active", sa.Boolean(), nullable=False),
        sa.Column("answer", sa.String(10)),
        sa.Column("answer_note", sa.Text(), nullable=False),
        sa.Column("answered_by", sa.Integer(), sa.ForeignKey("app_user.id")),
        sa.Column("answered_at", sa.DateTime()),
        sa.Column("result", sa.JSON()),
        sa.Column("check_days", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(), server_default=sa.func.now(), nullable=False),
        sa.UniqueConstraint("farm_id", "day", "code", name="uq_advice_note"),
    )


def downgrade() -> None:
    op.drop_table("advice_note")
    op.drop_table("advice_rule")
