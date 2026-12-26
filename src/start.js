'use strict';

const { loadConfig } = require('./config');
const { startTracing } = require('./telemetry/tracing');

const PORTS = { gateway: 8000, orders: 8001, inventory: 8002, incidents: 8080 };
const name = process.argv[2];

if (!Object.hasOwn(PORTS, name)) {
  process.stderr.write(`Usage: node src/start.js <${Object.keys(PORTS).join('|')}>\n`);
  process.exit(2);
}

const config = loadConfig();
const tracing = startTracing({ service: name, ...config });

// Loaded after tracing has started, so express and http get instrumented.
const { installLookup } = require('./dns');
const { createService } = require('./service');
const routes = name === 'incidents' ? require('./incidents') : require(`./services/${name}`);
installLookup();
const service = createService({ name, config, routes });

let exiting = false;
async function exit(code) {
  if (exiting) {
    return;
  }
  exiting = true;
  setTimeout(() => process.exit(code || 1), 8000).unref(); // Docker kills us after 10 s
  await Promise.allSettled([service.stop(), tracing.shutdown()]);
  process.exit(code);
}

process.on('SIGTERM', () => exit(0));
process.on('SIGINT', () => exit(0));
process.on('uncaughtException', (err) => {
  service.logger.error('uncaught exception', { error: err.message, stack: err.stack });
  exit(1);
});

service.start(Number(process.env.PORT) || PORTS[name]).catch((err) => {
  service.logger.error('could not start', { error: err.message });
  exit(1);
});
