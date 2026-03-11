# Antigravity As-Is Module Map

Дата среза: 2026-03-06  
Скоуп: только фактическая реализация в текущем репозитории (`as-is`), без `to-be` сравнения.

## 1) Карта слоев и зависимостей

### 1.1 Слои системы

| Layer | Основные модули | Ответственность | Вход | Выход | Зависимости |
|---|---|---|---|---|---|
| Frontend Pages | `app/[locale]/*` | SSR/CSR страницы поиска, discovery и auth | URL, query params, cookies/session | HTML + клиентские интеракции | `components/*`, API роуты, `lib/auth`, `next-intl` |
| UI Components | `components/*` | Карточки релизов, кнопки действий, глобальный плеер | Props + store state + user action | UI-ивенты, API вызовы | `store/usePlayerStore`, API роуты |
| Client State | `store/usePlayerStore.ts` | Очередь/текущий трек/состояние проигрывания | `playItem/playQueue/next/prev` | Zustand state, POST `/api/playhistory` | `fetch`, `persist` middleware |
| API Layer | `app/api/*` | Контракты backend (search/discovery/auth/user data) | HTTP запросы | JSON ответы | `lib/*`, Prisma, Redis |
| Domain/Service | `lib/integrations/*`, `lib/pipeline/*`, `lib/releaseStore.ts`, `lib/auth.ts`, `lib/rateLimit.ts`, `lib/telemetry/*` | Интеграции провайдеров, дедупликация, auth/rate-limit, логирование | Вызовы из API | Нормализованные варианты, merge, cache checks | external APIs, Redis, Prisma |
| Data Access | `lib/prisma.ts`, `lib/redis.ts`, `prisma/schema.prisma`, migrations | Доступ к PostgreSQL/Redis и схема | service вызовы | DB/Cache operations | env variables, Prisma/ioredis |
| Cross-cutting | `middleware.ts`, `i18n/*`, `messages/*` | Локаль + защита путей + маршрутизация | Request path, locale, session token | Redirect/locale resolution/messages | next-intl, next-auth middleware |
| Infra/Quality | `Dockerfile`, `docker-compose*`, configs, tests, runtime scripts | Сборка/запуск/проверки качества | CI/local commands | build/test/report/runtime diagnostics | Node/Next/Playwright/Jest/Docker |

### 1.2 Зависимости слоев (верхнеуровневый граф)

1. `Frontend Pages` -> `UI Components` -> `Client State`
2. `Frontend Pages` и `UI Components` -> `API Layer`
3. `API Layer` -> `Domain/Service`
4. `Domain/Service` -> `Data Access` -> `PostgreSQL/Redis`
5. `Cross-cutting` применяется поперечно: до входа в Pages/API (`middleware`) и в layout/request (`i18n`)
6. `Infra/Quality` обслуживает все слои на этапе dev/test/deploy

## 2) Полная таблица модулей (as-is)

### 2.1 Frontend Pages (`app/[locale]/*`)

| Module | Role | Entrypoint | Input | Output | Depends on | Called by | State/Storage touched | Sync/Async behavior | Error behavior | In critical user flow |
|---|---|---|---|---|---|---|---|---|---|---|
| `app/[locale]/layout.tsx` | Корневой layout локали + провайдер сообщений + `GlobalPlayer` | Next.js app router | `params.locale` | Обертка `<html><body>` с intl и плеером | `next-intl`, `i18n/routing`, `components/music/GlobalPlayer` | Next.js runtime | Нет прямого | Async (`getMessages`) | `notFound()` при неподдерживаемой локали | Да: Locale, Playback |
| `app/[locale]/page.tsx` | Шаблонная домашняя страница create-next-app | Route render | Нет | Статический шаблон | `next/image` | Next.js runtime | Нет | Sync | Нет бизнес-обработки | Нет (не ключевая) |
| `app/globals.css` | Глобальные стили и theme tokens (`--background`, `--foreground`) | CSS import в layout | CSS variables/media query | Базовая стилизация приложения | Tailwind/PostCSS | `app/[locale]/layout.tsx` | Нет | Sync | N/A | Да: влияет на весь UI |
| `app/favicon.ico` | Фавикон приложения | Static asset serving | Browser request | Icon response | Next static serving | Browser | Нет | Sync | N/A | Нет |
| `app/[locale]/search/page.tsx` | UI поиска по трекам/альбомам/источникам | Client page | Query params + форма | Рендер результатов (`ReleaseCard`) | `/api/search`, `ReleaseCard` | Пользователь | Client state component-level | Async fetch | Ошибка в `setError` | Да: Search |
| `app/[locale]/hot/page.tsx` | Страница hot релизов | SSR page | Cookies/headers | Сетка карточек + `PlayAllButton` | `/api/discovery/hot`, `ReleaseCard` | Пользователь | Нет прямого | Async server fetch | Лог и empty-state | Да: Discovery, Playback |
| `app/[locale]/new/page.tsx` | Страница new релизов | SSR page | Cookies/headers | Сетка карточек + `PlayAllButton` | `/api/discovery/new`, `ReleaseCard` | Пользователь | Нет прямого | Async server fetch | Лог и empty-state | Да: Discovery, Playback |
| `app/[locale]/charts/page.tsx` | Страница чартов | SSR page | Cookies/headers | Сетка карточек + ranking + `PlayAllButton` | `/api/discovery/charts`, `ReleaseCard` | Пользователь | Нет прямого | Async server fetch | Лог и empty-state | Да: Discovery, Playback |
| `app/[locale]/for-you/page.tsx` | Персональные рекомендации | SSR page | Session + cookies/headers | Рекомендации или cold-start/login prompt | `getServerSession`, `/api/discovery/for-you`, `ReleaseCard` | Пользователь | Нет прямого | Async server fetch | Лог, fallback состояния | Да: Discovery/Auth/Playback |
| `app/[locale]/(auth)/login/page.tsx` | Логин credentials + Telegram widget | Client page | Email/password, callbackUrl, Telegram payload | Sign-in flow/redirect | `next-auth/react`, `TelegramLoginWidget`, i18n messages | Пользователь | Нет прямого | Async signIn/fetch | Ошибка в UI-тексте | Да: Auth |
| `app/[locale]/(auth)/register/page.tsx` | Регистрация пользователя | Client page | Email/password/name | POST `/api/auth/register`, success/error | `/api/auth/register`, i18n messages | Пользователь | Нет прямого | Async fetch | UI error/success state | Да: Auth |

### 2.2 UI Components (`components/*`)

| Module | Role | Entrypoint | Input | Output | Depends on | Called by | State/Storage touched | Sync/Async behavior | Error behavior | In critical user flow |
|---|---|---|---|---|---|---|---|---|---|---|
| `components/music/ReleaseCard.tsx` | Карточка релиза, play/like/playlist actions | React component | `item`, `showActions` | Card UI, play click, action buttons | `usePlayerStore`, `LikeButton`, `PlaylistMenu`, `SourceBadges` | Search/Discovery pages | Zustand store indirectly | Sync UI + async via child actions | Нет явного catch | Да: Search/Discovery/Playback |
| `components/music/SourceBadges.tsx` | Бейджи источников и Yandex availability badge | React component | `variants` | External links + N/A badge | `types/integration` | `ReleaseCard` | Нет | Sync | Нет | Да: Search/Discovery |
| `components/music/PlayAllButton.tsx` | Запуск целой очереди | React component | `items` | `playQueue(items,0)` | `usePlayerStore` | Discovery pages | Zustand | Sync | Нет | Да: Playback |
| `components/music/LikeButton.tsx` | Toggle like/unlike | React component | `releaseItemId`, `initialLiked` | POST/DELETE `/api/likes` | Fetch API | `ReleaseCard` | PostgreSQL через API | Async fetch | Catch + console.error | Да: Likes |
| `components/music/PlaylistMenu.tsx` | Добавление трека в плейлист и создание плейлиста | React component | `releaseItemId` | GET/POST playlist APIs | Fetch API | `ReleaseCard` | PostgreSQL через API | Async fetch | Catch + console.error | Да: Playlists |
| `components/music/GlobalPlayer.tsx` | Глобальный плеер (audio/youtube/iframe) | React component | Zustand state (`queue`, `activeVariant`) | Playback UI + next/prev | `usePlayerStore`, `react-youtube` | `layout.tsx` | HTMLAudio element + store | Async media control + effects | `play().catch(console.error)` | Да: Playback |
| `components/LanguageSwitcher.tsx` | Переключение локали и сохранение в профиле | React component | `newLocale` | POST `/api/user/language` + locale replace | `next-intl`, i18n router | Любой page layout usage | PostgreSQL через API | Async fetch + transition | Catch + console.error | Да: Locale/User profile |
| `components/TelegramLoginWidget.tsx` | Telegram web widget + auth callback | React component | `botName` props + Telegram user payload | POST `/api/auth/telegram` -> `signIn(credentials)` | `next-auth/react` | Login page | PostgreSQL через API | Async script/auth flow | console.error on validation fail | Да: Auth |

### 2.3 Client State (`store/*`) и типы

| Module | Role | Entrypoint | Input | Output | Depends on | Called by | State/Storage touched | Sync/Async behavior | Error behavior | In critical user flow |
|---|---|---|---|---|---|---|---|---|---|---|
| `store/usePlayerStore.ts` | Центральный playback store: queue/currentIndex/isPlaying/activeVariant | Zustand store init | Actions: play, queue ops, next/prev | Обновленный store + history logging | `zustand`, `persist`, `types/integration`, `ReleaseCard` type | `ReleaseCard`, `PlayAllButton`, `GlobalPlayer` | Local storage (`antigravity-player-queue`) + `/api/playhistory` | Sync state transitions + async POST history | `recordPlayHistory` catches and logs | Да: Playback |
| `types/integration.ts` | Контракт `NormalizedReleaseVariant` | TS type import | Variant fields from providers | Compile-time contract | N/A | Integrations, UI, store, pipeline | Нет | Sync (type-only) | N/A | Да: Search/Discovery/Playback |

### 2.4 API Layer (`app/api/*`)

| Module | Role | Entrypoint | Input | Output | Depends on | Called by | State/Storage touched | Sync/Async behavior | Error behavior | In critical user flow |
|---|---|---|---|---|---|---|---|---|---|---|
| `app/api/search/route.ts` | Агрегация поиска по провайдерам + dedupe + cache + async persist | `GET /api/search` | `q,types,sources,limit,locale,storefront` | `{success,requestId,query,results}` | `auth`, `rateLimit`, provider integrations, `dedupe`, `releaseStore`, `yandexSafe`, `redis`, telemetry | Search page, runtime/load scripts | Redis cache, Postgres async upsert/log, Yandex cache read via safe layer | Async; provider fan-out + background persistence | 400 validation, 429 rate-limit, 500 internal | Да: Search |
| `app/api/discovery/hot/route.ts` | Горячая лента: charts с fallback на local trending | `GET /api/discovery/hot` | Нет обязательных params | `{success,results}` | Apple charts, `dedupe`, Prisma playHistory/releaseItem, Redis, optional upsert | Hot page | Redis + PostgreSQL | Async + fallback ветка | 500 internal + log warning | Да: Discovery |
| `app/api/discovery/new/route.ts` | New releases лента | `GET /api/discovery/new` | Нет обязательных params | `{success,results}` | Spotify, Apple, `dedupe`, `releaseStore`, Redis | New page | Redis + PostgreSQL async upsert | Async | 500 internal | Да: Discovery |
| `app/api/discovery/charts/route.ts` | Charts лента | `GET /api/discovery/charts` | Нет обязательных params | `{success,results}` | Apple charts, `dedupe`, `releaseStore`, Redis | Charts page | Redis + PostgreSQL async upsert | Async | `{success:false,message:"NOT_AVAILABLE"}` | Да: Discovery |
| `app/api/discovery/for-you/route.ts` | Персональные рекомендации по likes/history | `GET /api/discovery/for-you` | Session user | `{success,results}`/`COLD_START` | `auth`, Prisma likes/history, Spotify/Apple search, `dedupe`, Redis | For-you page | Redis + PostgreSQL reads | Async | 401 unauthorized, 500 internal | Да: Discovery/Auth |
| `app/api/likes/route.ts` | CRUD likes (idempotent upsert/delete) | `GET/POST/DELETE /api/likes` | Session + `releaseItemId` | List/like/deleted flags | `auth`, Prisma, Zod | LikeButton, potential likes views | PostgreSQL (`Like`, `ReleaseItem`) | Async | 401/400/404/500 | Да: Likes |
| `app/api/playhistory/route.ts` | Чтение и запись истории прослушиваний | `GET/POST /api/playhistory` | Session + `releaseItemId` | History list / created record | `auth`, Prisma, Zod | `usePlayerStore.recordPlayHistory` | PostgreSQL (`PlayHistory`) | Async | 401/400/500 | Да: Playback |
| `app/api/playlists/route.ts` | Список и создание плейлистов | `GET/POST /api/playlists` | Session + `name,description` | List / created playlist | `auth`, Prisma, Zod | PlaylistMenu | PostgreSQL (`Playlist`) | Async | 401/400/500 | Да: Playlists |
| `app/api/playlists/[id]/route.ts` | Обновление/удаление плейлиста с проверкой владельца | `PATCH/DELETE /api/playlists/:id` | Session + path `id` + payload | Updated/deleted flag | `auth`, Prisma, Zod | Playlist management UIs | PostgreSQL (`Playlist`) | Async | 401/404/400/500 | Да: Playlists |
| `app/api/playlists/[id]/tracks/route.ts` | Список/добавление/удаление треков в плейлисте | `GET/POST/DELETE /api/playlists/:id/tracks` | Session + path `id` + `releaseItemId` | Tracks / track add / deleted flag | `auth`, Prisma, Zod | PlaylistMenu | PostgreSQL (`PlaylistTrack`, `ReleaseItem`) | Async | 401/404/400/500 | Да: Playlists |
| `app/api/auth/[...nextauth]/route.ts` | NextAuth handler endpoints | `GET/POST /api/auth/*` | NextAuth protocol params | NextAuth JSON/cookies/session | `lib/auth` | NextAuth client, middleware/session retrieval | PostgreSQL (via adapter), JWT cookies | Async | Controlled by NextAuth | Да: Auth |
| `app/api/auth/register/route.ts` | Регистрация по email/password | `POST /api/auth/register` | `email,password,name` | `REGISTRATION_SUCCESS`/`SAFE_UX_REGISTRATION` | Prisma, bcrypt, Zod | Register page | PostgreSQL (`User`) | Async | 400/500 | Да: Auth |
| `app/api/auth/telegram/route.ts` | Telegram hash verification + user create/find | `POST /api/auth/telegram` | Telegram payload (`hash`, user fields) | `{success,user}` | Prisma, crypto, env token | TelegramLoginWidget | PostgreSQL (`User`) | Async | 401/500 | Да: Auth |
| `app/api/user/language/route.ts` | Обновление preferredLanguage пользователя | `POST /api/user/language` | Session email + `locale` | `{success:true}` | `auth`, Prisma, Zod | LanguageSwitcher | PostgreSQL (`User.preferredLanguage`) | Async | 401/400/500 | Да: Locale |
| `app/api/health/route.ts` | Healthcheck DB/Redis + latency metrics | `GET /api/health` | Нет | `{status,services{db,redis}}` | Prisma, Redis, telemetry logger | Ops checks, runtime tests | PostgreSQL ping + Redis ping | Async | 503 degraded | Да: Ops |
| `app/api/yandex/check/route.ts` | Ручная/контролируемая проверка доступности Yandex track IDs | `POST /api/yandex/check` | `trackIds[]` + signature header | `{success,mode,results}` | `yandexSafe`, `rateLimit`, Zod | Admin/manual clients | PostgreSQL (cache table), optional network + Redis rate limit | Async loop | 403/400/429/500 | Да: Yandex safety |
| `app/api/cron/yandex-queue/route.ts` | Cron endpoint обработки очереди availability | `GET /api/cron/yandex-queue` | Optional `Authorization: Bearer CRON_SECRET` | `{success,message}` | `processAvailabilityQueue` | Scheduler (Vercel cron/manual) | Redis queue + PostgreSQL upsert | Async batch | 401/500 | Да: Yandex worker |

### 2.5 Domain/Service Layer (`lib/*`)

| Module | Role | Entrypoint | Input | Output | Depends on | Called by | State/Storage touched | Sync/Async behavior | Error behavior | In critical user flow |
|---|---|---|---|---|---|---|---|---|---|---|
| `lib/auth.ts` | Конфигурация NextAuth (Google + Credentials + Telegram bypass), session helpers | `authOptions`, `getServerSession` | Auth payloads, credentials, tokens | Session/JWT mapping | Prisma adapter, bcrypt, env secrets | API routes, pages, middleware session checks | PostgreSQL auth tables via adapter | Async callbacks/authorize | Throws invalid credentials errors | Да: Auth |
| `lib/rateLimit.ts` | Централизованный rate-limit helper для API | `checkRateLimit`, `rateLimitResponse`, `getIpIdentifier` | Request + identifier | boolean/429 response | `rate-limiter-flexible`, Redis | Search route, yandex check route | Redis keys `ratelimit_api:*` | Async consume | Returns false on limiter reject | Да: Search/Safety |
| `lib/redis.ts` | Singleton Redis client | `redis` export | `REDIS_URL` | ioredis instance | `ioredis`, env | Many API/services | Redis server | Async IO | Connection-level errors bubbling up | Да: Multiple flows |
| `lib/prisma.ts` | Singleton Prisma client | `prisma` export | `DATABASE_URL` | PrismaClient | `@prisma/client` | API routes, services | PostgreSQL | Async DB IO | DB errors bubbling up | Да: Multiple flows |
| `lib/releaseStore.ts` | Upsert unified release item + merge log batch write | `upsertReleaseItem`, `logMergeDecisions` | `UnifiedReleaseItem`, merge logs | releaseItemId / inserted logs | Prisma | Search/discovery routes | PostgreSQL (`ReleaseItem`, `ReleaseSourceVariant`, `ReleaseMergeLog`) | Async transaction + createMany | Throws Prisma errors to caller catch | Да: Search/Discovery persistence |
| `lib/pipeline/normalize.ts` | Канонизация названий/артистов/тегов варианта | `normalizeEntity` | raw title/artist/album | canonical fields + `variantTags` | Internal regex rules | `dedupe` + unit tests | Нет | Sync compute | N/A | Да: Search/Discovery |
| `lib/pipeline/scoring.ts` | Fuzzy merge scoring + penalties | `calculateSimilarity`, `computeMergeScore` | canonical pairs + tags | score breakdown/confidence | `fast-fuzzy` | `dedupe` + unit tests | Нет | Sync compute | N/A | Да: Search/Discovery |
| `lib/pipeline/dedupe.ts` | Кластеризация вариантов в unified items + merge decisions | `deduplicateVariants` | provider variants | `{items,logs}` | `normalize`, `scoring` | Search/discovery routes, tests | Нет | Sync compute | N/A | Да: Search/Discovery |
| `lib/integrations/spotify.ts` | Spotify auth token + search tracks/albums | `searchTracks`, `searchAlbums` | query, limit | normalized variants | Spotify APIs, env credentials | Search route, for-you/new routes | In-memory token cache | Async fetch | Throws on auth/search failure | Да: Search/Discovery |
| `lib/integrations/apple.ts` | Apple search tracks/albums + charts | `searchTracks`, `searchAlbums`, `getAppleCharts` | query/storefront/limit | normalized variants | Apple Music API, env token | Search/discovery/for-you | Нет local state | Async fetch | Throws on non-OK responses | Да: Search/Discovery |
| `lib/integrations/youtube.ts` | YouTube search + duration enrichment + quota/cache guard | `searchYouTubeVideos` | query, limit | normalized variants | YouTube API key, Redis cache/quota counters | Search route | Redis (`yt_search_*`, quota keys) | Async fetch multi-step | Degrades to `[]` on quota/errors | Да: Search |
| `lib/integrations/yandex.ts` | Yandex search + availability check + queue push helper | `searchTracks`, `isTrackAvailable`, `queueAvailabilityCheck` | query/trackId | normalized variants, boolean | Yandex endpoints, Redis | Search route (search), worker/safe layer | Redis (`ya_avail_*`, `ya_avail_queue`) | Async fetch | Returns safe fallback `[]/false` on errors | Да: Search/Safety |
| `lib/integrations/yandexSafe.ts` | Safe-mode policy engine для Yandex availability | `checkPresenceSafe`, `validateRuleSignature`, mode enum | trackId, forceNetwork, signature token | `YandexPresenceResult` | Prisma cache table, optional dynamic import of yandex integration, env | Search route, yandex check route | PostgreSQL (`YandexPresenceCache`) | Async with mode-branching | Returns cached/off fallback on errors | Да: Search/Safety |
| `lib/integrations/yandex-worker.ts` | Обработчик Redis queue availability -> DB upsert | `processAvailabilityQueue` | queue items from Redis | processed count | Redis, `isTrackAvailable`, Prisma | Cron route | Redis set pop + PostgreSQL upsert | Async batch loop | Requeue on failure | Да: Yandex worker |
| `lib/telemetry/errors.ts` | API error codes + AppError class | enums/classes | error code/message/status/details | typed error object | N/A | Search route, potential other APIs | Нет | Sync | N/A | Да: Observability |
| `lib/telemetry/logger.ts` | Structured JSON logger + simple metrics helper | `logger` instance methods | message/context/error | console JSON logs | `ApiErrorCode` type | Search, health, others | Log stream (stdout/stderr) | Sync call boundary | N/A | Да: Observability |

### 2.6 Cross-cutting (`middleware`, `i18n`, `messages`)

| Module | Role | Entrypoint | Input | Output | Depends on | Called by | State/Storage touched | Sync/Async behavior | Error behavior | In critical user flow |
|---|---|---|---|---|---|---|---|---|---|---|
| `middleware.ts` | Intl routing + auth protection for selected paths | Next.js middleware | request path/cookies/token | redirect/next response | `withAuth`, `next-intl/middleware`, routing config | Next.js edge runtime | Session token cookies | Mostly sync wrappers | Unauthorized redirect to `/login` | Да: Auth/Locale |
| `i18n/routing.ts` | Locale registry + locale-aware navigation helpers | module import | locales/default locale | `Link`, `useRouter`, etc | `next-intl` | Pages/components/middleware | Нет | Sync | N/A | Да: Locale |
| `i18n/request.ts` | Server-side message loader by locale | next-intl request config | request locale | messages json + resolved locale | `i18n/routing`, `messages/*.json` | Next-intl plugin/runtime | Нет | Async import | fallback to default locale | Да: Locale |
| `messages/en.json` | EN translations | message lookup | translation key | localized text | N/A | next-intl provider | Нет | Sync | Missing key handled by next-intl behavior | Да: Locale |
| `messages/ru.json` | RU translations | message lookup | translation key | localized text | N/A | next-intl provider | Нет | Sync | Missing key handled by next-intl behavior | Да: Locale |

### 2.7 Data Access & Schema (`prisma/*`)

| Module | Role | Entrypoint | Input | Output | Depends on | Called by | State/Storage touched | Sync/Async behavior | Error behavior | In critical user flow |
|---|---|---|---|---|---|---|---|---|---|---|
| `prisma/schema.prisma` | Основная модель БД (Auth + Release domain + social actions + merge log + yandex cache) | Prisma generate/migrate | schema DSL | SQL migrations/client types | Prisma | All DB routes/services | PostgreSQL schema | N/A (definition) | Migration/runtime DB errors if mismatch | Да: Multiple flows |
| `prisma/migrations/20260304164258_init/migration.sql` | Инициализация схемы | `prisma migrate` | schema diff | DB objects | Prisma engine | Deployment scripts | PostgreSQL DDL | Async migration | Migration fail on conflicts | Да |
| `prisma/migrations/20260304165410_add_password/migration.sql` | Добавление password в user | `prisma migrate` | schema diff | updated schema | Prisma engine | Deployment scripts | PostgreSQL DDL | Async migration | Migration fail on conflicts | Да: Auth |
| `prisma/migrations/20260304170300_add_preferred_language/migration.sql` | Добавление preferredLanguage | `prisma migrate` | schema diff | updated schema | Prisma engine | Deployment scripts | PostgreSQL DDL | Async migration | Migration fail on conflicts | Да: Locale |
| `prisma/migrations/migration_lock.toml` | Prisma migration lock metadata | Prisma tooling | N/A | Lock metadata | Prisma | Migration pipeline | Filesystem metadata | Sync | N/A | Нет |

### 2.8 Infra/Quality/Tooling

| Module | Role | Entrypoint | Input | Output | Depends on | Called by | State/Storage touched | Sync/Async behavior | Error behavior | In critical user flow |
|---|---|---|---|---|---|---|---|---|---|---|
| `package.json` | Scripts/dependencies manifest | npm scripts | CLI args/env | dev/build/test commands | npm ecosystem | Developers/CI | node_modules, runtime | Async command runs | script exit codes | Косвенно |
| `package-lock.json` | Lockfile зависимостей npm | `npm ci/install` | dependency graph | reproducible installs | npm | CI/dev | `node_modules` resolution | Sync/async install phase | install failures on conflicts | Косвенно |
| `next-env.d.ts` | Автогенерируемые типы Next.js для TypeScript | TS compiler include | N/A | Type declarations for Next | Next.js | TypeScript compiler | None | Sync | compile issues if missing | Косвенно |
| `next.config.ts` | Next config + next-intl plugin wiring | Next startup/build | config object | framework behavior | `next-intl/plugin` | Next runtime | Build/runtime config | Sync | Build errors on bad config | Косвенно |
| `tsconfig.json` | TS compiler config | tsc/next build | TS sources | typecheck semantics | TypeScript | CI/dev tools | None | Sync | compile errors | Косвенно |
| `eslint.config.mjs` | Lint ruleset | `npm run lint` | source files | lint diagnostics | eslint-config-next | Developers/CI | None | Sync | non-zero lint exit | Косвенно |
| `postcss.config.mjs` | Tailwind PostCSS plugin config | build | css pipeline | transformed CSS | tailwind plugin | Next build | build artifacts | Sync | build fail if invalid | Косвенно |
| `Dockerfile` | Multi-stage container build | docker build | source + env args | runtime image | Node alpine, npm, prisma, next | Deploy pipeline | image layers | Async build steps | build fail on install/build | Косвенно |
| `docker-compose.yml` | Local infra stack (Postgres+Redis) | docker compose up | compose env | local services | Docker images | Developers/tests | DB/Redis volumes | Async services | container startup failures | Косвенно |
| `docker-compose.prod.yml` | Prod-like stack with web+db+redis+healthchecks | docker compose up | env/secrets | running app stack | Dockerfile, postgres/redis images | Deploy/local prod simulation | Volumes + network | Async services | healthcheck/startup failures | Косвенно |
| `jest.config.js` | Unit test config | `npm test` | test files | jest run | ts-jest | CI/dev | test output | Async run | failing tests exit non-zero | Косвенно |
| `playwright.config.ts` | E2E config + webServer boot | `npm run test:e2e` | e2e tests | html report | Playwright + build/start scripts | CI/dev | `.next`, reports | Async run | failing tests exit non-zero | Косвенно |
| `__tests__/normalize.test.ts` | Unit coverage normalize step | jest | normalize inputs | pass/fail assertions | normalize module | Jest | none | Sync assertions | test failures | Да: Search/Discovery quality gate |
| `__tests__/scoring.test.ts` | Unit coverage scoring thresholds/penalties | jest | scoring inputs | pass/fail assertions | scoring module | Jest | none | Sync assertions | test failures | Да: Search/Discovery quality gate |
| `__tests__/dedupe.test.ts` | Unit coverage dedupe grouping/cover priority | jest | variant arrays | pass/fail assertions | dedupe module | Jest | none | Sync assertions | test failures | Да: Search/Discovery quality gate |
| `e2e/example.spec.ts` | Базовые smoke E2E (title/login) | Playwright | browser actions | e2e assertions | running app | Playwright | none | Async browser flow | test failures | Частично (Auth UI availability) |
| `test-runtime.ts` | Расширенный runtime probing script (health/search/auth flows + failure simulation) | `ts-node`/node run | running server + infra | console report | Prisma, Redis, fetch, child_process | Developers (manual) | PostgreSQL, Redis, docker commands | Async long-running | throws/process exit | Да: ops/runtime diagnostics |
| `test-load.js` | Нагрузочный скрипт `/api/search` | node run | concurrent users/queries | latency and success metrics | fetch, perf hooks | Developers (manual) | API rate-limit counters | Async concurrent | logs failures only | Да: search performance diagnostics |

## 3) Пошаговые сценарии работы сервиса (порядок задач)

### 3.1 Search Flow (`/api/search`)

1. Пользователь отправляет форму на `app/[locale]/search/page.tsx`.
2. Страница вызывает `GET /api/search` с `q/types/sources`.
3. `app/api/search/route.ts` получает сессию (`getServerSession`), строит rate-limit key (`user_*` или `ip_*`).
4. `lib/rateLimit.ts` проверяет лимит в Redis.
5. Роут валидирует query через Zod.
6. Роут ищет response cache в Redis (`search:v1:*`).
7. При cache-miss роут параллельно вызывает адаптеры:
   `lib/integrations/spotify.ts`, `apple.ts`, `youtube.ts`, `yandex.ts`.
8. Все варианты объединяются и проходят `lib/pipeline/dedupe.ts`
   (внутри используются `normalize.ts` и `scoring.ts`).
9. Для Yandex вариантов выполняется `checkPresenceSafe` из `lib/integrations/yandexSafe.ts`.
10. Роут формирует финальный JSON, кэширует его в Redis (`setex 600`), возвращает клиенту.
11. В фоне (fire-and-forget) запускаются:
    `upsertReleaseItem` и `logMergeDecisions` -> PostgreSQL.

Критичные async side-effects:
1. Redis cache read/write.
2. Background Prisma persistence.
3. В `youtube` интеграции отдельный quota/cache механизм.

### 3.2 Discovery Flow (`/api/discovery/*`)

Общий паттерн:
1. SSR-страницы (`hot/new/charts/for-you`) делают server fetch к своему discovery endpoint.
2. Endpoint проверяет Redis cache.
3. При cache-miss собирает данные у провайдеров или локального fallback.
4. Прогоняет `deduplicateVariants`.
5. Возвращает JSON; часть роутов делает async upsert в Postgres.

Ветки:
1. `hot`:
   сначала Apple charts; при ошибке/пустом результате fallback к локальному trending по `PlayHistory`.
2. `new`:
   Spotify (`tag:new`) + Apple (`new release`) -> dedupe -> cache.
3. `charts`:
   Apple charts -> dedupe -> cache -> async upsert.
4. `for-you`:
   требует session; строит top artists из likes/history, ищет новые релизы по артистам, исключает уже liked canonical titles, кеширует.

### 3.3 Playback Flow (Unified UI player в текущем коде)

1. На карточке `ReleaseCard`:
   кнопка play вызывает `usePlayerStore.playItem(item)`.
2. На discovery page `PlayAllButton` вызывает `usePlayerStore.playQueue(items, 0)`.
3. `store/usePlayerStore.ts` выбирает active variant по приоритету:
   `spotify(embed)` -> `youtube(embed)` -> `yandex(embed)` -> `apple(previewUrl)` -> first variant.
4. Store обновляет queue/currentIndex/isPlaying и отправляет fire-and-forget `POST /api/playhistory`.
5. `GlobalPlayer` читает store и рендерит адаптер:
   `DIRECT_URL` -> `<audio>`;
   `youtube` -> `react-youtube`;
   иначе `embedUrl` -> `<iframe>`.
6. Кнопки next/prev вызывают соответствующие actions store.
7. При окончании трека (`onEnded`) вызывается `next`.

Важно:
1. В текущем `as-is` playback еще частично iframe/embed-based.
2. Серверного `/api/stream/resolve` в коде нет.

### 3.4 Likes/Playlists Flow

1. `LikeButton`:
   toggle -> `POST`/`DELETE /api/likes`.
2. API `/api/likes`:
   session check -> validate body -> upsert/delete в Prisma.
3. `PlaylistMenu`:
   при открытии `GET /api/playlists`;
   `Create & Add` -> `POST /api/playlists`, затем `POST /api/playlists/:id/tracks`;
   выбор плейлиста -> `POST /api/playlists/:id/tracks`.
4. Playlist APIs:
   session check + ownership check + CRUD в Prisma.

### 3.5 Auth Flow

1. Login page:
   `signIn("credentials")` с email/password.
2. NextAuth route (`/api/auth/[...nextauth]`) использует `lib/auth.ts`.
3. Credentials provider:
   ищет пользователя по email в Prisma, сравнивает bcrypt hash.
4. Telegram flow:
   widget -> `/api/auth/telegram` (hash verify + user find/create) -> `signIn("credentials", isTelegram=true)`.
5. JWT/session callbacks проставляют `session.user.id`.
6. `middleware.ts` защищает `/for-you`, `/likes`, `/playlists` (с учетом locale префикса).

### 3.6 Yandex Safety/Worker Flow

1. Search роут обогащает Yandex варианты через `checkPresenceSafe`.
2. `checkPresenceSafe`:
   сначала читает `YandexPresenceCache` в Postgres;
   затем применяет `YANDEX_SAFE_MODE`:
   `OFF/PASSIVE_FILTER` -> no network;
   `MANUAL` -> network только при force;
   `APPROVED` -> stub path;
   `EXPERIMENTAL` -> network via `isTrackAvailable`.
3. `/api/yandex/check`:
   rate-limit + optional rule signature + bulk checks.
4. `/api/cron/yandex-queue`:
   вызывает `processAvailabilityQueue` -> pop IDs из Redis set -> network check -> upsert в cache table -> requeue on fail.

### 3.7 Locale Flow

1. `middleware.ts` запускает `next-intl` middleware для не-API путей.
2. `app/[locale]/layout.tsx` делает `setRequestLocale` и `getMessages`.
3. `NextIntlClientProvider` раздает словари в клиент.
4. `LanguageSwitcher`:
   `POST /api/user/language` (persist preference) -> `router.replace` с новой locale.

## 4) Публичные API/типы: изменения

Изменения не вносились.  
Документ отражает только текущее поведение существующих API и типов.

## 5) Проверка полноты карты (по заявленным критериям)

1. Runtime-слои покрыты:
   `app/[locale]`, `app/api`, `components`, `lib`, `store`, `types`, `i18n`, `middleware`.
2. Каждый API route описан по:
   endpoint/methods/input/dependencies/storage/errors.
3. User-flows расписаны в полном ordered-chain:
   Search, Discovery, Playback, Likes/Playlists, Auth, Yandex safety, Locale.
4. Async side-effects отмечены:
   Redis cache, background Prisma persist, queue worker.
5. Fallback ветки отмечены:
   `hot` local trending fallback, Yandex safe modes, YouTube quota degradation.
6. Сопоставление с тестами:
   unit-покрытие есть для normalize/scoring/dedupe;
   e2e покрывает только базовый smoke;
   нет полноценного e2e/API regression покрытия для search/discovery/playlists/playback.

## 6) Assumptions and Defaults (примененные в документе)

1. Скоуп только `as-is` код.
2. Формат гибридный: слои + полные таблицы + сценарии.
3. Язык артефакта: русский.
4. `app/[locale]/page.tsx` помечена как неключевая для бизнес-потока.
5. Рекомендации по рефакторингу не добавлялись; зафиксировано только фактическое поведение.
