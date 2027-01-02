"""프로그램 적용 기록 보관, 계사 일정

Revision ID: a9c4e7f2b815
Revises: f3a8d1c7b240
"""
import sqlalchemy as sa
from alembic import op

revision = "a9c4e7f2b815"
down_revision = "f3a8d1c7b240"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "program_use",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("consultancy_id", sa.Integer(), sa.ForeignKey("consultancy.id"), nullable=True, index=True),
        # 농장·계군·프로그램이 지워져도 남아야 하므로 외래키를 걸지 않는다
        sa.Column("farm_id", sa.Integer(), nullable=False, index=True),
        sa.Column("farm_name", sa.String(100), nullable=False),
        sa.Column("region", sa.String(100)),
        sa.Column("flock_id", sa.Integer(), nullable=False, index=True),
        sa.Column("flock_code", sa.String(60)),
        sa.Column("houses", sa.JSON(), nullable=False),
        sa.Column("breed", sa.String(50)),
        sa.Column("hatchery", sa.String(100)),
        sa.Column("placed_on", sa.Date(), nullable=False),
        sa.Column("placed_count", sa.Integer(), nullable=False),
        sa.Column("closed_on", sa.Date()),
        sa.Column("state", sa.String(8), nullable=False),
        sa.Column("program_id", sa.Integer(), index=True),
        sa.Column("program_label", sa.String(120)),
        sa.Column("periods", sa.JSON(), nullable=False),
        sa.Column("shots", sa.JSON(), nullable=False),
        sa.Column("lay", sa.JSON()),
        sa.Column("left_on", sa.Date()),
        sa.Column("created_at", sa.DateTime(), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), server_default=sa.func.now(), nullable=False),
        sa.UniqueConstraint("consultancy_id", "flock_id", name="uq_program_use"),
    )
    op.create_table(
        "house_plan",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("farm_id", sa.Integer(), sa.ForeignKey("farm.id", ondelete="CASCADE"), nullable=False, index=True),
        sa.Column("house_id", sa.Integer(), sa.ForeignKey("house.id", ondelete="CASCADE"), nullable=False),
        sa.Column("kind", sa.String(8), nullable=False),
        sa.Column("start", sa.Date(), nullable=False),
        sa.Column("end", sa.Date(), nullable=False),
        sa.Column("count", sa.Integer()),
        sa.Column("note", sa.String(300)),
        sa.Column("done", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("created_by", sa.Integer(), sa.ForeignKey("app_user.id")),
        sa.Column("created_at", sa.DateTime(), server_default=sa.func.now(), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("house_plan")
    op.drop_table("program_use")
