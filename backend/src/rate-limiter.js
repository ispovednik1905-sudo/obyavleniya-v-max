function sleep(duration) {
  return new Promise((resolve) => setTimeout(resolve, duration));
}

export function createTargetRateLimiter({
  now = Date.now,
  wait = sleep,
} = {}) {
  const nextAvailableAt = new Map();
  const tails = new Map();

  return async (platform, targetId) => {
    const key = platform === 'vk' ? 'vk' : `max:${targetId}`;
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

export const waitForTargetRateLimit = createTargetRateLimiter();
