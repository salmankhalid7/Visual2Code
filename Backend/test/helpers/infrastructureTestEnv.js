// Imported first by the infrastructure test, before src/env.js loads:
// a queue of its own (so a running worker doesn't take its jobs) and short
// retry delays (so three attempts fit within the test's wait).
process.env.REDIS_KEY_PREFIX ??= `v2c-test-infra-${process.pid}`;
process.env.JOB_BACKOFF_DELAY_MS ??= "200";
