/**
 * SECURITY REGRESSION SUITE — workflow-groups-manager
 *
 * READ THIS BEFORE MODIFYING OR RELAXING ANY TEST IN THIS FILE:
 *
 * Why these invariants exist (Finding 186338e5 + Control-Plane Hardening):
 *   `workflow-groups-manager` is Nano-Admin's control-plane workflow. Its mutating actions edit
 *   the Looker group attributes (`nano_admin_is_workflow_scope_group`, `nano_admin_group_owners`)
 *   that define the security boundaries of every other workflow in `index.md`, and also allow
 *   removing members from active Scope Groups for remediation.
 *
 *   If mutations were enabled by default for non-admin users, or if `toggle_group_scope(enable: true)`
 *   allowed tagging arbitrary Looker groups, a delegated non-Admin user could:
 *     1. Tag a Looker Admin group (or `All Users`, or a workflow `authorized_groups` group) as an
 *        active Scope Group via `toggle_group_scope(enable: true)`, and
 *     2. Call `manage_group_members(operation: "remove")` to strip Looker Admins from their Admin
 *        group, OR expand `getScopeGroupIds` across other workflows by tagging `All Users`.
 *
 * Security invariants enforced below:
 *   1. Read-only by default (`allow_mutations: false`):
 *        - Read-only audit actions (`get_groups_audit`, `inspect_group`) work out of the box.
 *        - All mutating actions (`toggle_group_scope`, `create_scope_group`, `create_user_attribute`,
 *          `update_group_owners`, `remove_user_attribute_override`, `manage_group_members`) MUST be
 *          rejected with 403 unless `allow_mutations: true` is explicitly configured.
 *   2. Double authorization (`restrict_to_users`, defaulting to `[{ is_admin: true }]` when mutating):
 *        - On mutating workflows, omitting `restrict_to_users` MUST require the invoking user to be
 *          a real Looker Admin (direct Admin role or transitive Admin group).
 *        - Named Looker user IDs (e.g. `"42"`) can be combined with `{ is_admin: true }`, and an
 *          empty `restrict_to_users: []` MUST fail closed.
 *   3. Footgun guard on `toggle_group_scope(enable: true)`:
 *        - Even for authorized Looker Admins, tagging `All Users`, direct/transitive Looker Admin
 *          groups, or workflow `authorized_groups` as Scope Groups MUST be rejected.
 *        - Untagging (`enable: false`) MUST remain permitted for remediation.
 *   4. Shared protected-attribute guards (`collectProtectedAttributeNames` in `auth_utils.ts`):
 *        - Challenge attributes (`*_nano_admin_challenge`) and scope-prefix control attributes
 *          (`nano_admin_object_scope_prefix`) can never be mutated.
 *        - Cross-purpose misuse between Scope Group and Group Ownership attributes is blocked.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { clearWorkflowCache, setCachedWorkflows } from '../../../../auth_utils';
import { handler } from '../index';

function buildMockSdk(overrides: Record<string, any> = {}) {
  const mutatedGroupAttrCalls: Array<{ op: string; groupId: string; attrId: string; value?: string }> = [];

  const sdk: any = {
    mutatedGroupAttrCalls,
    ok: async (val: any) => await val,
    user: async (id: string) => {
      const users: Record<string, any> = {
        '1': { id: '1', role_ids: ['r_admin'], group_ids: ['2'] },       // Direct Looker Admin
        '2': { id: '2', role_ids: [], group_ids: ['3'] },                // Transitive Looker Admin via group 3 -> 2
        '42': { id: '42', role_ids: ['r_viewer'], group_ids: ['5'] },    // Named non-Admin operator
        '99': { id: '99', role_ids: ['r_viewer'], group_ids: ['5'] }     // Ordinary non-Admin user
      };
      return users[String(id)] || null;
    },
    all_users: async () => [],
    all_user_attributes: async () => [
      { id: '18', name: 'nano_admin_is_workflow_scope_group', is_system: false },
      { id: '19', name: 'nano_admin_group_owners', is_system: false },
      { id: '24', name: 'nano_admin_object_scope_prefix', is_system: false },
      { id: '21', name: 'nano_admin_admin_extension_nano_admin_challenge', is_system: false }
    ],
    all_user_attribute_group_values: async () => [],
    all_groups: async () => [
      { id: '1', name: 'All Users' },
      { id: '2', name: 'Looker Admins' },
      { id: '3', name: 'Admin Subteam' },
      { id: '5', name: 'Workflow Operators' },
      { id: '10', name: 'Sales Department' }
    ],
    group: async (id: string) => {
      const map: Record<string, any> = {
        '1': { id: '1', name: 'All Users' },
        '2': { id: '2', name: 'Looker Admins' },
        '3': { id: '3', name: 'Admin Subteam' },
        '5': { id: '5', name: 'Workflow Operators' },
        '10': { id: '10', name: 'Sales Department' }
      };
      return map[String(id)] || null;
    },
    all_roles: async () => [
      { id: 'r_admin', name: 'Admin', permission_set: { all_access: true, permissions: ['administer'] } },
      { id: 'r_viewer', name: 'Viewer', permission_set: { all_access: false, permissions: ['access_data'] } }
    ],
    role_groups: async (roleId: string) => {
      if (roleId === 'r_admin') return [{ id: '2' }];
      return [];
    },
    search_groups_with_hierarchy: async () => [
      { id: '1', parent_group_ids: [], role_ids: [] },
      { id: '2', parent_group_ids: [], role_ids: ['r_admin'] },
      { id: '3', parent_group_ids: ['2'], role_ids: [] },
      { id: '5', parent_group_ids: [], role_ids: ['r_viewer'] },
      { id: '10', parent_group_ids: [], role_ids: ['r_viewer'] }
    ],
    update_user_attribute_group_value: async (groupId: string, attrId: string, body: any) => {
      mutatedGroupAttrCalls.push({ op: 'set', groupId, attrId, value: body?.value });
      return {};
    },
    delete_user_attribute_group_value: async (groupId: string, attrId: string) => {
      mutatedGroupAttrCalls.push({ op: 'delete', groupId, attrId });
      return {};
    },
    ...overrides
  };

  return sdk;
}

test('workflow-groups-manager: defaults to read-only (allow_mutations: false) and enforces restrict_to_users on mutations', async () => {
  const host = 'wgm-ro-test.looker.app';
  clearWorkflowCache();
  setCachedWorkflows(
    host,
    {
      workflows: [
        {
          id: 'wf-groups',
          template: 'workflow-groups-manager',
          authorized_groups: ['5'],
          parameters: { default_attribute_name: 'nano_admin_is_workflow_scope_group' }
        }
      ]
    },
    60_000
  );

  try {
    const sdk = buildMockSdk();

    // 1. Default (allow_mutations omitted / false): non-Admin user '99' CAN read audit, CANNOT mutate
    const readOnlyCtx = {
      sdk,
      userId: '99',
      workflowId: 'wf-groups',
      instanceHost: host,
      parameters: {}
    };
    const auditRes = await handler(readOnlyCtx, 'get_groups_audit', {});
    assert.equal(auditRes.allow_mutations, false);

    await assert.rejects(
      () => handler(readOnlyCtx, 'toggle_group_scope', { group_id: '10', enable: true }),
      (err: any) => err?.status === 403 && /read-only/i.test(err?.message || '')
    );

    // 2. allow_mutations: true with omitted restrict_to_users defaults to [{ is_admin: true }]:
    //    - Non-Admin user '99' is rejected
    //    - Direct Looker Admin '1' and transitive Looker Admin '2' are permitted
    const nonAdminMutateCtx = {
      sdk,
      userId: '99',
      workflowId: 'wf-groups',
      instanceHost: host,
      parameters: { allow_mutations: true }
    };
    await assert.rejects(
      () => handler(nonAdminMutateCtx, 'toggle_group_scope', { group_id: '10', enable: true }),
      (err: any) => err?.status === 403 && /restrict_to_users/i.test(err?.message || '')
    );

    const directAdminCtx = { ...nonAdminMutateCtx, userId: '1' };
    const resDirect = await handler(directAdminCtx, 'toggle_group_scope', { group_id: '10', enable: true });
    assert.equal(resDirect.success, true);

    const transitiveAdminCtx = { ...nonAdminMutateCtx, userId: '2' };
    const resTransitive = await handler(transitiveAdminCtx, 'toggle_group_scope', { group_id: '10', enable: true });
    assert.equal(resTransitive.success, true);

    // 3. Named non-Admin user '42' is permitted when explicitly listed in restrict_to_users
    const namedOperatorCtx = {
      sdk,
      userId: '42',
      workflowId: 'wf-groups',
      instanceHost: host,
      parameters: { allow_mutations: true, restrict_to_users: [{ is_admin: true }, '42'] }
    };
    const resNamed = await handler(namedOperatorCtx, 'toggle_group_scope', { group_id: '10', enable: true });
    assert.equal(resNamed.success, true);

    // 4. Empty restrict_to_users: [] fails closed even for a Looker Admin
    const emptyRestrictCtx = {
      sdk,
      userId: '1',
      workflowId: 'wf-groups',
      instanceHost: host,
      parameters: { allow_mutations: true, restrict_to_users: [] }
    };
    await assert.rejects(
      () => handler(emptyRestrictCtx, 'toggle_group_scope', { group_id: '10', enable: true }),
      (err: any) => err?.status === 403 && /empty/i.test(err?.message || '')
    );
  } finally {
    clearWorkflowCache();
  }
});

test('workflow-groups-manager: toggle_group_scope(enable: true) blocks All Users, Admin/transitive-Admin groups, and authorized_groups while allowing untagging (enable: false)', async () => {
  const host = 'wgm-guard-test.looker.app';
  clearWorkflowCache();
  setCachedWorkflows(
    host,
    {
      workflows: [
        {
          id: 'wf-groups',
          template: 'workflow-groups-manager',
          authorized_groups: ['5'],
          parameters: { default_attribute_name: 'nano_admin_is_workflow_scope_group', allow_mutations: true }
        }
      ]
    },
    60_000
  );

  try {
    const sdk = buildMockSdk();
    const adminCtx = {
      sdk,
      userId: '1',
      workflowId: 'wf-groups',
      instanceHost: host,
      parameters: { default_attribute_name: 'nano_admin_is_workflow_scope_group', allow_mutations: true }
    };

    await assert.rejects(
      () => handler(adminCtx, 'toggle_group_scope', { group_id: '1', enable: true }),
      /403 Forbidden.*All Users/i
    );
    await assert.rejects(
      () => handler(adminCtx, 'toggle_group_scope', { group_id: '2', enable: true }),
      /403 Forbidden.*Privileged\/Admin group/i
    );
    await assert.rejects(
      () => handler(adminCtx, 'toggle_group_scope', { group_id: '3', enable: true }),
      /403 Forbidden.*Privileged\/Admin group/i
    );
    await assert.rejects(
      () => handler(adminCtx, 'toggle_group_scope', { group_id: '5', enable: true }),
      /403 Forbidden.*authorized_groups/i
    );
    assert.equal(sdk.mutatedGroupAttrCalls.length, 0);

    // Remediation: untagging (enable: false) remains permitted even on Admin group "2"
    const untagRes = await handler(adminCtx, 'toggle_group_scope', { group_id: '2', enable: false });
    assert.equal(untagRes.success, true);
    assert.deepEqual(sdk.mutatedGroupAttrCalls[0], { op: 'delete', groupId: '2', attrId: '18' });
  } finally {
    clearWorkflowCache();
  }
});

test('workflow-groups-manager: shared protected-attribute utility blocks challenge, scope-prefix, and cross-purpose control attributes', async () => {
  const host = 'wgm-attr-test.looker.app';
  clearWorkflowCache();
  setCachedWorkflows(
    host,
    {
      workflows: [
        {
          id: 'wf-groups',
          template: 'workflow-groups-manager',
          authorized_groups: ['5'],
          parameters: { default_attribute_name: 'nano_admin_is_workflow_scope_group', allow_mutations: true }
        },
        {
          id: 'wf-owners',
          template: 'group-owners',
          authorized_groups: ['5'],
          parameters: { ownership_attribute_name: 'nano_admin_group_owners' }
        },
        {
          id: 'wf-users',
          template: 'user-management',
          authorized_groups: ['5'],
          parameters: {
            user_attributes: { use_scope_prefix: true, scope_prefix_attribute: 'nano_admin_object_scope_prefix' }
          }
        }
      ]
    },
    60_000
  );

  try {
    const sdk = buildMockSdk();
    const adminCtx = {
      sdk,
      userId: '1',
      workflowId: 'wf-groups',
      instanceHost: host,
      parameters: { default_attribute_name: 'nano_admin_is_workflow_scope_group', allow_mutations: true }
    };

    await assert.rejects(
      () =>
        handler(adminCtx, 'toggle_group_scope', {
          group_id: '10',
          attribute_name: 'nano_admin_admin_extension_nano_admin_challenge',
          enable: true
        }),
      (err: any) => /403 Forbidden.*system-protected/i.test(err?.message || String(err))
    );
    await assert.rejects(
      () =>
        handler(adminCtx, 'toggle_group_scope', {
          group_id: '10',
          attribute_name: 'nano_admin_object_scope_prefix',
          enable: true
        }),
      (err: any) => /403 Forbidden.*system-protected/i.test(err?.message || String(err))
    );
    await assert.rejects(
      () =>
        handler(adminCtx, 'toggle_group_scope', {
          group_id: '10',
          attribute_name: 'nano_admin_group_owners',
          enable: true
        }),
      (err: any) => /403 Forbidden.*system-protected/i.test(err?.message || String(err))
    );
    await assert.rejects(
      () =>
        handler(adminCtx, 'update_group_owners', {
          group_id: '10',
          ownership_attribute_name: 'nano_admin_is_workflow_scope_group',
          operation: 'add',
          owner_type: 'user',
          owner_id: '100'
        }),
      (err: any) => /403 Forbidden.*system-protected/i.test(err?.message || String(err))
    );
  } finally {
    clearWorkflowCache();
  }
});
