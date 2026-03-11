# Missing RU Ingestion-First MVP

## Что изменено

- Основной контур `missing RU` теперь ingestion-first: strict missing индексируется в БД (`MissingInMarket`) и читается как primary-path.
- `/api/releases/missing-ru` и `/api/search?missingOnly=true` по умолчанию читают данные из индекса БД.
- Live-пайплайн сохранён как fallback (если индекс пуст) и как feature-flag (`MISSING_RU_LIVE_SEARCH_ENABLED=1`).

## Обязательные env vars

- `DATABASE_URL` — Postgres для индекса/кеша availability.
- `REDIS_URL` — Redis для runtime-cache.
- `YOUTUBE_API_KEY` — ключ YouTube API (может быть пустым, если рантайм опирается только на уже заполненный индекс).
- `ENABLED_SOURCES` — список источников, например `yandex_music,youtube_music`.
- `CRON_SECRET` — обязателен для запуска `/api/cron/ingest-missing-ru` в production-рантайме.

## Запуск ingestion

```bash
curl -H "Authorization: Bearer <CRON_SECRET>" \
  "<BASE>/api/cron/ingest-missing-ru?daysBack=7&maxCandidates=200&homeMarket=RU&compareMarkets=US,GB,DE&dryRun=0"
```

Dry run (без записи в БД):

```bash
curl -H "Authorization: Bearer <CRON_SECRET>" \
  "<BASE>/api/cron/ingest-missing-ru?daysBack=7&maxCandidates=200&dryRun=1"
```

Параметры:

- `daysBack` (default `7`, min `1`, max `30`)
- `homeMarket` (default `RU`)
- `compareMarkets` (default `US,GB,DE`)
- `maxCandidates` (default `500`, max `5000`)
- `dryRun` (default `false`) — если `true`, в БД ничего не записывается

Ответ включает метрики:

- `candidatesFetched`
- `variantsUpserted`
- `releasesUpserted`
- `missingRowsUpserted`
- `skippedUnknownCount`
- `durationMs`

## Источник кандидатов

В MVP используется детерминированный batch по локальной БД (без хардкод-артистов):

- `ReleaseSourceVariant` + `ReleaseItem` за `daysBack` дней,
- `CatalogCandidate` за `daysBack` дней,
- фокус только на провайдерах `yandex` и `youtube`.

Кандидаты сортируются детерминированно и ограничиваются `maxCandidates`.

## Что такое strict missing

В индекс попадают только strict missing записи:

- `missingPlatforms.length > 0`
- для платформы home-market статус должен быть `UNAVAILABLE`
- в compare markets должна быть `AVAILABLE` хотя бы в одном рынке

`UNKNOWN` не считается missing и не индексируется (`skippedUnknownCount` увеличивается).
Причина: `UNKNOWN` означает недостаток доказательств доступности/недоступности, а не подтверждённую недоступность.

## Поведение API

- `/api/releases/missing-ru`:
  - primary: индекс `MissingInMarket` (быстрый `count`, стабильный `meta.total`)
  - fallback: live pipeline, если индекс пуст или включён `MISSING_RU_LIVE_PIPELINE_ENABLED=1`
- `/api/search?missingOnly=true`:
  - использует тот же `missing-ru` сервис и поэтому также работает index-first

## Быстрый runtime-checklist

Doctor:

```bash
curl "<BASE>/api/env/doctor?probe=1"
```

Ожидаем:

- `spotify/apple_music = DISABLED` (если отключены в `ENABLED_SOURCES`),
- `youtube/yandex = ENABLED` или `degraded` с явной причиной,
- продуктовый контур `/missing-ru` и `search?missingOnly=true` работает через индекс.

Проверка total stability для missing-ru:

```bash
curl "<BASE>/api/releases/missing-ru?homeMarket=RU&compareMarkets=US,GB,DE&limit=20&offset=0"
curl "<BASE>/api/releases/missing-ru?homeMarket=RU&compareMarkets=US,GB,DE&limit=100&offset=0"
```

Ожидаем:

- `source=index`,
- одинаковый `meta.total`,
- `missing_platforms` не пустой у каждой записи.

Проверка search missingOnly:

```bash
curl "<BASE>/api/search?missingOnly=true&homeMarket=RU&compareMarkets=US,GB,DE&limit=20&offset=0"
curl "<BASE>/api/search?q=<query>&missingOnly=true&homeMarket=RU&compareMarkets=US,GB,DE&limit=20&offset=0"
```

Ожидаем:

- `meta.source=index`,
- `returnedCount > 0` (если индекс не пуст),
- strict missing (`meta.strictMissing=true` и каждая запись соответствует индексу strict missing).
