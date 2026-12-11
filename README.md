# DockFlow

DockFlow is a warehouse and fleet control tower for tracking inventory across sites and planning shipments. It provides a PostgreSQL-backed inventory ledger, shipment reservations, ordered route planning, and truck/driver trip assignment, with a React control tower UI.

## Start locally

Requirements: Node.js 22+, pnpm 10+, Docker Engine, and the Docker Compose plugin.

```sh
cp .env.example .env
openssl rand -base64 32
```

Put the generated value in `JWT_SECRET` in `.env`, and set a private `SEED_ADMIN_PASSWORD` of at least 12 characters. Then run:

```sh
pnpm install
docker compose up -d db
pnpm db:migrate
pnpm db:seed
pnpm dev
```

Open <http://localhost:5173>. The API runs at <http://localhost:3000>. The database is fictional development data. Press Ctrl+C to stop the app servers; use `docker compose stop db` to stop PostgreSQL while preserving its data.

## Technology

| Area | Technologies |
|---|---|
| API | Node.js, TypeScript, Express, Zod |
| Data | PostgreSQL, `pg`, `node-pg-migrate` |
| Web | React, TypeScript, Vite |
| Security | JWT, bcryptjs, Helmet, rate limiting |
| Workspace and local database | pnpm workspaces, Docker Compose |
