# Paperclip host configuration

Install the built plugin as a trusted system plugin. The native scheduler runs every five minutes. Administrators can also trigger the scheduled job manually for all selected companies; automatic retries are ignored. There are no plugin HTTP routes, tools, event handlers, comments or wakeups.

Use the [guided setup](pt-BR.md) in **each participating company**. The legacy advanced connection fragment below is explanatory only. Do not paste it over saved settings: it lacks group consent and leadership verification. The isolated connection does not require a saved secret.

```json
{
  "enabled": false,
  "dryRun": true,
  "baseUrl": "https://kanban.example.org",
  "token": { "type": "secret_ref", "secretId": "10000000-0000-4000-8000-000000000099", "version": "latest" },
  "companies": [
    { "companyId": "10000000-0000-4000-8000-000000000001", "tenant": "north", "mode": "observe" },
    { "companyId": "10000000-0000-4000-8000-000000000002", "tenant": "south", "mode": "bidirectional" }
  ]
}
```

Scheduled jobs have no company context. `companies.read` discovers visible company IDs for scoped config reads. Only the entry matching the configuration owner can run; adding another company here never authorizes it. You may repeat the map or include just the local entry. Keep tenant names unique and stable, lowercase ASCII letters/digits plus underscores or hyphens. Duplicate or contradictory routes stop discovery. Never reassign a tenant or repoint an existing mapping at another installation. All participants must trust each other and use the same dedicated `paperclip` board; tenants are routing labels, not board access controls.

Bind a company secret to `token` in each company, never a plaintext token. Use HTTPS (plain HTTP only on loopback). Hermes connections use the worker network directly. Restrict config edits and outbound access to trusted operators and the intended server.

Disabled until `enabled: true`. Inspect preview counts before setting `dryRun: false`; previews neither ensure the board nor persist state. Live `observe` (default) exports to Hermes but cannot create or edit Paperclip issues. `bidirectional` allows both. `off` skips the mapping. New issues are unassigned. Native issue writes may generate host activity records. State is scoped by company, board and tenant; only one sync runs per worker at once. Run one worker against the board. Discovery fails closed on unreadable config, repeated pages or excessive counts (10,000 companies, 50,000 issues per company). Only visible ordinary board issues are considered. Offset pagination is not an atomic snapshot; avoid bulk changes during initial sync.
