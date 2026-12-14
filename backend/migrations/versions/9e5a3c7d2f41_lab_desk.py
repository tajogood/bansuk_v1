"""lab desk: 검사 접수·의뢰처·과제·소요일, 성적서 의뢰처·방역 반영, 농장 특이사항

Revision ID: 9e5a3c7d2f41
Revises: 8d4f2b6c1e30
Create Date: 2026-12-14 15:00:00

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "9e5a3c7d2f41"
down_revision: Union[str, Sequence[str], None] = "8d4f2b6c1e30"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "lab_client",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("consultancy_id", sa.Integer(), sa.ForeignKey("consultancy.id"), index=True),
        sa.Column("name", sa.String(120), nullable=False),
        sa.Column("kind", sa.String(20), nullable=False, server_default="institute"),
        sa.Column("aliases", sa.JSON(), nullable=False, server_default="[]"),
        sa.Column("contact", sa.String(60)),
        sa.Column("phone", sa.String(30)),
        sa.Column("email", sa.String(120)),
        sa.Column("sido", sa.String(20)),
        sa.Column("sigungu", sa.String(30)),
        sa.Column("address", sa.String(200)),
        sa.Column("note", sa.Text()),
        sa.Column("active", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("created_at", sa.DateTime(), server_default=sa.func.now(), nullable=False),
    )
    op.create_table(
        "lab_project",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("consultancy_id", sa.Integer(), sa.ForeignKey("consultancy.id"), index=True),
        sa.Column("name", sa.String(200), nullable=False),
        sa.Column("code", sa.String(60)),
        sa.Column("client_id", sa.Integer(), sa.ForeignKey("lab_client.id")),
        sa.Column("starts_on", sa.Date()),
        sa.Column("ends_on", sa.Date()),
        sa.Column("manager", sa.String(60)),
        sa.Column("note", sa.Text()),
        sa.Column("active", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("created_at", sa.DateTime(), server_default=sa.func.now(), nullable=False),
    )
    op.create_table(
        "lab_order",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("consultancy_id", sa.Integer(), sa.ForeignKey("consultancy.id"), index=True),
        sa.Column("order_no", sa.String(30), index=True),
        sa.Column("farm_id", sa.Integer(), sa.ForeignKey("farm.id"), index=True),
        sa.Column("house_id", sa.Integer(), sa.ForeignKey("house.id")),
        sa.Column("flock_id", sa.Integer(), sa.ForeignKey("flock.id")),
        sa.Column("client_id", sa.Integer(), sa.ForeignKey("lab_client.id"), index=True),
        sa.Column("project_id", sa.Integer(), sa.ForeignKey("lab_project.id"), index=True),
        sa.Column("house_label", sa.String(120)),
        sa.Column("species", sa.String(30)),
        sa.Column("received_on", sa.Date(), nullable=False),
        sa.Column("sampled_on", sa.Date()),
        sa.Column("age_days", sa.Integer()),
        sa.Column("placed_on", sa.Date()),
        sa.Column("samples", sa.JSON(), nullable=False, server_default="[]"),
        sa.Column("note", sa.Text()),
        sa.Column("due_on", sa.Date()),
        sa.Column("due_manual", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("requested_by", sa.Integer(), sa.ForeignKey("app_user.id")),
        sa.Column("created_at", sa.DateTime(), server_default=sa.func.now(), nullable=False),
    )
    op.create_table(
        "lab_turnaround",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("consultancy_id", sa.Integer(), sa.ForeignKey("consultancy.id"), index=True),
        sa.Column("kind", sa.String(20), nullable=False),
        sa.Column("target", sa.String(120)),
        sa.Column("days", sa.Integer(), nullable=False),
    )
    with op.batch_alter_table("lab_submission") as b:
        b.alter_column("farm_id", existing_type=sa.Integer(), nullable=True)
        b.add_column(sa.Column("consultancy_id", sa.Integer(), sa.ForeignKey("consultancy.id", name="fk_lab_submission_consultancy")))
        b.add_column(sa.Column("client_id", sa.Integer(), sa.ForeignKey("lab_client.id", name="fk_lab_submission_client")))
        b.add_column(sa.Column("project_id", sa.Integer(), sa.ForeignKey("lab_project.id", name="fk_lab_submission_project")))
        b.add_column(sa.Column("order_id", sa.Integer(), sa.ForeignKey("lab_order.id", name="fk_lab_submission_order")))
        b.add_column(sa.Column("due_on", sa.Date()))
        b.add_column(sa.Column("epi_share", sa.Boolean()))
        b.add_column(sa.Column("epi_sido", sa.String(20)))
        b.add_column(sa.Column("epi_sigungu", sa.String(30)))
        b.add_column(sa.Column("epi_place", sa.String(100)))
        b.add_column(sa.Column("epi_species", sa.String(30)))
        b.add_column(sa.Column("epi_note", sa.String(300)))
        b.add_column(sa.Column("epi_by", sa.Integer(), sa.ForeignKey("app_user.id", name="fk_lab_submission_epi_by")))
        b.add_column(sa.Column("epi_at", sa.DateTime()))
    op.create_index("ix_lab_submission_consultancy_id", "lab_submission", ["consultancy_id"])
    op.create_index("ix_lab_submission_client_id", "lab_submission", ["client_id"])
    op.create_index("ix_lab_submission_project_id", "lab_submission", ["project_id"])
    op.create_index("ix_lab_submission_order_id", "lab_submission", ["order_id"])
    # 지금 성적서는 모두 농장 것: 그 농장의 컨설팅사로 채운다
    op.execute("UPDATE lab_submission SET consultancy_id = (SELECT farm.consultancy_id FROM farm WHERE farm.id = lab_submission.farm_id)")
    with op.batch_alter_table("farm") as b:
        b.add_column(sa.Column("note", sa.Text()))


def downgrade() -> None:
    with op.batch_alter_table("farm") as b:
        b.drop_column("note")
    for ix in ("order_id", "project_id", "client_id", "consultancy_id"):
        op.drop_index(f"ix_lab_submission_{ix}", table_name="lab_submission")
    with op.batch_alter_table("lab_submission") as b:
        for c in ("epi_at", "epi_by", "epi_note", "epi_species", "epi_place", "epi_sigungu", "epi_sido", "epi_share",
                  "due_on", "order_id", "project_id", "client_id", "consultancy_id"):
            b.drop_column(c)
        b.alter_column("farm_id", existing_type=sa.Integer(), nullable=False)
    op.drop_table("lab_turnaround")
    op.drop_table("lab_order")
    op.drop_table("lab_project")
    op.drop_table("lab_client")
