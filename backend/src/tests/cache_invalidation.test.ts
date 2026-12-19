import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import {
  clearWorkflowCache,
  getWorkflowCacheDurationMs,
  setCachedWorkflows
} from '../auth_utils';
import { handleCacheInvalidation } from '../cache_invalidation';

function makeMockRes() {
  const res: any = {
    statusCode: 200,
    body: null,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: any) {
      this.body = payload;
      return this;
    },
    end() {
      this.ended = true;
      return this;
    }
  };
  return res;
}

test('getWorkflowCacheDurationMs defaults to 60000ms and honors ADMIN_PAGES_CACHE_DURATION_MS', () => {
  const prev = process.env.ADMIN_PAGES_CACHE_DURATION_MS;
  try {
    delete process.env.ADMIN_PAGES_CACHE_DURATION_MS;
    assert.equal(getWorkflowCacheDurationMs(), 60_000);

    process.env.ADMIN_PAGES_CACHE_DURATION_MS = '120000';
    assert.equal(getWorkflowCacheDurationMs(), 120_000);

    process.env.ADMIN_PAGES_CACHE_DURATION_MS = '0';
    assert.equal(getWorkflowCacheDurationMs(), 0);

    process.env.ADMIN_PAGES_CACHE_DURATION_MS = 'invalid';
    assert.equal(getWorkflowCacheDurationMs(), 60_000);
  } finally {
    if (prev === undefined) {
      delete process.env.ADMIN_PAGES_CACHE_DURATION_MS;
    } else {
      process.env.ADMIN_PAGES_CACHE_DURATION_MS = prev;
    }
  }
});

test('handleCacheInvalidation fails closed when CACHE_INVALIDATION_SECRET_SHA256 is unset and allows unauthenticated access only when set to OPEN', () => {
  const prevHash = process.env.CACHE_INVALIDATION_SECRET_SHA256;
  try {
    delete process.env.CACHE_INVALIDATION_SECRET_SHA256;
    clearWorkflowCache();
    setCachedWorkflows('host-a.looker.app', { workflows: [] }, 60_000);
    setCachedWorkflows('host-b.looker.app', { workflows: [] }, 60_000);

    // Unset fails closed with 403 and preserves cached entries
    const resUnset = makeMockRes();
    handleCacheInvalidation(
      { method: 'POST', headers: {}, body: { instanceHost: 'host-a.looker.app' }, query: {} } as any,
      resUnset
    );
    assert.equal(resUnset.statusCode, 403);

    // Lowercase "open" must NOT bypass auth (must be exact uppercase OPEN)
    process.env.CACHE_INVALIDATION_SECRET_SHA256 = 'open';
    const resLowerOpen = makeMockRes();
    handleCacheInvalidation(
      { method: 'POST', headers: {}, body: { instanceHost: 'host-a.looker.app' }, query: {} } as any,
      resLowerOpen
    );
    assert.equal(resLowerOpen.statusCode, 401);

    // Explicit uppercase "OPEN" opts into unauthenticated invalidation
    process.env.CACHE_INVALIDATION_SECRET_SHA256 = 'OPEN';
    const resHostA = makeMockRes();
    handleCacheInvalidation(
      { method: 'POST', headers: {}, body: { instanceHost: 'host-a.looker.app' }, query: {} } as any,
      resHostA
    );
    assert.equal(resHostA.statusCode, 204);
    assert.equal(resHostA.body, null);
    assert.equal(clearWorkflowCache('host-a.looker.app'), 0);

    const resAll = makeMockRes();
    handleCacheInvalidation(
      { method: 'POST', headers: {}, body: {}, query: {} } as any,
      resAll
    );
    assert.equal(resAll.statusCode, 204);
    assert.equal(resAll.body, null);
    assert.equal(clearWorkflowCache(), 0);
  } finally {
    clearWorkflowCache();
    if (prevHash === undefined) {
      delete process.env.CACHE_INVALIDATION_SECRET_SHA256;
    } else {
      process.env.CACHE_INVALIDATION_SECRET_SHA256 = prevHash;
    }
  }
});

test('handleCacheInvalidation enforces CACHE_INVALIDATION_SECRET_SHA256 when configured', () => {
  const prevHash = process.env.CACHE_INVALIDATION_SECRET_SHA256;
  try {
    const rawSecret = 'super-secret-token';
    const expectedHash = crypto.createHash('sha256').update(rawSecret, 'utf8').digest('hex');
    process.env.CACHE_INVALIDATION_SECRET_SHA256 = expectedHash.toUpperCase();
    clearWorkflowCache();
    setCachedWorkflows('host-a.looker.app', { workflows: [] }, 60_000);

    const resMissing = makeMockRes();
    handleCacheInvalidation({ method: 'POST', headers: {}, body: {}, query: {} } as any, resMissing);
    assert.equal(resMissing.statusCode, 401);

    const resWrong = makeMockRes();
    handleCacheInvalidation(
      { method: 'POST', headers: { 'x-cache-invalidation-secret': 'wrong-secret' }, body: {}, query: {} } as any,
      resWrong
    );
    assert.equal(resWrong.statusCode, 401);

    // Passing the hash itself as the secret must not authenticate
    const resRawHash = makeMockRes();
    handleCacheInvalidation(
      { method: 'POST', headers: { 'x-cache-invalidation-secret': expectedHash }, body: {}, query: {} } as any,
      resRawHash
    );
    assert.equal(resRawHash.statusCode, 401);

    const resValidHeader = makeMockRes();
    handleCacheInvalidation(
      { method: 'POST', headers: { 'x-cache-invalidation-secret': rawSecret }, body: {}, query: {} } as any,
      resValidHeader
    );
    assert.equal(resValidHeader.statusCode, 204);
    assert.equal(resValidHeader.body, null);
    assert.equal(clearWorkflowCache(), 0);

    setCachedWorkflows('host-b.looker.app', { workflows: [] }, 60_000);
    const resValidBearer = makeMockRes();
    handleCacheInvalidation(
      { method: 'POST', headers: { authorization: `Bearer ${rawSecret}` }, body: {}, query: {} } as any,
      resValidBearer
    );
    assert.equal(resValidBearer.statusCode, 204);
    assert.equal(resValidBearer.body, null);
    assert.equal(clearWorkflowCache(), 0);

    // Malformed non-hex hash fails closed
    process.env.CACHE_INVALIDATION_SECRET_SHA256 = 'not-a-valid-sha256';
    const resMalformed = makeMockRes();
    handleCacheInvalidation(
      { method: 'POST', headers: { 'x-cache-invalidation-secret': rawSecret }, body: {}, query: {} } as any,
      resMalformed
    );
    assert.equal(resMalformed.statusCode, 401);
  } finally {
    clearWorkflowCache();
    if (prevHash === undefined) {
      delete process.env.CACHE_INVALIDATION_SECRET_SHA256;
    } else {
      process.env.CACHE_INVALIDATION_SECRET_SHA256 = prevHash;
    }
  }
});
