import { buildApp } from './app.ts';
import { ConfigError, loadConfig } from './config.ts';
import { openDatabase } from './store/database.ts';

try {
  const config = loadConfig(process.env);
  const db = openDatabase(config.databasePath);
  const app = await buildApp({ config, db });
  app.addHook('onClose', async () => db.close());

  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.once(signal, () => {
      app.log.info({ signal }, 'stopping');
      void app.close();
    });
  }

  await app.listen({ host: config.host, port: config.port });
  if (config.modelsWithoutKey.length > 0) {
    app.log.warn({ models: config.modelsWithoutKey }, 'these models have no key and are skipped');
  }
  if (config.models.length === 0) {
    app.log.warn('no model key at all: questions come from templates only');
  }
  app.log.info(`open ${config.publicUrl} in the browser   API docs: ${config.publicUrl}/docs`);
} catch (error) {
  if (error instanceof ConfigError) console.error(error.message);
  else if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE') console.error('The port is in use. Set another PORT in .env.');
  else throw error;
  process.exit(1);
}
