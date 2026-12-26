'use strict';

const v8 = require('v8');
const express = require('express');

const MAX_DELAY_MS = 10000;

const sleep = (ms) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms < MAX_DELAY_MS ? ms : MAX_DELAY_MS);
  });

/**
 * Ways to break a service on purpose. Each takes one number with a hard upper limit.
 * `start` begins a background fault and returns a function that ends it.
 */
const KINDS = new Map([
  ['errors', { setting: 'rate', min: 0, max: 1 }],
  ['latency', { setting: 'ms', min: 1, max: MAX_DELAY_MS }],
  ['block', { setting: 'ms', min: 1, max: 2000, start: blockRepeatedly }],
  ['leak', { setting: 'target', min: 0.1, max: 0.95, start: leakUpTo }],
]);

function blockRepeatedly(ms) {
  // Blocks half of the time, so the service is badly slowed but never completely stuck.
  const tick = () => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      // Deliberately hold the event loop.
    }
  };
  const timer = setInterval(tick, ms * 2);
  return () => clearInterval(timer);
}

function leakUpTo(target) {
  const kept = [];
  const timer = setInterval(() => {
    const { used_heap_size: used, heap_size_limit: limit } = v8.getHeapStatistics();
    if (used / limit < target) {
      kept.push(new Array(125000).fill(kept.length)); // about 1 MB
    }
  }, 20);
  return () => {
    clearInterval(timer);
    kept.length = 0;
  };
}

/** Turns a request body into a fault, or explains what's wrong with it. */
function parse(body) {
  for (const [type, kind] of KINDS) {
    if (body?.type === type) {
      const { setting, min, max } = kind;
      const value = body[setting];
      const valid = Number.isFinite(value) && value >= min && value <= max;
      return valid
        ? { fault: { type, setting, value, start: kind.start } }
        : { error: `${type} needs ${setting} between ${min} and ${max}` };
    }
  }
  return { error: `type must be one of ${[...KINDS.keys()].join(', ')}` };
}

function createFaults({ logger }) {
  let active = null;
  let stop = null;

  const clear = () => {
    stop?.();
    stop = null;
    active = null;
  };
  const describe = () => (active ? { type: active.type, value: active.value } : {});

  const router = express.Router();
  router.get('/', (req, res) => res.json(describe()));
  router.post('/', (req, res) => {
    const { fault, error } = parse(req.body);
    if (error) {
      return res.status(400).json({ error });
    }
    clear();
    active = fault;
    stop = fault.start?.(fault.value);
    logger.warn('fault injected', { fault: fault.type });
    return res.status(201).json(describe());
  });
  router.delete('/', (req, res) => {
    clear();
    logger.warn('faults cleared');
    res.status(204).end();
  });

  const apply = async (req, res, next) => {
    if (active?.type === 'latency') {
      await sleep(active.value);
    }
    if (active?.type === 'errors' && Math.random() < active.value) {
      return res.status(500).json({ error: 'injected failure' });
    }
    return next();
  };

  return { router, apply, clear };
}

module.exports = { createFaults };
