import { jest } from '@jest/globals';
import scraperConfig from '../../scraper/config/scraper.js';
import { classifyCheck, logUnknown } from '../helpers/check-verdict.js';

const mockFetch = jest.fn();
const mockQuery = jest.fn();
const mockDelete = jest.fn();

jest.unstable_mockModule('node-fetch', () => ({ default: mockFetch }));
jest.unstable_mockModule('../../scraper/api.js', () => ({
  querySOLR: mockQuery,
  deleteJobByUrl: mockDelete
}));

const PREFIX = scraperConfig.ownJobUrlPrefix;
const page = (status, body = '<title>Job</title>') => async () => ({
  ok: status >= 200 && status < 300,
  status,
  text: async () => body
});
const fails = (message) => async () => { throw new Error(message); };

const EXPIRED = '<p>Sorry, this position is no longer available</p>';
const CASES = {
  live: page(200),
  'http-404': page(404),
  'http-410': page(410),
  'http-403': page(403),
  'http-429': page(429),
  'http-500': page(500),
  'http-503': page(503),
  timeout: fails('network timeout at: https://example.com'),
  dns: fails('getaddrinfo ENOTFOUND example.com'),
  'anti-bot': page(403, `<title>Just a moment...</title>${EXPIRED}`)
};

// The real script and the real scraper/job-validator.js run here; only HTTP and
// the peViitor API are mocked, so nothing is ever written.
async function runScript(flags, responses, prefix = PREFIX) {
  const docs = Object.keys(responses).map((name) => ({ title: name, url: prefix + name }));
  mockQuery.mockResolvedValue({ numFound: docs.length, docs });
  mockFetch.mockImplementation((url, options) => responses[url.slice(prefix.length)](options));

  const lines = [];
  const log = jest.spyOn(console, 'log').mockImplementation((line) => lines.push(line));
  const argv = process.argv;
  process.argv = ['node', 'validate-company-jobs.js', ...flags];
  try {
    jest.resetModules();
    const { done } = await import('../validate-company-jobs.js');
    await done;
  } finally {
    process.argv = argv;
    log.mockRestore();
  }
  return {
    deleted: mockDelete.mock.calls.map(([url]) => url.slice(prefix.length)),
    output: lines.join('\n')
  };
}

describe('classifyCheck', () => {
  it.each([
    [{ status: 'active', httpStatus: 200 }, 'active'],
    [{ status: 'expired', httpStatus: 404 }, 'gone'],
    [{ status: 'expired', httpStatus: 410 }, 'gone'],
    [{ status: 'expired', httpStatus: 200 }, 'gone'],
    [{ status: 'expired', httpStatus: 403 }, 'unknown'],
    [{ status: 'expired', httpStatus: 429 }, 'unknown'],
    [{ status: 'expired', httpStatus: 500 }, 'unknown'],
    [{ status: 'expired', httpStatus: 503 }, 'unknown'],
    [{ status: 'error', httpStatus: 0, error: 'timeout' }, 'unknown']
  ])('%j -> %s', (check, verdict) => {
    expect(classifyCheck(check).verdict).toBe(verdict);
  });
});

describe('logUnknown', () => {
  it('prints the total, the count per reason and nothing when empty', () => {
    const log = jest.fn();
    logUnknown([], log);
    expect(log).not.toHaveBeenCalled();

    const job = { title: 'A', url: 'https://example.com/a' };
    logUnknown([{ job, reason: 'HTTP 403' }, { job, reason: 'HTTP 403' }, { job, reason: 'HTTP 503' }], log);
    const output = log.mock.calls.flat().join('\n');
    expect(output).toContain('3 job(s) could not be verified and were kept');
    expect(output).toContain('2 x HTTP 403');
    expect(output).toContain('1 x HTTP 503');
  });
});

describe('validate-company-jobs.js', () => {
  beforeEach(() => {
    mockFetch.mockReset();
    mockQuery.mockReset();
    mockDelete.mockReset();
  });

  it('--delete (HEAD) removes only 404 and 410', async () => {
    const { deleted, output } = await runScript(['--delete'], CASES);
    expect(deleted.sort()).toEqual(['http-404', 'http-410']);
    expect(output).toContain('7 job(s) could not be verified and were kept');
    expect(output).toContain('2 x HTTP 403');
    expect(output).toContain('1 x HTTP 429');
    expect(output).toContain('ENOTFOUND');
  });

  it('keeps a live job whose site answers HEAD with 404', async () => {
    const { deleted } = await runScript(['--delete'], {
      'head-404-get-200': ({ method }) => page(method === 'HEAD' ? 404 : 200)(),
      'head-404-get-403': ({ method }) => page(method === 'HEAD' ? 404 : 403)(),
      'head-404-get-404': page(404)
    });
    expect(deleted).toEqual(['head-404-get-404']);
  });

  it('--content --delete also removes a loaded page with an expired message', async () => {
    const { deleted } = await runScript(['--content', '--delete'], {
      ...CASES,
      'expired-message': page(200, EXPIRED)
    });
    expect(deleted.sort()).toEqual(['expired-message', 'http-404', 'http-410']);
  });

  it('--dry-run deletes nothing', async () => {
    const { deleted } = await runScript(['--dry-run', '--delete'], CASES);
    expect(deleted).toEqual([]);
  });

  it('never deletes a job of another scraper on the same CIF, even on 404', async () => {
    const { deleted } = await runScript(['--delete'], { 'http-404': page(404) }, 'https://other.example/');
    expect(deleted).toEqual([]);
  });
});
