'use strict';

const v8 = require('v8');
const express = require('express');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const inRange = (value, min, max) => Number.isFinite(value) && value >= min && value <= max;

function blockFor(ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    // Deliberately hold the event loop.
  }
}

/** Ways to break a service on purpose. Every setting has a hard upper limit. */
const KINDS = {
  errors: {
    valid: ({ rate }) => inRange(rate, 0, 1),
    usage: 'errors needs rate between 0 and 1',
  },
  latency: {
    valid: ({ ms }) => inRange(ms, 1, 10000),
    usage: 'latency needs ms between 1 and 10000',
  },
  block: {
    valid: ({ ms }) => inRange(ms, 1, 2000),
    usage: 'block needs ms between 1 and 2000',
    start: ({ ms }) => {
      const timer = setInterval(() => blockFor(ms), ms * 2);
      return () => clearInterval(timer);
    },
  },
  leak: {
    valid: ({ target }) => inRange(target, 0.1, 0.95),
    usage: 'leak needs target (share of the heap limit) between 0.1 and 0.95',
    start: ({ target }) => {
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
    },
  },
};

function createFaults({ logger }) {
  let active = {};
  let stops = [];

  const clear = () => {
    stops.forEach((stop) => stop());
    stops = [];
    active = {};
  };

  const router = express.Router();
  router.get('/', (req, res) => res.json(active));
  router.post('/', (req, res) => {
    const { type, ...settings } = req.body || {};
    const kind = Object.hasOwn(KINDS, type) ? KINDS[type] : null;
    if (!kind || !kind.valid(settings)) {
      const error = kind ? kind.usage : `type must be one of ${Object.keys(KINDS).join(', ')}`;
      return res.status(400).json({ error });
    }
    clear();
    active = { [type]: settings };
    if (kind.start) {
      stops.push(kind.start(settings));
    }
    logger.warn('fault injected', { fault: type, ...settings });
    return res.status(201).json(active);
  });
  router.delete('/', (req, res) => {
    clear();
    logger.warn('faults cleared');
    res.status(204).end();
  });

  const apply = async (req, res, next) => {
    if (active.latency) {
      await sleep(active.latency.ms);
    }
    if (active.errors && Math.random() < active.errors.rate) {
      return res.status(500).json({ error: 'injected failure' });
    }
    return next();
  };

  return { router, apply, clear };
}

module.exports = { createFaults };
