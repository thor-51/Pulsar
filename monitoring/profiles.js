'use strict';

/**
 * The same alerts at two speeds. `production` uses the multi-window burn rates from the Google
 * SRE Workbook. `chaos` only shortens the windows, so a test takes seconds instead of hours:
 * thresholds, expressions and labels are identical.
 */
module.exports = {
  production: {
    dir: 'rules',
    burn: [
      { speed: 'fast', factor: 14.4, long: '1h', short: '5m', for: '2m', severity: 'page' },
      { speed: 'slow', factor: 6, long: '6h', short: '30m', for: '15m', severity: 'ticket' },
    ],
    minRequestRate: 0.1,
    down: '1m',
    runtimeWindow: '5m',
    runtimeFor: '2m',
  },
  chaos: {
    dir: 'rules-chaos',
    burn: [
      { speed: 'fast', factor: 14.4, long: '20s', short: '10s', for: '4s', severity: 'page' },
      { speed: 'slow', factor: 6, long: '60s', short: '20s', for: '10s', severity: 'ticket' },
    ],
    minRequestRate: 0.1,
    down: '4s',
    runtimeWindow: '10s',
    runtimeFor: '4s',
  },
};
