# Antigravity

Antigravity is a market-aware music availability and discovery app with a unified stream resolver and single global player UX.

## Runtime

- Node.js: `>=22.0.0`
- npm: `>=10`

Use `.nvmrc`:

```bash
nvm use
```

## Local setup

1. Install dependencies:

```bash
npm ci
```

2. Create local environment file:

```bash
cp .env.example .env.local
```

3. Start infra (PostgreSQL + Redis):

```bash
docker compose up -d db redis
```

4. Apply Prisma migrations:

```bash
npx prisma migrate deploy
```

5. Run app:

```bash
npm run dev
```

6. Validate runtime health:

```bash
curl -s http://localhost:3000/api/health | jq
npm run env:doctor
```

If `status` is `degraded`, check missing keys under `services.catalogPrimaryProviders.providers`.

For `docker-compose.prod.yml`, use `WEB_DATABASE_URL` / `WEB_REDIS_URL` to override container DSNs safely (without reusing host `DATABASE_URL` / `REDIS_URL`).

## Quality gates

```bash
npm run lint
npm run typecheck
npm test
npm run build
```

## Architecture highlights

- Catalog adapters: Spotify, Apple Music, YouTube, Yandex
- Stream donor chain: YouTube -> VK -> Telegram -> SoundCloud
- Market-aware availability matrix and missing-in-home discovery feeds
- Unified playback through `/api/stream/resolve` only (no iframe/embed playback in player engine)

## Operations

- Runbook: `docs/runbook.md`
- Zero-to-live guide: `docs/zero-to-live.md`
