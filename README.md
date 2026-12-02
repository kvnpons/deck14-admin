# Deck14 Admin

NestJS MVC app for managing events, liquidation (income/expense/loans/petty cash), and a menu catalogue. Server-rendered with Handlebars, Postgres via Prisma, JWT auth in an httpOnly cookie, Dockerized, and ready for Railway.

## Stack

- NestJS 10 + TypeScript
- Handlebars (`hbs`) for server-rendered views
- PostgreSQL + Prisma
- JWT cookie auth (database users, scrypt-hashed passwords)
- PDFKit for menu PDF export
- Docker + Railway

## Features

- **Auth** — users stored in the `User` table; `npm run prisma:seed` creates `kevin` and `pauljohn` (if missing) with the default password
- **Dashboard** — top 10 pending bookings (by event date asc), main fund / income / expense / loans / petty cash, per-event earnings
- **Events** — admin CRUD plus a public Step 1 booking-request form at `/book` (no auth)
- **Liquidation** — record `INCOME` / `EXPENSE` (tied to an event) `LOAN` (tied to an employee name), `PETTY_CASH_ASSIGN` (fund assigned to a user) and `PETTY_CASH_EXPENSE` (spent by a user from their fund) and `WITHDRAWAL` (central fund paid out to a user)
- **Menu catalogue** — CRUD across categories (Cocktail, Cocktail Shooter, Beer, Hard Drink, Add-on); export to PDF

## Routes

| Path | Auth | Purpose |
| --- | --- | --- |
| `GET /` | yes | Dashboard |
| `GET /auth/login` `POST /auth/login` `GET /auth/logout` | public | Sign in / out |
| `GET /events` | yes | List events (filter by status) |
| `GET /events/new` `POST /events` | yes | Create event |
| `GET /events/:id` `GET /events/:id/edit` `POST /events/:id` `POST /events/:id/delete` | yes | Show / edit / delete |
| `GET /book` `POST /book` `GET /book/thanks` | **public** | Public Step 1 booking-request form |
| `GET /liquidation` `GET /liquidation/new` `POST /liquidation` `POST /liquidation/:id/delete` | yes | Transactions + employee ledger |
| `GET /menu` `GET /menu/new` `POST /menu` `GET /menu/:id/edit` `POST /menu/:id` `POST /menu/:id/delete` | yes | Menu CRUD |
| `GET /menu/export.pdf` | yes | PDF export |
| `GET /healthz` | public | Health check (used by Railway) |

## Local development

```bash
cp .env.example .env
# edit .env: set JWT_SECRET, SESSION_SECRET

npm install
docker compose up -d db        # or run your own postgres
npm run prisma:migrate         # creates schema
npm run prisma:seed            # seeds users (kevin, pauljohn) + optional sample menu items
npm run start:dev
```

Open <http://localhost:3000> and sign in as `kevin` or `pauljohn` (see `prisma/seed.ts` for the default password).

## Run everything in Docker

```bash
docker compose up --build
```

App on `:3000`, Postgres on `:5432`, pgweb (DB browser, auto-connected to Postgres) on `:8081` (override with `PGWEB_PORT`). pgweb has no auth — keep it local/dev only. Migrations run automatically on boot (`prisma migrate deploy`).

## Deploy to Railway

1. Push this repo to GitHub.
2. In Railway, create a new project → **Deploy from GitHub repo**, pick this repo.
3. Add a **Postgres** plugin. Railway will set `DATABASE_URL` automatically.
4. Set the following service variables:
   - `JWT_SECRET` (long random string)
   - `JWT_EXPIRES_IN` (e.g. `12h`)
   - `SESSION_SECRET` (long random string)
   - `NODE_ENV=production`
5. `railway.json` is already configured — Railway will build the Dockerfile, run `prisma migrate deploy`, and start the server. Health check path is `/healthz`.

## Project layout

```
src/
  main.ts                 // hbs / session / flash / cookie wiring
  app.module.ts           // global JwtModule + middleware + guard
  health.controller.ts
  prisma/                 // PrismaService
  common/
    decorators/           // @Public(), @CurrentUser()
    guards/               // JwtAuthGuard (global)
    filters/              // AuthExceptionFilter — redirects unauth'd users to /auth/login
    middleware/           // JwtAuthMiddleware (reads cookie), ViewLocalsMiddleware
  auth/                   // login against User table
  dashboard/              // dashboard aggregates
  events/                 // admin CRUD + public booking form
  liquidation/            // transactions + employee ledger
  menu/                   // menu CRUD + PDFKit export
views/
  partials/               // head, nav, flash, footer
  auth/  dashboard/  events/  liquidation/  menu/  errors/
public/css/style.css      // served at /static/css/style.css
prisma/
  schema.prisma           // Event, Transaction, MenuItem + enums
  seed.ts                 // users + sample menu items
```

## Notes

- All authenticated routes are protected by a global guard. Mark public routes with `@Public()`.
- Flash messages use `express-session` + `connect-flash`, surfaced via `ViewLocalsMiddleware` as `flashSuccess` / `flashError`.
- The cookie is `httpOnly` + `sameSite=lax` and `secure` only in production.
- **Central fund** = `INCOME − EXPENSE − LOAN − PETTY_CASH_ASSIGN − WITHDRAWAL` (money not assigned to anyone). A user's **petty cash fund** = their `PETTY_CASH_ASSIGN − PETTY_CASH_EXPENSE`. Both are all-time balances on the dashboard; petty cash expenses don't touch the central fund (it already left on assignment) and are not tied to an event.
- The old `PETTY_CASH` type is legacy: rows whose employee name matched a username were migrated to `PETTY_CASH_ASSIGN`; any others remain as history and still reduce the central fund.
