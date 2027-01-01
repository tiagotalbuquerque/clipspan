# Clipspan 0.3.0

Connect a Paperclip company to a dedicated Hermes profile. An administrator installs the connector once per instance. Users with instance-admin access then sign in, select a group and choose or create a profile without starting a gateway or copying keys. Connecting does **not** migrate the CEO or enable card synchronization.

## Installation and recovery

1. Read the [security boundary](SECURITY.md) and [installation and rollback guide (Português)](docs/operator-switch.md). Use Linux, Node 24.11+, an authenticated Paperclip server (reference: 2026.1221.0), an authenticated Hermes dashboard on private HTTPS and the Hermes Python environment. Verify the release archive against its SHA-256 before extraction. Do not use the repository's legacy root installer.
2. Start `companion/install.py` as documented, then the Hermes dashboard. Register the extracted package locally in Paperclip. In Docker, expose only the package and its private socket directory, never the operator's home. For an upgrade, preserve the registered path, plugin identity and backup before switching versions.
3. Choose explicit Hermes OpenAI Codex device login (default) or one approved loopback Chat Completions endpoint (`--local-model PORT MODEL`). Browser login alone never transfers a subscription. For Codex, after pairing use **Autorizar provedor no Hermes**, sign in with an authorized account and reconnect. This selects `gpt-5.4` in that profile. Availability and usage limits depend on your account.
4. Open Clipspan, select the company and use **Entrar no Hermes**. If a new window cannot return, use **Entrar nesta aba**. Verify the company, CEO, group, instructions and dedicated profile before consenting. Use **Reconectar** after a restart or sign in again when the grant expires.
5. Review and confirm migration separately. To disconnect, reverse migration, verify the original adapter and instructions, then revoke consent. Stop on any revision mismatch. Do not purge state.

The group is a dedicated company board. After migration, optionally review **Prévia dos cartões** and explicitly authorize one-way or two-way synchronization. This includes future cards until the grant ends. **Desligar cartões** stops future changes; it does not delete copies. Never supply legacy dashboard credentials.

## Verification

Use Node 24.24.0 for reproducible builds: `npm ci --ignore-scripts`, `npm test`, `npm run build`, `npm pack --ignore-scripts`. Follow the [isolated validation guide](docs/sign-in-lab.md) for provider, consent and recovery tests. A Chromium test is not a Desktop certification.

MIT. Bundled credits: `dist/NOTICE.txt`.
