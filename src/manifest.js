export default {
  id: 'clipspan',
  apiVersion: 1,
  version: '0.3.0-rc.1',
  displayName: 'Clipspan',
  description: 'Sync selected Paperclip companies with a dedicated Hermes board.',
  author: 'Clipspan contributors',
  categories: ['connector', 'automation'],
  entrypoints: { worker: './dist/worker.js', ui: './dist/ui' },
  ui: {
    slots: [
      {
        type: 'settingsPage',
        id: 'clipspan-setup',
        displayName: 'Configurar Clipspan',
        exportName: 'ClipspanPage',
      },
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
    'instance.settings.register',
    'ui.page.register',
    'ui.sidebar.register',
    'companies.read',
    'agents.read',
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
      enabled: {
        type: 'boolean',
        default: false,
        title: 'Sincronizar cartões',
        description: 'Para configurar por nome, abra Clipspan na barra lateral.',
      },
      localGrant: {
        type: 'string',
        format: 'uuid',
        title: 'Vínculo local temporário do grupo',
      },
      linkApproval: {
        type: 'string',
        pattern: '^[a-f0-9]{64}$',
        title: 'Revisão autorizada pelo administrador na etapa de liderança',
      },
      instructions: {
        type: 'object',
        additionalProperties: false,
        required: ['companyId', 'source', 'target', 'profile', 'nonce', 'digest'],
        properties: {
          companyId: { type: 'string', format: 'uuid' },
          source: { type: 'string', format: 'uuid' },
          target: { type: 'string', format: 'uuid' },
          nonce: { type: 'string', format: 'uuid' },
          profile: { type: 'string', pattern: '^[a-z][a-z0-9_-]{0,62}$' },
          digest: { type: 'string', pattern: '^[0-9a-f]{64}$' },
        },
      },
      dryRun: {
        type: 'boolean',
        default: true,
        title: 'Simular sem alterar cartões',
        description: 'Confira o resultado antes de permitir alterações.',
      },
      baseUrl: {
        type: 'string',
        format: 'uri',
        title: 'Endereço do painel Hermes',
        description:
          'Use o endereço do painel acessível ao servidor Paperclip, não o endereço do agente.',
      },
      switchKey: {
        type: 'string',
        format: 'secret-ref',
        title: 'Segredo exclusivo do gateway do CEO (versão fixa)',
      },
      switchGateway: { type: 'string', title: 'Rota local reservada do CEO' },
      token: {
        type: 'string',
        format: 'secret-ref',
        title: 'Credencial do painel Hermes',
        description: 'Escolha o segredo da organização que contém a chave do painel.',
      },
      authorizedGroups: {
        type: 'array',
        title: 'Grupos visíveis nesta organização',
        description:
          'Somente nomes liberados pelo administrador para consulta. Não autoriza sincronização.',
        items: { type: 'string', pattern: '^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}$' },
        uniqueItems: true,
      },
      companies: {
        title: 'Organizações',
        description: 'Use a tela do Clipspan para escolher a organização e o grupo pelo nome.',
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['companyId', 'tenant'],
          properties: {
            companyId: { type: 'string', format: 'uuid' },
            tenant: { type: 'string', pattern: '^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}$' },
            mode: { type: 'string', enum: ['observe', 'bidirectional', 'off'], default: 'observe' },
          },
        },
      },
    },
  },
}
