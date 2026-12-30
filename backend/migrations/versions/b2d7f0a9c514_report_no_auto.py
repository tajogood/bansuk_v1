"""자동으로 붙인 접수번호 표시와 원본에 적혀 있던 값

Revision ID: b2d7f0a9c514
Revises: a8c4e1f6b203
"""
import sqlalchemy as sa
from alembic import op

revision = "b2d7f0a9c514"
down_revision = "a8c4e1f6b203"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("lab_submission") as b:
        b.add_column(sa.Column("report_no_auto", sa.Boolean(), nullable=False, server_default=sa.false()))
        b.add_column(sa.Column("report_no_src", sa.String(40), nullable=True))


def downgrade() -> None:
    # 자동으로 붙인 번호를 원본 값으로 되돌린다
    op.execute("UPDATE lab_submission SET report_no = report_no_src WHERE report_no_auto AND source = 'import'")
    with op.batch_alter_table("lab_submission") as b:
        b.drop_column("report_no_src")
        b.drop_column("report_no_auto")
