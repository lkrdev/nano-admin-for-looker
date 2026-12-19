import * as ff from '@google-cloud/functions-framework';
import * as crypto from 'crypto';
import { verifyChallengeToken, ChallengeVerificationResult } from './challenge';
import { formatHostForLog } from './looker_logging_sdk';
import {
  FetchLookerUserFn,
  InstanceAuthMode,
  resolveInstanceAuthMode,
  sanitizeLookerHost,
  verifyLookerOAuthToken
} from './oauth';

const CANONICAL_LOOKER_USER_ID_REGEX = /^[1-9]\d{0,9}$/;

export interface AuthenticationResult {
  trustedInstanceHost: string;
  trustedUserId: string | null;
  userId: string | null; // Alias for backward compatibility
  status: ChallengeVerificationResult | 'forbidden';
  tokenAgeMs?: number;
  authMode?: InstanceAuthMode;
  challengeToken?: string;
}

export function isHostAllowed(host: string, allowedInstancesEnv?: string): boolean {
  if (!host || !host.trim()) {
    return false;
  }
  if (!allowedInstancesEnv || !allowedInstancesEnv.trim()) {
    return false;
  }
  const allowedList = allowedInstancesEnv
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  if (allowedList.length === 0) {
    return false;
  }
  return allowedList.includes(host.trim().toLowerCase());
}

function hashForLog(value: string): string {
  if (!value) return 'none';
  return crypto.createHash('sha256').update(value).digest('hex').substring(0, 16) + '...';
}

export function authenticateRequest(req: ff.Request): AuthenticationResult {
  const authHeader = req.headers['authorization'];
  const lookerUserIdHeader = req.headers['x-looker-user-id'];
  const rawInstanceHostHeader = req.headers['x-looker-instance-host'] || req.headers['x-looker-host'];

  console.log(`[DEBUG] authenticateRequest: Incoming headers - Authorization present: ${!!authHeader}, X-Looker-User-ID: "${lookerUserIdHeader}", X-Looker-Instance-Host present: ${!!rawInstanceHostHeader}`);

  const rawHost = String(rawInstanceHostHeader || '').trim();
  const sanitizedHost = sanitizeLookerHost(rawHost);
  const configuredMode = resolveInstanceAuthMode(sanitizedHost);

  // Validate host against LOOKER_ALLOWED_INSTANCES allowlist
  if (!isHostAllowed(sanitizedHost, process.env.LOOKER_ALLOWED_INSTANCES)) {
    console.warn(`[DEBUG] authenticateRequest: Request rejected. Host "${formatHostForLog(sanitizedHost)}" is not in LOOKER_ALLOWED_INSTANCES.`);
    return { trustedInstanceHost: sanitizedHost, trustedUserId: null, userId: null, status: 'forbidden', authMode: configuredMode };
  }

  // Strictly enforce configured OAuth-only instance policy: never allow server_proxy challenge
  // authentication or challenge provisioning on an instance configured for OAuth.
  if (configuredMode === 'oauth') {
    console.warn(`[DEBUG] authenticateRequest: Rejecting non-OAuth request on OAuth-configured host "${formatHostForLog(sanitizedHost)}".`);
    return {
      trustedInstanceHost: sanitizedHost,
      trustedUserId: null,
      userId: null,
      status: authHeader ? 'invalid' : 'missing',
      authMode: 'oauth'
    };
  }

  if (!authHeader || !lookerUserIdHeader) {
    console.log('[DEBUG] authenticateRequest: Missing Authorization or X-Looker-User-ID header');
    return { trustedInstanceHost: sanitizedHost, trustedUserId: null, userId: null, status: 'missing', authMode: 'server_proxy' };
  }

  const userId = String(lookerUserIdHeader).trim();
  if (!CANONICAL_LOOKER_USER_ID_REGEX.test(userId)) {
    console.log('[DEBUG] authenticateRequest: X-Looker-User-ID must be a canonical numeric ID (max 10 digits)');
    return { trustedInstanceHost: sanitizedHost, trustedUserId: null, userId: null, status: 'invalid', authMode: 'server_proxy' };
  }

  const isChallengeScheme =
    authHeader === 'looker-attribute-challenge' ||
    authHeader.startsWith('looker-attribute-challenge ');
  if (!isChallengeScheme) {
    console.log('[DEBUG] authenticateRequest: Authorization header is not formatted with looker-attribute-challenge prefix');
    // Return null trustedUserId so non-challenge schemes (e.g. Bearer/Basic) cannot trigger challenge provisioning or burn rate-limit slots.
    return { trustedInstanceHost: sanitizedHost, trustedUserId: null, userId: null, status: 'invalid', authMode: 'server_proxy' };
  }

  const challenge = authHeader.substring('looker-attribute-challenge'.length).trim();
  console.log(`[DEBUG] authenticateRequest: Parsed challenge for user ${userId} on ${formatHostForLog(sanitizedHost) || 'unknown-host'}. SHA256: ${hashForLog(challenge)}`);

  if (!userId || !challenge) {
    console.log('[DEBUG] authenticateRequest: Empty userId or challenge parsed');
    return { trustedInstanceHost: sanitizedHost, trustedUserId: userId, userId, status: 'invalid', authMode: 'server_proxy' };
  }

  const { status, tokenAgeMs } = verifyChallengeToken(sanitizedHost, userId, challenge);
  console.log(`[DEBUG] authenticateRequest: verifyChallengeToken result: ${status}, age: ${tokenAgeMs ? Math.round(tokenAgeMs / 1000) + 's' : 'N/A'}`);
  return {
    trustedInstanceHost: sanitizedHost,
    trustedUserId: userId,
    userId,
    status,
    tokenAgeMs,
    authMode: 'server_proxy',
    ...(status === 'valid' ? { challengeToken: challenge } : {})
  };
}

/**
 * Unified async request authenticator supporting both Looker Server Proxy (user attribute challenge)
 * and Looker OAuth 2.0 (Bearer access token verified against the target Looker instance).
 * The instance's configured auth mode (LOOKER_INSTANCE_AUTH_MODES) is strictly authoritative.
 */
export async function authenticateRequestAsync(
  req: ff.Request,
  fetchUserFn?: FetchLookerUserFn
): Promise<AuthenticationResult> {
  const authHeader = req.headers['authorization'];
  const lookerUserIdHeader = req.headers['x-looker-user-id'];
  const rawInstanceHostHeader = req.headers['x-looker-instance-host'] || req.headers['x-looker-host'];

  const rawHost = String(rawInstanceHostHeader || '').trim();
  const sanitizedHost = sanitizeLookerHost(rawHost);
  const configuredMode = resolveInstanceAuthMode(sanitizedHost);

  if (!isHostAllowed(sanitizedHost, process.env.LOOKER_ALLOWED_INSTANCES)) {
    console.warn(`[DEBUG] authenticateRequestAsync: Request rejected. Host "${formatHostForLog(sanitizedHost)}" is not in LOOKER_ALLOWED_INSTANCES.`);
    return {
      trustedInstanceHost: sanitizedHost,
      trustedUserId: null,
      userId: null,
      status: 'forbidden',
      authMode: configuredMode
    };
  }

  if (configuredMode === 'oauth') {
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return {
        trustedInstanceHost: sanitizedHost,
        trustedUserId: null,
        userId: null,
        status: authHeader ? 'invalid' : 'missing',
        authMode: 'oauth'
      };
    }

    const claimedUserId = lookerUserIdHeader ? String(lookerUserIdHeader).trim() : '';
    if (claimedUserId && !CANONICAL_LOOKER_USER_ID_REGEX.test(claimedUserId)) {
      return {
        trustedInstanceHost: sanitizedHost,
        trustedUserId: null,
        userId: null,
        status: 'invalid',
        authMode: 'oauth'
      };
    }
    const accessToken = authHeader.substring('Bearer '.length).trim();

    if (!accessToken) {
      return {
        trustedInstanceHost: sanitizedHost,
        trustedUserId: null,
        userId: null,
        status: 'missing',
        authMode: 'oauth'
      };
    }

    const verification = await verifyLookerOAuthToken(
      sanitizedHost,
      accessToken,
      claimedUserId || undefined,
      fetchUserFn
    );

    const verifiedUserId =
      verification.status === 'valid' && verification.userId ? verification.userId : null;

    return {
      trustedInstanceHost: sanitizedHost,
      trustedUserId: verifiedUserId,
      userId: verifiedUserId,
      status: verification.status,
      authMode: 'oauth'
    };
  }

  return authenticateRequest(req);
}
