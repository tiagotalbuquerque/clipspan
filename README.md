# Clipspan

**0.3.0 — local build, not published.** [Install the connector and sign in](docs/operator-switch.md) · [Reproduce the checks](docs/sign-in-lab.md). This workflow requires a host companion, authenticated Hermes web dashboard and Paperclip instance administrator. It does not grant task sync. Do not use the legacy installer below for this workflow.

## Historical instructions for 0.2.1 only

A community-built **Paperclip system plugin** for Hermes Kanban. One dedicated **Paperclip** board, one filterable tenant per participating organization. No changes to your default board. No separate sync daemon or Hermes plugin. Clipville is optional.

[Download v0.2.1 (prerelease)](https://github.com/tiagotalbuquerque/clipspan/releases/tag/v0.2.1) · [Roteiro de teste](docs/primeiros-passos.md) · [Português](docs/pt-BR.md) · [Hermes connection](docs/hermes.md) · [Configuration](docs/paperclip.md) · [Security](SECURITY.md)

> **Preview release.** Not a first-party integration. Uses Paperclip's plugin SDK and the authenticated Hermes dashboard Kanban API, not the OpenAI-compatible endpoint. The latter does not supply these Kanban routes. Verify that the dashboard serves the same board as your Hermes client. The dashboard CLI is deprecated. Do not expose it publicly.

## Install the prebuilt package

**Linux sandbox only.** Test one-way monitoring with a company whose active leader already uses a dedicated non-default Hermes gateway profile. A server operator must start [the isolated group dashboard](docs/pt-BR.md#painel-novo-sem-copiar-chaves) and [profile verification](docs/leadership.md#pareamento-local-incluído-experimental-linux) under the trusted worker account. Renew manually within an hour. Browser sign-in does not authorize the worker. Profile creation and leadership transfer are unavailable. Docker, the user's Desktop, model execution and full two-way sync are not validated here. Do not upgrade a live installation.

On the **test Paperclip server**, download the `.tgz`, `install.py` and `SHA256SUMS` from the same GitHub release. Review the installer and package, then run in a short, private, fresh directory with Python 3.12+:

```sh
sha256sum -c SHA256SUMS && python3 install.py paperclip-plugin-clipspan-0.2.1.tgz
```

Check that the CLI targets the disposable instance and authenticate as instance admin first. Use Node 24.11+ and Paperclip 2026.1221.0. No runtime npm install. Keep `clipspan-0.2.1/package` in place. Protect the code and allow private writes only to `.clipspan` inside it. Do not paste the GitHub URL into the npm field.

## Set up one company at a time

1. Read the [trust boundary](SECURITY.md) and [Hermes requirements](docs/hermes.md). Reserve `paperclip` exclusively for this connector. Never attach an existing work board. People with board access can see every tenant.
2. Check [development prerequisites](docs/leadership.md#limite-da-plataforma) first. An instance admin must prepare the organization’s Hermes connection and group visibility. Open **Clipspan**, choose the organization, save the group with sync off and verify leadership before choosing direction. Only an instance admin can save. Repeat for each organization; unselected companies are not synced.
3. Keep **Simular** checked first. Inspect the plugin worker logs on the host. The native job runs every five minutes; instance administrators can also trigger it manually for **all** configured companies. Preview never creates tasks. Turning off simulation requires confirmation; the first live cycle creates the board without switching your default and baselines existing Hermes cards rather than publishing them.
4. Filter by **tenant** in Hermes. Leave the task unassigned. The workspace is `scratch`, not a shared directory. New tasks imported into Paperclip are also unassigned. Use Paperclip for assignment, execution and approvals.

| Setting | Paperclip → Hermes | Hermes → Paperclip |
| --- | --- | --- |
| Desligada | No; leaves existing copies | No |
| Acompanhar | Yes; local changes to mirrored fields are replaced | Never |
| Bidirecional | Yes | New unassigned cards after baseline and compatible field edits |


## Mandatory leadership verification

Save the company mapping with card sync off. Identify the current leader by role, select the already linked profile, review the result and confirm. The worker checks the current company, profile and assignment readiness before each job, including previews. The browser alone cannot enable sync.

The [local verifier](docs/leadership.md) requires a running pairing helper and approved group. Only the advanced connection needs a saved dashboard secret. Opening the page changes neither agents nor profiles.

## Scope and failure behavior

- Visible board tasks and Clipspan's own imports. Not chat, private/hidden tasks, comments, approvals, attachments or arbitrary agent-internal records. Paperclip may classify plugin-created issues as agent scope. The first line on Hermes cards is reserved for the issue identifier, status and optional project ID. Edit the description below it.
- Backlog → triage, todo → ready, in progress → ready with `in_progress` in the header, in review → review, blocked → blocked, completed or cancelled → done with the real status in the header. The plugin never claims a Hermes run. Inbound ready/todo means todo. Cancelled and review decisions and completing active work stay in Paperclip. Archiving or deleting a card does not delete its peer. Priorities low / medium / high / critical map to −1 / 0 / 1 / 2; other integers map to the nearest supported value.
- ID mappings and field fingerprints live in scoped Paperclip plugin state. Independent edits merge; conflicting edits pause the pair. Resolve by making both values agree, preserving the header. Missing peers, assigned Hermes cards and unsupported states are not recreated. This is polling, not an atomic transaction: avoid editing the same card simultaneously.
- If creation may have succeeded, the route pauses rather than retrying blindly. A matching Paperclip origin ID and unchanged content can recover a lost receipt. Otherwise stop sync, back up state and reconcile both records with an operator; there is no automatic reset. Do not run multiple writers. Test on a small board first; each link requires persistent state and large initial imports may exceed job limits.

## Development

```sh
npm ci --ignore-scripts
npm test
npm run build
HERMES_PYTHON=/path/to/hermes/venv/bin/python node --test integration/hermes.test.js
npm pack
```

The integration test starts a disposable Hermes dashboard and uses no production credentials. For a release smoke test install the package in an isolated Paperclip, configure two disposable organizations in different modes, create a task in each, close both in Hermes, confirm only the bidirectional issue closes, reopen it and import a new unassigned card. Run again and compare counts. Disable the plugin before upgrade or removal. Preserve the same plugin identity, connection and state. MIT; bundled credits in `dist/NOTICE.txt`.