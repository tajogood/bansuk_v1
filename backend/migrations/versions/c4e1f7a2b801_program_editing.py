"""백신프로그램 편집 엔진: 초안·확정 상태, 항목 용량·혼합 묶음·조건부·허용 범위, 저장 이력

Revision ID: c4e1f7a2b801
Revises: b3c8d2f0a911
Create Date: 2026-11-30 16:00:00

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "c4e1f7a2b801"
down_revision: Union[str, Sequence[str], None] = "b3c8d2f0a911"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    with op.batch_alter_table("vaccine_program") as b:
        b.add_column(sa.Column("status", sa.String(10), nullable=False, server_default="published"))
    with op.batch_alter_table("program_item") as b:
        b.add_column(sa.Column("dose", sa.String(40), nullable=True))
        b.add_column(sa.Column("mix_group", sa.String(8), nullable=True))
        b.add_column(sa.Column("optional", sa.Boolean(), nullable=False, server_default=sa.false()))
        b.add_column(sa.Column("condition", sa.String(200), nullable=True))
        b.add_column(sa.Column("window_days", sa.Integer(), nullable=True))
    op.create_table(
        "program_revision",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("program_id", sa.Integer(), sa.ForeignKey("vaccine_program.id"), nullable=False),
        sa.Column("family", sa.String(100), nullable=False),
        sa.Column("action", sa.String(12), nullable=False),
        sa.Column("status", sa.String(10), nullable=False),
        sa.Column("items", sa.JSON(), nullable=False),
        sa.Column("meta", sa.JSON()),
        sa.Column("diff", sa.JSON()),
        sa.Column("meta_changes", sa.JSON()),
        sa.Column("source_program_id", sa.Integer(), sa.ForeignKey("vaccine_program.id")),
        sa.Column("reason", sa.Text()),
        sa.Column("created_by", sa.Integer(), sa.ForeignKey("app_user.id")),
        sa.Column("created_at", sa.DateTime(), server_default=sa.func.now(), nullable=False),
    )
    op.create_index("ix_program_revision_program_id", "program_revision", ["program_id"])
    op.create_index("ix_program_revision_family", "program_revision", ["family"])


def downgrade() -> None:
    op.drop_index("ix_program_revision_family", "program_revision")
    op.drop_index("ix_program_revision_program_id", "program_revision")
    op.drop_table("program_revision")
    with op.batch_alter_table("program_item") as b:
        for c in ("window_days", "condition", "optional", "mix_group", "dose"):
            b.drop_column(c)
    with op.batch_alter_table("vaccine_program") as b:
        b.drop_column("status")
