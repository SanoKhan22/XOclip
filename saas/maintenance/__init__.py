"""Repairs that touch stored data, runnable from the deployed images.

Why not `scripts/`: the Modal images ship `saas` only, so anything that needs the database credential must be importable
from here. Each repair is idempotent and reports what it did, because these run against real creators' data.
"""
