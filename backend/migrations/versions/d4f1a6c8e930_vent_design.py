"""환기 시뮬레이션 계사 설계

Revision ID: d4f1a6c8e930
Revises: c3e8a1b7d625
"""
import sqlalchemy as sa
from alembic import op

revision = "d4f1a6c8e930"
down_revision = "c3e8a1b7d625"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "vent_design",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("farm_id", sa.Integer(), sa.ForeignKey("farm.id"), nullable=False),
        sa.Column("house_id", sa.Integer(), sa.ForeignKey("house.id", ondelete="SET NULL"), nullable=True),
        sa.Column("name", sa.String(80), nullable=False),
        sa.Column("spec", sa.JSON(), nullable=False),
        sa.Column("control", sa.JSON(), nullable=False),
        sa.Column("created_by", sa.Integer(), sa.ForeignKey("app_user.id"), nullable=True),
        sa.Column("updated_at", sa.DateTime(), server_default=sa.func.now(), nullable=False),
    )
    op.create_index("ix_vent_design_farm_id", "vent_design", ["farm_id"])


def downgrade() -> None:
    op.drop_index("ix_vent_design_farm_id", "vent_design")
    op.drop_table("vent_design")
