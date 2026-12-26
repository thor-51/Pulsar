'use strict';

/** Flattens an OTLP trace from Tempo into spans with the fields the analysis needs. */
function readSpans(trace) {
  return (trace.batches || []).flatMap((batch) => {
    const service = attributes(batch.resource)['service.name'];
    return (batch.scopeSpans || []).flatMap(({ spans = [] }) =>
      spans.map((span) => {
        const attrs = attributes(span);
        const httpStatus = Number(attrs['http.response.status_code'] ?? attrs['http.status_code']);
        return {
          id: span.spanId,
          parentId: span.parentSpanId || null,
          service,
          kind: String(span.kind).replace('SPAN_KIND_', ''),
          ms: Number(BigInt(span.endTimeUnixNano) - BigInt(span.startTimeUnixNano)) / 1e6,
          failed: span.status?.code === 'STATUS_CODE_ERROR' || httpStatus >= 500,
          peer: attrs['server.address'] ?? attrs['net.peer.name'] ?? null,
        };
      })
    );
  });
}

function attributes(holder) {
  return Object.fromEntries(
    (holder?.attributes || []).map(({ key, value }) => [key, Object.values(value || {})[0]])
  );
}

/** Keeps only spans that cross the network, and links each to its nearest kept ancestor. */
function networkSpans(spans) {
  const byId = new Map(spans.map((span) => [span.id, span]));
  const kept = spans
    .filter((span) => span.kind === 'SERVER' || span.kind === 'CLIENT')
    .map((span) => ({ ...span, children: [] }));
  const keptById = new Map(kept.map((span) => [span.id, span]));
  for (const span of kept) {
    let parentId = span.parentId;
    while (parentId && !keptById.has(parentId)) {
      parentId = byId.get(parentId)?.parentId;
    }
    span.parent = keptById.get(parentId) || null;
    span.parent?.children.push(span);
  }
  return kept;
}

/**
 * Where did the failure start? A failing span whose children all succeeded is the origin. If
 * that's an outgoing call, the service it called never answered properly, so blame that one.
 */
function originOfError(spans) {
  const origin = networkSpans(spans).find(
    (span) => span.failed && !span.children.some((child) => child.failed)
  );
  if (!origin) {
    return null;
  }
  return origin.kind === 'CLIENT' ? origin.peer : origin.service;
}

/**
 * Where did the time go? Each service gets its own handling time, plus the gap between a caller
 * sending a request and the service starting on it (that gap is how a blocked event loop shows).
 */
function originOfDelay(spans) {
  const spent = new Map();
  const add = (service, ms) => spent.set(service, (spent.get(service) || 0) + Math.max(0, ms));
  for (const span of networkSpans(spans)) {
    const inChildren = span.children.reduce((sum, child) => sum + child.ms, 0);
    if (span.kind === 'SERVER') {
      add(span.service, span.ms - inChildren);
    } else {
      const callee = span.children.find(({ kind }) => kind === 'SERVER');
      add(callee?.service ?? span.peer, span.ms - inChildren);
    }
  }
  const [worst] = [...spent].sort((a, b) => b[1] - a[1]);
  return worst ? worst[0] : null;
}

module.exports = { readSpans, originOfError, originOfDelay };
