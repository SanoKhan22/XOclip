# Security

## Reporting a vulnerability

Email the maintainer listed in the repository profile. Do not open a public issue for anything that could be
exploited on a hosted instance. You will get a reply within 72 hours.

## What we already defend against (and test)

| Area | Defence | Test |
|---|---|---|
| Who is asking | the user id comes from the session, never the request body | `tests/test_permissions.py` |
| Paths | generated file names, everything under `users/<uid>/` | `tests/test_hardening.py` |
| Uploads | size cap before reading, duration cap, chunked parts | `tests/test_upload_parts.py`, `tests/test_limits.py` |
| ffmpeg | user text never enters a filter string; captions go through a file | `tests/test_captions.py` |
| Captions | `{}` and control characters stripped before ASS | `tests/test_captions.py` |
| AI answers | schema + known-line-id validation, no output used as a path/URL/SQL | `tests/test_recorded_selection.py` |
| Transcripts | treated as untrusted text, delimited and sanitised in prompts | `tests/test_hardening.py` |
| Tokens | encrypted at rest with a local key, refreshed before expiry | `tests/test_connect.py` |
| Abuse | per-user limits, no limits by default for a private install | `tests/test_limits.py` |

## Running a public instance

Read the [PRD data and access boundaries](docs/PRD.md#data-and-access-boundaries) before exposing a URL: SSRF rules for any server-side fetch, per-user quotas,
retention policy, takedown contact, and a licence check on anything you add.
