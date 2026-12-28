"""부검 사진 영역마다 정상·비정상 (장기별 정상/비정상 학습 자료)

Revision ID: f7b3d2a9c418
Revises: e5a1c9d3b742
"""
import sqlalchemy as sa
from alembic import op

revision = "f7b3d2a9c418"
down_revision = "e5a1c9d3b742"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("photo_region") as b:
        b.add_column(sa.Column("condition", sa.String(10), nullable=True))  # normal | abnormal | NULL(판단 전)


def downgrade() -> None:
    with op.batch_alter_table("photo_region") as b:
        b.drop_column("condition")
