export type VisionErrorCode =
  | 'QUOTA_EXHAUSTED'
  | 'RATE_LIMITED'
  | 'SERVICE_UNAVAILABLE'
  | 'TIMEOUT'
  | 'NETWORK_ERROR'
  | 'INVALID_IMAGE'
  | 'AUTH_ERROR'
  | 'MISSING_KEY'
  | 'THROTTLED'
  | 'SERVER_ERROR'
  | 'CANCELLED';

export interface ClassifiedVisionError {
  code: VisionErrorCode;
  httpStatus: number;
  retryable: boolean;
  retryAfterSec: number | null;
  fallbackRecommended: boolean;
  isDailyQuota: boolean;
  message: string;
}

const MIN_RETRY_AFTER_SEC = 1;
const MAX_RETRY_AFTER_SEC = 3600;
const DAILY_QUOTA_DEFAULT_COOLDOWN_SEC = 180;
const DAILY_QUOTA_MAX_COOLDOWN_SEC = 600;
const RATE_LIMIT_DEFAULT_COOLDOWN_SEC = 30;
const RATE_LIMIT_MAX_COOLDOWN_SEC = 300;
const SERVICE_UNAVAILABLE_COOLDOWN_SEC = 15;
const SERVICE_UNAVAILABLE_MAX_COOLDOWN_SEC = 120;
const AUTH_ERROR_COOLDOWN_SEC = 60;

function clampSec(value: number, min = MIN_RETRY_AFTER_SEC, max = MAX_RETRY_AFTER_SEC): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.ceil(value)));
}

/**
 * Parses an HTTP Retry-After header (delta-seconds or HTTP-date) into whole seconds.
 */
export function parseRetryAfterSeconds(raw: unknown, nowMs = Date.now()): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return clampSec(raw);
  }
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const secs = Number(trimmed);
    return secs > 0 ? clampSec(secs) : null;
  }

  const parsedDate = Date.parse(trimmed);
  if (Number.isFinite(parsedDate)) {
    const diffSec = (parsedDate - nowMs) / 1000;
    return diffSec > 0 ? clampSec(diffSec) : null;
  }

  return null;
}

function readHeaderCaseInsensitive(headers: unknown, target: string): string | null {
  if (!headers || typeof headers !== 'object') return null;
  const lowerTarget = target.toLowerCase();
  if ('get' in headers && typeof (headers as { get?: unknown }).get === 'function') {
    const val = (headers as { get: (k: string) => unknown }).get(target);
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  for (const [k, v] of Object.entries(headers as Record<string, unknown>)) {
    if (k.toLowerCase() === lowerTarget) {
      if (typeof v === 'string' && v.trim()) return v.trim();
      if (Array.isArray(v) && typeof v[0] === 'string' && v[0].trim()) return v[0].trim();
    }
  }
  return null;
}

function extractRetryDelayFromText(text: string): number | null {
  // Matches Google API error details like "retryDelay":"32s" or "Please retry in 14.2s."
  const retryDelayJson = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/i.exec(text);
  if (retryDelayJson?.[1]) {
    return clampSec(Number(retryDelayJson[1]));
  }
  const retryInPhrase = /retry\s+(?:again\s+)?in\s+(\d+(?:\.\d+)?)\s*(?:s|sec|second)/i.exec(text);
  if (retryInPhrase?.[1]) {
    return clampSec(Number(retryInPhrase[1]));
  }
  return null;
}

export function extractRetryAfterFromError(err: unknown, nowMs = Date.now()): number | null {
  if (!err || typeof err !== 'object') return null;
  const obj = err as {
    retryAfterSec?: unknown;
    headers?: unknown;
    response?: { headers?: unknown };
    message?: unknown;
  };
  if (typeof obj.retryAfterSec === 'number' && Number.isFinite(obj.retryAfterSec) && obj.retryAfterSec > 0) {
    return clampSec(obj.retryAfterSec);
  }
  const fromHeaders =
    readHeaderCaseInsensitive(obj.headers, 'retry-after') ??
    readHeaderCaseInsensitive(obj.response?.headers, 'retry-after');
  const parsedHeader = parseRetryAfterSeconds(fromHeaders, nowMs);
  if (parsedHeader !== null) return parsedHeader;

  if (typeof obj.message === 'string') {
    return extractRetryDelayFromText(obj.message);
  }
  return null;
}

export function defaultCooldownForCode(code: VisionErrorCode): number | null {
  switch (code) {
    case 'QUOTA_EXHAUSTED':
      return DAILY_QUOTA_DEFAULT_COOLDOWN_SEC;
    case 'RATE_LIMITED':
      return RATE_LIMIT_DEFAULT_COOLDOWN_SEC;
    case 'SERVICE_UNAVAILABLE':
      return SERVICE_UNAVAILABLE_COOLDOWN_SEC;
    case 'TIMEOUT':
    case 'NETWORK_ERROR':
      return 5;
    case 'AUTH_ERROR':
    case 'MISSING_KEY':
      return AUTH_ERROR_COOLDOWN_SEC;
    case 'SERVER_ERROR':
      return 10;
    default:
      return null;
  }
}

export function classifyUpstreamError(err: unknown, nowMs = Date.now()): ClassifiedVisionError {
  if (err && typeof err === 'object' && 'classified' in err) {
    const existing = (err as { classified?: ClassifiedVisionError }).classified;
    if (existing) return existing;
  }

  const obj = (err && typeof err === 'object' ? err : {}) as {
    status?: unknown;
    statusCode?: unknown;
    code?: unknown;
    name?: unknown;
    message?: unknown;
    cause?: { code?: unknown; message?: unknown };
  };

  const status =
    typeof obj.status === 'number'
      ? obj.status
      : typeof obj.statusCode === 'number'
        ? obj.statusCode
        : 0;
  const rawMessage = typeof obj.message === 'string' ? obj.message : String(err ?? '');
  const lower = rawMessage.toLowerCase();
  const causeCode = String(obj.cause?.code ?? obj.code ?? '').toUpperCase();
  const retryAfterSec = extractRetryAfterFromError(err, nowMs);

  if (rawMessage.includes('GEMINI_API_KEY')) {
    return {
      code: 'MISSING_KEY',
      httpStatus: 503,
      retryable: false,
      retryAfterSec: AUTH_ERROR_COOLDOWN_SEC,
      fallbackRecommended: true,
      isDailyQuota: false,
      message: 'Cloud vision API key is not configured. Using on-device detection where available.',
    };
  }

  if (
    obj.name === 'AbortError' ||
    obj.name === 'TimeoutError' ||
    causeCode === 'UND_ERR_CONNECT_TIMEOUT' ||
    causeCode === 'UND_ERR_HEADERS_TIMEOUT' ||
    causeCode === 'ETIMEDOUT' ||
    lower.includes('timed out') ||
    lower.includes('timeout')
  ) {
    return {
      code: 'TIMEOUT',
      httpStatus: 504,
      retryable: true,
      retryAfterSec,
      fallbackRecommended: true,
      isDailyQuota: false,
      message: 'Cloud vision took too long to respond.',
    };
  }

  if (
    causeCode === 'ECONNRESET' ||
    causeCode === 'ECONNREFUSED' ||
    causeCode === 'ENOTFOUND' ||
    causeCode === 'EAI_AGAIN' ||
    causeCode === 'UND_ERR_SOCKET' ||
    lower.includes('fetch failed') ||
    lower.includes('network error') ||
    lower.includes('socket hang up')
  ) {
    return {
      code: 'NETWORK_ERROR',
      httpStatus: 502,
      retryable: true,
      retryAfterSec,
      fallbackRecommended: true,
      isDailyQuota: false,
      message: 'Could not reach the cloud vision service due to a network error.',
    };
  }

  const mentionsQuota =
    lower.includes('resource_exhausted') ||
    lower.includes('quota') ||
    lower.includes('billing') ||
    lower.includes('free_tier') ||
    lower.includes('limit: 0');
  const isDailyQuota =
    mentionsQuota &&
    (lower.includes('per day') ||
      lower.includes('per_day') ||
      lower.includes('daily') ||
      lower.includes('exceeded your current quota') ||
      lower.includes('limit: 0') ||
      lower.includes('billing') ||
      lower.includes('plan and billing'));

  if (status === 429 || mentionsQuota || lower.includes('too many requests') || lower.includes('rate limit')) {
    if (isDailyQuota && (retryAfterSec === null || retryAfterSec > 15)) {
      const wait = clampSec(
        retryAfterSec ?? DAILY_QUOTA_DEFAULT_COOLDOWN_SEC,
        15,
        DAILY_QUOTA_MAX_COOLDOWN_SEC,
      );
      return {
        code: 'QUOTA_EXHAUSTED',
        httpStatus: 429,
        retryable: false,
        retryAfterSec: wait,
        fallbackRecommended: true,
        isDailyQuota: true,
        message:
          'Cloud vision quota has been reached. Please wait briefly before retrying, or attach a billing-enabled API key in Settings > Secrets.',
      };
    }

    const clampedExplicit =
      retryAfterSec !== null ? clampSec(retryAfterSec, 1, RATE_LIMIT_MAX_COOLDOWN_SEC) : null;
    return {
      code: 'RATE_LIMITED',
      httpStatus: 429,
      retryable: true,
      retryAfterSec: clampedExplicit,
      fallbackRecommended: true,
      isDailyQuota: false,
      message: 'Cloud vision is temporarily rate-limited. Please wait a moment and try again.',
    };
  }

  if (status === 401 || status === 403) {
    return {
      code: 'AUTH_ERROR',
      httpStatus: status,
      retryable: false,
      retryAfterSec: AUTH_ERROR_COOLDOWN_SEC,
      fallbackRecommended: true,
      isDailyQuota: false,
      message: 'Cloud vision rejected the configured API key or permissions. Check Settings > Secrets.',
    };
  }

  if (status === 400) {
    return {
      code: 'INVALID_IMAGE',
      httpStatus: 400,
      retryable: false,
      retryAfterSec: null,
      fallbackRecommended: false,
      isDailyQuota: false,
      message: 'The photograph could not be accepted by the vision service. Try another JPEG, PNG, or WebP image.',
    };
  }

  if (status === 502 || status === 503 || status === 504 || lower.includes('overloaded') || lower.includes('unavailable')) {
    return {
      code: 'SERVICE_UNAVAILABLE',
      httpStatus: 503,
      retryable: true,
      retryAfterSec,
      fallbackRecommended: true,
      isDailyQuota: false,
      message: 'Cloud vision is temporarily busy. Please retry in a moment.',
    };
  }

  return {
    code: 'SERVER_ERROR',
    httpStatus: status >= 500 && status < 600 ? status : 502,
    retryable: false,
    retryAfterSec: retryAfterSec ?? 10,
    fallbackRecommended: true,
    isDailyQuota: false,
    message: 'Cloud vision encountered an unexpected error. Please try again shortly.',
  };
}

export class VisionGatewayError extends Error {
  readonly classified: ClassifiedVisionError;

  constructor(classified: ClassifiedVisionError) {
    super(classified.message);
    this.name = 'VisionGatewayError';
    this.classified = classified;
  }
}

export function computeBackoffMs(
  attempt: number,
  retryAfterSec: number | null,
  baseMs = 700,
  maxMs = 6000,
  jitterFn: () => number = Math.random,
): number {
  const exp = Math.min(maxMs, baseMs * Math.pow(2, Math.max(0, attempt - 1)));
  const jitter = Math.round(jitterFn() * Math.min(350, exp * 0.25));
  const computed = exp + jitter;
  if (retryAfterSec !== null && retryAfterSec > 0) {
    return Math.min(maxMs, Math.max(computed, retryAfterSec * 1000));
  }
  return Math.min(maxMs, computed);
}

interface BreakerEntry {
  openUntilMs: number;
  consecutiveFailures: number;
  lastCode: VisionErrorCode | null;
  lastMessage: string | null;
}

export interface ModelCircuitBreaker {
  isOpen(model: string): {
    open: boolean;
    retryAfterSec: number;
    openUntilMs: number;
    code: VisionErrorCode | null;
    message: string | null;
  };
  recordSuccess(model: string): void;
  recordFailure(model: string, classified: ClassifiedVisionError): number;
  getEarliestRecovery(models: readonly string[]): {
    allOpen: boolean;
    retryAfterSec: number;
    openUntilMs: number | null;
    code: VisionErrorCode | null;
    message: string | null;
  };
  reset(): void;
}

export function createModelCircuitBreaker(nowFn: () => number = () => Date.now()): ModelCircuitBreaker {
  const states = new Map<string, BreakerEntry>();

  const getOrInit = (model: string): BreakerEntry => {
    const existing = states.get(model);
    if (existing) return existing;
    const fresh: BreakerEntry = {
      openUntilMs: 0,
      consecutiveFailures: 0,
      lastCode: null,
      lastMessage: null,
    };
    states.set(model, fresh);
    return fresh;
  };

  return {
    isOpen(model: string) {
      const entry = states.get(model);
      if (!entry || entry.openUntilMs <= nowFn()) {
        return { open: false, retryAfterSec: 0, openUntilMs: 0, code: null, message: null };
      }
      const remainingSec = Math.max(1, Math.ceil((entry.openUntilMs - nowFn()) / 1000));
      return {
        open: true,
        retryAfterSec: remainingSec,
        openUntilMs: entry.openUntilMs,
        code: entry.lastCode,
        message: entry.lastMessage,
      };
    },

    recordSuccess(model: string) {
      states.delete(model);
    },

    recordFailure(model: string, classified: ClassifiedVisionError): number {
      const entry = getOrInit(model);
      entry.consecutiveFailures += 1;
      entry.lastCode = classified.code;
      entry.lastMessage = classified.message;

      let cooldownSec = 0;
      if (classified.code === 'QUOTA_EXHAUSTED') {
        cooldownSec = clampSec(
          classified.retryAfterSec ?? DAILY_QUOTA_DEFAULT_COOLDOWN_SEC,
          15,
          DAILY_QUOTA_MAX_COOLDOWN_SEC,
        );
      } else if (classified.code === 'RATE_LIMITED') {
        const escalated = RATE_LIMIT_DEFAULT_COOLDOWN_SEC * Math.pow(2, Math.min(3, entry.consecutiveFailures - 1));
        cooldownSec = clampSec(
          Math.max(classified.retryAfterSec ?? 0, escalated),
          5,
          RATE_LIMIT_MAX_COOLDOWN_SEC,
        );
      } else if (classified.code === 'AUTH_ERROR' || classified.code === 'MISSING_KEY') {
        cooldownSec = AUTH_ERROR_COOLDOWN_SEC;
      } else if (
        (classified.code === 'SERVICE_UNAVAILABLE' || classified.code === 'TIMEOUT' || classified.code === 'NETWORK_ERROR') &&
        entry.consecutiveFailures >= 2
      ) {
        const escalated = SERVICE_UNAVAILABLE_COOLDOWN_SEC * Math.pow(2, Math.min(3, entry.consecutiveFailures - 2));
        cooldownSec = clampSec(
          Math.max(classified.retryAfterSec ?? 0, escalated),
          5,
          SERVICE_UNAVAILABLE_MAX_COOLDOWN_SEC,
        );
      }

      if (cooldownSec > 0) {
        entry.openUntilMs = Math.max(entry.openUntilMs, nowFn() + cooldownSec * 1000);
      }
      return cooldownSec;
    },

    getEarliestRecovery(models: readonly string[]) {
      const now = nowFn();
      let earliestOpenUntil = Infinity;
      let earliestCode: VisionErrorCode | null = null;
      let earliestMessage: string | null = null;
      for (const m of models) {
        const entry = states.get(m);
        if (!entry || entry.openUntilMs <= now) {
          return { allOpen: false, retryAfterSec: 0, openUntilMs: null, code: null, message: null };
        }
        if (entry.openUntilMs < earliestOpenUntil) {
          earliestOpenUntil = entry.openUntilMs;
          earliestCode = entry.lastCode;
          earliestMessage = entry.lastMessage;
        }
      }
      if (!Number.isFinite(earliestOpenUntil)) {
        return { allOpen: false, retryAfterSec: 0, openUntilMs: null, code: null, message: null };
      }
      return {
        allOpen: true,
        retryAfterSec: Math.max(1, Math.ceil((earliestOpenUntil - now) / 1000)),
        openUntilMs: earliestOpenUntil,
        code: earliestCode,
        message: earliestMessage,
      };
    },

    reset() {
      states.clear();
    },
  };
}

export interface TtlCache<T> {
  get(key: string): T | null;
  set(key: string, value: T): void;
  has(key: string): boolean;
  delete(key: string): void;
  clear(): void;
  readonly size: number;
}

export function createTtlCache<T>(
  maxEntries: number,
  ttlMs: number,
  nowFn: () => number = () => Date.now(),
): TtlCache<T> {
  const store = new Map<string, { value: T; expiresAt: number }>();

  return {
    get(key: string): T | null {
      const entry = store.get(key);
      if (!entry) return null;
      if (nowFn() > entry.expiresAt) {
        store.delete(key);
        return null;
      }
      // Refresh recency for lightweight LRU eviction
      store.delete(key);
      store.set(key, entry);
      return entry.value;
    },
    set(key: string, value: T): void {
      if (store.has(key)) store.delete(key);
      while (store.size >= maxEntries) {
        const oldest = store.keys().next().value;
        if (oldest === undefined) break;
        store.delete(oldest);
      }
      store.set(key, { value, expiresAt: nowFn() + ttlMs });
    },
    has(key: string): boolean {
      const entry = store.get(key);
      if (!entry) return false;
      if (nowFn() > entry.expiresAt) {
        store.delete(key);
        return false;
      }
      return true;
    },
    delete(key: string): void {
      store.delete(key);
    },
    clear(): void {
      store.clear();
    },
    get size(): number {
      return store.size;
    },
  };
}

export interface InFlightDeduplicator<T> {
  has(key: string): boolean;
  run(key: string, factory: () => Promise<T>): Promise<T>;
  readonly size: number;
}

export function createInFlightDeduplicator<T>(): InFlightDeduplicator<T> {
  const active = new Map<string, Promise<T>>();

  return {
    has(key: string): boolean {
      return active.has(key);
    },
    run(key: string, factory: () => Promise<T>): Promise<T> {
      const existing = active.get(key);
      if (existing) return existing;
      const promise = Promise.resolve()
        .then(factory)
        .finally(() => {
          if (active.get(key) === promise) {
            active.delete(key);
          }
        });
      active.set(key, promise);
      return promise;
    },
    get size(): number {
      return active.size;
    },
  };
}

export interface RateLimitDecision {
  allowed: boolean;
  remaining: number;
  retryAfterSec: number;
}

export function createRateLimiter(
  maxRequests: number,
  windowMs = 60_000,
  nowFn: () => number = () => Date.now(),
): (clientKey: string) => RateLimitDecision {
  const buckets = new Map<string, { count: number; resetAt: number }>();

  return (clientKey: string): RateLimitDecision => {
    const now = nowFn();
    const entry = buckets.get(clientKey);
    if (!entry || now >= entry.resetAt) {
      buckets.set(clientKey, { count: 1, resetAt: now + windowMs });
      if (buckets.size > 500) {
        for (const [k, v] of buckets.entries()) {
          if (now >= v.resetAt) buckets.delete(k);
        }
      }
      return { allowed: true, remaining: Math.max(0, maxRequests - 1), retryAfterSec: 0 };
    }
    if (entry.count >= maxRequests) {
      const retryAfterSec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      return { allowed: false, remaining: 0, retryAfterSec };
    }
    entry.count += 1;
    return { allowed: true, remaining: Math.max(0, maxRequests - entry.count), retryAfterSec: 0 };
  };
}

export async function withExponentialRetry<T>(
  task: (attempt: number) => Promise<T>,
  options: {
    maxRetries?: number;
    baseMs?: number;
    maxInlineWaitSec?: number;
    sleep?: (ms: number) => Promise<void>;
    jitterFn?: () => number;
    nowFn?: () => number;
  } = {},
): Promise<T> {
  const maxRetries = options.maxRetries ?? 1;
  const baseMs = options.baseMs ?? 700;
  const maxInlineWaitSec = options.maxInlineWaitSec ?? 6;
  const sleep = options.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  const nowFn = options.nowFn ?? (() => Date.now());
  const jitterFn = options.jitterFn ?? Math.random;

  let attempt = 0;
  while (true) {
    try {
      return await task(attempt);
    } catch (err) {
      const classified = classifyUpstreamError(err, nowFn());
      const canWaitInline =
        classified.retryAfterSec === null || classified.retryAfterSec <= maxInlineWaitSec;
      if (attempt >= maxRetries || !classified.retryable || classified.isDailyQuota || !canWaitInline) {
        throw new VisionGatewayError(classified);
      }
      attempt += 1;
      const delayMs = computeBackoffMs(
        attempt,
        classified.retryAfterSec,
        baseMs,
        maxInlineWaitSec * 1000,
        jitterFn,
      );
      await sleep(delayMs);
    }
  }
}

export async function executeVisionWithFailover<M extends string, T>(options: {
  models: readonly M[];
  breaker: ModelCircuitBreaker;
  callModel: (model: M) => Promise<T>;
  maxRetriesPerModel?: number;
  maxInlineWaitSec?: number;
  sleep?: (ms: number) => Promise<void>;
  jitterFn?: () => number;
  nowFn?: () => number;
  onFallback?: (fromModel: M, toModel: M, classified: ClassifiedVisionError) => void;
}): Promise<{ result: T; model: M }> {
  const {
    models,
    breaker,
    callModel,
    maxRetriesPerModel = 1,
    maxInlineWaitSec = 6,
    sleep,
    jitterFn,
    nowFn = () => Date.now(),
    onFallback,
  } = options;

  const recovery = breaker.getEarliestRecovery(models);
  if (recovery.allOpen) {
    const code = recovery.code ?? 'QUOTA_EXHAUSTED';
    throw new VisionGatewayError({
      code,
      httpStatus: code === 'QUOTA_EXHAUSTED' || code === 'RATE_LIMITED' ? 429 : 503,
      retryable: false,
      retryAfterSec: recovery.retryAfterSec,
      fallbackRecommended: true,
      isDailyQuota: code === 'QUOTA_EXHAUSTED',
      message:
        recovery.message ||
        'Cloud vision is temporarily cooling down after reaching its limit. Please retry shortly.',
    });
  }

  let lastClassified: ClassifiedVisionError | null = null;
  const available = models.filter((m) => !breaker.isOpen(m).open);

  for (let i = 0; i < available.length; i += 1) {
    const model = available[i];
    try {
      const result = await withExponentialRetry(() => callModel(model), {
        maxRetries: maxRetriesPerModel,
        maxInlineWaitSec,
        sleep,
        jitterFn,
        nowFn,
      });
      breaker.recordSuccess(model);
      return { result, model };
    } catch (err) {
      const classified = classifyUpstreamError(err, nowFn());
      breaker.recordFailure(model, classified);
      lastClassified = classified;

      // Never fail over on invalid image input or invalid API key across same-key models
      if (
        classified.code === 'INVALID_IMAGE' ||
        classified.code === 'AUTH_ERROR' ||
        classified.code === 'MISSING_KEY'
      ) {
        // Also open sibling models on key/auth error so subsequent requests short-circuit
        if (classified.code === 'AUTH_ERROR' || classified.code === 'MISSING_KEY') {
          for (let j = i + 1; j < available.length; j += 1) {
            breaker.recordFailure(available[j], classified);
          }
        }
        throw new VisionGatewayError(classified);
      }

      const nextModel = available[i + 1];
      if (nextModel && onFallback) {
        onFallback(model, nextModel, classified);
      }
    }
  }

  const finalRecovery = breaker.getEarliestRecovery(models);
  if (lastClassified) {
    throw new VisionGatewayError({
      ...lastClassified,
      retryAfterSec: finalRecovery.allOpen
        ? finalRecovery.retryAfterSec
        : (lastClassified.retryAfterSec ?? defaultCooldownForCode(lastClassified.code)),
    });
  }

  throw new VisionGatewayError({
    code: 'SERVICE_UNAVAILABLE',
    httpStatus: 503,
    retryable: true,
    retryAfterSec: 15,
    fallbackRecommended: true,
    isDailyQuota: false,
    message: 'No cloud vision model is currently available. Please retry in a moment.',
  });
}
