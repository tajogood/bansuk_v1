"""generic titles: 가져오기가 붙이던 이름뿐인 제목('혈청검사')을 비운다 — 화면에서 '농장 계사 일령 혈청검사'로 자동

Revision ID: b9c6e1a5d374
Revises: a8b5d0f4c263
Create Date: 2026-12-15 18:45:00

"""
from typing import Sequence, Union

from alembic import op

revision: str = "b9c6e1a5d374"
down_revision: Union[str, Sequence[str], None] = "a8b5d0f4c263"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute("UPDATE lab_submission SET title = NULL WHERE kind = 'serology' AND trim(title) IN ('혈청검사', '혈청 검사')")


def downgrade() -> None:
    pass
