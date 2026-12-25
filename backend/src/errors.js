export class AppError extends Error {
  constructor(code, statusCode = 400, message = code, details) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

export function fail(code, statusCode, message, details) {
  return new AppError(code, statusCode, message, details);
}

export const appErrors = {
  authInvalid: () => fail('auth.invalid', 401, 'Authentication failed'),
  authMissing: () => fail('auth.missing', 401, 'Authentication is required'),
  authExpired: () => fail('auth.expired', 401, 'Authentication data has expired'),
  adminForbidden: (statusCode = 403) => fail('admin.forbidden', statusCode, 'Forbidden'),
  adminRateLimited: () => fail('admin.rate_limited', 429, 'Too many authentication attempts'),
  validation: (message = 'Validation failed', details) => fail('validation.invalid', 400, message, details),
  validationField: (code, message) => fail(`validation.${code}`, 400, message),
  quotaExceeded: (scope = 'listings') =>
    fail('quota.exceeded', 429, `Daily quota exceeded for ${scope}`),
  mediaType: () => fail('media.type', 415, 'Unsupported image type'),
  mediaSize: () => fail('media.size', 413, 'Image is too large'),
  mediaMissing: () => fail('media.not_found', 404, 'Image not found'),
  listingNotFound: () => fail('listing.not_found', 404, 'Listing not found'),
  listingForbidden: () => fail('listing.forbidden', 403, 'Listing belongs to another user'),
  listingRejected: (reason) => fail('listing.rejected', 422, 'Listing was rejected by moderation', { reason }),
  listingDuplicate: (id) => fail('listing.duplicate', 409, 'Listing already exists', { id }),
  categoryNotFound: () => fail('validation.category', 400, 'Unknown category'),
  serviceUnavailable: (message = 'Service is unavailable') => fail('service.unavailable', 503, message),
  contentChannelNotFound: () => fail('content.channel_not_found', 404, 'Content channel not found'),
  contentPostNotFound: () => fail('content.post_not_found', 404, 'Content post not found'),
  contentPostBusy: () => fail('content.post_busy', 409, 'Content post is busy'),
  contentPostNotReady: () => fail('content.post_not_ready', 409, 'Content post is not ready'),
  contentPlanExists: () => fail('content.plan_exists', 409, 'Content plan already exists'),
  contentProviderNotConfigured: () =>
    fail('content.provider_not_configured', 503, 'PlusVibeAPI key is not configured'),
  serverError: () => fail('server.error', 500, 'Internal server error'),
};

export function isAppError(error) {
  return error instanceof AppError;
}

export function appErrorBody(error) {
  return {
    code: error.code || 'server.error',
    message: error.message || 'Internal server error',
    ...(error.details ? { details: error.details } : {}),
  };
}