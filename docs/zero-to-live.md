# Zero-to-Live (Docker)

This guide starts a working stack (web + PostgreSQL + Redis) and verifies music search health.

## 1) Prepare env

```bash
cp .env.example .env.local
```

Fill at least:
- `NEXTAUTH_SECRET`
- `SPOTIFY_CLIENT_ID`
- `SPOTIFY_CLIENT_SECRET`
- `YOUTUBE_API_KEY`

Optional:
- `APPLE_MUSIC_DEV_TOKEN` (or `APPLE_MUSIC_DEVELOPER_TOKEN`)

## 2) Build and start

```bash
docker compose -f docker-compose.prod.yml up -d --build
```

## 3) Run environment doctor

From host (if port 3000 is reachable):

```bash
npm run env:doctor
```

From inside the web container:

```bash
docker compose -f docker-compose.prod.yml exec -T web node scripts/env-doctor.mjs
```

## 4) Verify search path

```bash
docker compose -f docker-compose.prod.yml exec -T web node -e "fetch('http://localhost:3000/api/search?q=linkin%20park&homeMarket=RU&compareMarkets=US,GB,DE').then(async r=>{console.log(r.status); console.log((await r.text()).slice(0,1000));})"
```

Expected:
- status `200`
- response contains `"success":true`
- non-empty `results`

## 5) Common failures

- DB unreachable in container:
  - ensure compose uses `WEB_DATABASE_URL` (not host `DATABASE_URL`)
  - correct default is `postgresql://antigravity_user:antigravity_supersecret@postgres_prod:5432/antigravity_prod`
- Spotify degraded:
  - check `SPOTIFY_CLIENT_ID` / `SPOTIFY_CLIENT_SECRET`
  - if doctor says `SPOTIFY_APP_OWNER_PREMIUM_REQUIRED`, update Spotify app/account configuration
- Apple missing:
  - set `APPLE_MUSIC_DEV_TOKEN` (or alias key)
