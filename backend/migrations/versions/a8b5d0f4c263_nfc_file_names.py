"""nfc file names: macOS에서 온 파일 이름의 한글(자모로 풀린 NFD)을 합친 글자(NFC)로 — 검색이 맞게

Revision ID: a8b5d0f4c263
Revises: f7a4c9e3b152
Create Date: 2026-12-15 15:10:00

"""
import unicodedata
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "a8b5d0f4c263"
down_revision: Union[str, Sequence[str], None] = "f7a4c9e3b152"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

COLS = [("lab_submission", "file_name"), ("lab_submission", "sheet"), ("lab_order", "note"),
        ("lab_opinion_case", "file_name"), ("lab_opinion_case", "sheet")]


def upgrade() -> None:
    conn = op.get_bind()
    for table, col in COLS:
        rows = conn.execute(sa.text(f"SELECT id, {col} FROM {table} WHERE {col} IS NOT NULL")).fetchall()
        for rid, v in rows:
            n = unicodedata.normalize("NFC", v)
            if n != v:
                conn.execute(sa.text(f"UPDATE {table} SET {col} = :v WHERE id = :id"), {"v": n, "id": rid})


def downgrade() -> None:
    pass
