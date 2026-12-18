import crypto from 'crypto';
import * as ff from '@google-cloud/functions-framework';
import { clearWorkflowCache } from './auth_utils';
import { sanitizeLookerHost } from './oauth';

function extractProvidedSecret(req: ff.Request): string {
  const headerSecret = req.headers['x-cache-invalidation-secret'];
  if (typeof headerSecret === 'string' && headerSecret.trim()) {
    return headerSecret.trim();
  }

  const authHeader = req.headers['authorization'];
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    return authHeader.substring('Bearer '.length).trim();
  }

  return '';
}

const SHA256_HEX_REGEX = /^[a-f0-9]{64}$/;

function timingSafeHexEquals(expectedHex: string, providedHex: string): boolean {
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  const providedBuf = Buffer.from(providedHex, 'hex');
  if (expectedBuf.length !== providedBuf.length || expectedBuf.length !== 32) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

/**
 * Handles POST /cache/invalidate to clear the in-memory production `index.md` cache.
 * Fails closed (403 Forbidden) when `CACHE_INVALIDATION_SECRET_SHA256` is unset or empty.
 * - Set `CACHE_INVALIDATION_SECRET_SHA256` to a 64-char hex SHA-256 digest to require
 *   `X-Cache-Invalidation-Secret: <secret>` or `Authorization: Bearer <secret>`.
 * - Set `CACHE_INVALIDATION_SECRET_SHA256=OPEN` to explicitly opt into unauthenticated
 *   cache invalidation.
 */
export function handleCacheInvalidation(req: ff.Request, res: ff.Response): void {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method Not Allowed' });
    return;
  }

  const rawConfigured = (process.env.CACHE_INVALIDATION_SECRET_SHA256 || '').trim();
  if (!rawConfigured) {
    res.status(403).json({
      error: 'forbidden',
      message: 'Cache invalidation endpoint is disabled because CACHE_INVALIDATION_SECRET_SHA256 is not configured.'
    });
    return;
  }

  if (rawConfigured !== 'OPEN') {
    const configuredHash = rawConfigured.toLowerCase();
    const providedSecret = extractProvidedSecret(req);
    const providedHash = providedSecret
      ? crypto.createHash('sha256').update(providedSecret, 'utf8').digest('hex')
      : '';
    if (
      !SHA256_HEX_REGEX.test(configuredHash) ||
      !providedHash ||
      !timingSafeHexEquals(configuredHash, providedHash)
    ) {
      res.status(401).json({
        error: 'unauthorized',
        message: 'Invalid or missing cache invalidation secret.'
      });
      return;
    }
  }

  const rawHost =
    (req.body && (req.body.instanceHost || req.body.instance_host)) ||
    (req.query && (req.query.instanceHost || req.query.instance_host)) ||
    '';
  const targetHost = rawHost ? sanitizeLookerHost(String(rawHost)) : '';

  const clearedEntries = clearWorkflowCache(targetHost || undefined);
  res.status(200).json({
    success: true,
    scope: targetHost || 'all',
    cleared_entries: clearedEntries,
    timestamp: new Date().toISOString()
  });
}
