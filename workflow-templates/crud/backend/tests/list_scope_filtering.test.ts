/**
 * Purpose / Goal:
 * Security assertion test for the crud workflow template.
 * Verifies that the list operation on target objects (e.g. users) spies on sdk.all_users and filters
 * the returned objects array so that only objects belonging to allowed scope group user IDs are returned.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { createTestContext, parseMockWorkflowConfig } from '../../../../testing/index';
import { handler } from '../index';

test('crud — list operation scope filtering', async () => {
  const yamlConfig = `
workflows:
  - id: "hr-disable-users"
    template: "crud"
    parameters:
      target_object: "users"
      user_id_limitation:
        mode: "scope_groups"
        attribute_name: "nano_admin_is_workflow_scope_group"
      supported_operations:
        - name: "list"
          fields: ["id", "name"]
`;
  const parsedConfig = parseMockWorkflowConfig(yamlConfig);
  const workflowDef = parsedConfig.workflows[0];

  const context = createTestContext({
    userId: '1',
    workflowId: workflowDef.id,
    parameters: workflowDef.parameters,
    sdkOptions: {
      users: {
        '1': { id: '1', name: 'Alice' },
        '2': { id: '2', name: 'Bob' },
        '99': { id: '99', name: 'Eve (Out of Scope)' }
      },
      userGroups: { '1': ['scope_group_1'] },
      scopeGroups: { 'scope_group_1': ['1', '2'] },
      groupAttributeValues: {
        'attr_100': [{ group_id: 'scope_group_1', value: 'yes' }]
      }
    }
  });

  const res = await handler(context, 'list', {});
  assert.equal(res.length, 2);
  assert.deepEqual(res.map((u: any) => u.id), ['1', '2']);

  const listCalls = context.sdk.calls.filter((c: any) => c.method === 'all_users');
  assert.equal(listCalls.length, 1);
});

test('crud — list and read inject and strip owner field when fields omits user_id under active limitation', async () => {
  const listFieldsCalls: Array<string | undefined> = [];
  const readFieldsCalls: Array<string | undefined> = [];

  const context = createTestContext({
    userId: '42',
    workflowId: 'my-dashboards-list-read',
    parameters: {
      target_object: 'dashboards',
      user_id_limitation: { mode: 'self' },
      supported_operations: [
        { name: 'list', fields: ['id', 'title'] },
        { name: 'read', fields: ['id', 'title'] }
      ]
    }
  });

  context.sdk.all_dashboards = async (fields?: string) => {
    listFieldsCalls.push(fields);
    return [
      { id: '10', title: 'My Dashboard', user_id: '42' },
      { id: '11', title: 'Other Dashboard', user_id: '99' }
    ];
  };

  context.sdk.dashboard = async (id: string, fields?: string) => {
    readFieldsCalls.push(fields);
    if (id === '10') return { id: '10', title: 'My Dashboard', user_id: '42' };
    return { id: '11', title: 'Other Dashboard', user_id: '99' };
  };

  const listRes = await handler(context, 'list', {});
  assert.deepEqual(listFieldsCalls, ['id,title,user_id']);
  assert.equal(listRes.length, 1);
  assert.equal(listRes[0].id, '10');
  assert.equal('user_id' in listRes[0], false);

  const readRes = await handler(context, 'read', { id: '10' });
  assert.deepEqual(readFieldsCalls, ['id,title,user_id']);
  assert.equal(readRes.id, '10');
  assert.equal('user_id' in readRes, false);

  await assert.rejects(
    () => handler(context, 'read', { id: '11' }),
    /403 Forbidden/
  );
});
