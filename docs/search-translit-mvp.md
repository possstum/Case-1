# Search + Missing RU Text Matching MVP

## Runtime rules
- Shared text logic lives in `lib/search/text.ts`.
- Runtime logic does not include artist-specific hardcoded aliases.
- Fuzzy thresholds are centralized in `TEXT_FUZZY_THRESHOLDS`:
  - `MIN_SCORE_STRICT=86`
  - `MIN_SCORE_FALLBACK=74`

## `/api/search` with `missingOnly=true` (Variant A, strict_missing)
- `missingOnly=true` uses the Missing RU pipeline (`getMissingRuReleases`) instead of the regular multi-provider search fan-out.
- Endpoint returns only strict missing rows (`missing_platforms.length > 0`).
- `UNKNOWN` availability is not upgraded to missing.
- Query behavior:
  - empty `q` -> missing feed page
  - non-empty `q` -> passed as Missing RU search artist term filter
- Pagination (`offset`, `limit`) is applied by the Missing RU strict dataset itself; response keeps consistent `hasMore`/`total` via search pagination/meta fields.

## Parameterized smoke examples
Use the same semantic query in latin and cyrillic forms and compare IDs.

```bash
curl "<BASE_URL>/api/search?q=<query_latin>&homeMarket=RU&compareMarkets=US,GB,DE&limit=20&offset=0"
curl "<BASE_URL>/api/search?q=<query_cyrillic>&homeMarket=RU&compareMarkets=US,GB,DE&limit=20&offset=0"
```

```bash
curl "<BASE_URL>/api/releases/missing-ru?artist=<query_latin>&homeMarket=RU&compareMarkets=US,GB,DE&limit=20&offset=0"
curl "<BASE_URL>/api/releases/missing-ru?artist=<query_cyrillic>&homeMarket=RU&compareMarkets=US,GB,DE&limit=20&offset=0"
```

```bash
curl "<BASE_URL>/api/search?q=<query_latin>&missingOnly=true&homeMarket=RU&compareMarkets=US,GB,DE&limit=20&offset=0"
curl "<BASE_URL>/api/search?q=<query_cyrillic>&missingOnly=true&homeMarket=RU&compareMarkets=US,GB,DE&limit=20&offset=0"
```

Recommended comparison:
- returned count
- first 3 IDs (`canonicalId`, `releaseItemId`, or release `id`, depending on endpoint)
