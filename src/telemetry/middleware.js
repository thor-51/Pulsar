'use strict';

const { trace } = require('@opentelemetry/api');

/**
 * The route pattern, never the raw path. Raw paths would let any scanner create a new time
 * series per URL until Prometheus runs out of memory.
 */
function routeOf(req) {
  return req.route ? `${req.baseUrl}${req.route.path}` : 'unmatched';
}

function requestTelemetry({ metrics, logger }) {
  return (req, res, next) => {
    const start = process.hrtime.bigint();
    const traceId = trace.getActiveSpan()?.spanContext().traceId;
    metrics.active.inc();

    // 'close' always fires. 'finish' doesn't when the client gives up, which leaks the gauge.
    res.on('close', () => {
      metrics.active.dec();
      const seconds = Number(process.hrtime.bigint() - start) / 1e9;
      const status = res.writableFinished ? res.statusCode : 499;
      const route = routeOf(req);

      metrics.requests.inc({ method: req.method, route, status_code: status });
      metrics.duration.observe({
        labels: { method: req.method, route },
        value: seconds,
        exemplarLabels: traceId ? { trace_id: traceId } : {},
      });
      logger.log(status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info', 'request', {
        method: req.method,
        route,
        status,
        duration_ms: Math.round(seconds * 1000),
        trace_id: traceId,
      });
    });
    next();
  };
}

module.exports = { requestTelemetry, routeOf };
