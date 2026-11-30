"""검사 성적서 양식: 머리 정보 확장, ELISA 시료값, 성적서 이미지

Revision ID: a1c5e9f3b724
Revises: e8b4c2d6f513
Create Date: 2026-11-30 21:10:00

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "a1c5e9f3b724"
down_revision: Union[str, Sequence[str], None] = "e8b4c2d6f513"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

SUB_COLS = [
    ("title", sa.String(120)), ("form", sa.String(12)), ("placed_on", sa.Date()), ("head_count", sa.Integer()),
    ("status_note", sa.String(500)), ("farm_label", sa.String(120)), ("house_label", sa.String(120)), ("elisa", sa.JSON()),
    ("file_key", sa.String(200)), ("file_name", sa.String(200)), ("sheet", sa.String(80)),
]
SAMPLE_COLS = [("od", sa.Float()), ("sp", sa.Float()), ("titer", sa.Integer()), ("titer_group", sa.Integer())]


def upgrade() -> None:
    with op.batch_alter_table("lab_submission") as b:
        for name, typ in SUB_COLS:
            b.add_column(sa.Column(name, typ, nullable=True))
    with op.batch_alter_table("lab_sample") as b:
        for name, typ in SAMPLE_COLS:
            b.add_column(sa.Column(name, typ, nullable=True))
    op.create_table(
        "lab_image",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("submission_id", sa.Integer(), sa.ForeignKey("lab_submission.id"), nullable=False),
        sa.Column("kind", sa.String(12), nullable=False),
        sa.Column("caption", sa.String(200)),
        sa.Column("key", sa.String(200), nullable=False),
        sa.Column("thumb_key", sa.String(200), nullable=False),
        sa.Column("media_type", sa.String(30), nullable=False),
        sa.Column("width", sa.Integer()),
        sa.Column("height", sa.Integer()),
        sa.Column("source", sa.String(10), nullable=False),
        sa.Column("sort_order", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(), server_default=sa.func.now(), nullable=False),
    )
    op.create_index("ix_lab_image_submission_id", "lab_image", ["submission_id"])


def downgrade() -> None:
    op.drop_index("ix_lab_image_submission_id", "lab_image")
    op.drop_table("lab_image")
    with op.batch_alter_table("lab_sample") as b:
        for name, _ in SAMPLE_COLS:
            b.drop_column(name)
    with op.batch_alter_table("lab_submission") as b:
        for name, _ in SUB_COLS:
            b.drop_column(name)
