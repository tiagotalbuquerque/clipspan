# Security and deployment boundary

This community connector is for **one trusted operator group**. System plugins are executable code. Use the published package and verify its digest. Keep a backup of both boards and plugin state. Test first in a disposable instance.

* The Hermes dashboard session is powerful, not a per-tenant or Kanban-only token. Prefer a dedicated dashboard, restricted service identity, private networking, a loopback tunnel or an HTTPS gateway allowing only the documented routes. Never expose the dashboard to the public Internet for this integration. Use the Paperclip secret picker; never include token values in config, logs or issues. Restrict egress to the intended endpoint. Only trusted instance admins should configure the plugin.
* All users of the shared Hermes board can see all participating tenants. A tenant is a filter, **not an ACL**. Only connect organizations with the same trust boundary. Use separate instances for unrelated users. An operator allowed to edit a bidirectional tenant can affect Paperclip board tasks even if they have no personal Paperclip account. Do not treat a task edit as an approval.
* No chat, agent credentials, attachment, approval, filesystem or model synchronization. The plugin writes no Hermes assignee. Leave the dedicated board without a dispatcher, assignees, scripts or other integrations. Native automation on either system can still respond to task changes. Do not copy private task content to an unauthorized dashboard.
* One worker per destination. Never reuse tenant slugs, change the target under an existing mapping, or reset plugin state without reconciling outstanding links. Pause during backup/restore. Disable the plugin and revoke the dashboard credential to disconnect. Removing configuration does not erase cards.

Report security issues privately to the repository owner through GitHub private vulnerability reporting when available; never post secrets or customer task data in public issues.
