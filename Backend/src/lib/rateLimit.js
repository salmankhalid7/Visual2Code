import { httpError } from "./httpError.js";
import { logger } from "./logger.js";

const log = logger.child({ component: "rate-limit" });

/**
 * Fixed-window counters in Redis: each key counts hits per window
 * (e.g. per minute) and expires with it. Shared by every API process, so
 * limits hold across restarts and multiple servers.
 */
export function createRateLimiter(getRedis, { prefix = "v2c", now = () => Date.now() } = {}) {
  return {
    /** Counts one hit; returns { allowed, limit, remaining, resetSeconds }. */
    async hit(key, limit, windowSeconds) {
      const windowIndex = Math.floor(now() / 1000 / windowSeconds);
      const redisKey = `${prefix}:rl:${key}:${windowIndex}`;
      const [[incrError, count]] = await getRedis().multi()
        .incr(redisKey)
        .expire(redisKey, windowSeconds, "NX")
        .exec();
      if (incrError) throw incrError;
      const resetSeconds = Math.max(1, (windowIndex + 1) * windowSeconds - Math.floor(now() / 1000));
      return { allowed: count <= limit, limit, remaining: Math.max(0, limit - count), resetSeconds };
    },
  };
}

let lastFailureLog = 0;

/**
 * Express middleware enforcing one or more limits. Each rule:
 *   { name, limit, windowSeconds, key: (req) => string | null }
 * A rule whose key is null is skipped. Over any limit: 429 with Retry-After.
 * Standard RateLimit-* headers report the tightest rule. If Redis is down the
 * request is let through and a warning logged: an outage of the limiter
 * should not take the whole API down with it.
 */
export function rateLimit(limiter, rules) {
  return async (req, res, next) => {
    let tightest = null;
    try {
      for (const rule of rules) {
        const key = rule.key(req);
        if (!key) continue;
        const result = await limiter.hit(`${rule.name}:${key}`, rule.limit, rule.windowSeconds);
        if (!tightest || result.remaining < tightest.remaining) tightest = result;
        if (!result.allowed) {
          res.set("Retry-After", String(result.resetSeconds));
          setHeaders(res, result);
          return next(httpError(429, rule.message ?? "Too many requests. Please slow down and try again shortly."));
        }
      }
    } catch (error) {
      if (Date.now() - lastFailureLog > 60_000) {
        lastFailureLog = Date.now();
        log.warn("Rate limiter unavailable; allowing requests", { error: error?.message });
      }
      return next();
    }
    if (tightest) setHeaders(res, tightest);
    next();
  };
}

function setHeaders(res, result) {
  res.set({
    "RateLimit-Limit": String(result.limit),
    "RateLimit-Remaining": String(result.remaining),
    "RateLimit-Reset": String(result.resetSeconds),
  });
}
