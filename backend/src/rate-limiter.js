function sleep(duration) {
  return new Promise((resolve) => setTimeout(resolve, duration));
}

export { sleep };

export function createSlidingWindowLimiter({ limit, windowMs, now = Date.now }) {
  const hits = new Map();
  let lastSweep = 0;

  function prune(key, timestamp) {
    const existing = hits.get(key) || [];
    return existing.filter((hit) => timestamp - hit < windowMs);
  }

  function sweep(timestamp) {
    if (timestamp - lastSweep < windowMs) return;
    lastSweep = timestamp;
    for (const [key, stamps] of hits.entries()) {
      const recent = stamps.filter((stamp) => timestamp - stamp < windowMs);
      if (recent.length) hits.set(key, recent);
      else hits.delete(key);
    }
  }

  return {
    allow(key, cost = 1) {
      const timestamp = now();
      sweep(timestamp);
      const recent = prune(key, timestamp);
      if (recent.length + cost > limit) {
        hits.set(key, recent);
        return false;
      }
      for (let index = 0; index < cost; index += 1) recent.push(timestamp);
      hits.set(key, recent);
      return true;
    },
    reset(key) {
      hits.delete(key);
    },
  };
}

export function createTargetRateLimiter({ now = Date.now, wait = sleep } = {}) {
  const nextAvailableAt = new Map();
  const tails = new Map();

  return async (platform, targetId) => {
    const key = `${platform}:${targetId || 'global'}`;
    const interval = platform === 'vk' ? 1000 : 500;
    const previous = tails.get(key) || Promise.resolve();
    let release;
    const current = new Promise((resolve) => {
      release = resolve;
    });
    tails.set(key, current);
    await previous;

    try {
      const delay = Math.max(0, (nextAvailableAt.get(key) || 0) - now());
      if (delay) await wait(delay);
      nextAvailableAt.set(key, now() + interval);
    } finally {
      release();
      if (tails.get(key) === current) tails.delete(key);
    }
  };
}

export function createMaxApiLimiter({
  perSecond = 30,
  perChatIntervalMs = 500,
  now = Date.now,
  wait = sleep,
} = {}) {
  const chatTails = new Map();
  const chatNextAvailableAt = new Map();
  let globalStamps = [];

  async function waitGlobalSlot() {
    for (;;) {
      const timestamp = now();
      globalStamps = globalStamps.filter((stamp) => timestamp - stamp < 1000);
      if (globalStamps.length < perSecond) {
        globalStamps.push(timestamp);
        return;
      }
      await wait(1000 - (timestamp - globalStamps[0]) + 1);
    }
  }

  return async (chatId) => {
    const key = String(chatId);
    const previous = chatTails.get(key) || Promise.resolve();
    let release;
    const current = new Promise((resolve) => {
      release = resolve;
    });
    chatTails.set(key, current);
    await previous;
    try {
      const delay = Math.max(0, (chatNextAvailableAt.get(key) || 0) - now());
      if (delay) await wait(delay);
      await waitGlobalSlot();
      chatNextAvailableAt.set(key, now() + perChatIntervalMs);
    } finally {
      release();
      if (chatTails.get(key) === current) chatTails.delete(key);
    }
  };
}

export const waitForTargetRateLimit = createTargetRateLimiter();
export const waitForMaxRateLimit = createMaxApiLimiter();