"""백신 판매처·단가, 상황 신호, 농장 백신 특성, 프로그램 농장·기준일·변경 기록

Revision ID: b3c8d2f0a911
Revises: a7d2e91c4b10
Create Date: 2026-11-30 13:00:00

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "b3c8d2f0a911"
down_revision: Union[str, Sequence[str], None] = "a7d2e91c4b10"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    with op.batch_alter_table("vaccine_program") as b:
        b.add_column(sa.Column("farm_id", sa.Integer(), sa.ForeignKey("farm.id", name="fk_vaccine_program_farm"), nullable=True))
        b.add_column(sa.Column("ref_date", sa.Date(), nullable=True))
        b.add_column(sa.Column("change_log", sa.JSON(), nullable=True))
    op.create_index("ix_vaccine_program_farm_id", "vaccine_program", ["farm_id"])

    op.create_table(
        "vaccine_supplier",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("name", sa.String(100), nullable=False),
        sa.Column("contact", sa.String(60)),
        sa.Column("phone", sa.String(40)),
        sa.Column("region", sa.String(60)),
        sa.Column("note", sa.Text()),
        sa.Column("active", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("created_at", sa.DateTime(), server_default=sa.func.now(), nullable=False),
    )
    op.create_table(
        "vaccine_offer",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("vaccine_id", sa.Integer(), sa.ForeignKey("vaccine.id"), nullable=False),
        sa.Column("supplier_id", sa.Integer(), sa.ForeignKey("vaccine_supplier.id"), nullable=False),
        sa.Column("unit", sa.String(40)),
        sa.Column("price", sa.Integer()),
        sa.Column("note", sa.String(300)),
        sa.Column("updated_at", sa.DateTime(), server_default=sa.func.now(), nullable=False),
        sa.UniqueConstraint("vaccine_id", "supplier_id", name="uq_offer_vaccine_supplier"),
    )
    op.create_index("ix_vaccine_offer_vaccine_id", "vaccine_offer", ["vaccine_id"])
    op.create_index("ix_vaccine_offer_supplier_id", "vaccine_offer", ["supplier_id"])
    op.create_table(
        "vaccine_signal",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("scope", sa.String(10), nullable=False),
        sa.Column("region", sa.String(40)),
        sa.Column("farm_id", sa.Integer(), sa.ForeignKey("farm.id")),
        sa.Column("disease", sa.String(40), nullable=False),
        sa.Column("kind", sa.String(10), nullable=False),
        sa.Column("from_date", sa.Date(), nullable=False),
        sa.Column("to_date", sa.Date()),
        sa.Column("note", sa.String(500)),
        sa.Column("created_by", sa.Integer(), sa.ForeignKey("app_user.id")),
        sa.Column("created_at", sa.DateTime(), server_default=sa.func.now(), nullable=False),
    )
    op.create_index("ix_vaccine_signal_farm_id", "vaccine_signal", ["farm_id"])
    op.create_table(
        "farm_vaccine_profile",
        sa.Column("farm_id", sa.Integer(), sa.ForeignKey("farm.id"), primary_key=True),
        sa.Column("flags", sa.JSON(), nullable=False),
        sa.Column("note", sa.Text()),
        sa.Column("updated_at", sa.DateTime(), server_default=sa.func.now(), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("farm_vaccine_profile")
    op.drop_index("ix_vaccine_signal_farm_id", "vaccine_signal")
    op.drop_table("vaccine_signal")
    op.drop_index("ix_vaccine_offer_supplier_id", "vaccine_offer")
    op.drop_index("ix_vaccine_offer_vaccine_id", "vaccine_offer")
    op.drop_table("vaccine_offer")
    op.drop_table("vaccine_supplier")
    op.drop_index("ix_vaccine_program_farm_id", "vaccine_program")
    with op.batch_alter_table("vaccine_program") as b:
        b.drop_column("change_log")
        b.drop_column("ref_date")
        b.drop_column("farm_id")
