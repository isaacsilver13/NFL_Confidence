"""Application configuration loaded from environment variables (.env for local dev)."""

from functools import lru_cache

from pydantic import field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

_INSECURE_DEFAULT_JWT_SECRET = "dev-only-secret-change-me"
_INSECURE_DEFAULT_SESSION_SECRET = "dev-only-session-secret-change-me"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    environment: str = "local"

    # Scheduled jobs are triggered externally (a cron-job.org calls
    # POST /api/v1/internal/tick), so the app can sleep between runs. The tick
    # endpoint stays disabled (503) until TICK_TOKEN is set.
    tick_token: str = ""
    # healthchecks.io project ping key (production only). Empty = the tick reports nowhere.
    healthchecks_ping_key: str = ""
    scheduler_timezone: str = "America/Chicago"
    sunday_sync_start_hour: int = 10
    sunday_sync_end_hour: int = 23  # inclusive
    monthu_sync_start_hour: int = 19
    monthu_sync_end_hour: int = 22  # inclusive
    overnight_sync_hour: int = 2
    # While a game is being played, scores are synced at most once per this many minutes, by the
    # tick or by a member's open app. 0 turns these extra syncs off.
    live_sync_minutes: int = 10
    import_day: str = "tue"
    import_hour: int = 9
    reminder_day: str = "wed"
    reminder_hour: int = 17
    report_day: str = "tue"
    report_hour: int = 8

    database_url: str = (
        "postgresql+psycopg://nfl_confidence:nfl_confidence@localhost:5432/nfl_confidence"
    )

    google_client_id: str = ""
    google_client_secret: str = ""
    google_oauth_timeout_seconds: float = 8.0
    google_oauth_redirect_url: str = ""

    jwt_secret: str = _INSECURE_DEFAULT_JWT_SECRET
    session_secret_key: str = _INSECURE_DEFAULT_SESSION_SECRET
    jwt_algorithm: str = "HS256"
    jwt_access_token_expire_minutes: int = 15
    jwt_refresh_token_expire_days: int = 30

    resend_api_key: str = ""
    email_from: str = "noreply@nfl-confidence-pool.local"
    # Gmail SMTP (a Gmail address plus an app password). When SMTP_PASSWORD is set, mail goes
    # through it and Resend is not used; Resend cannot send from a gmail.com address.
    smtp_host: str = "smtp.gmail.com"
    smtp_port: int = 587
    smtp_user: str = ""
    smtp_password: str = ""

    nfl_api_key: str = ""
    nfl_api_base_url: str = "https://site.api.espn.com/apis/site/v2/sports/football/nfl"
    nfl_api_timeout_seconds: float = 10.0
    # "nflverse" (free, no ESPN block) or "espn"; ESPN blocks Fly.io IPs.
    nfl_data_source: str = "nflverse"

    app_url: str = "http://127.0.0.1:5173"
    cors_origins: str = "http://127.0.0.1:5173"

    @field_validator("database_url", mode="before")
    @classmethod
    def _normalize_postgres_driver(cls, value: object) -> object:
        if isinstance(value, str):
            if value.startswith("postgres://"):
                return "postgresql+psycopg://" + value.removeprefix("postgres://")
            if value.startswith("postgresql://"):
                return "postgresql+psycopg://" + value.removeprefix("postgresql://")
        return value

    @model_validator(mode="after")
    def _reject_insecure_secret_outside_local(self) -> "Settings":
        if self.environment != "local":
            if self.jwt_secret == _INSECURE_DEFAULT_JWT_SECRET:
                raise ValueError("JWT_SECRET must be set to a real secret outside local")
            if self.session_secret_key == _INSECURE_DEFAULT_SESSION_SECRET:
                raise ValueError("SESSION_SECRET_KEY must be set to a real secret outside local")
        return self

    @property
    def cors_origin_list(self) -> list[str]:
        return [origin.strip() for origin in self.cors_origins.split(",") if origin.strip()]

    @property
    def is_local(self) -> bool:
        return self.environment == "local"


@lru_cache
def get_settings() -> Settings:
    return Settings()
