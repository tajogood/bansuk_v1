"""계군 고유번호, 접수번호 규칙, 세균 검사를 '기타'에서 분리

Revision ID: a8c4e1f6b203
Revises: f7b3d2a9c418
"""
import json
import re
from collections import Counter, defaultdict

import sqlalchemy as sa
from alembic import op

revision = "a8c4e1f6b203"
down_revision = "f7b3d2a9c418"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("farm") as b:
        b.add_column(sa.Column("code", sa.String(20), nullable=True))
    with op.batch_alter_table("flock_location") as b:
        b.add_column(sa.Column("code", sa.String(60), nullable=True))
        b.create_index("ix_flock_location_code", ["code"])
    with op.batch_alter_table("lab_submission") as b:
        b.add_column(sa.Column("flock_code", sa.String(400), nullable=True))
    with op.batch_alter_table("lab_order") as b:
        b.add_column(sa.Column("flock_code", sa.String(400), nullable=True))
    with op.batch_alter_table("lab_letterhead") as b:
        b.add_column(sa.Column("numbering", sa.JSON(), nullable=True))
    # 번호 자체는 서버를 켤 때 채운다 (services/flockcode.ensure_all)

    c = op.get_bind()
    from app.lab_kind import guess

    for i, kind, form, title, target, method, no in c.execute(sa.text(
            "SELECT id, kind, form, title, target, method, report_no FROM lab_submission WHERE kind = 'other'")).fetchall():
        k = guess(title, target, method, no)
        if k:
            c.execute(sa.text("UPDATE lab_submission SET kind = :k, form = :f WHERE id = :i"),
                      {"k": k, "f": "culture" if k == "culture" else form, "i": i})
    c.execute(sa.text("UPDATE lab_submission SET form = 'culture' WHERE kind = 'culture' AND (form IS NULL OR form = 'other')"))

    # 기관 약자: 지금까지 쓴 접수번호(BS26-PCR-0040 …)에서 가장 많이 쓴 앞 글자
    seen: dict[int, Counter] = defaultdict(Counter)
    for cid, no in c.execute(sa.text("SELECT consultancy_id, report_no FROM lab_submission WHERE report_no IS NOT NULL AND consultancy_id IS NOT NULL")):
        m = re.match(r"^([A-Za-z]{1,6})\d{2}-[A-Za-z.]+-", no or "")
        if m:
            seen[cid][m[1].upper()] += 1
    have = {cid for (cid,) in c.execute(sa.text("SELECT consultancy_id FROM lab_letterhead"))}
    for cid, cnt in seen.items():
        val = json.dumps({"prefix": cnt.most_common(1)[0][0]})
        if cid not in have:
            c.execute(sa.text("INSERT INTO lab_letterhead (consultancy_id) VALUES (:c)"), {"c": cid})
        c.execute(sa.text("UPDATE lab_letterhead SET numbering = CAST(:v AS JSON) WHERE consultancy_id = :c"
                          if c.dialect.name == "postgresql" else
                          "UPDATE lab_letterhead SET numbering = :v WHERE consultancy_id = :c"), {"v": val, "c": cid})


def downgrade() -> None:
    with op.batch_alter_table("lab_letterhead") as b:
        b.drop_column("numbering")
    with op.batch_alter_table("lab_order") as b:
        b.drop_column("flock_code")
    with op.batch_alter_table("lab_submission") as b:
        b.drop_column("flock_code")
    with op.batch_alter_table("flock_location") as b:
        b.drop_index("ix_flock_location_code")
        b.drop_column("code")
    with op.batch_alter_table("farm") as b:
        b.drop_column("code")
