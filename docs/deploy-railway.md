# Deploying on Railway

Textwin runs as one Railway service next to a Postgres database. On the free
plan (one volume), Textwin can share an existing Postgres service in its own
database.

1. **New → GitHub Repo → this repository.** Railway builds the `Dockerfile`.
2. Database:
   - Sharing an existing Postgres: open it, connect (Data tab or `psql`) and run
     `CREATE DATABASE textwin;`. Set Textwin's `DATABASE_URL` to that service's
     URL with `/textwin` as the database name, for example
     `postgresql://${{Postgres.PGUSER}}:${{Postgres.PGPASSWORD}}@${{Postgres.RAILWAY_PRIVATE_DOMAIN}}:5432/textwin`.
   - Or add a new Postgres service and use `${{Postgres.DATABASE_URL}}`.
3. Variables: `TEXTWIN_SECRET` (`openssl rand -base64 48`; keep a copy
   somewhere safe), `ADMIN_PASSWORD`, `TIMEZONE` (for example
   `America/New_York`).
4. **Settings → Networking → Generate Domain.** `PUBLIC_URL` is taken from it
   automatically; set `PUBLIC_URL` yourself if you use a custom domain.
5. Deploy, open `/admin`, and follow [lms-setup.md](lms-setup.md).

Migrations run on start. Back the database up before real students use it.
