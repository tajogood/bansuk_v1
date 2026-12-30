"""환기 설계에 팬 견적

Revision ID: e7b2c9d4a516
Revises: d4f1a6c8e930
"""
import sqlalchemy as sa
from alembic import op

revision = "e7b2c9d4a516"
down_revision = "d4f1a6c8e930"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("vent_design") as b:
        b.add_column(sa.Column("quote", sa.JSON(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("vent_design") as b:
        b.drop_column("quote")
