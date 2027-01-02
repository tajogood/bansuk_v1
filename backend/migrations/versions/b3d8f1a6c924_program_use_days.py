"""보관한 생산일보, 산란 계군의 출신

Revision ID: b3d8f1a6c924
Revises: a9c4e7f2b815
"""
import sqlalchemy as sa
from alembic import op

revision = "b3d8f1a6c924"
down_revision = "a9c4e7f2b815"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("program_use", sa.Column("origin", sa.JSON()))
    op.add_column("program_use", sa.Column("hatched_on", sa.Date()))
    op.create_table(
        "flock_origin",
        sa.Column("flock_id", sa.Integer(), sa.ForeignKey("flock.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("source_flock_id", sa.Integer(), sa.ForeignKey("flock.id", ondelete="SET NULL"), index=True),
        sa.Column("program_id", sa.Integer(), sa.ForeignKey("vaccine_program.id")),
        sa.Column("set_by", sa.Integer(), sa.ForeignKey("app_user.id")),
        sa.Column("set_at", sa.DateTime(), server_default=sa.func.now(), nullable=False),
    )
    op.create_table(
        "program_use_day",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("use_id", sa.Integer(), sa.ForeignKey("program_use.id", ondelete="CASCADE"), nullable=False, index=True),
        sa.Column("date", sa.Date(), nullable=False),
        sa.Column("house", sa.String(50), nullable=False),
        sa.Column("stage", sa.String(10), nullable=False),
        sa.Column("bird_count", sa.Integer()),
        sa.Column("mortality", sa.Integer()),
        sa.Column("cull", sa.Integer()),
        sa.Column("shipped", sa.Integer()),
        sa.Column("male_count", sa.Integer()),
        sa.Column("male_mortality", sa.Integer()),
        sa.Column("egg_jumbo", sa.Integer()),
        sa.Column("egg_xl", sa.Integer()),
        sa.Column("egg_l", sa.Integer()),
        sa.Column("egg_m", sa.Integer()),
        sa.Column("egg_s", sa.Integer()),
        sa.Column("egg_double", sa.Integer()),
        sa.Column("egg_mudae", sa.Integer()),
        sa.Column("egg_muzung", sa.Integer()),
        sa.Column("egg_crack", sa.Integer()),
        sa.Column("egg_broken", sa.Integer()),
        sa.Column("egg_pass", sa.Integer()),
        sa.Column("egg_light", sa.Integer()),
        sa.Column("egg_dirty", sa.Integer()),
        sa.Column("egg_fertile", sa.Integer()),
        sa.Column("egg_smallmed", sa.Integer()),
        sa.Column("egg_blood", sa.Integer()),
        sa.Column("egg_floor", sa.Integer()),
        sa.Column("egg_weight", sa.Float()),
        sa.Column("body_weight", sa.Float()),
        sa.Column("feed_kg", sa.Float()),
        sa.Column("water_l", sa.Float()),
        sa.Column("temp_min", sa.Float()),
        sa.Column("temp_max", sa.Float()),
        sa.Column("humidity", sa.Float()),
        sa.Column("light_hours", sa.Float()),
        sa.Column("out_temp_min", sa.Float()),
        sa.Column("out_temp_max", sa.Float()),
        sa.Column("uniformity", sa.Float()),
        sa.Column("feed_in_kg", sa.Float()),
        sa.Column("feed_brand", sa.String(length=40)),
        sa.Column("feed_type", sa.String(length=40)),
        sa.UniqueConstraint("use_id", "date", "house", name="uq_program_use_day"),
    )


def downgrade() -> None:
    op.drop_table("program_use_day")
    op.drop_table("flock_origin")
    op.drop_column("program_use", "hatched_on")
    op.drop_column("program_use", "origin")
