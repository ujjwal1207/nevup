const Fastify = require('fastify');
const cors = require('@fastify/cors');
const path = require('path');
const fs = require('fs');
const { execSync } = require('child_process');

const logger = require('./logger');
const { runMigrations } = require('./db');
const { ensureStreamGroup } = require('./db/redis');
const { registerLoggingHooks } = require('./middleware/logging');
const { tradesRoutes } = require('./routes/trades');
const { sessionsRoutes } = require('./routes/sessions');
const { usersRoutes } = require('./routes/users');
const { healthRoute } = require('./routes/health');

const PORT = parseInt(process.env.PORT || '4000', 10);

async function buildApp() {
  const app = Fastify({
    logger: false, // We use pino directly for structured logs
    trustProxy: true,
  });

  await app.register(cors, {
    origin: '*',
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  });

  registerLoggingHooks(app);

  // Routes
  await app.register(tradesRoutes);
  await app.register(sessionsRoutes);
  await app.register(usersRoutes);
  await app.register(healthRoute);

  // 404 handler
  app.setNotFoundHandler((request, reply) => {
    reply.code(404).send({
      error: 'NOT_FOUND',
      message: `Route ${request.method} ${request.url} not found.`,
      traceId: request.traceId || 'unknown',
    });
  });

  // Global error handler
  app.setErrorHandler((err, request, reply) => {
    logger.error({ err, traceId: request.traceId }, 'Unhandled error');
    reply.code(err.statusCode || 500).send({
      error: 'INTERNAL_ERROR',
      message: err.message || 'An unexpected error occurred.',
      traceId: request.traceId || 'unknown',
    });
  });

  return app;
}

async function main() {
  logger.info('NevUp backend starting...');

  // Run migrations first
  await runMigrations();
  logger.info('Migrations done');

  // Initialize Redis stream group
  await ensureStreamGroup();
  logger.info('Redis stream group ready');

  // Run seed if CSV exists and not already seeded
  const csvPath = process.env.SEED_CSV_PATH;
  if (csvPath && fs.existsSync(csvPath)) {
    try {
      const { pool } = require('./db');
      const res = await pool.query('SELECT COUNT(*) as cnt FROM trades');
      const count = parseInt(res.rows[0].cnt);
      if (count === 0) {
        logger.info('Seeding database from CSV...');
        execSync(`node ${path.join(__dirname, '../scripts/seed.js')}`, {
          env: process.env,
          stdio: 'inherit',
        });
        logger.info('Database seeded');
      } else {
        logger.info({ count }, 'Database already seeded, skipping');
      }
    } catch (err) {
      logger.error({ err }, 'Seed check failed, continuing anyway');
    }
  }

  const app = await buildApp();

  await app.listen({ port: PORT, host: '0.0.0.0' });
  logger.info({ port: PORT }, `NevUp API running on port ${PORT}`);
}

main().catch(err => {
  logger.error({ err }, 'Failed to start server');
  process.exit(1);
});
