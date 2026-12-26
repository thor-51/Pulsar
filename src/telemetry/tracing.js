'use strict';

const { NodeSDK } = require('@opentelemetry/sdk-node');
const { BatchSpanProcessor } = require('@opentelemetry/sdk-trace');
const { OTLPTraceExporter } = require('@opentelemetry/exporter-trace-otlp-http');
const { HttpInstrumentation } = require('@opentelemetry/instrumentation-http');
const { ExpressInstrumentation } = require('@opentelemetry/instrumentation-express');
const { UndiciInstrumentation } = require('@opentelemetry/instrumentation-undici');

const INTERNAL = /^\/(health|ready|metrics|faults)\b/;

/** Must run before anything requires `express` or `http`, or they won't be instrumented. */
function startTracing({ service, otlpUrl, lokiUrl }) {
  if (!otlpUrl) {
    return { shutdown: async () => {} };
  }
  const sdk = new NodeSDK({
    serviceName: service,
    spanProcessors: [
      // The default of 5 s would leave an on-call engineer waiting for the traces they need.
      new BatchSpanProcessor({
        exporter: new OTLPTraceExporter({ url: `${otlpUrl}/v1/traces` }),
        scheduledDelayMillis: 1000,
      }),
    ],
    instrumentations: [
      new HttpInstrumentation({
        ignoreIncomingRequestHook: (req) => INTERNAL.test(req.url),
        ignoreOutgoingRequestHook: () => true, // services call each other with fetch
      }),
      new ExpressInstrumentation(),
      new UndiciInstrumentation({
        // Tracing our own log pushes would create a trace per batch, about nothing.
        ignoreRequestHook: (req) => Boolean(lokiUrl) && req.origin === new URL(lokiUrl).origin,
      }),
    ],
  });
  sdk.start();
  return sdk;
}

module.exports = { startTracing };
