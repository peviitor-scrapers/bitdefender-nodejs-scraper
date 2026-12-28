/**
 * Decides what one URL check says about a job.
 *
 *   active  - the page answered and the job is there
 *   gone    - HTTP 404/410, or the page loaded and says the job expired
 *   unknown - anything else: 403, 429, 5xx, timeout, network error, anti-bot page
 *
 * Only "gone" may lead to a deletion. A blocked or failed request says nothing
 * about the job, so those jobs are kept and checked again on the next run.
 */
const GONE_STATUSES = [404, 410];

export function classifyCheck(check) {
  const { status, httpStatus, error } = check;

  if (GONE_STATUSES.includes(httpStatus)) {
    return { verdict: "gone", reason: `HTTP ${httpStatus}` };
  }
  if (status === "active") {
    return { verdict: "active", reason: null };
  }
  // The expired message only counts on a page that really loaded.
  if (status === "expired" && httpStatus >= 200 && httpStatus < 300) {
    return { verdict: "gone", reason: "expired message on page" };
  }
  if (httpStatus > 0) {
    return { verdict: "unknown", reason: `HTTP ${httpStatus}` };
  }
  return { verdict: "unknown", reason: `no response (${error || "unknown error"})` };
}

/** Prints the kept jobs: total, count per reason, then each job. */
export function logUnknown(unknown, log = console.log) {
  if (unknown.length === 0) return;

  const counts = new Map();
  for (const { reason } of unknown) counts.set(reason, (counts.get(reason) || 0) + 1);

  log(`\n${unknown.length} job(s) could not be verified and were kept:`);
  for (const [reason, count] of counts) log(`  ${count} x ${reason}`);
  for (const { job, reason } of unknown) log(`  ${job.title} | ${job.url} | ${reason}`);
}
