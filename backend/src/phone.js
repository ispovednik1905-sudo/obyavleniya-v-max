export function normalizePhone(raw) {
  const digits = String(raw ?? '').replace(/\D/g, '');
  if (!digits) return null;
  let normalized = digits;
  if (normalized.length === 11 && normalized.startsWith('8')) {
    normalized = `7${normalized.slice(1)}`;
  } else if (normalized.length === 10 && normalized.startsWith('9')) {
    normalized = `7${normalized}`;
  }
  if (normalized.length < 10 || normalized.length > 15) return null;
  return normalized;
}

export function isValidPhone(raw) {
  return normalizePhone(raw) !== null;
}