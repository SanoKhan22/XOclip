#!/bin/sh
# Build the dashboard export in one of two deliberate modes.
#
#   npm run build              production: the Supabase URL and key are inlined into the bundle, so the browser never
#                              asks /staging/config for them. R5a removed that round-trip for ordinary users.
#   npm run build:fixtures     fixtures: those two values are deliberately left out, so the bundle calls
#                              /staging/config and the hosted browser suites can answer it with a simulated provider.
#
# This exists because the two modes were previously distinguished only by whether the caller happened to source
# .env.local first. That made 30 hosted fixture cases fail against a production export with "element not found",
# which read as a product regression twice. The mode is now named, which is what the suites need to be trustworthy.
#
# The Supabase values are read from the environment (normally below the repository root in .env.local). They are
# public identifiers, not secrets, but they still must not be written into tracked files.

set -eu
mode="${1:-production}"
root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root"

case "$mode" in
  production | fixtures) ;;
  *) echo "Usage: build-export.sh [production|fixtures]" >&2; exit 1 ;;
esac

# Load the shared environment when it exists, without printing it.
for candidate in "$root/../../.env.local" "$root/../../.env"; do
  if [ -f "$candidate" ]; then
    set -a
    # shellcheck disable=SC1090
    . "$candidate"
    set +a
    break
  fi
done

if [ "$mode" = "fixtures" ]; then
  # Drop the two inlined values so the client falls back to /staging/config, which the fixtures mock.
  unset NEXT_PUBLIC_SUPABASE_URL NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
  if [ -n "${NEXT_PUBLIC_SUPABASE_URL:-}" ]; then
    echo "Refusing to build fixtures with an inlined Supabase URL." >&2
    exit 1
  fi
elif [ -z "${NEXT_PUBLIC_SUPABASE_URL:-}" ] || [ -z "${NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:-}" ]; then
  echo "Production build needs NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY." >&2
  echo "Set them in .env.local below the repository root, or use 'npm run build:fixtures'." >&2
  exit 1
fi

# NOTE: a bare `npx next build` bypasses this script and produces a bundle with NO Supabase URL inlined, so the client
# falls back to /staging/config and every page 404s. That looks exactly like a broken deployment and cost a long
# debugging round. The `production` branch above is what refuses it; there must NOT be an unconditional check here,
# because `fixtures` deliberately unsets those two values so the browser suites can answer /staging/config themselves.
# An unconditional check used to sit at this point and made `npm run build:fixtures` impossible to run at all - which
# is why every local browser suite skipped instead of testing anything.

echo "Building the export in $mode mode."
NEXT_PUBLIC_XOCLIP_HOSTED_PILOT=1 npx next build --webpack
