"""계사별 기준 사양 (품종사 기준표)

Revision ID: d2e8b4a61c07
Revises: c7a2d4e8f913
"""
import sqlalchemy as sa
from alembic import op

revision = "d2e8b4a61c07"
down_revision = "c7a2d4e8f913"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("house") as b:
        b.add_column(sa.Column("reference_set_id", sa.Integer(), nullable=True))
        b.create_foreign_key("fk_house_reference_set", "reference_set", ["reference_set_id"], ["id"], ondelete="SET NULL")


def downgrade() -> None:
    with op.batch_alter_table("house") as b:
        b.drop_constraint("fk_house_reference_set", type_="foreignkey")
        b.drop_column("reference_set_id")
