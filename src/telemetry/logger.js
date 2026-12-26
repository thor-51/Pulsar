'use strict';

const { createLogger: createWinston, format, transports } = require('winston');
const { trace } = require('@opentelemetry/api');
const { LokiTransport } = require('./loki');

/** Adds the current trace to each entry, which is what links a log line to its trace in Grafana. */
const withTrace = format((info) => {
  const span = trace.getActiveSpan();
  if (span && !info.trace_id) {
    info.trace_id = span.spanContext().traceId;
  }
  return info;
});

function createLogger({ service, config, metrics }) {
  const loki =
    config.lokiUrl &&
    new LokiTransport({ url: config.lokiUrl, labels: { service, env: config.env }, metrics });
  const logger = createWinston({
    level: config.logLevel,
    silent: config.env === 'test',
    defaultMeta: { service },
    format: format.combine(
      withTrace(),
      format.timestamp(),
      format.errors({ stack: true }),
      format.json()
    ),
    transports: [new transports.Console(), ...(loki ? [loki] : [])],
  });
  logger.shutdown = async () => {
    if (loki) {
      await loki.shutdown();
    }
  };
  return logger;
}

module.exports = { createLogger };
