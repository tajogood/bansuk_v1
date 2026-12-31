"""3D 계사 배치와 센서 값

Revision ID: f3a8d1c7b240
Revises: e7b2c9d4a516
"""
import sqlalchemy as sa
from alembic import op

revision = "f3a8d1c7b240"
down_revision = "e7b2c9d4a516"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "barn_layout",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("farm_id", sa.Integer(), sa.ForeignKey("farm.id", ondelete="CASCADE"), nullable=False, index=True),
        sa.Column("house_id", sa.Integer(), sa.ForeignKey("house.id", ondelete="CASCADE"), nullable=False, unique=True),
        sa.Column("spec", sa.JSON(), nullable=False),
        sa.Column("control", sa.JSON(), nullable=True),
        sa.Column("items", sa.JSON(), nullable=False),
        sa.Column("options", sa.JSON(), nullable=False),
        sa.Column("updated_by", sa.Integer(), sa.ForeignKey("app_user.id"), nullable=True),
        sa.Column("updated_at", sa.DateTime(), server_default=sa.func.now(), nullable=False),
    )
    op.create_table(
        "sensor_reading",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("farm_id", sa.Integer(), sa.ForeignKey("farm.id", ondelete="CASCADE"), nullable=False, index=True),
        sa.Column("house_id", sa.Integer(), sa.ForeignKey("house.id", ondelete="CASCADE"), nullable=False),
        sa.Column("sensor", sa.String(24), nullable=False),
        sa.Column("at", sa.DateTime(), nullable=False, index=True),
        sa.Column("temp", sa.Float()), sa.Column("rh", sa.Float()), sa.Column("co2", sa.Float()), sa.Column("nh3", sa.Float()),
        sa.Column("source", sa.String(20), nullable=False),
        sa.Column("entered_by", sa.Integer(), sa.ForeignKey("app_user.id"), nullable=True),
        sa.UniqueConstraint("house_id", "sensor", "at", name="uq_sensor_reading"),
    )


def downgrade() -> None:
    op.drop_table("sensor_reading")
    op.drop_table("barn_layout")
