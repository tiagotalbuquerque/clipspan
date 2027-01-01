# Security and deployment boundary

## 0.3.0 browser sign-in

Use private HTTPS origins, authenticated dashboards and a trusted host. The operator approves a specific company, CEO, group and dedicated profile. A grant lasts at most one hour. Do not log callback URLs, cookies, request bodies or vault values. Never supply a personal session or a dashboard token to the plugin. A shared UID is not an OS sandbox. Review the instructions before migration; undo migration before revocation. Revocation retains the profile, board and backup. Sign-in does not grant card access or delegate a model subscription. See [operator recovery](docs/operator-switch.md).

Device authorization is a separate opt-in. Hermes exchanges the code under an isolated HOME and stores provider credentials there, never in Paperclip. Use only an account approved for that company. Do not log device codes. Revocation removes the managed local credential store; revoke the upstream grant separately with the provider. Card access requires a verified migration and separate preview and confirmation. Two-way access can change public board issues. Keep the dedicated board free of dispatchers and other writers, back up both sides and disable sync before recovery.

## Legacy card synchronization and manual setup

This community connector is for **one trusted operator group**. System plugins are executable code. Use the published package and verify its digest. Keep a backup of both boards and plugin state. Test first in a disposable instance.

* The Hermes dashboard session is powerful, not a per-tenant or Kanban-only token. Prefer a dedicated dashboard, restricted service identity, private networking, a loopback tunnel or an HTTPS gateway allowing only the documented routes. Never expose the dashboard to the public Internet for this integration. Use the Paperclip secret picker; never include token values in config, logs or issues. Restrict egress to the intended endpoint. Only trusted instance admins should configure the plugin.
* All users of the shared Hermes board can see all participating tenants. A tenant is a filter, **not an ACL**. Only connect organizations with the same trust boundary. Use separate instances for unrelated users. An operator allowed to edit a bidirectional tenant can affect Paperclip board tasks even if they have no personal Paperclip account. Do not treat a task edit as an approval.
* No chat, agent credentials, attachment, approval, filesystem or model synchronization. The plugin writes no Hermes assignee. Leave the dedicated board without a dispatcher, assignees, scripts or other integrations. Native automation on either system can still respond to task changes. Do not copy private task content to an unauthorized dashboard.
* One worker per destination. Never reuse tenant slugs, change the target under an existing mapping, or reset plugin state without reconciling outstanding links. Pause during backup/restore. Disable the plugin and revoke the dashboard credential to disconnect. Removing configuration does not erase cards.

## Experimental instruction import (not available in the standard pairing flow)

This action changes future model behavior. Only enable it for a trusted native author and a named profile dedicated to the same organization. It uses `/api/profiles/{name}/soul`, not the gateway's API key. A dashboard credential can change other profiles; protect it accordingly. Review text for secrets, unsafe instructions and references to other files. Never paste credentials into AGENTS.md. The reviewed body passes through the plugin action, not recurring configuration or Kanban cards. The saved configuration binds a one-use nonce to the organization, source, target, profile and digest. Only trusted admins may write plugin config. When the host omits adapter configuration, the operator must verify the profile explicitly. Protect host request logs.

The worker checks the existing block checksum and ownership, rereads before writing and checks the result. This is not an atomic compare-and-swap. Do not edit concurrently. Back up `SOUL.md` first. If a write is ambiguous, inspect the file before generating another approval. To undo, restore the backup or remove the entire delimited block and start a new session. Removing the plugin does not erase the imported block.

Report security issues privately to the repository owner through GitHub private vulnerability reporting when available; never post secrets or customer task data in public issues.
