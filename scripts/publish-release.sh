#!/bin/sh
# Publishes a release on GitHub: the tag at a commit, its notes and files,
# and tries again when GitHub fails (its 500s, a dropped connection). Run
# again after a failure, it carries on: a release already made gets its
# files (replaced) and notes rather than a second one.
#
#   GH_TOKEN=… TAG=v0.2.8 SHA=<commit> NOTES=notes.md scripts/publish-release.sh FILE...
#
# TRIES (default 6) and WAIT (seconds before the first retry, default 20;
# each retry waits longer) are for tests.
set -u
: "${TAG:?the tag to release}" "${SHA:?the commit to release}" "${NOTES:?its notes file}"
[ "$#" -gt 0 ] || { echo "no files to release" >&2; exit 2; }
for f in "$@"; do [ -f "$f" ] || { echo "no such file: $f" >&2; exit 2; }; done
[ -f "$NOTES" ] || { echo "no such notes file: $NOTES" >&2; exit 2; }
tries=${TRIES:-6}
wait=${WAIT:-20}
attempt=1
while :; do
  if gh release view "$TAG" >/dev/null 2>&1; then
    # Made on an earlier try (or run): its files and notes, as they are now.
    gh release upload "$TAG" "$@" --clobber && gh release edit "$TAG" --notes-file "$NOTES" && {
      echo "released $TAG (carried on from an earlier try)"; exit 0; }
  else
    gh release create "$TAG" "$@" --target "$SHA" --title "$TAG" --notes-file "$NOTES" && {
      echo "released $TAG"; exit 0; }
  fi
  if [ "$attempt" -ge "$tries" ]; then
    echo "couldn't release $TAG after $tries tries" >&2
    exit 1
  fi
  echo "GitHub failed (try $attempt of $tries); trying again in $((wait * attempt)) s" >&2
  sleep $((wait * attempt))
  attempt=$((attempt + 1))
done
