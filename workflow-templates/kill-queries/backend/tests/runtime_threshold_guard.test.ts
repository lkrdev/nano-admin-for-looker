/**
 * Purpose / Goal:
 * Security assertion test for the kill-queries workflow template.
 * Verifies that query termination enforces the min_runtime_seconds threshold parameter,
 * spying on sdk.kill_query calls to confirm that queries with runtime below min_runtime_seconds are not killed.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { createTestContext } from '../../../../testing/index';
import { handler } from '../index';

test('kill-queries — min_runtime_seconds threshold enforcement', async () => {
  const context = createTestContext({
    userId: '1',
    workflowId: 'kill-long-running-queries',
    parameters: { min_runtime_seconds: 600 },
    sdkOptions: {
      runningQueries: [
        { query_task_id: 'task_short', runtime: 120 },
        { query_task_id: 'task_long', runtime: 900 }
      ]
    }
  });

  const res = await handler(context, 'kill_long_running', {});
  assert.equal(res.killed_count, 1);
  assert.deepEqual(res.killed_tasks, ['task_long']);

  const killCalls = context.sdk.calls.filter((c: any) => c.method === 'kill_query');
  assert.equal(killCalls.length, 1);
  assert.equal(killCalls[0].args[0], 'task_long');
});

test('kill-queries — preview_queries enforces policy bounds, strips SQL, and derives dynamic filter options', async () => {
  const context = createTestContext({
    userId: '1',
    workflowId: 'kill-queries-page',
    parameters: {
      min_runtime_seconds: 300,
      max_runtime_seconds: 3600,
      user_id_limitation: { mode: 'scope_groups' }
    },
    sdkOptions: {
      userGroups: { '1': ['scope_group_1'] },
      scopeGroups: { scope_group_1: ['1', '2'] },
      runningQueries: [
        {
          query_task_id: 'task_short',
          runtime: 100,
          source: 'explore',
          connection_name: 'conn_a',
          query: { model: 'model_a', view: 'orders' },
          user: { id: '1', display_name: 'Alice' },
          sql: 'SELECT * FROM secret_table'
        },
        {
          query_task_id: 'task_eligible_pdt',
          runtime: 900,
          source: 'regenerator',
          connection_name: 'conn_a',
          query: { model: 'model_a', view: 'pdt_orders' },
          user: { id: '2', display_name: 'Bob' },
          sql: 'CREATE TABLE pdt_orders AS SELECT * FROM secret_table'
        },
        {
          query_task_id: 'task_out_of_scope_user',
          runtime: 1200,
          source: 'dashboard',
          connection_name: 'conn_secret',
          query: { model: 'model_secret', view: 'finance' },
          user: { id: '999', display_name: 'Outside User' },
          sql: 'SELECT * FROM finance'
        },
        {
          query_task_id: 'task_above_max',
          runtime: 5000,
          source: 'explore',
          connection_name: 'conn_b',
          query: { model: 'model_b', view: 'events' },
          user: { id: '1', display_name: 'Alice' }
        }
      ]
    }
  });

  // Even if caller requests min_runtime_seconds below policy floor, policy floor (300) wins
  const res = await handler(context, 'preview_queries', { min_runtime_seconds: 10 });

  assert.equal(res.queries.length, 1);
  assert.equal(res.queries[0].query_task_id, 'task_eligible_pdt');
  // Regenerator is included by default
  assert.equal(res.queries[0].source, 'regenerator');
  // Raw SQL must be stripped
  assert.equal('sql' in res.queries[0], false);
  // Dynamic filter options only reflect policy-eligible queries (never leaking conn_secret / model_secret)
  assert.deepEqual(res.filter_options.connections, ['conn_a']);
  assert.deepEqual(res.filter_options.models, ['model_a']);
  assert.deepEqual(res.filter_options.sources, ['regenerator']);
  assert.equal(res.applied_filters.min_runtime_seconds, 300);
});

test('kill-queries — allowed_models/allowed_connections respect filter_options_mode (in_scope_queries default vs all_allowed)', async () => {
  const runningQueries = [
    {
      query_task_id: 'task_ok',
      runtime: 500,
      source: 'explore',
      connection_name: 'bq_prod',
      query: { model: 'sales', view: 'orders' }
    },
    {
      query_task_id: 'task_excluded_source',
      runtime: 500,
      source: 'scheduled_task',
      connection_name: 'bq_prod',
      query: { model: 'sales', view: 'orders' }
    },
    {
      query_task_id: 'task_disallowed_model',
      runtime: 500,
      source: 'explore',
      connection_name: 'bq_prod',
      query: { model: 'hr_private', view: 'salaries' }
    }
  ];

  // Default mode (in_scope_queries): even with allowlists configured, filter options only surface
  // models/connections present in the user's eligible running queries.
  const defaultCtx = createTestContext({
    userId: '1',
    workflowId: 'kill-queries-dynamic-default',
    parameters: {
      min_runtime_seconds: 60,
      allowed_models: ['sales', 'marketing'],
      allowed_connections: ['bq_prod', 'bq_stage'],
      exclude_sources: ['scheduled_task']
    },
    sdkOptions: { runningQueries }
  });

  const defaultRes = await handler(defaultCtx, 'preview_queries', {});
  assert.equal(defaultRes.queries.length, 1);
  assert.equal(defaultRes.queries[0].query_task_id, 'task_ok');
  assert.deepEqual(defaultRes.filter_options.models, ['sales']);
  assert.deepEqual(defaultRes.filter_options.connections, ['bq_prod']);
  assert.equal(defaultRes.policy.filter_options_mode, 'in_scope_queries');

  // Explicit all_allowed mode: surfaces all configured allowlist entries statically
  const staticCtx = createTestContext({
    userId: '1',
    workflowId: 'kill-queries-static',
    parameters: {
      min_runtime_seconds: 60,
      allowed_models: ['sales', 'marketing'],
      allowed_connections: ['bq_prod', 'bq_stage'],
      filter_options_mode: 'all_allowed',
      exclude_sources: ['scheduled_task']
    },
    sdkOptions: { runningQueries }
  });

  const staticRes = await handler(staticCtx, 'preview_queries', {});
  assert.equal(staticRes.queries.length, 1);
  assert.deepEqual(staticRes.filter_options.models, ['marketing', 'sales']);
  assert.deepEqual(staticRes.filter_options.connections, ['bq_prod', 'bq_stage']);
  assert.equal(staticRes.policy.filter_options_mode, 'all_allowed');
});

test('kill-queries — kill_queries re-validates explicit query_task_ids server-side', async () => {
  const context = createTestContext({
    userId: '1',
    workflowId: 'kill-queries-revalidate',
    parameters: {
      min_runtime_seconds: 600,
      user_id_limitation: { mode: 'self' }
    },
    sdkOptions: {
      runningQueries: [
        {
          query_task_id: 'task_mine_long',
          runtime: 900,
          source: 'explore',
          connection_name: 'bq_prod',
          query: { model: 'sales', view: 'orders' },
          user: { id: '1' }
        },
        {
          query_task_id: 'task_mine_short',
          runtime: 120,
          source: 'explore',
          connection_name: 'bq_prod',
          query: { model: 'sales', view: 'orders' },
          user: { id: '1' }
        },
        {
          query_task_id: 'task_other_user',
          runtime: 1200,
          source: 'explore',
          connection_name: 'bq_prod',
          query: { model: 'sales', view: 'orders' },
          user: { id: '2' }
        }
      ]
    }
  });

  const res = await handler(context, 'kill_queries', {
    query_task_ids: ['task_mine_long', 'task_mine_short', 'task_other_user', 'task_nonexistent']
  });

  assert.equal(res.killed_count, 1);
  assert.deepEqual(res.killed_tasks, ['task_mine_long']);
  assert.equal(res.skipped_count, 3);
  assert.deepEqual(res.skipped_tasks, ['task_mine_short', 'task_other_user', 'task_nonexistent']);

  const killCalls = context.sdk.calls.filter((c: any) => c.method === 'kill_query');
  assert.equal(killCalls.length, 1);
  assert.equal(killCalls[0].args[0], 'task_mine_long');
});
