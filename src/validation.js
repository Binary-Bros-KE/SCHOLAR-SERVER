import { fail } from './errors.js';

export function text(value, max = 200) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) fail(400, 'INVALID_INPUT');
  return value.trim();
}

export function email(value) {
  const normalized = text(value, 254).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) fail(400, 'INVALID_EMAIL');
  return normalized;
}

// Institution users may pick any password of 5 or more characters, PINs included.
export function password(value) {
  if (typeof value !== 'string' || value.length < 5 || Buffer.byteLength(value, 'utf8') > 1024) {
    fail(400, 'PASSWORD_TOO_SHORT');
  }
  return value;
}

// Platform operators can reach every institution, so their passwords stay long.
export function operatorPassword(value) {
  if (typeof value !== 'string' || value.length < 12 || Buffer.byteLength(value, 'utf8') > 1024) {
    fail(400, 'PASSWORD_REQUIRES_12_CHARACTERS');
  }
  return value;
}

export function uuid(value) {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
    fail(400, 'INVALID_ID');
  }
  return value.toLowerCase();
}

export function role(value) {
  if (!['admin', 'staff', 'viewer'].includes(value)) fail(400, 'INVALID_ROLE');
  return value;
}

export function token(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{43}$/.test(value)) fail(401, 'UNAUTHORIZED');
  return value;
}

export function fields(body, allowed, required = allowed) {
  if (!body || typeof body !== 'object' || Array.isArray(body)
      || Object.keys(body).some((key) => !allowed.includes(key))
      || required.some((key) => !Object.hasOwn(body, key))) fail(400, 'INVALID_INPUT');
}
