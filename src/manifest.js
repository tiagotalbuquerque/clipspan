export default {
  id: 'clipspan',
  apiVersion: 1,
  version: '0.1.0',
  displayName: 'Clipspan',
  description: 'Sync selected Paperclip companies with a dedicated Hermes board.',
  author: 'Clipspan contributors',
  categories: ['connector', 'automation'],
  entrypoints: { worker: './dist/worker.js', ui: './dist/ui' },
  ui: {
    slots: [
      {
        type: 'page',
        id: 'clipspan-page',
        displayName: 'Clipspan',
        exportName: 'ClipspanPage',
        routePath: 'clipspan',
      },
    ],
    launchers: [
      {
        id: 'clipspan-nav',
        displayName: 'Clipspan',
        placementZone: 'sidebar',
        action: { type: 'navigate', target: 'clipspan' },
      },
    ],
  },
  capabilities: [
    'ui.page.register',
    'ui.sidebar.register',
    'companies.read',
    'issues.read',
    'issues.create',
    'issues.update',
    'plugin.state.read',
    'plugin.state.write',
    'jobs.schedule',
    'secrets.read-ref',
  ],
  jobs: [{ jobKey: 'sync', displayName: 'Sync selected companies', schedule: '*/5 * * * *' }],
  instanceConfigSchema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      enabled: { type: 'boolean', default: false },
      dryRun: { type: 'boolean', default: true },
      baseUrl: { type: 'string', format: 'uri' },
      token: { type: 'string', format: 'secret-ref', title: 'Hermes dashboard token' },
      companies: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['companyId', 'tenant'],
          properties: {
            companyId: { type: 'string', format: 'uuid' },
            tenant: { type: 'string', pattern: '^[a-z0-9][a-z0-9_-]{0,62}$' },
            mode: { type: 'string', enum: ['observe', 'bidirectional', 'off'], default: 'observe' },
          },
        },
      },
    },
  },
}
