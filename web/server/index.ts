import { loadConfig } from './config.js';
import { createApp } from './app.js';

const config = loadConfig();
const { app, db } = createApp(config);

const server = app.listen(config.port, () => {
  console.log(
    `[klue-portal] API server listening on http://127.0.0.1:${config.port} (auth=${config.authMode})`,
  );
  if (config.authMode !== 'sso' && config.nodeEnv !== 'production') {
    console.log(`[klue-portal] Default standalone admin: ${config.adminEmail}`);
  }
});

const shutdown = () => {
  server.close(() => {
    db.close();
    process.exit(0);
  });
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
