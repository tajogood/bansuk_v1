"""방문 기록 현장 사진"""
import sqlalchemy as sa
from alembic import op

revision = "b3e91c0d5a21"
down_revision = "aa7829f30918"
branch_labels = depends_on = None


def upgrade():
    op.create_table("consultation_photo",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("visit_id", sa.Integer, sa.ForeignKey("consultation_visit.id", ondelete="CASCADE"), nullable=False),
        sa.Column("uploaded_by", sa.Integer, sa.ForeignKey("app_user.id"), nullable=False),
        sa.Column("key", sa.String(200), nullable=False),
        sa.Column("thumb_key", sa.String(200), nullable=False),
        sa.Column("width", sa.Integer, nullable=False),
        sa.Column("height", sa.Integer, nullable=False),
        sa.Column("taken_at", sa.DateTime),
        sa.Column("sha256", sa.String(64), nullable=False),
        sa.Column("internal", sa.Boolean, nullable=False, server_default=sa.false()),
        sa.Column("created_at", sa.DateTime, nullable=False, server_default=sa.func.now()))
    op.create_index("ix_consultation_photo_visit_id", "consultation_photo", ["visit_id"])


def downgrade():
    op.drop_table("consultation_photo")
