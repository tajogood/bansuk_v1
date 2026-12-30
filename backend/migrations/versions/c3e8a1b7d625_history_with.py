"""발행할 때 누적에 함께 실은 발행 전 검사

Revision ID: c3e8a1b7d625
Revises: b2d7f0a9c514
"""
import sqlalchemy as sa
from alembic import op

revision = "c3e8a1b7d625"
down_revision = "b2d7f0a9c514"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("lab_submission") as b:
        b.add_column(sa.Column("history_with", sa.JSON(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("lab_submission") as b:
        b.drop_column("history_with")
