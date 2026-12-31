# Clipspan

A community-built **Paperclip system plugin** for Hermes Kanban. One dedicated **Paperclip** board, one filterable tenant per participating organization. No changes to your default board. No separate sync daemon or Hermes plugin. Clipville is optional.

[Download the release](https://github.com/tiagotalbuquerque/clipspan/releases/latest) · [Português](docs/pt-BR.md) · [Hermes connection](docs/hermes.md) · [Configuration](docs/paperclip.md) · [Security](SECURITY.md)

> **Preview release.** Not a first-party integration. Uses Paperclip's plugin SDK and the authenticated Hermes dashboard Kanban API, not the OpenAI-compatible endpoint. The latter does not supply these Kanban routes. Verify that the dashboard serves the same board as your Hermes client. The dashboard CLI is deprecated. Do not expose it publicly.

## Install the prebuilt package

On the **Paperclip server**, download the `.tgz` and `SHA256SUMS` from the same GitHub release. Review the package and run in a fresh directory:

```sh
sha256sum -c SHA256SUMS
mkdir clipspan-0.1.0
tar -xzf paperclip-plugin-clipspan-0.1.0.tgz --strip-components=1 -C clipspan-0.1.0
paperclipai plugin install "$PWD/clipspan-0.1.0" --local
```

Sign in with `paperclipai auth login --instance-admin` first if required. Use Node 24.11+ and Paperclip 2026.1221.0. No runtime npm install. Leave the extracted directory in place, readable and not writable by the worker. In Docker mount it read-only into the server and run the CLI with the path **inside** the container. Installing the repository URL or entering a GitHub URL in the npm field is not supported.

## Set up one company at a time

1. Read the [trust boundary](SECURITY.md) and [Hermes requirements](docs/hermes.md). Reserve `paperclip` exclusively for this connector. Never attach an existing work board. People with board access can see every tenant.
2. Store the Hermes dashboard credential in that company's Paperclip secrets. Open **Clipspan** in the sidebar, choose the organization, its stable tenant slug and direction. The page is in Portuguese. Only an instance admin can save. Repeat for each organization; unselected companies are not synced.
3. Keep **Simular** checked first. Inspect the plugin worker logs on the host. The native job runs every five minutes; instance administrators can also trigger it manually for **all** configured companies. Preview never creates tasks. Turning off simulation requires confirmation; the first live cycle creates the board without switching your default and baselines existing Hermes cards rather than publishing them.
4. Filter by **tenant** in Hermes. Leave the task unassigned. The workspace is `scratch`, not a shared directory. New tasks imported into Paperclip are also unassigned. Use Paperclip for assignment, execution and approvals.

| Setting | Paperclip → Hermes | Hermes → Paperclip |
| --- | --- | --- |
| Desligada | No; leaves existing copies | No |
| Acompanhar | Yes; local changes to mirrored fields are replaced | Never |
| Bidirecional | Yes | New unassigned cards after baseline and compatible field edits |

**Chief of Staff:** To command the same Chief by voice in Hermes, separately connect that Hermes agent in each participating company via Hermes Gateway and verify its profile, access and delegation. The page lists registered gateway agents, not proof of connectivity or role. Card sync alone requires no Chief replacement. Clipspan never imports chat history, configures agent credentials or promotes an agent.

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
