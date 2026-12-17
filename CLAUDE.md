# Free Reverse Image Search

Single-file HTML tool: multi-engine launcher, from-scratch EXIF parser,
aHash/dHash/pHash. No server, nothing uploaded.

## Gates
- Test: `./tests/run.sh`
- Deploy: copy files into `publish/` first, then
  `netlify deploy --prod --dir=publish`

## GitHub Pages copy (2026-12-17)
- Every push to main that touches `publish/` rebuilds a copy at
  https://benjaminc-tech.github.io/free-reverse-image-search/ via
  `.github/workflows/pages.yml`. `tools/build-pages.sh` rewrites root-relative
  paths and the Netlify host into `_site/`; `publish/` is never modified.
- A new root-relative path in JS (not an `href=`/`src=` attribute) needs a rule
  in `tools/build-pages.sh`, or it breaks only on the copy. Run the script and
  serve `_site` under `/free-reverse-image-search/` to check.
- Both copies are self-canonical on purpose: Bing would not crawl netlify.app.

## Traps
- There are THREE plain `<script>` blocks. A non-greedy regex grabs the first,
  a seven-line opt-out snippet, so the harness syntax check used to validate the
  wrong code. `tests/run.sh` now takes the largest block. Keep it that way.
- Tests extract the real code out of `index.html` rather than duplicating it, so
  they cannot drift from what ships.
- ChatGPT drives most traffic and strips the referrer. Attribute it on
  `utm_source=chatgpt.com`, never on `$referring_domain`.
- ui v5 (2026-12-15) is the blue contact sheet: engine cards are white text on
  `--blue` inside a `--film` strip, and the primary button is ink on `--pencil`
  orange. Contrast re-measured 2026-12-17 from the CSS variables (computed
  ratios, not a rendered per-element audit). Tightest text pairs: `--on-blue-2`
  card descriptions on `--blue` 6.46:1, light `--muted` on `--bg` 6.45:1 (5.82:1
  on `--panel-2`). Card edges are `--p2`: 6.24:1 on `--film`, 7.79:1 on the dark
  page. The card fill alone is only 2.17:1 on the dark page and the film strip
  1.25:1, so the `--p2` border is what separates cards in dark mode: keep it.
  Bare orange is 2.3:1 on the light page, so orange controls need
  `--pencil-edge`. If you change a card or surface color, re-measure.
- ui v2 (2026-10-09) puts the engine buttons right under a small thumbnail so
  they are on the first phone screen after a load. Every event carries `ui`,
  and `metadata_read` carries `scrolled`; compare across versions on those,
  not raw counts.
