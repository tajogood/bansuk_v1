"""monitoring: 오류 묶음과 백그라운드 작업 상태

Revision ID: 7c3e1d5a9b20
Revises: 29f4ace18f65
Create Date: 2026-12-08 17:40:00

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "7c3e1d5a9b20"
down_revision: Union[str, Sequence[str], None] = "29f4ace18f65"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "monitor_event",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("kind", sa.String(20), nullable=False),
        sa.Column("fingerprint", sa.String(64), nullable=False),
        sa.Column("title", sa.String(300), nullable=False),
        sa.Column("where", sa.String(200)),
        sa.Column("detail", sa.Text()),
        sa.Column("context", sa.JSON()),
        sa.Column("count", sa.Integer(), nullable=False),
        sa.Column("daily", sa.JSON()),
        sa.Column("by_consultancy", sa.JSON()),
        sa.Column("first_at", sa.DateTime(), nullable=False),
        sa.Column("last_at", sa.DateTime(), nullable=False),
        sa.Column("last_user_id", sa.Integer()),
        sa.Column("resolved_at", sa.DateTime()),
        sa.Column("resolved_by", sa.Integer()),
        sa.UniqueConstraint("kind", "fingerprint", name="uq_monitor_event_kind_fp"),
    )
    op.create_index("ix_monitor_event_kind", "monitor_event", ["kind"])
    op.create_index("ix_monitor_event_last_at", "monitor_event", ["last_at"])
    op.create_table(
        "job_status",
        sa.Column("name", sa.String(40), primary_key=True),
        sa.Column("last_started_at", sa.DateTime()),
        sa.Column("last_ok_at", sa.DateTime()),
        sa.Column("last_error_at", sa.DateTime()),
        sa.Column("last_error", sa.String(500)),
        sa.Column("last_duration_ms", sa.Integer()),
        sa.Column("runs", sa.Integer(), nullable=False),
        sa.Column("failures", sa.Integer(), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("job_status")
    op.drop_index("ix_monitor_event_last_at", "monitor_event")
    op.drop_index("ix_monitor_event_kind", "monitor_event")
    op.drop_table("monitor_event")
