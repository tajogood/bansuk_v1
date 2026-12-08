"""email login

Revision ID: 29f4ace18f65
Revises: 1cef7b904dba
Create Date: 2026-12-08 11:12:13.806446

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = '29f4ace18f65'
down_revision: Union[str, Sequence[str], None] = '1cef7b904dba'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """로그인 아이디를 이메일로. 휴대폰 번호는 연락처(선택)로 바꾼다. 기존 계정은 첫 로그인 때 이메일을 등록한다."""
    with op.batch_alter_table('app_user') as b:
        b.add_column(sa.Column('email_enc', sa.String(length=400), nullable=True))
        b.add_column(sa.Column('email_idx', sa.String(length=64), nullable=True))
        b.alter_column('phone_enc', existing_type=sa.VARCHAR(length=200), nullable=True)
        b.alter_column('phone_idx', existing_type=sa.VARCHAR(length=64), nullable=True)
        b.create_unique_constraint('uq_app_user_email_idx', ['email_idx'])


def downgrade() -> None:
    with op.batch_alter_table('app_user') as b:
        b.drop_constraint('uq_app_user_email_idx', type_='unique')
        b.drop_column('email_idx')
        b.drop_column('email_enc')
