'use strict';

const express = require('express');
const { createMetrics } = require('./telemetry/metrics');
const { createLogger } = require('./telemetry/logger');
const { requestTelemetry } = require('./telemetry/middleware');
const { createFaults } = require('./faults');

/**
 * Everything a service needs apart from its own routes: metrics, logs, traces, probes,
 * error handling and a clean shutdown. `routes(router, ctx)` adds the business logic.
 */
function createService({ name, config, routes }) {
  const metrics = createMetrics();
  const logger = createLogger({ service: name, config, metrics });
  const app = express();
  let stopping = false;
  let faults = null;

  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));

  // Probes and scrapes are registered before the telemetry, so they can't flatter the SLOs.
  app.get('/health', (req, res) => res.json({ status: 'healthy', service: name }));
  app.get('/ready', (req, res) => res.status(stopping ? 503 : 200).json({ ready: !stopping }));
  app.get('/metrics', async (req, res) => {
    res.set('Content-Type', metrics.register.contentType);
    res.end(await metrics.register.metrics());
  });
  if (config.faultsEnabled) {
    faults = createFaults({ logger });
    app.use('/faults', faults.router);
  }

  app.use(requestTelemetry({ metrics, logger }));
  const router = express.Router();
  routes(router, {
    config,
    logger,
    metrics,
    fault: faults ? faults.apply : (q, s, next) => next(),
  });
  app.use(router);

  app.use((req, res) => res.status(404).json({ error: 'not found' }));
  app.use((err, req, res, next) => {
    if (res.headersSent) {
      return next(err);
    }
    const status = err.status || 500;
    if (status >= 500) {
      logger.error(err.message, { error: err.name, stack: err.stack });
    }
    return res.status(status).json({ error: status >= 500 ? 'internal error' : err.message });
  });

  let server;
  return {
    app,
    metrics,
    logger,
    start: (port) =>
      new Promise((resolve, reject) => {
        server = app.listen(port, () => {
          logger.info('listening', { port: server.address().port });
          resolve(server.address().port);
        });
        server.once('error', reject);
      }),
    async stop() {
      stopping = true;
      faults?.clear();
      if (server) {
        const closed = new Promise((resolve) => server.close(resolve));
        server.closeIdleConnections();
        await closed;
      }
      await logger.shutdown();
    },
  };
}

module.exports = { createService };
