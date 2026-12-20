---
name: prod-db
description: Connect to, query, or troubleshoot the production PostgreSQL database (speis-db) over the Coolify WireGuard VPN. Use when inspecting production data, debugging production DB issues, or checking the WireGuard DB proxy.
---

# Production database access (`speis-db`)

The production PostgreSQL database (`speis-db`, Coolify UUID
`47hcxyefv933hdm1ghlx2juf`) stays private (`is_public: false`) on the `coolify`
Docker network. Never enable `is_public: true` on `speis-db`.

## How the tunnel works

The Coolify `wireguard-vpn` service (`awgfb6nvw7giy5mr0rqniodi`,
`https://vpn.jsorial.com`) is attached to the `coolify` Docker network and runs
a Node TCP forwarder bound exclusively to the `wg0` interface:

```text
WireGuard client -> 10.8.0.1:5432 (wg0 inside wg-easy) -> 47hcxyefv933hdm1ghlx2juf:5432
```

Because it resolves `47hcxyefv933hdm1ghlx2juf` via Docker DNS per connection,
it survives `speis-db` restarts without manual IP updates.

## Connect

1. Connect to the WireGuard VPN (`vpn.jsorial.com`) on your machine.
2. Run:

```sh
mise run db:prod
```

`mise run db:prod` checks TCP reachability to `10.8.0.1:5432` and opens `psql`
as `speis` on database `speis`. Set `PROD_DATABASE_URL` in `.env` (or the
environment) to skip the password prompt. Override `PROD_DB_HOST`,
`PROD_DB_PORT`, `PROD_DB_USER`, or `PROD_DB_NAME` only if needed.

## Safety rules

- Default to read-only inspection (`psql` with `BEGIN READ ONLY;` or `SELECT`
  queries).
- Never run `DELETE`, `UPDATE`, `TRUNCATE`, `DROP`, `ALTER`, or schema changes
  against production without explicit user confirmation.
- Never print or commit `PROD_DATABASE_URL` or database credentials.

## Troubleshoot with Coolify MCP

If `10.8.0.1:5432` is unreachable while the WireGuard VPN is active:

1. Check `get_service` (`uuid: "awgfb6nvw7giy5mr0rqniodi"`) and confirm
   `status` is `running:healthy` and `coolify` is listed under `networks`.
2. Check `get_logs` (`resource: "service"`, `uuid: "awgfb6nvw7giy5mr0rqniodi"`)
   for:
   - `speis-db proxy listening on 10.8.0.1:5432 -> 47hcxyefv933hdm1ghlx2juf:5432`
   - `speis-db resolved to <ip>`
3. Check `get_database` (`uuid: "47hcxyefv933hdm1ghlx2juf"`) to confirm
   `status` is `running:healthy` and `is_public` is `false`.
