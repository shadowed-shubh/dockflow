# DockFlow

DockFlow is an open-source warehouse and fleet control tower. It combines warehouse inventory, shipment planning, barcode handling, and fleet visibility in one system. The project is being built in vertical slices; this repository currently covers inventory balances/transfers and the start of shipment planning.

This project is licensed under the [MIT License](LICENSE).

## Current features

- PostgreSQL-backed inventory balances and an immutable from/to transfer ledger.
- Fictional opening stock for one owner at Chakan, Ranjangaon, and Bhiwandi.
- Admin sign-in with JWTs, password hashing, and role checks.
- Idempotent inventory transfers with transactional balance updates and audit events.
- Shipment creation with SKU lines and an ordered list of intermediate route stops.
- Transactional reservation and pre-dispatch cancellation, which releases reserved quantities.
- React control tower for inventory, transfers, shipments, and route planning.

Route stops are currently part of the shipment plan. Arrival events, handling scans, dispatch, and receipt are not implemented yet. All seed records are fictional; do not use the development setup for real inventory or driver data.

## Requirements

- Node.js 22 or newer
- pnpm 10
- Docker Engine with the Docker Compose plugin

## Local setup

Copy the environment template and set a private admin password and a random JWT secret of at least 32 characters:

```sh
cp .env.example .env
openssl rand -base64 32
```

Paste the generated value into `JWT_SECRET` in `.env`, and replace `SEED_ADMIN_PASSWORD` with a password of at least 12 characters. Then start the database, install packages, create the schema, and load fictional data:

```sh
pnpm install
docker compose up -d db
pnpm db:migrate
pnpm db:seed
pnpm dev
```

Open <http://localhost:5173>. The API runs on port 3000. The local admin email is set by `SEED_ADMIN_EMAIL` in `.env`.

If `docker compose` is unavailable, install the Docker Compose plugin. As a temporary alternative, start PostgreSQL directly:

```sh
docker run -d --name dockflow-db --restart unless-stopped \
  -e POSTGRES_DB=dockflow \
  -e POSTGRES_USER=dockflow \
  -e POSTGRES_PASSWORD=dockflow \
  -p 5432:5432 \
  -v dockflow-db:/var/lib/postgresql/data \
  --health-cmd 'pg_isready -U dockflow -d dockflow' \
  --health-interval 5s --health-timeout 5s --health-retries 10 \
  postgres:17-alpine
```

After the first run, use `docker start dockflow-db` to start that container again. The local database credentials are for development only.

## Useful commands

```sh
pnpm dev           # Start API and web development servers
pnpm build         # Build both apps
pnpm db:migrate    # Apply pending database migrations
pnpm db:seed       # Insert fictional owner, sites, SKUs, and opening stock
```

Stop the app servers with Ctrl+C. Stop PostgreSQL with `docker compose stop db` when using Compose, or `docker stop dockflow-db` when using the direct Docker command. Database data lives in the `dockflow-db` volume and remains when the container stops.

## API overview

- `GET /health` — API and database health
- `POST /api/v1/auth/login` — sign in and receive a short-lived bearer token
- `GET /api/v1/inventory/balances` — balances by warehouse, SKU, and stock status
- `GET /api/v1/inventory/locations` — warehouse and external boundary locations
- `POST /api/v1/inventory/transfers` — authenticated stock transfer; requires `Idempotency-Key`
- `GET /api/v1/shipments` — authenticated shipment list and route manifests
- `POST /api/v1/shipments` — create a shipment; requires `Idempotency-Key`
- `POST /api/v1/shipments/:id/reserve` — reserve available sellable stock at the origin; requires `Idempotency-Key`
- `POST /api/v1/shipments/:id/cancel` — cancel a planned or allocated shipment and release reservations; requires `Idempotency-Key`

## Project layout

```text
apps/api/       Express API, PostgreSQL migrations, and seed script
apps/web/       React and Vite control tower
compose.yaml    Local PostgreSQL service
PDR.md          Product and architecture requirements
PROGRESS.md     Work log, verification status, and next steps
```

## Roadmap

Next: trip and vehicle assignment, handling tasks and barcode scans, then atomic dispatch and receipt. Later work includes simulated GPS, VMI alerts, and operational integration tests against PostgreSQL.
