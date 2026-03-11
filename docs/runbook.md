# Antigravity Production Runbook (v1)

## 1) Поднять проект

### Обязательные env vars

- `DATABASE_URL`
- `REDIS_URL`
- `NEXTAUTH_SECRET`
- `CRON_SECRET` (обязателен, иначе cron route вернет `503 CRON_SECRET_NOT_CONFIGURED`)
- `ENABLED_SOURCES` (минимум `yandex_music,youtube_music`)

### Рекомендуемые env vars для Missing RU + tracklist

- `MISSING_RU_INDEX_PRIMARY_ENABLED=1`
- `MISSING_RU_LIVE_PIPELINE_ENABLED=0`
- `MISSING_RU_POLICY_ENABLE_YOUTUBE=1`
- `MISSING_RU_POLICY_ENABLE_YANDEX=0`
- `MUSICBRAINZ_USER_AGENT=Antigravity/1.0 (https://example.com; antigravity@example.com)`
- `MUSICBRAINZ_CACHE_TTL_DAYS=14`
- `MUSICBRAINZ_NEGATIVE_CACHE_TTL_MINUTES=20`
- `MUSICBRAINZ_MAX_CONCURRENCY=1`
- `MUSICBRAINZ_MIN_INTERVAL_MS=1100`
- `MUSICBRAINZ_RETRY_ATTEMPTS=3`
- `MUSICBRAINZ_RETRY_BASE_DELAY_MS=400`
- `ALLOW_UNAUTH_CRON_IN_DEV=0` (опционально, только для non-production runtime)

### Docker compose

```bash
cp .env.example .env.local

docker compose -f docker-compose.prod.yml up -d --build
```

Проверка:

```bash
curl -s http://localhost:3000/api/health | jq
```

---

## 2) Запуск ingestion

### Рекомендуемое расписание cron

- `mode=index_only`: каждые 1-3 часа
- `mode=tracklist_refresh_only`: 1-2 раза в день
- `mode=gc`: раз в день или раз в неделю (по размеру базы и SLA)

Base:

```bash
BASE="http://localhost:3000"
CRON="<CRON_SECRET>"
```

### 2.1 Ingest missing index (только индекс)

```bash
curl -s -H "Authorization: Bearer $CRON" \
  "$BASE/api/cron/ingest-missing-ru?mode=index_only&dryRun=0&daysBack=2&maxCandidates=50&homeMarket=RU&compareMarkets=US,GB,DE" | jq
```

### 2.2 Ingest tracklist snapshots (только snapshots)

```bash
curl -s -H "Authorization: Bearer $CRON" \
  "$BASE/api/cron/ingest-missing-ru?mode=tracklist_refresh_only&dryRun=0&homeMarket=RU&tracklistLimit=5" | jq
```

### 2.3 Compute missing tracks (без обновления snapshots)

```bash
curl -s -H "Authorization: Bearer $CRON" \
  "$BASE/api/cron/ingest-missing-ru?mode=tracklist_compute_only&dryRun=0&homeMarket=RU&tracklistLimit=5" | jq
```

### 2.4 Полный прогон (index + tracklist)

```bash
curl -s -H "Authorization: Bearer $CRON" \
  "$BASE/api/cron/ingest-missing-ru?mode=full&dryRun=0&daysBack=2&maxCandidates=50&homeMarket=RU&compareMarkets=US,GB,DE&tracklistLimit=5" | jq
```

### 2.5 GC snapshots + MusicBrainz cache (dry-run)

```bash
curl -s -H "Authorization: Bearer $CRON" \
  "$BASE/api/cron/ingest-missing-ru?mode=gc&dryRun=1&snapshotKeep=2&snapshotMaxAgeDays=60&mbCacheMaxAgeDays=30" | jq
```

### 2.6 Cron auth ошибки

- `503 CRON_SECRET_NOT_CONFIGURED`: в runtime не задан `CRON_SECRET`.  
  Исправление: задать `CRON_SECRET` в окружении и перезапустить сервис.
- `403 CRON_SECRET_INVALID`: заголовок `Authorization` отсутствует или bearer не совпадает.  
  Исправление: проверить формат `Authorization: Bearer <CRON_SECRET>`.
- В dev/test bypass разрешён только при явном `ALLOW_UNAUTH_CRON_IN_DEV=true` и только если `NODE_ENV != production`.

---

## 3) Как дебажить “почему missing”

### confirmed vs policy

API:

```bash
curl -s "$BASE/api/releases/missing-ru?homeMarket=RU&compareMarkets=US,GB,DE&evidenceMode=all&limit=20&offset=0" | jq
```

Сигналы:

- `evidenceMode=confirmed`: строгий availability-сигнал (`home=UNAVAILABLE`, compare содержит `AVAILABLE`).
- `evidenceMode=policy`: inferred missing при недоступности точного availability-сигнала.

### evidenceReason / evidencePayload

```sql
SELECT
  m."releaseItemId",
  m."evidenceMode",
  m."policyConfidence",
  m."evidenceReason",
  m."evidencePayload",
  m."computedAt"
FROM "MissingInMarket" m
WHERE m."homeMarket" = 'RU'
ORDER BY m."computedAt" DESC
LIMIT 50;
```

---

## 4) Как дебажить “почему missing-tracks”

API:

```bash
curl -s "$BASE/api/releases/<releaseId>/missing-tracks?homeMarket=RU" | jq
```

Проверить:

- Нет Yandex tracklist: `HOME_UNKNOWN`/`HOME_NOT_SUPPORTED` в `evidence.reason`.
- Нет MB match: `MUSICBRAINZ_RELEASE_NOT_FOUND` или `MUSICBRAINZ_TRACKLIST_FETCH_FAILED`.
- Пороги matching: `evidence.thresholds` и `stats` (`matchedCount + missingCount == compareCount`).

SQL:

```sql
SELECT
  mt."releaseItemId",
  mt."homeMarket",
  mt."compareSource",
  mt."computedAt",
  mt."evidencePayloadJson"
FROM "MissingTracksInMarket" mt
WHERE mt."homeMarket" = 'RU'
ORDER BY mt."computedAt" DESC
LIMIT 50;

SELECT
  s."releaseItemId",
  s."provider",
  s."market",
  s."fetchedAt",
  s."hash",
  s."payloadJson"->>'status' AS status,
  s."payloadJson"->>'reason' AS reason
FROM "ReleaseTracklistSnapshot" s
WHERE s."releaseItemId" = '<releaseId>'
ORDER BY s."fetchedAt" DESC;
```

---

## 5) Деградации и что делать

### YouTube quota

Симптомы:

- метрика `youtube_quota_exceeded_count`
- в логах `YOUTUBE_QUOTA_EXCEEDED`

Действия:

1. Проверить валидность `YOUTUBE_API_KEY` и квоту проекта.
2. Временно опираться на индекс (`MISSING_RU_INDEX_PRIMARY_ENABLED=1`).
3. Запускать `mode=index_only` до восстановления quota.

### MusicBrainz rate limit

Симптомы:

- метрика `mb_rate_limited_count`
- reason `MB_RATE_LIMIT` в tracklist backfill логах

Действия:

1. Увеличить интервал: `MUSICBRAINZ_MIN_INTERVAL_MS` (например 1500-2000).
2. Оставить `MUSICBRAINZ_MAX_CONCURRENCY=1`.
3. Повторить `mode=tracklist_refresh_only` после истечения negative-cache TTL.

### Yandex unavailable/unknown

Симптомы:

- метрика `yandex_tracklist_fetch_fail_count`
- reason `YANDEX_TRACKLIST_FETCH_FAILED` / `YANDEX_TRACKLIST_EXCEPTION`

Действия:

1. Проверить доступность API Yandex с хоста.
2. Повторить `mode=tracklist_refresh_only` позже (ошибки уже не валят весь ingestion).
3. При длительной деградации использовать `mode=tracklist_compute_only` для пересчета на уже сохраненных snapshots.

---

## 6) SQL checkpoints

```sql
-- Missing index размер
SELECT COUNT(*) AS missing_ru
FROM "MissingInMarket"
WHERE "homeMarket" = 'RU';

-- Разбивка missing по evidence
SELECT "evidenceMode", "policyConfidence", COUNT(*)
FROM "MissingInMarket"
WHERE "homeMarket" = 'RU'
GROUP BY 1,2
ORDER BY 1,2;

-- Snapshot status breakdown
SELECT provider, COALESCE(market, 'GLOBAL') AS market,
       payloadJson->>'status' AS status,
       payloadJson->>'reason' AS reason,
       COUNT(*)
FROM "ReleaseTracklistSnapshot"
GROUP BY 1,2,3,4
ORDER BY 1,2,3,4;
```

---

## 7) Минимальный acceptance smoke

```bash
npm test -- --runInBand

# Индекс не пуст
curl -s "$BASE/api/releases/missing-ru?homeMarket=RU&compareMarkets=US,GB,DE&limit=1" | jq '.total'

# missing-tracks ответ консистентен
curl -s "$BASE/api/releases/<releaseId>/missing-tracks?homeMarket=RU" | jq
```

Ожидается:

- `stats.matchedCount + stats.missingCount == stats.compareCount`
- `evidence.mbid` или `evidence.reason` присутствует.
