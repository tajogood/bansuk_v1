"""방문 기록과 농장 공유 상태"""
import sqlalchemy as sa
from alembic import op

revision = "aa7829f30918"
down_revision = "c1d7f2a9b486"
branch_labels = depends_on = None


def upgrade():
    op.create_table("consultation_visit",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("farm_id", sa.Integer, sa.ForeignKey("farm.id"), nullable=False),
        sa.Column("house_id", sa.Integer, sa.ForeignKey("house.id")),
        sa.Column("consultancy_id", sa.Integer, sa.ForeignKey("consultancy.id")),
        sa.Column("author_id", sa.Integer, sa.ForeignKey("app_user.id"), nullable=False),
        sa.Column("provider", sa.String(100), nullable=False),
        sa.Column("advisor", sa.String(100), nullable=False),
        sa.Column("visited", sa.Date, nullable=False),
        sa.Column("issue", sa.String(50), nullable=False),
        sa.Column("observation", sa.Text, nullable=False),
        sa.Column("action", sa.Text, nullable=False),
        sa.Column("private_note", sa.Text, nullable=False),
        sa.Column("source_key", sa.String(120)),
        sa.Column("shared", sa.Boolean, nullable=False),
        sa.Column("external", sa.Boolean, nullable=False),
        sa.Column("outcome", sa.Text),
        sa.Column("followed", sa.Date),
        sa.UniqueConstraint("farm_id","source_key",name="uq_visit_source"))
    op.create_index("ix_consultation_visit_farm_id","consultation_visit",["farm_id"])


def downgrade():
    op.drop_table("consultation_visit")
