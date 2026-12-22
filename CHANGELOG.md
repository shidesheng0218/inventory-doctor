# Changelog

## 0.6.0 — 2026-12-22

Release packaging for the November feature line: new commerce adapters,
interactive setup, alert formats, snapshot charts and deeper bundle/time-series
diagnostics. No breaking CLI or public API changes.

### Added

- **BigCommerce read-only adapter** (`bc:<name>` / `--bc`): reads the V3 catalog
  inventory, respects `none` / `product` / `variant` tracking modes, and honors
  the API rate-limit reset header. Single-location and experimental — unit-tested
  against hand-written responses, not yet verified on a live store.
- **eBay read-only adapter** (`ebay:<name>` / `--ebay`): Sell Inventory API with
  refresh-token OAuth, `sell.inventory.readonly` scope only, optional sandbox.
  Unit-tested against hand-written responses, not yet verified on a live account.
- **Amazon report CSV support**: Active Listings and FBA inventory report header
  aliases; blank `quantity` on FBA rows stays unknown and does not fire
  `blank-vs-zero`.
- **`inventory-doctor init`**: interactive config generator that stores secrets
  as `env:VAR_NAME` references, validates before writing, and refuses to
  overwrite unless `--force` is passed.
- **Slack and Discord webhook formats** (`--webhook-format`, `notify.webhookFormat`):
  auto-detected from the webhook URL, with Slack escaping and Discord mentions
  disabled.
- **`snapshot check --format html`**: self-contained report with an inline SVG
  quantity chart per flagged SKU/location; gaps mean unknown, never zero.
- **Nested bundle resolution and cycle detection** in `bundle-availability`:
  nested bundles are resolved recursively; config validation rejects circular
  definitions and the library reports them as warnings.
- **Location-level `nightly-zero`**: time-series are tracked per (SKU, location)
  so a wiped warehouse is not masked by another location.

### Changed

- CLI, MCP, config and GitHub Action accept `bc:` and `ebay:` sources;
  `snapshot save` accepts `woo:`, `bc:` and `ebay:` sources.
- `action.yml` and `server.json` descriptions list all supported sources.
- README, competitive analysis and the v0.5.2 optimization design record the
  new capabilities and the remaining live-validation gaps.

### Verification

- 434 tests across 32 files.
- `npm run typecheck`, `npm run build`, `npm run check:stdout`,
  `npm run check:versions`.

## 0.5.3 — 2026-11-04

Unifies the 0.5.2 line (new rules and CSV boundary fixes) with the 0.5.1
compatibility fixes. No public API or CLI flag changes.

### Added

- `location-orphan` and `quantity-basis-mismatch` rules, plus the CSV boundary
  fixes from the parallel 0.5.2 line.

### Fixed

- All 0.5.1 fixes: smaller Shopify snapshot pages, a recent-snapshot anchor for
  `nightly-zero`, transient 5xx retries, and the GitHub Action dist-tag default.

### Verification

- 366 tests across 26 files.
- `npm run typecheck`, `npm run build`, `npm run check:versions`.

## 0.5.1 — 2026-11-04

Compatibility and reliability fixes for live Shopify/WooCommerce runs. No
public API or CLI flag changes.

### Fixed

- **Shopify snapshot query cost.** The main inventory query requested
  `productVariants(first: 250)` with nested `inventoryLevels(first: 20)`.
  Shopify multiplies nested connection costs and caps a single Admin GraphQL
  query, so that shape could be rejected before any data was returned. The page
  sizes are now 50 variants × 10 levels; variants with more locations still use
  the explicit cursor page. Verify the effective cost against a real store
  before raising either number.
- **`nightly-zero` could go blind after an earlier zero.** The rule required
  every earlier snapshot in the loaded window to be positive, so a SKU that had
  sold out once in the previous 30 days never triggered again. The immediately
  preceding snapshot is now the stability anchor, with at least one other
  positive earlier snapshot required; a SKU that was already zero yesterday
  still stays silent.
- **Transient 5xx responses are retried.** Shopify and WooCommerce clients now
  back off and retry HTTP 5xx (gateway/overload/deploy) like a 429, instead of
  failing the entire daily run on one response.
- **GitHub Action default version.** `action.yml` defaults to the `latest`
  dist-tag, but the input validator accepted only exact semver and rejected its
  own default. It now accepts published dist-tags such as `latest` and `next`
  while still rejecting shell metacharacters.

### Verification

- 353 tests across 25 files.
- `npm run typecheck`, `npm run build`, `npm run check:versions`.