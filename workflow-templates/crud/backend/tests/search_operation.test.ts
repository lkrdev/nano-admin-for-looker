/**
 * Purpose / Goal:
 * Verifies opt-in server-side search behavior for the crud workflow template, including
 * field projection, pagination (limit/offset/has_more), wildcard escaping, user_id_limitation
 * scoping, and rejection when search is disabled or unsupported by the target object.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { createTestContext } from '../../../../testing/index';
import { handler } from '../index';

test('crud — search on dashboards supports fields, limit, offset, has_more, and wildcard escaping', async () => {
  const capturedCalls: any[] = [];
  const context = createTestContext({
    userId: '1',
    workflowId: 'dashboard-ca-toggle',
    parameters: {
      target_object: 'dashboards',
      user_id_limitation: { mode: 'none' },
      supported_operations: [
        { name: 'search', fields: ['id', 'title', 'chat_enabled'], limit: 2 },
        { name: 'update', fields: ['chat_enabled'] }
      ]
    }
  });

  context.sdk.search_dashboards = async (params: any) => {
    capturedCalls.push(params);
    // Return limit + 1 (3) rows to signal has_more: true
    return [
      { id: '10', title: 'Sales 100% Overview', chat_enabled: false },
      { id: '11', title: 'Sales 100% Regional', chat_enabled: true },
      { id: '12', title: 'Sales 100% Archive', chat_enabled: false }
    ];
  };

  const res = await handler(context, 'search', { query: '100%_sales', offset: 2 });

  assert.equal(capturedCalls.length, 1);
  assert.equal(capturedCalls[0].fields, 'id,title,chat_enabled');
  assert.equal(capturedCalls[0].limit, 3);
  assert.equal(capturedCalls[0].offset, 2);
  assert.equal(capturedCalls[0].title, '%100\\%\\_sales%');
  assert.equal(capturedCalls[0].filter_or, undefined);

  assert.equal(res.items.length, 2);
  assert.equal(res.limit, 2);
  assert.equal(res.offset, 2);
  assert.equal(res.has_more, true);
});

test('crud — search on dashboards with self limitation enforces user_id without filter_or and strips injected owner field', async () => {
  const capturedCalls: any[] = [];
  const context = createTestContext({
    userId: '42',
    workflowId: 'my-dashboards',
    parameters: {
      target_object: 'dashboards',
      user_id_limitation: { mode: 'self' },
      supported_operations: [
        { name: 'search', fields: ['id', 'title', 'chat_enabled'], limit: 10 }
      ]
    }
  });

  context.sdk.search_dashboards = async (params: any) => {
    capturedCalls.push(params);
    if (params.slug) {
      return [];
    }
    return [
      { id: '1', title: 'My Dashboard', chat_enabled: true, user_id: '42' },
      { id: '2', title: 'Someone Else Dashboard', chat_enabled: false, user_id: '99' }
    ];
  };

  const res = await handler(context, 'search', { query: 'Dashboard' });

  assert.equal(capturedCalls.length, 2);
  assert.equal(capturedCalls[0].user_id, '42');
  assert.equal(capturedCalls[0].title, '%Dashboard%');
  assert.equal(capturedCalls[0].filter_or, undefined);
  assert.equal(capturedCalls[0].fields, 'id,title,chat_enabled,user_id');

  assert.equal(capturedCalls[1].user_id, '42');
  assert.equal(capturedCalls[1].slug, 'Dashboard');
  assert.equal(capturedCalls[1].limit, 1);
  assert.equal(capturedCalls[1].filter_or, undefined);

  assert.equal(res.items.length, 1);
  assert.equal(res.items[0].id, '1');
  assert.equal('user_id' in res.items[0], false);
  assert.equal(res.has_more, false);
});

test('crud — search on dashboards runs secondary slug lookup, prioritizes and deduplicates exact slug match', async () => {
  const capturedCalls: any[] = [];
  const context = createTestContext({
    userId: '1',
    workflowId: 'dashboard-slug-search',
    parameters: {
      target_object: 'dashboards',
      user_id_limitation: { mode: 'none' },
      supported_operations: [
        { name: 'search', fields: ['id', 'title', 'chat_enabled'], limit: 10 }
      ]
    }
  });

  context.sdk.search_dashboards = async (params: any) => {
    capturedCalls.push(params);
    if (params.slug === 'aBcDeFg12345') {
      return [{ id: '99', title: 'Executive Overview', chat_enabled: true }];
    }
    return [
      { id: '50', title: 'Notes mentioning aBcDeFg12345', chat_enabled: false },
      { id: '99', title: 'Executive Overview', chat_enabled: true }
    ];
  };

  const res = await handler(context, 'search', { query: 'aBcDeFg12345', offset: 0 });

  assert.equal(capturedCalls.length, 2);
  assert.equal(capturedCalls[0].title, '%aBcDeFg12345%');
  assert.equal(capturedCalls[0].filter_or, undefined);
  assert.equal(capturedCalls[1].slug, 'aBcDeFg12345');
  assert.equal(capturedCalls[1].limit, 1);

  // Exact slug match appears first and is deduplicated against title matches
  assert.deepEqual(res.items.map((d: any) => d.id), ['99', '50']);

  // Multi-word query skips secondary slug lookup
  capturedCalls.length = 0;
  await handler(context, 'search', { query: 'Executive Overview', offset: 0 });
  assert.equal(capturedCalls.length, 1);
  assert.equal(capturedCalls[0].slug, undefined);
});

test('crud — search on users uses filter_or across full_name/email and filters by scope_groups', async () => {
  const capturedCalls: any[] = [];
  const context = createTestContext({
    userId: '1',
    workflowId: 'search-team-users',
    parameters: {
      target_object: 'users',
      user_id_limitation: { mode: 'scope_groups' },
      supported_operations: [
        { name: 'search', fields: ['id', 'display_name', 'email'] }
      ]
    },
    sdkOptions: {
      userGroups: { '1': ['scope_group_1'] },
      scopeGroups: { scope_group_1: ['1', '2'] }
    }
  });

  context.sdk.search_users = async (params: any) => {
    capturedCalls.push(params);
    return [
      { id: '2', display_name: 'Bob', email: 'bob@example.com' },
      { id: '99', display_name: 'Eve', email: 'eve@example.com' }
    ];
  };

  const res = await handler(context, 'search', { query: 'example.com' });

  assert.equal(capturedCalls.length, 1);
  assert.equal(capturedCalls[0].full_name, '%example.com%');
  assert.equal(capturedCalls[0].email, '%example.com%');
  assert.equal(capturedCalls[0].filter_or, true);

  assert.equal(res.items.length, 1);
  assert.equal(res.items[0].id, '2');
});

test('crud — search is rejected when not in supported_operations or unsupported by target', async () => {
  const notPermittedCtx = createTestContext({
    userId: '1',
    workflowId: 'list-only-dashboards',
    parameters: {
      target_object: 'dashboards',
      user_id_limitation: { mode: 'none' },
      supported_operations: [{ name: 'list', fields: ['id', 'title'] }]
    }
  });

  await assert.rejects(
    () => handler(notPermittedCtx, 'search', { query: 'Sales' }),
    /not permitted/i
  );

  const unsupportedTargetCtx = createTestContext({
    userId: '1',
    workflowId: 'search-connections',
    parameters: {
      target_object: 'connections',
      user_id_limitation: { mode: 'none' },
      supported_operations: [{ name: 'search', fields: ['name'] }]
    }
  });

  await assert.rejects(
    () => handler(unsupportedTargetCtx, 'search', { query: 'bq' }),
    /not supported/i
  );
});
