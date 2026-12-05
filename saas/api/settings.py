"""Configuration for the hosted API."""

import os
from dataclasses import dataclass, field
from urllib.parse import urlsplit


@dataclass(frozen=True)
class Settings:
    database_url: str = field(repr=False)
    supabase_url: str
    supabase_publishable_key: str = field(repr=False)
    max_active_jobs_per_workspace: int = 3
    staging_email_allowlist: frozenset[str] | None = field(default=None, repr=False)
    operator_emails: frozenset[str] | None = field(default=None, repr=False)
    max_daily_jobs_per_workspace: int | None = None
    job_quota_exempt_email: str | None = field(default=None, repr=False)
    max_daily_source_seconds: int | None = None
    min_source_seconds: int = 45
    local_jwt: bool = False
    pool_size: int = 0
    transaction_pooler: bool = False
    twitch_client_id: str = ""
    twitch_client_secret: str = field(default="", repr=False)

    def __post_init__(self):
        url = urlsplit(self.supabase_url)
        if (url.scheme != "https" or not url.hostname or url.username is not None
                or url.path not in ("", "/") or url.query or url.fragment):
            raise ValueError("XOCLIP_SUPABASE_URL must be the HTTPS origin of the Supabase project.")
        if not self.database_url or not self.supabase_publishable_key:
            raise ValueError("The hosted database URL and Supabase publishable key are required.")
        if not 0 <= self.pool_size <= 4:
            raise ValueError("XOCLIP_HOSTED_POOL_SIZE must be between 0 and 4.")
        if self.max_active_jobs_per_workspace < 1:
            raise ValueError("XOCLIP_HOSTED_MAX_ACTIVE_JOBS must be positive.")
        if self.max_daily_jobs_per_workspace is not None and self.max_daily_jobs_per_workspace < 1:
            raise ValueError("XOCLIP_HOSTED_MAX_DAILY_JOBS must be positive.")
        if self.max_daily_source_seconds is not None and self.max_daily_source_seconds < 1:
            raise ValueError("XOCLIP_HOSTED_MAX_DAILY_SOURCE_SECONDS must be positive.")
        if self.min_source_seconds < 1:
            raise ValueError("XOCLIP_HOSTED_MIN_SOURCE_SECONDS must be positive.")
        if self.job_quota_exempt_email is not None and self.job_quota_exempt_email not in (self.operator_emails or ()):
            raise ValueError("XOCLIP_HOSTED_JOB_QUOTA_EXEMPT_EMAIL must belong to a configured operator.")

    @classmethod
    def from_env(cls):
        def emails(name):
            value = os.environ.get(name)
            if value is not None:
                return frozenset(email.strip().casefold() for email in value.split(",") if email.strip())
            return None
        daily = os.environ.get("XOCLIP_HOSTED_MAX_DAILY_JOBS")
        daily_source = os.environ.get("XOCLIP_HOSTED_MAX_DAILY_SOURCE_SECONDS")
        return cls(
            database_url=os.environ["XOCLIP_HOSTED_DATABASE_URL"],
            supabase_url=os.environ["XOCLIP_SUPABASE_URL"],
            supabase_publishable_key=os.environ["XOCLIP_SUPABASE_PUBLISHABLE_KEY"],
            max_active_jobs_per_workspace=int(os.environ.get("XOCLIP_HOSTED_MAX_ACTIVE_JOBS", "3")),
            staging_email_allowlist=emails("XOCLIP_STAGING_GOOGLE_EMAILS"),
            operator_emails=emails("XOCLIP_HOSTED_OPERATOR_EMAILS"),
            max_daily_jobs_per_workspace=int(daily) if daily is not None else None,
            job_quota_exempt_email=os.environ.get("XOCLIP_HOSTED_JOB_QUOTA_EXEMPT_EMAIL", "").strip().casefold() or None,
            max_daily_source_seconds=int(daily_source) if daily_source is not None else None,
            min_source_seconds=int(os.environ.get("XOCLIP_HOSTED_MIN_SOURCE_SECONDS", "45")),
            local_jwt=os.environ.get("XOCLIP_HOSTED_LOCAL_JWT") == "1",
            pool_size=int(os.environ.get("XOCLIP_HOSTED_POOL_SIZE", "0")),
            transaction_pooler=os.environ.get("XOCLIP_HOSTED_TRANSACTION_POOLER") == "1",
            twitch_client_id=os.environ.get("XOCLIP_TWITCH_CLIENT_ID", ""),
            twitch_client_secret=os.environ.get("XOCLIP_TWITCH_CLIENT_SECRET", ""),
        )
