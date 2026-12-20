"""기상 위험 엔진: 날씨·규칙·사례"""
import sqlalchemy as sa
from alembic import op

revision = "c7a2d4e8f913"
down_revision = "b3e91c0d5a21"
branch_labels = depends_on = None


def upgrade():
    op.create_table("weather_day",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("point", sa.String(20), nullable=False),
        sa.Column("date", sa.Date, nullable=False),
        *[sa.Column(c, sa.Float) for c in ("t_min", "t_max", "t_mean", "rh_mean", "rh_max", "dew_mean", "precip_mm", "precip_hours", "wind_max")],
        sa.Column("forecast", sa.Boolean, nullable=False, server_default=sa.false()),
        sa.Column("source", sa.String(20), nullable=False, server_default="open-meteo"),
        sa.Column("fetched_at", sa.DateTime, nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("point", "date", name="uq_weather_point_date"))
    op.create_index("ix_weather_day_point", "weather_day", ["point"])
    op.create_index("ix_weather_day_date", "weather_day", ["date"])
    op.create_table("weather_rule",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("consultancy_id", sa.Integer, sa.ForeignKey("consultancy.id")),
        sa.Column("code", sa.String(40), nullable=False),
        sa.Column("title", sa.String(120), nullable=False),
        sa.Column("level", sa.String(8), nullable=False, server_default="warn"),
        sa.Column("months", sa.JSON, nullable=False),
        sa.Column("conditions", sa.JSON, nullable=False),
        sa.Column("min_days", sa.Integer, nullable=False, server_default="1"),
        sa.Column("reason", sa.Text, nullable=False, server_default=""),
        sa.Column("guidance", sa.Text, nullable=False, server_default=""),
        sa.Column("source", sa.String(12), nullable=False, server_default="general"),
        sa.Column("builtin", sa.Boolean, nullable=False, server_default=sa.false()),
        sa.Column("enabled", sa.Boolean, nullable=False, server_default=sa.true()),
        sa.Column("sort_order", sa.Integer, nullable=False, server_default="0"),
        sa.Column("updated_by", sa.Integer, sa.ForeignKey("app_user.id")),
        sa.Column("updated_at", sa.DateTime, server_default=sa.func.now()),
        sa.Column("created_at", sa.DateTime, server_default=sa.func.now()),
        sa.UniqueConstraint("consultancy_id", "code", name="uq_weather_rule_code"))
    op.create_index("ix_weather_rule_consultancy_id", "weather_rule", ["consultancy_id"])
    op.create_table("weather_case",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("consultancy_id", sa.Integer, sa.ForeignKey("consultancy.id")),
        sa.Column("rule_id", sa.Integer, sa.ForeignKey("weather_rule.id", ondelete="SET NULL")),
        sa.Column("farm_id", sa.Integer, sa.ForeignKey("farm.id"), nullable=False),
        sa.Column("start", sa.Date, nullable=False),
        sa.Column("end", sa.Date, nullable=False),
        sa.Column("status", sa.String(10), nullable=False, server_default="review"),
        sa.Column("effect", sa.String(20), nullable=False, server_default="mortality"),
        sa.Column("summary", sa.JSON, nullable=False),
        sa.Column("note", sa.Text, nullable=False, server_default=""),
        sa.Column("created_by", sa.Integer, sa.ForeignKey("app_user.id")),
        sa.Column("decided_by", sa.Integer, sa.ForeignKey("app_user.id")),
        sa.Column("decided_at", sa.DateTime),
        sa.Column("created_at", sa.DateTime, server_default=sa.func.now()),
        sa.UniqueConstraint("farm_id", "rule_id", "start", name="uq_weather_case"))
    op.create_index("ix_weather_case_consultancy_id", "weather_case", ["consultancy_id"])
    op.create_index("ix_weather_case_rule_id", "weather_case", ["rule_id"])
    op.create_index("ix_weather_case_farm_id", "weather_case", ["farm_id"])


def downgrade():
    op.drop_table("weather_case")
    op.drop_table("weather_rule")
    op.drop_table("weather_day")
