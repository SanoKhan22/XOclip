"""Set the R2 bucket's CORS policy (Goals.md G3.1.4).

Without this the browser can play a proxy but **cannot read its pixels**: the canvas is tainted and `getImageData` throws
a SecurityError. That failure looks like "captions don't render", not "CORS is missing", which is why it is configured
explicitly and verified by reading a pixel rather than by inspecting a header.

The policy is deliberately narrow: GET and HEAD from the dashboard origin, with Range allowed so seeking works. A wider
policy would let any site embed a creator's footage.

Run: python scripts/configure_r2_cors.py [--origin https://app.example] [--dry-run]
"""

from __future__ import annotations

import argparse
import json
import os
import sys

#: Range must be exposed and allowed: without it a <video> can play but not seek.
ALLOWED_METHODS = ["GET", "HEAD"]
ALLOWED_HEADERS = ["Range", "If-Match", "Content-Type"]
EXPOSED_HEADERS = ["Content-Range", "Accept-Ranges", "Content-Length", "ETag"]
MAX_AGE_SECONDS = 3600


def policy(origins: list[str]) -> dict:
    """The bucket CORS document. Pure, so it can be asserted without touching R2."""
    return {
        "CORSRules": [
            {
                "AllowedOrigins": origins,
                "AllowedMethods": ALLOWED_METHODS,
                "AllowedHeaders": ALLOWED_HEADERS,
                "ExposeHeaders": EXPOSED_HEADERS,
                # A long Max-Age is the one thing we can do better than OpusClip, where 49% of API calls are preflights
                # because they send none.
                "MaxAgeSeconds": MAX_AGE_SECONDS,
            }
        ]
    }


def main(argv=None) -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--origin", action="append", default=None,
                        help="Allowed origin; repeatable. Defaults to the local dashboard.")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args(argv)

    origins = args.origin or ["http://127.0.0.1:8769"]
    document = policy(origins)
    print(json.dumps(document, indent=2))
    if args.dry_run:
        print("dry run: not applied")
        return 0

    import boto3
    names = ("XOCLIP_R2_ENDPOINT", "XOCLIP_R2_ACCESS_KEY_ID", "XOCLIP_R2_SECRET_ACCESS_KEY")
    endpoint, access_key, secret_key = (os.environ.get(name) for name in names)
    bucket = os.environ.get("XOCLIP_R2_BUCKET")
    if not all((endpoint, access_key, secret_key, bucket)):
        print("R2 is not configured; nothing applied.", file=sys.stderr)
        return 1
    client = boto3.client("s3", endpoint_url=endpoint, region_name="auto",
                          aws_access_key_id=access_key, aws_secret_access_key=secret_key)
    client.put_bucket_cors(Bucket=bucket, CORSConfiguration=document)
    print(f"CORS applied to {bucket}")
    print(json.dumps(client.get_bucket_cors(Bucket=bucket)["CORSRules"], indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
