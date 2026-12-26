'use strict';

const dns = require('dns');
const { Agent, setGlobalDispatcher } = require('undici');

const FRESH_MS = 5000;
const RETRY_MS = 1000;
const USABLE_MS = 60000;

/**
 * A DNS lookup that never runs twice at once for the same host.
 *
 * Node resolves names on a pool of four threads. When a dependency disappears, looking it up can
 * hang for seconds, and one lookup per waiting request soon takes every thread. Then nothing else
 * can be resolved either: one dead service cuts us off from all the healthy ones.
 *
 * Answers are reused, including failures, and refreshed in the background.
 */
function createLookup({ resolve = dns.lookup, now = Date.now } = {}) {
  const entries = new Map();

  function refresh(entry, host, options) {
    entry.pending = new Promise((done) => {
      resolve(host, options, (...answer) => {
        entry.answer = answer;
        entry.at = now();
        entry.pending = null;
        done();
      });
    });
  }

  return function lookup(host, options, callback) {
    const key = JSON.stringify([host, options.family, options.hints, options.all]);
    if (!entries.has(key)) {
      entries.set(key, { answer: null, at: -Infinity, pending: null });
    }
    const entry = entries.get(key);
    const age = now() - entry.at;
    const failed = Boolean(entry.answer?.[0]);
    if (!entry.pending && age > (failed ? RETRY_MS : FRESH_MS)) {
      refresh(entry, host, options);
    }
    if (entry.answer && age <= USABLE_MS) {
      process.nextTick(callback, ...entry.answer);
    } else {
      entry.pending.then(() => callback(...entry.answer));
    }
  };
}

/** Makes every `fetch` in this process use the shared lookup. */
function installLookup() {
  setGlobalDispatcher(new Agent({ connect: { lookup: createLookup() } }));
}

module.exports = { createLookup, installLookup };
