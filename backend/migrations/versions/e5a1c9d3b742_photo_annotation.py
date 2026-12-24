"""부검 사진 주석: 소견 영역(kind·label·parent), 사진 설명(관찰·해석 한계)과 자료 정보

Revision ID: e5a1c9d3b742
Revises: d2e8b4a61c07
"""
import sqlalchemy as sa
from alembic import op

revision = "e5a1c9d3b742"
down_revision = "d2e8b4a61c07"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("case_photo") as b:
        b.add_column(sa.Column("ext_id", sa.String(20), nullable=True))
        b.add_column(sa.Column("observation", sa.Text(), nullable=True))
        b.add_column(sa.Column("limitations", sa.Text(), nullable=True))
        b.add_column(sa.Column("dataset", sa.JSON(), nullable=True))
    with op.batch_alter_table("photo_region") as b:
        b.add_column(sa.Column("kind", sa.String(10), nullable=False, server_default="organ"))
        b.add_column(sa.Column("label", sa.String(60), nullable=True))
        b.add_column(sa.Column("parent_id", sa.Integer(), nullable=True))
        b.create_foreign_key("fk_photo_region_parent", "photo_region", ["parent_id"], ["id"], ondelete="SET NULL")


def downgrade() -> None:
    with op.batch_alter_table("photo_region") as b:
        b.drop_constraint("fk_photo_region_parent", type_="foreignkey")
        b.drop_column("parent_id")
        b.drop_column("label")
        b.drop_column("kind")
    with op.batch_alter_table("case_photo") as b:
        for c in ("dataset", "limitations", "observation", "ext_id"):
            b.drop_column(c)
