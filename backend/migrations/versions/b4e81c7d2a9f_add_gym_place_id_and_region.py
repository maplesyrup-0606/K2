"""add gym place_id and region

Revision ID: b4e81c7d2a9f
Revises: a7c3e9d1f2b4
Create Date: 2026-10-29 22:30:00.000000

"""
from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision = 'b4e81c7d2a9f'
down_revision = 'a7c3e9d1f2b4'
branch_labels = None
depends_on = None


def upgrade():
    with op.batch_alter_table('gyms', schema=None) as batch_op:
        batch_op.add_column(sa.Column('place_id', sa.String(length=255), nullable=True))
        batch_op.add_column(sa.Column('region', sa.String(length=120), nullable=True))
        batch_op.create_unique_constraint('uq_gyms_place_id', ['place_id'])


def downgrade():
    with op.batch_alter_table('gyms', schema=None) as batch_op:
        batch_op.drop_constraint('uq_gyms_place_id', type_='unique')
        batch_op.drop_column('region')
        batch_op.drop_column('place_id')
