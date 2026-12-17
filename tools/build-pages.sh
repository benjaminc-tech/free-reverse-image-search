#!/usr/bin/env bash
# Builds the GitHub Pages copy of publish/ into _site/.
# The Pages copy lives under /free-reverse-image-search/, so root-relative paths
# get that prefix, and the Netlify host becomes the github.io address.
# publish/ itself is never modified: the Netlify site stays as it is.
set -euo pipefail
cd "$(dirname "$0")/.."

BASE="/free-reverse-image-search"
OLD="https://freereverseimagesearch.netlify.app"
NEW="https://benjaminc-tech.github.io${BASE}"

rm -rf _site
cp -R publish _site
cd _site
# Netlify-only files: host headers and search console verification.
# The IndexNow key file stays: it lets this folder submit its own URLs.
rm -f _headers googled*.html yandex_*.html

for f in *.html; do
  perl -pi -e '
    s{(href|src)="/(?!/)}{$1="'"$BASE"'/}g;
    s{url\("/(?!/)}{url("'"$BASE"'/}g;
    s{href: "/(?!/)}{href: "'"$BASE"'/}g;
    s{register\("/sw\.js"\)}{register("'"$BASE"'/sw.js")}g;
    s{location\.hostname === \x27freereverseimagesearch\.netlify\.app\x27}{(location.hostname === \x27freereverseimagesearch.netlify.app\x27 || location.hostname === \x27benjaminc-tech.github.io\x27)}g;
  ' "$f"
done
perl -pi -e 's{"/(?!/)}{"'"$BASE"'/}g' site.webmanifest
perl -pi -e 's{"/share-target"}{"'"$BASE"'/share-target"}g; s{"/\?shared=1"}{"'"$BASE"'/?shared=1"}g' sw.js
perl -pi -e 's{\Q'"$OLD"'\E}{'"$NEW"'}g' *.html llms.txt sitemap.xml robots.txt

if grep -q "freereverseimagesearch.netlify.app/" *.html llms.txt sitemap.xml; then
  echo "leftover netlify URLs:" >&2
  grep -n "freereverseimagesearch.netlify.app/" *.html llms.txt sitemap.xml >&2
  exit 1
fi
echo "built _site"
