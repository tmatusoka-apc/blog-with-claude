import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { exitWithError, installFatalHandler } from './log.js';
import { createClient, createStore } from './store.js';

installFatalHandler();

try {
  const config = loadConfig(process.env);
  const app = createApp(createStore(createClient(), config.tableName), config);
  const server = serve({ fetch: app.fetch, port: config.port });
  process.on('SIGTERM', () => server.close(() => process.exit(0)));
} catch (e) {
  exitWithError(e);
}
