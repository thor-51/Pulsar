'use strict';

const flag = (value) => value === 'true';

/** All environment lookups live here so every service reads the same names and defaults. */
function loadConfig(env = process.env) {
  return {
    env: env.NODE_ENV || 'development',
    logLevel: env.LOG_LEVEL || 'info',
    // Empty means "off", so services and tests run without the monitoring stack.
    lokiUrl: env.LOKI_URL || '',
    otlpUrl: env.OTLP_URL || '',
    tempoUrl: env.TEMPO_URL || '',
    ordersUrl: env.ORDERS_URL || 'http://localhost:8001',
    inventoryUrl: env.INVENTORY_URL || 'http://localhost:8002',
    dependencyTimeoutMs: Number(env.DEPENDENCY_TIMEOUT_MS) || 2000,
    // Lets anyone who can reach the port break the service. Never enable it in production.
    faultsEnabled: flag(env.FAULTS_ENABLED),
  };
}

module.exports = { loadConfig };
