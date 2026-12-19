import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handler } from '../index';

function buildMockLookerSdk(overrides: Record<string, any> = {}) {
  const defaultAttributes = [
    { id: 'attr_scope', name: 'nano_admin_is_workflow_scope_group', label: 'Scope Group', is_system: false, value_is_hidden: false },
    { id: 'attr_chal', name: 'nano_admin_challenge', label: 'Challenge', is_system: false, value_is_hidden: true },
    { id: 'attr_sys', name: 'looker_internal_sys', label: 'System Attr', is_system: true, value_is_hidden: false },
    { id: 'attr_dept', name: 'department', label: 'Department', is_system: false, value_is_hidden: false },
    { id: 'attr_region', name: 'region', label: 'Region', is_system: false, value_is_hidden: false },
    { id: 'attr_secret', name: 'tenant_api_key', label: 'Tenant API Key', is_system: false, value_is_hidden: true },
    { id: 'attr_blocked', name: 'restricted_flag', label: 'Restricted Flag', is_system: false, value_is_hidden: false }
  ];

  const defaultUsers: Record<string, any> = {
    '100': {
      id: '100',
      first_name: 'Alice',
      last_name: 'Admin',
      display_name: 'Alice Admin',
      email: 'alice@example.com',
      is_disabled: false,
      group_ids: ['10', '20'],
      role_ids: ['r_team_lead']
    },
    '200': {
      id: '200',
      first_name: 'Bob',
      last_name: 'Member',
      display_name: 'Bob Member',
      email: 'bob@example.com',
      is_disabled: false,
      group_ids: ['10', '11'],
      role_ids: ['r_viewer', 'r_out_of_scope']
    },
    '300': {
      id: '300',
      first_name: 'Charlie',
      last_name: 'External',
      display_name: 'Charlie External',
      email: 'charlie@example.com',
      is_disabled: false,
      group_ids: ['99'],
      role_ids: ['r_viewer']
    }
  };

  const defaultGroups = [
    { id: '10', name: 'Marketing Scope Group', contains_current_user: false },
    { id: '11', name: 'Marketing Subgroup L1', contains_current_user: false },
    { id: '12', name: 'Marketing Subgroup L2', contains_current_user: false },
    { id: '20', name: 'Regular Group', contains_current_user: false },
    { id: '99', name: 'Other Scope Group', contains_current_user: false }
  ];

  const baseSdk: any = {
    ok: async (val: any) => await val,
    all_user_attributes: async () => defaultAttributes,
    all_user_attribute_group_values: async (attrId: string) => {
      if (attrId === 'attr_scope') {
        return [
          { group_id: '10', value: 'yes' },
          { group_id: '99', value: 'yes' }
        ];
      }
      if (attrId === 'attr_region') {
        return [
          { group_id: '10', value: 'NA' }
        ];
      }
      return [];
    },
    all_group_users: async (params: any) => {
      const gid = String(params.group_id);
      return Object.values(defaultUsers).filter((u: any) => (u.group_ids || []).includes(gid));
    },
    user: async (id: string) => {
      const u = defaultUsers[String(id)];
      if (!u) throw new Error(`User ${id} not found`);
      return { ...u };
    },
    all_users: async () => Object.values(defaultUsers),
    search_users: async (params: any) => {
      const all = Object.values(defaultUsers);
      if (params?.email) {
        return all.filter((u: any) => u.email.toLowerCase() === String(params.email).toLowerCase());
      }
      return [];
    },
    all_groups: async () => defaultGroups,
    search_groups_with_hierarchy: async () => [
      { id: '10', name: 'Marketing Scope Group', parent_group_ids: [] },
      { id: '11', name: 'Marketing Subgroup L1', parent_group_ids: ['10'] },
      { id: '12', name: 'Marketing Subgroup L2', parent_group_ids: ['11'] },
      { id: '20', name: 'Regular Group', parent_group_ids: [] },
      { id: '99', name: 'Other Scope Group', parent_group_ids: [] }
    ],
    user_attribute_user_values: async (params: any) => {
      const uid = String(params.user_id);
      if (uid === '100') {
        return [
          { user_attribute_id: 'attr_dept', value: 'Marketing', source: 'User' },
          { user_attribute_id: 'attr_region', value: 'NA', source: 'Group' }
        ];
      }
      if (uid === '200') {
        return [
          { user_attribute_id: 'attr_dept', value: 'Marketing', source: 'User' },
          { user_attribute_id: 'attr_secret', value: '****', source: 'User' }
        ];
      }
      return [];
    },
    all_roles: async () => [
      {
        id: 'r_admin',
        name: 'Admin',
        permission_set: { id: 'ps_admin', name: 'Admin', all_access: true, permissions: ['administer'] },
        model_set: { id: 'ms_all', name: 'All', all_access: true, models: [] }
      },
      {
        id: 'r_team_lead',
        name: 'Team Lead',
        permission_set: { id: 'ps_lead', name: 'Lead', all_access: false, permissions: ['access_data', 'see_looks', 'explore'] },
        model_set: { id: 'ms_mkt', name: 'Marketing Models', all_access: false, models: ['marketing', 'shared'] }
      },
      {
        id: 'r_viewer',
        name: 'Viewer',
        permission_set: { id: 'ps_view', name: 'Viewer', all_access: false, permissions: ['access_data', 'see_looks'] },
        model_set: { id: 'ms_mkt_sub', name: 'Marketing Only', all_access: false, models: ['marketing'] }
      },
      {
        id: 'r_out_of_scope',
        name: 'Finance Explorer',
        permission_set: { id: 'ps_fin', name: 'Finance', all_access: false, permissions: ['access_data', 'explore'] },
        model_set: { id: 'ms_fin', name: 'Finance Models', all_access: false, models: ['finance'] }
      }
    ],
    user_roles: async (params: any) => {
      const uid = String(params.user_id);
      if (uid === '100') {
        return [
          {
            id: 'r_team_lead',
            name: 'Team Lead',
            permission_set: { id: 'ps_lead', name: 'Lead', all_access: false, permissions: ['access_data', 'see_looks', 'explore'] },
            model_set: { id: 'ms_mkt', name: 'Marketing Models', all_access: false, models: ['marketing', 'shared'] }
          }
        ];
      }
      if (uid === '200') {
        return [
          { id: 'r_viewer', name: 'Viewer' },
          { id: 'r_out_of_scope', name: 'Finance Explorer' }
        ];
      }
      return [];
    },
    role_groups: async (roleId: string) => {
      if (roleId === 'r_viewer') {
        return [{ id: '10', name: 'Marketing Scope Group' }];
      }
      return [];
    },
    ...overrides
  };

  return baseSdk;
}

function makeContext(sdk: any, parameters: any, userId: string = '100') {
  return {
    sdk,
    userId,
    workflowId: 'test-um-wf',
    parameters,
    instanceHost: 'test.looker.app'
  };
}

test('user-management: list_users & get_user_detail enforce Scope Group boundaries', async () => {
  const sdk = buildMockLookerSdk();
  const params = {
    user_id_limitation: { mode: 'scope_groups', attribute_name: 'nano_admin_is_workflow_scope_group' }
  };
  const ctx = makeContext(sdk, params, '100');

  // 1. list_users returns only users in Scope Group '10' (100 and 200), excluding '300' (in group 99)
  const listRes = await handler(ctx, 'list_users', {});
  const listedIds = listRes.users.map((u: any) => u.id).sort();
  assert.deepEqual(listedIds, ['100', '200']);

  // 2. get_user_detail succeeds for in-scope user '200'
  const detailOkRes = await handler(ctx, 'get_user_detail', { user_id: '200' });
  assert.equal(detailOkRes.user.id, '200');

  // 3. get_user_detail rejects out-of-scope user '300'
  await assert.rejects(
    async () => await handler(ctx, 'get_user_detail', { user_id: '300' }),
    /403 Forbidden: Target user "300" does not belong to an allowed user scope/i
  );
});

test('user-management: create_user pre-checks duplicates, enforces Scope Group assignment, and preserves user in Scope Group on partial failure', async () => {
  const addedGroups: Array<{ groupId: string; userId: string }> = [];
  const sdk = buildMockLookerSdk({
    create_user: async (body: any) => ({
      id: '500',
      first_name: body.first_name,
      last_name: body.last_name,
      display_name: `${body.first_name} ${body.last_name}`,
      email: ''
    }),
    add_group_user: async (groupId: string, body: any) => {
      addedGroups.push({ groupId: String(groupId), userId: String(body.user_id) });
      return {};
    },
    set_user_attribute_user_value: async () => ({}),
    create_user_credentials_email: async () => {
      throw new Error('Simulated email credential creation failure');
    }
  });

  const params = {
    profile: { allow_create: true },
    credentials: { allow_email_credentials: true },
    user_attributes: {
      attributes: [
        { name: 'department', allow_view_values: true, allow_set_values: true, value_rule: 'must_match_admin' }
      ]
    }
  };
  const ctx = makeContext(sdk, params, '100');

  // 1. Pre-check rejects duplicate email (bob@example.com already exists)
  await assert.rejects(
    async () =>
      await handler(ctx, 'create_user', {
        first_name: 'Bob',
        last_name: 'Twin',
        email: 'bob@example.com',
        group_ids: ['10']
      }),
    /already exists/i
  );

  // 2. Rejects creation if no active Scope Group is selected
  await assert.rejects(
    async () =>
      await handler(ctx, 'create_user', {
        first_name: 'New',
        last_name: 'User',
        email: 'new@example.com',
        group_ids: ['11'] // '11' is a subgroup, not active scope group '10'
      }),
    /assigned to at least one of the invoking admin's active Scope Groups/i
  );

  // 3. Creates user, immediately adds to Scope Group '10', enforces must_match_admin attribute, and returns warning (no rollback) when email credential fails
  const partialRes = await handler(ctx, 'create_user', {
    first_name: 'New',
    last_name: 'User',
    email: 'new@example.com',
    group_ids: ['10']
  });
  assert.equal(partialRes.user.id, '500');
  assert.deepEqual(addedGroups, [{ groupId: '10', userId: '500' }]);
  assert.equal(partialRes.warnings.length, 1);
  assert.match(partialRes.warnings[0], /Simulated email credential creation failure/);
});

test('user-management: create_user enforces groups.allow_edit in both scope_groups and non-scope_groups modes', async () => {
  const addedGroups: string[] = [];
  const sdk = buildMockLookerSdk({
    create_user: async (body: any) => ({
      id: '501',
      first_name: body.first_name,
      last_name: body.last_name,
      is_disabled: body.is_disabled
    }),
    add_group_user: async (gid: string) => {
      addedGroups.push(String(gid));
      return {};
    }
  });

  // 1. In scope_groups_minus_privileged mode with groups.allow_edit: false,
  //    active Scope Group '10' is allowed, but child subgroup '11' is rejected with 403.
  const scopeCtx = makeContext(
    sdk,
    {
      profile: { allow_create: true },
      groups: { allow_view: true, allow_edit: false }
    },
    '100'
  );

  await assert.rejects(
    async () =>
      await handler(scopeCtx, 'create_user', {
        first_name: 'Sub',
        last_name: 'Escalator',
        email: 'sub@example.com',
        group_ids: ['10', '11']
      }),
    /403 Forbidden: Assigning group "11" is not permitted when groups\.allow_edit is disabled/i
  );

  const scopeCreateRes = await handler(scopeCtx, 'create_user', {
    first_name: 'Scoped',
    last_name: 'User',
    email: 'scoped@example.com',
    group_ids: ['10']
  });
  assert.equal(scopeCreateRes.user.id, '501');
  assert.deepEqual(addedGroups, ['10']);

  // 2. In exclude_privileged mode with groups.allow_edit: false,
  //    any non-empty group_ids is rejected with 403, while empty group_ids succeeds.
  const nonScopeCtx = makeContext(
    sdk,
    {
      user_id_limitation: { mode: 'exclude_privileged' },
      profile: { allow_create: true },
      groups: { allow_view: true, allow_edit: false }
    },
    '100'
  );

  await assert.rejects(
    async () =>
      await handler(nonScopeCtx, 'create_user', {
        first_name: 'Admin',
        last_name: 'Escalator',
        email: 'adminesc@example.com',
        group_ids: ['10']
      }),
    /403 Forbidden: Assigning groups upon user creation is not permitted when groups\.allow_edit is disabled/i
  );

  const nonScopeCreateRes = await handler(nonScopeCtx, 'create_user', {
    first_name: 'Plain',
    last_name: 'User',
    email: 'plain@example.com',
    group_ids: []
  });
  assert.equal(nonScopeCreateRes.user.id, '501');
});

test('user-management: groups allows multi-hop subgroups, blocks external groups, and warns when removing from final Scope Group', async () => {
  const sdk = buildMockLookerSdk({
    add_group_user: async () => ({}),
    delete_group_user: async () => ({})
  });

  const params = {
    groups: { allow_view: true, allow_edit: true }
  };
  const ctx = makeContext(sdk, params, '100');

  // 1. get_user_groups resolves Scope Group '10' plus multi-hop subgroups '11' (d=1) and '12' (d=2)
  const getRes = await handler(ctx, 'get_user_groups', { user_id: '200' });
  const manageableIds = getRes.manageable_groups.map((g: any) => g.id);
  assert.deepEqual(manageableIds, ['10', '11', '12']);

  // 2. Adding user to 2-hop child group '12' succeeds
  const addChildRes = await handler(ctx, 'add_user_to_group', { user_id: '200', group_id: '12' });
  assert.equal(addChildRes.success, true);

  // 3. Adding user to external group '20' or '99' is rejected
  await assert.rejects(
    async () => await handler(ctx, 'add_user_to_group', { user_id: '200', group_id: '20' }),
    /403 Forbidden: Group "20" is not a member of the invoking admin's Scope Group hierarchy/i
  );

  // 4. Removing user '200' from their only shared Scope Group '10' succeeds AND returns removed_from_final_scope_group warning
  const remFinalRes = await handler(ctx, 'remove_user_from_group', { user_id: '200', group_id: '10' });
  assert.equal(remFinalRes.removed_from_final_scope_group, true);
  assert.match(remFinalRes.warning, /removed from their final shared Scope Group/i);
});

test('user-management: roles enforces admin permission/model subset, blocks Admin role, and preserves out-of-scope direct roles', async () => {
  let savedRoleIds: string[] = [];
  const sdk = buildMockLookerSdk({
    set_user_roles: async (_uid: string, roleIds: string[]) => {
      savedRoleIds = roleIds;
      return [];
    }
  });

  const params = {
    roles: { allow_view: true, allow_edit: true }
  };
  const ctx = makeContext(sdk, params, '100');

  // 1. get_user_roles marks r_viewer and r_team_lead as assignable, and r_admin / r_out_of_scope as not assignable
  const rolesRes = await handler(ctx, 'get_user_roles', { user_id: '200' });
  const roleMap = new Map<string, any>(rolesRes.roles.map((r: any) => [r.id, r]));
  assert.equal(roleMap.get('r_admin')?.assignable, false);
  assert.equal(roleMap.get('r_out_of_scope')?.assignable, false);
  assert.equal(roleMap.get('r_viewer')?.assignable, true);
  assert.equal(roleMap.get('r_team_lead')?.assignable, true);

  // 2. Attempting to assign r_admin is blocked
  await assert.rejects(
    async () => await handler(ctx, 'set_user_roles', { user_id: '200', role_ids: ['r_admin'] }),
    /403 Forbidden: Assigning Admin role "Admin" is strictly prohibited/i
  );

  // 3. Updating assignable roles on user '200' preserves their existing out-of-scope direct role ('r_out_of_scope')
  const setOkRes = await handler(ctx, 'set_user_roles', { user_id: '200', role_ids: ['r_team_lead'] });
  assert.equal(setOkRes.success, true);
  assert.deepEqual(savedRoleIds.sort(), ['r_out_of_scope', 'r_team_lead'].sort());
});

test('user-management: user_attributes hard-blocks system/challenge/scope attributes, respects blocked_attributes precedence, and allows hidden attributes', async () => {
  const writtenAttrs: Array<{ userId: string; attrId: string; value: string }> = [];
  const sdk = buildMockLookerSdk({
    set_user_attribute_user_value: async (userId: string, attrId: string, body: { value: string }) => {
      writtenAttrs.push({ userId, attrId, value: body.value });
      return {};
    }
  });

  const params = {
    user_attributes: {
      default_global: {
        allow_view_values: true,
        allow_set_values: false
      },
      attributes: [
        { name: 'restricted_flag', allow_view_values: true, allow_set_values: false },
        { name: 'department', allow_view_values: true, allow_set_values: true, value_rule: 'must_match_admin' },
        { name: 'region', allow_view_values: true, allow_set_values: true, value_rule: 'must_match_scope_group' },
        { name: 'tenant_api_key', allow_view_values: false, allow_set_values: true, value_rule: 'any' } // value_is_hidden: true
      ]
    }
  };
  const ctx = makeContext(sdk, params, '100');

  // 1. Hard-blocked challenge attribute is rejected
  await assert.rejects(
    async () =>
      await handler(ctx, 'set_user_attribute', {
        user_id: '200',
        attribute_id: 'attr_chal',
        value: 'hacked'
      }),
    /not found or is blocked/i
  );

  // 2. Explicitly non-editable attribute override blocks set_user_attribute
  await assert.rejects(
    async () =>
      await handler(ctx, 'set_user_attribute', {
        user_id: '200',
        attribute_id: 'attr_blocked',
        value: 'yes'
      }),
    /403 Forbidden: Setting values for user attribute "restricted_flag" is not permitted/i
  );

  // 3. must_match_admin rejects value that does not match admin's value ('Marketing')
  await assert.rejects(
    async () =>
      await handler(ctx, 'set_user_attribute', {
        user_id: '200',
        attribute_id: 'attr_dept',
        value: 'Sales'
      }),
    /must match the invoking admin's value/i
  );

  // 4. must_match_scope_group allows value matching Scope Group '10' ('NA') and rejects 'EU'
  await assert.rejects(
    async () =>
      await handler(ctx, 'set_user_attribute', {
        user_id: '200',
        attribute_id: 'attr_region',
        value: 'EU'
      }),
    /must match one of the active Scope Group values/i
  );

  const matchGroupRes = await handler(ctx, 'set_user_attribute', {
    user_id: '200',
    attribute_id: 'attr_region',
    value: 'NA'
  });
  assert.equal(matchGroupRes.success, true);

  // 5. Hidden attribute (value_is_hidden: true) is allowed to be written when in allowed_attributes
  const hiddenOkRes = await handler(ctx, 'set_user_attribute', {
    user_id: '200',
    attribute_id: 'attr_secret',
    value: 'new-secret-token-123'
  });
  assert.equal(hiddenOkRes.success, true);
  assert.ok(writtenAttrs.some((w) => w.attrId === 'attr_secret' && w.value === 'new-secret-token-123'));
});

test('user-management: folder_access scopes folders to Scope Group grants + descendants and caps permissions', async () => {
  const sdk = buildMockLookerSdk({
    all_folders: async () => [
      { id: 'f_root', name: 'Shared', parent_id: null, content_metadata_id: 'cm_root' },
      { id: 'f_mkt', name: 'Marketing Root', parent_id: 'f_root', content_metadata_id: 'cm_mkt' },
      { id: 'f_mkt_sub', name: 'Marketing Campaigns', parent_id: 'f_mkt', content_metadata_id: 'cm_mkt_sub' },
      { id: 'f_fin', name: 'Finance Root', parent_id: 'f_root', content_metadata_id: 'cm_fin' }
    ],
    all_content_metadata_accesses: async (arg: any) => {
      const cmId = typeof arg === 'string' ? arg : String(arg?.content_metadata_id || '');
      if (cmId === 'cm_mkt') {
        // Scope group '10' has 'view' only on Marketing Root
        return [{ id: 'acc_1', content_metadata_id: 'cm_mkt', group_id: '10', permission_type: 'view' }];
      }
      if (cmId === 'cm_mkt_sub') {
        return [{ id: 'acc_2', content_metadata_id: 'cm_mkt_sub', group_id: '10', permission_type: 'view' }];
      }
      return [];
    },
    content_metadata: async (cmId: string) => {
      if (cmId === 'cm_mkt') return { id: 'cm_mkt', inherits: false };
      if (cmId === 'cm_mkt_sub') return { id: 'cm_mkt_sub', inherits: true }; // Inherits from parent!
      return { id: cmId, inherits: false };
    },
    create_content_metadata_access: async () => ({ id: 'acc_new' })
  });

  const params = {
    folder_access: { allow_view: true, allow_edit: true }
  };
  const ctx = makeContext(sdk, params, '100');

  // 1. get_user_folder_access returns only f_mkt and its descendant f_mkt_sub (excludes f_fin)
  const listRes = await handler(ctx, 'get_user_folder_access', { user_id: '200' });
  const folderIds = listRes.folders.map((f: any) => f.folder_id).sort();
  assert.deepEqual(folderIds, ['f_mkt', 'f_mkt_sub']);

  // 2. Granting 'edit' on f_mkt fails because Scope Group '10' only holds 'view'
  await assert.rejects(
    async () =>
      await handler(ctx, 'set_user_folder_access', {
        user_id: '200',
        folder_id: 'f_mkt',
        permission_type: 'edit'
      }),
    /403 Forbidden: Cannot grant "edit" access on folder "Marketing Root"/i
  );

  // 3. Granting 'view' on f_mkt_sub fails because f_mkt_sub has inherits: true
  await assert.rejects(
    async () =>
      await handler(ctx, 'set_user_folder_access', {
        user_id: '200',
        folder_id: 'f_mkt_sub',
        permission_type: 'view'
      }),
    /400 Bad Request: Folder "Marketing Campaigns" inherits its access settings from a parent folder/i
  );

  // 4. Granting 'view' on f_mkt (inherits: false, within cap) succeeds
  const okRes = await handler(ctx, 'set_user_folder_access', {
    user_id: '200',
    folder_id: 'f_mkt',
    permission_type: 'view'
  });
  assert.equal(okRes.success, true);
});

test('user-management: folder_access does not propagate scope to detached (inherits: false) subfolders', async () => {
  let createCalls = 0;
  const sdk = buildMockLookerSdk({
    all_folders: async () => [
      { id: 'f_mkt', name: 'Marketing Root', parent_id: null, content_metadata_id: 'cm_mkt' },
      { id: 'f_private', name: 'HR Private', parent_id: 'f_mkt', content_metadata_id: 'cm_private' },
      { id: 'f_private_sub', name: 'HR Private Child', parent_id: 'f_private', content_metadata_id: 'cm_private_sub' }
    ],
    all_content_metadata_accesses: async (arg: any) => {
      const cmId = typeof arg === 'string' ? arg : String(arg?.content_metadata_id || '');
      if (cmId === 'cm_mkt') {
        return [{ id: 'acc_1', content_metadata_id: 'cm_mkt', group_id: '10', permission_type: 'edit' }];
      }
      return [];
    },
    content_metadata: async (cmId: string) => {
      if (cmId === 'cm_private_sub') return { id: 'cm_private_sub', inherits: true };
      return { id: cmId, inherits: false };
    },
    create_content_metadata_access: async () => {
      createCalls++;
      return { id: 'acc_new' };
    }
  });

  const ctx = makeContext(sdk, { folder_access: { allow_view: true, allow_edit: true } }, '100');

  const listRes = await handler(ctx, 'get_user_folder_access', { user_id: '200' });
  assert.deepEqual(
    listRes.folders.map((f: any) => f.folder_id),
    ['f_mkt']
  );

  await assert.rejects(
    async () =>
      await handler(ctx, 'set_user_folder_access', {
        user_id: '200',
        folder_id: 'f_private',
        permission_type: 'edit'
      }),
    /403 Forbidden/i
  );

  assert.equal(createCalls, 0);
});

test('user-management: schedule actions fail closed on orphaned/system schedules without owner', async () => {
  let updateCalls = 0;
  let deleteCalls = 0;
  const sdk = buildMockLookerSdk({
    scheduled_plan: async (planId: string) => ({
      id: planId,
      name: 'Orphaned System Plan',
      user_id: null,
      user: null
    }),
    update_scheduled_plan: async () => {
      updateCalls++;
      return {};
    },
    delete_scheduled_plan: async () => {
      deleteCalls++;
      return {};
    }
  });

  const ctx = makeContext(sdk, {
    user_id_limitation: { mode: 'scope_groups_minus_privileged' },
    telemetry: { allow_manage_schedules: true }
  }, '100');

  await assert.rejects(
    async () =>
      await handler(ctx, 'reassign_user_schedule', {
        user_id: '200',
        new_owner_user_id: '200',
        scheduled_plan_id: 'orphaned_plan_123'
      }),
    /403 Forbidden: Scheduled plan orphaned_plan_123 does not belong to user 200/
  );

  await assert.rejects(
    async () =>
      await handler(ctx, 'delete_user_schedule', {
        user_id: '200',
        scheduled_plan_id: 'orphaned_plan_123'
      }),
    /403 Forbidden: Deleting scheduled plans is disabled/
  );

  assert.equal(updateCalls, 0);
  assert.equal(deleteCalls, 0);
});

test('user-management: schedule mutations only allow disabling and reassigning (disabling + returning review_url)', async () => {
  const updateCalls: Array<{ id: string; body: any }> = [];
  const sdk = buildMockLookerSdk({
    scheduled_plan: async (id: string) => ({
      id,
      user_id: '100',
      dashboard_id: '42',
      enabled: true
    }),
    update_scheduled_plan: async (id: string, body: any) => {
      updateCalls.push({ id: String(id), body });
      return { id, ...body };
    }
  });

  const ctx = makeContext(sdk, { telemetry: { allow_manage_schedules: true } }, '100');

  // 1. Enabling a schedule is blocked
  await assert.rejects(
    async () =>
      await handler(ctx, 'update_user_schedule', {
        user_id: '100',
        scheduled_plan_id: 'sp_1',
        enabled: true
      }),
    /403 Forbidden: Enabling scheduled plans is disabled/
  );

  // 2. Disabling a schedule succeeds
  const disableRes = await handler(ctx, 'update_user_schedule', {
    user_id: '100',
    scheduled_plan_id: 'sp_1',
    enabled: false
  });
  assert.equal(disableRes.enabled, false);

  // 3. Reassigning a schedule forces enabled: false and returns review_url
  const reassignRes = await handler(ctx, 'reassign_user_schedule', {
    user_id: '100',
    new_owner_user_id: '200',
    scheduled_plan_id: 'sp_1'
  });
  assert.equal(reassignRes.enabled, false);
  assert.equal(reassignRes.review_url, 'https://test.looker.app/dashboards/42');
  assert.deepEqual(updateCalls[1], {
    id: 'sp_1',
    body: { user_id: '200', enabled: false }
  });
});

test('user-management: roles prevents cross-role permission+model flattening escalation', async () => {
  let setRolesCalls = 0;
  const sdk = buildMockLookerSdk({
    all_users: async () => [
      {
        id: '100',
        first_name: 'Alice',
        last_name: 'Admin',
        display_name: 'Alice Admin',
        email: 'alice@example.com',
        is_disabled: false,
        is_service_account: false,
        group_ids: ['10'],
        role_ids: ['r_dev_sandbox', 'r_explore_prod']
      },
      {
        id: '200',
        first_name: 'Bob',
        last_name: 'User',
        display_name: 'Bob User',
        email: 'bob@example.com',
        is_disabled: false,
        is_service_account: false,
        group_ids: ['10'],
        role_ids: []
      }
    ],
    all_roles: async () => [
      {
        id: 'r_dev_sandbox',
        name: 'Dev Sandbox',
        permission_set: { permissions: ['develop'] },
        model_set: { models: ['sandbox_model'], all_access: false }
      },
      {
        id: 'r_explore_prod',
        name: 'Explore Prod',
        permission_set: { permissions: ['explore'] },
        model_set: { models: ['production_model'], all_access: false }
      },
      {
        id: 'r_dev_prod',
        name: 'Dev Prod',
        permission_set: { permissions: ['develop'] },
        model_set: { models: ['production_model'], all_access: false }
      }
    ],
    set_user_roles: async () => {
      setRolesCalls++;
      return [];
    }
  });

  const ctx = makeContext(sdk, { roles: { allow_view: true, allow_edit: true } }, '100');
  const getRes = await handler(ctx, 'get_user_roles', { user_id: '200' });
  const devProdRole = getRes.roles.find((r: any) => r.id === 'r_dev_prod');
  assert.equal(devProdRole.assignable, false);

  await assert.rejects(
    async () => await handler(ctx, 'set_user_roles', { user_id: '200', role_ids: ['r_dev_prod'] }),
    /403 Forbidden/i
  );

  assert.equal(setRolesCalls, 0);
});

test('user-management: user_attributes deletion requires allow_delete and defaults to false on rule objects', async () => {
  let deleteCalls = 0;
  const sdk = buildMockLookerSdk({
    all_user_attributes: async () => [
      { id: 'attr_scope', name: 'nano_admin_is_workflow_scope_group', is_system: false, value_is_hidden: false },
      { id: 'ua_plain', name: 'timezone', label: 'Timezone', type: 'string', is_system: false, value_is_hidden: false },
      { id: 'ua_any_rule', name: 'dept', label: 'Department', type: 'string', is_system: false, value_is_hidden: false },
      { id: 'ua_restricted', name: 'access_level', label: 'Access Level', type: 'string', is_system: false, value_is_hidden: false },
      { id: 'ua_opt_in', name: 'region', label: 'Region', type: 'string', is_system: false, value_is_hidden: false }
    ],
    delete_user_attribute_user_value: async () => {
      deleteCalls++;
      return {};
    }
  });

  // 1. Default allow_clear_values (false) blocks all attribute clears
  const ctxNoDelete = makeContext(sdk, {
    user_attributes: {
      attributes: [
        { name: 'timezone', allow_view_values: true, allow_set_values: true },
        { name: 'region', allow_view_values: true, allow_set_values: true, value_rule: 'allowed_values', allowed_values: ['US'] }
      ]
    }
  }, '100');

  await assert.rejects(
    async () => await handler(ctxNoDelete, 'delete_user_attribute', { user_id: '200', attribute_id: 'ua_plain' }),
    /403 Forbidden: Clearing user attribute overrides is not permitted/i
  );
  await assert.rejects(
    async () => await handler(ctxNoDelete, 'delete_user_attribute', { user_id: '200', attribute_id: 'ua_opt_in' }),
    /403 Forbidden: Clearing user attribute overrides is not permitted/i
  );
  assert.equal(deleteCalls, 0);

  // 2. Clearing requires explicit allow_clear_values: true (and allow_set_values: true) on the resolved policy
  const ctxWithDelete = makeContext(sdk, {
    user_attributes: {
      attributes: [
        { name: 'timezone', allow_view_values: true, allow_set_values: true, allow_clear_values: true },
        { name: 'dept', allow_view_values: true, allow_set_values: true, value_rule: 'any' },
        { name: 'access_level', allow_view_values: true, allow_set_values: true, value_rule: 'allowed_values', allowed_values: ['read-only'] },
        { name: 'region', allow_view_values: true, allow_set_values: true, allow_clear_values: true, value_rule: 'allowed_values', allowed_values: ['US'] }
      ]
    }
  }, '100');

  await assert.rejects(
    async () => await handler(ctxWithDelete, 'delete_user_attribute', { user_id: '200', attribute_id: 'ua_any_rule' }),
    /403 Forbidden: Clearing user attribute "dept" is not permitted/i
  );
  await assert.rejects(
    async () => await handler(ctxWithDelete, 'delete_user_attribute', { user_id: '200', attribute_id: 'ua_restricted' }),
    /403 Forbidden: Clearing user attribute "access_level" is not permitted/i
  );

  // Plain string entry & explicit allow_delete: true rule succeed
  await handler(ctxWithDelete, 'delete_user_attribute', { user_id: '200', attribute_id: 'ua_plain' });
  await handler(ctxWithDelete, 'delete_user_attribute', { user_id: '200', attribute_id: 'ua_opt_in' });
  assert.equal(deleteCalls, 2);
});

test('user-management: create_user enforces restricted user_attributes (allowed_values / must_match_scope_group) when omitted or empty', async () => {
  let createUserCalls = 0;
  const sdk = buildMockLookerSdk({
    all_user_attributes: async () => [
      { id: 'attr_scope', name: 'nano_admin_is_workflow_scope_group', is_system: false, value_is_hidden: false },
      { id: 'ua_role', name: 'access_level', label: 'Access Level', type: 'string', is_system: false, value_is_hidden: false },
      { id: 'ua_tenant', name: 'tenant', label: 'Tenant', type: 'string', is_system: false, value_is_hidden: false }
    ],
    all_user_attribute_group_values: async (attrId: string) => {
      if (attrId === 'attr_scope' || attrId === 'attr_100') {
        return [{ group_id: '10', value: 'yes' }];
      }
      if (attrId === 'ua_tenant') {
        return [{ group_id: '10', value: 'acme' }];
      }
      return [];
    },
    create_user: async () => {
      createUserCalls++;
      return { id: '501' };
    }
  });

  const ctx = makeContext(sdk, {
    profile: { allow_create: true },
    user_attributes: {
      attributes: [
        { name: 'access_level', allow_view_values: true, allow_set_values: true, value_rule: 'allowed_values', allowed_values: ['read-only'] },
        { name: 'tenant', allow_view_values: true, allow_set_values: true, value_rule: 'must_match_scope_group' }
      ]
    }
  }, '100');

  // 1. Omitted restricted attribute is rejected before user creation
  await assert.rejects(
    async () =>
      await handler(ctx, 'create_user', {
        first_name: 'New',
        last_name: 'User',
        email: 'newuser@example.com',
        group_ids: ['10'],
        user_attributes: { tenant: 'acme' }
      }),
    /400 Bad Request: User attribute "access_level" is restricted \(allowed_values\) and requires a valid value/i
  );

  // 2. Empty string for restricted attribute is rejected (403) when "" is not in allowed_values
  await assert.rejects(
    async () =>
      await handler(ctx, 'create_user', {
        first_name: 'New',
        last_name: 'User',
        email: 'newuser@example.com',
        group_ids: ['10'],
        user_attributes: { access_level: 'read-only', tenant: '' }
      }),
    /403 Forbidden: Value "" for user attribute "tenant" must match/i
  );

  assert.equal(createUserCalls, 0);

  // 3. Valid values for all restricted attributes succeed
  const res = await handler(ctx, 'create_user', {
    first_name: 'New',
    last_name: 'User',
    email: 'newuser@example.com',
    group_ids: ['10'],
    user_attributes: { access_level: 'read-only', tenant: 'acme' }
  });
  assert.equal(res.user.id, '501');
  assert.equal(createUserCalls, 1);
});

test('user-management: default scope_groups_minus_privileged excludes Looker Admins and Service Accounts in Scope Group', async () => {
  const sdk = buildMockLookerSdk({
    all_users: async () => [
      {
        id: '100',
        first_name: 'Alice',
        last_name: 'Admin',
        display_name: 'Alice Admin',
        email: 'alice@example.com',
        is_disabled: false,
        is_service_account: false,
        group_ids: ['10'],
        role_ids: ['r_team_lead']
      },
      {
        id: '200',
        first_name: 'Bob',
        last_name: 'Member',
        display_name: 'Bob Member',
        email: 'bob@example.com',
        is_disabled: false,
        is_service_account: false,
        group_ids: ['10'],
        role_ids: ['r_viewer']
      },
      {
        id: '901',
        first_name: 'Super',
        last_name: 'Admin',
        display_name: 'Super Admin',
        email: 'super@example.com',
        is_disabled: false,
        is_service_account: false,
        group_ids: ['10'],
        role_ids: ['r_admin']
      },
      {
        id: '902',
        first_name: 'Automation',
        last_name: 'Service',
        display_name: 'Automation Service',
        email: 'bot@example.com',
        is_disabled: false,
        is_service_account: true,
        group_ids: ['10'],
        role_ids: ['r_viewer']
      }
    ],
    all_group_users: async (params: any) => {
      if (String(params.group_id) === '10') {
        return [
          { id: '100', group_ids: ['10'], role_ids: ['r_team_lead'], is_service_account: false },
          { id: '200', group_ids: ['10'], role_ids: ['r_viewer'], is_service_account: false },
          { id: '901', group_ids: ['10'], role_ids: ['r_admin'], is_service_account: false },
          { id: '902', group_ids: ['10'], role_ids: ['r_viewer'], is_service_account: true }
        ];
      }
      return [];
    }
  });

  // Default parameters (uses scope_groups_minus_privileged)
  const ctx = makeContext(sdk, {}, '100');

  const listRes = await handler(ctx, 'list_users', {});
  const listedIds = listRes.users.map((u: any) => u.id).sort();
  assert.deepEqual(listedIds, ['100', '200']);

  // Attempting to inspect Looker Admin ('901') or Service Account ('902') in Scope Group '10' is rejected
  await assert.rejects(
    async () => await handler(ctx, 'get_user_detail', { user_id: '901' }),
    /403 Forbidden: Target user "901" does not belong to an allowed user scope/i
  );
  await assert.rejects(
    async () => await handler(ctx, 'get_user_detail', { user_id: '902' }),
    /403 Forbidden: Target user "902" does not belong to an allowed user scope/i
  );
});

test('user-management: resolveManageableGroupHierarchy & add_user_to_group block role-escalating groups and self mode', async () => {
  const addedMemberships: string[] = [];
  const sdk = buildMockLookerSdk({
    all_groups: async () => [
      { id: '10', name: 'Marketing Scope Group' },
      { id: '11', name: 'Marketing Subgroup Safe' },
      { id: '12', name: 'Marketing Subgroup Admin' },
      { id: '13', name: 'Marketing Subgroup Elevated' },
      { id: '2', name: 'Looker Admins' }
    ],
    search_groups_with_hierarchy: async () => [
      { id: '10', name: 'Marketing Scope Group', parent_group_ids: [], role_ids: [] },
      { id: '11', name: 'Marketing Subgroup Safe', parent_group_ids: ['10'], role_ids: ['r_viewer'] },
      { id: '12', name: 'Marketing Subgroup Admin', parent_group_ids: ['10'], role_ids: ['r_admin'] },
      { id: '13', name: 'Marketing Subgroup Elevated', parent_group_ids: ['10'], role_ids: ['r_out_of_scope'] },
      { id: '2', name: 'Looker Admins', parent_group_ids: [], role_ids: ['r_admin'] }
    ],
    add_group_user: async (gid: string, body: any) => {
      addedMemberships.push(`${gid}:${body.user_id}`);
      return {};
    }
  });

  // 1. In scope_groups_minus_privileged mode: safe subgroup '11' is manageable; '12' (Admin) & '13' (elevated) are excluded with clear 403 reason
  const ctx = makeContext(sdk, { groups: { allow_view: true, allow_edit: true } }, '100');
  const groupsRes = await handler(ctx, 'get_user_groups', { user_id: '200' });
  const manageableIds = groupsRes.manageable_groups.map((g: any) => g.id).sort();
  assert.deepEqual(manageableIds, ['10', '11']);

  await assert.rejects(
    async () => await handler(ctx, 'add_user_to_group', { user_id: '100', group_id: '12' }),
    /403 Forbidden: Group "12" cannot be assigned because it grants a Looker Admin role/i
  );
  await assert.rejects(
    async () => await handler(ctx, 'add_user_to_group', { user_id: '100', group_id: '13' }),
    /403 Forbidden: Group "13" cannot be assigned because it grants Looker role .* exceeding your permissions or model access/i
  );

  // Safe subgroup '11' succeeds
  await handler(ctx, 'add_user_to_group', { user_id: '200', group_id: '11' });
  assert.deepEqual(addedMemberships, ['11:200']);

  // 2. In exclude_privileged mode: Looker Admins group '2' is excluded and blocked
  const exclCtx = makeContext(
    sdk,
    {
      user_id_limitation: { mode: 'exclude_privileged' },
      groups: { allow_view: true, allow_edit: true }
    },
    '100'
  );
  const exclGroupsRes = await handler(exclCtx, 'get_user_groups', { user_id: '200' });
  assert.equal(exclGroupsRes.manageable_groups.some((g: any) => g.id === '2'), false);
  await assert.rejects(
    async () => await handler(exclCtx, 'add_user_to_group', { user_id: '100', group_id: '2' }),
    /403 Forbidden: Group "2" cannot be assigned because it grants a Looker Admin role/i
  );

  // 3. In self mode: no groups are manageable and add_user_to_group is rejected
  const selfCtx = makeContext(
    sdk,
    {
      user_id_limitation: { mode: 'self' },
      groups: { allow_view: true, allow_edit: true }
    },
    '100'
  );
  const selfGroupsRes = await handler(selfCtx, 'get_user_groups', { user_id: '100' });
  assert.deepEqual(selfGroupsRes.manageable_groups, []);
  await assert.rejects(
    async () => await handler(selfCtx, 'add_user_to_group', { user_id: '100', group_id: '10' }),
    /403 Forbidden: Group "10" is not a member of the invoking admin's Scope Group hierarchy/i
  );
});

test('user-management: create_email_credentials & delete_email_credentials enforce allow_update_email', async () => {
  const sdk = buildMockLookerSdk({
    user: async (id: string) => {
      if (String(id) === '200') {
        return { id: '200', email: '', group_ids: ['10'] };
      }
      return { id: String(id), email: 'existing@example.com', group_ids: ['10'] };
    },
    create_user_credentials_email: async () => ({}),
    delete_user_credentials_email: async () => ({})
  });

  // Default profile.allow_update_email is false even when allow_email_credentials is true
  const ctx = makeContext(
    sdk,
    {
      credentials: { allow_email_credentials: true }
    },
    '100'
  );

  // Blocked: attaching an email to an email-less user ('200') when allow_update_email is false
  await assert.rejects(
    async () =>
      await handler(ctx, 'create_email_credentials', {
        user_id: '200',
        email: 'attacker@evil.com'
      }),
    /403 Forbidden: Setting or changing a user's email address is not permitted/i
  );

  // Blocked: deleting email credentials when allow_update_email is false
  await assert.rejects(
    async () => await handler(ctx, 'delete_email_credentials', { user_id: '100' }),
    /403 Forbidden: Deleting email credentials is not permitted/i
  );

  // Allowed: when profile.allow_update_email is true and email passes format, domain, and duplicate checks
  const allowCtx = makeContext(
    sdk,
    {
      profile: { allow_update_email: true },
      credentials: { allow_email_credentials: true }
    },
    '100'
  );

  // Blocked even when allow_update_email is true: cross-domain, malformed/wildcard, and duplicate emails
  await assert.rejects(
    async () =>
      await handler(allowCtx, 'create_email_credentials', {
        user_id: '200',
        email: 'attacker@evil.com'
      }),
    /403 Forbidden: .*email domain must match/i
  );
  await assert.rejects(
    async () =>
      await handler(allowCtx, 'create_email_credentials', {
        user_id: '200',
        email: 'b%b@example.com'
      }),
    /400 Bad Request: A valid email address is required/i
  );

  const dupSdk = buildMockLookerSdk({
    user: async (id: string) => {
      if (String(id) === '200') {
        return { id: '200', email: '', group_ids: ['10'] };
      }
      return { id: String(id), email: 'admin@example.com', group_ids: ['10'] };
    },
    search_users: async (params: any) =>
      params?.email === 'taken@example.com' ? [{ id: '201', email: 'taken@example.com' }] : [],
    create_user_credentials_email: async () => ({})
  });
  const dupCtx = makeContext(
    dupSdk,
    {
      profile: { allow_update_email: true },
      credentials: { allow_email_credentials: true }
    },
    '100'
  );
  await assert.rejects(
    async () =>
      await handler(dupCtx, 'create_email_credentials', {
        user_id: '200',
        email: 'taken@example.com'
      }),
    /409 Conflict: A user with this email already exists/i
  );

  const res = await handler(allowCtx, 'create_email_credentials', {
    user_id: '200',
    email: 'valid@example.com'
  });
  assert.equal(res.success, true);
});

test('user-management: create_user duplicate check rejects wildcards, ignores _ wildcard false matches, and omits user IDs', async () => {
  let allUsersCalls = 0;
  const sdk = buildMockLookerSdk({
    all_users: async () => {
      allUsersCalls++;
      return [];
    },
    search_users: async (params: any) => {
      // Simulate Looker SQL LIKE '_' matching bob@example.com when searching b_b@example.com
      if (params?.email === 'b_b@example.com' || params?.email === 'bob@example.com') {
        return [{ id: '200', email: 'bob@example.com' }];
      }
      return [];
    },
    create_user: async (body: any) => ({
      id: '502',
      first_name: body.first_name,
      last_name: body.last_name
    }),
    add_group_user: async () => ({})
  });

  const ctx = makeContext(sdk, { profile: { allow_create: true } }, '100');

  // 1. Cross-domain email is rejected with 403 before search_users is called
  let searchCalls = 0;
  const origSearchUsers = sdk.search_users;
  sdk.search_users = async (p: any) => {
    searchCalls++;
    return origSearchUsers(p);
  };
  await assert.rejects(
    async () =>
      await handler(ctx, 'create_user', {
        first_name: 'External',
        email: 'ceo@other-tenant.com',
        group_ids: ['10']
      }),
    /403 Forbidden: Created user email domain must match/
  );
  assert.equal(searchCalls, 0);

  // 2. '%' wildcard in email is rejected as 400 Bad Request
  await assert.rejects(
    async () =>
      await handler(ctx, 'create_user', {
        first_name: 'Probe',
        email: 'b%b@example.com',
        group_ids: ['10']
      }),
    /400 Bad Request: A valid email address is required/
  );

  // 2. Exact match throws 409 without leaking user ID
  await assert.rejects(
    async () =>
      await handler(ctx, 'create_user', {
        first_name: 'Bob',
        email: 'bob@example.com',
        group_ids: ['10']
      }),
    (err: any) =>
      /409 Conflict: A user with this email already exists/.test(err?.message || '') &&
      !/200/.test(err?.message || '')
  );

  // 3. Underscore in valid email (b_b@example.com) ignores Looker's wildcard match for bob@example.com
  allUsersCalls = 0;
  const okRes = await handler(ctx, 'create_user', {
    first_name: 'Underscore',
    email: 'b_b@example.com',
    group_ids: ['10']
  });
  assert.equal(okRes.user.id, '502');
  // Assert all_users was only called once by scope resolution, never by assertUserDoesNotExist
  assert.equal(allUsersCalls, 1);
});

test('user-management: update_user_profile and set_user_disabled request fields=id and strip sensitive user metadata', async () => {
  const capturedFields: Array<{ op: string; fields?: string }> = [];
  const sensitiveUser = {
    id: '200',
    first_name: 'Bob',
    last_name: 'Builder',
    email: 'bob@example.com',
    sessions: [{ id: 'sess-1' }],
    credentials_api3: [{ client_id: 'secret-client' }],
    group_ids: ['10', '999'],
    role_ids: ['1', '2'],
    access_filters: [{ model_name: 'secret', field: 'tenant', value: 'acme' }]
  };

  const sdk = buildMockLookerSdk({
    update_user: async (_id: string, _body: any, fields?: string) => {
      capturedFields.push({ op: 'update_user', fields });
      return sensitiveUser;
    },
    user: async (_id: string, fields?: string) => {
      capturedFields.push({ op: 'user', fields });
      return sensitiveUser;
    },
    update_user_credentials_email: async () => ({})
  });

  const ctx = makeContext(
    sdk,
    {
      profile: {
        allow_update_name: true,
        allow_update_email: true,
        allow_disable: true
      }
    },
    '100'
  );

  const updateRes = await handler(ctx, 'update_user_profile', {
    user_id: '200',
    first_name: 'Bobby'
  });
  assert.deepEqual(updateRes.user, { id: '200' });

  const emailOnlyUpdateRes = await handler(ctx, 'update_user_profile', {
    user_id: '200',
    email: 'bobby@example.com'
  });
  assert.deepEqual(emailOnlyUpdateRes.user, { id: '200' });

  const disableRes = await handler(ctx, 'set_user_disabled', {
    user_id: '200',
    is_disabled: true
  });
  assert.deepEqual(disableRes.user, { id: '200' });

  // Scope resolution calls sdk.user with 'id,group_ids' / 'id,role_ids,group_ids';
  // the action mutations/fetches themselves must request only 'id' (never undefined/unfiltered).
  assert.equal(
    capturedFields.filter((c) => !c.fields).length,
    0
  );
  assert.deepEqual(
    capturedFields.filter((c) => c.op === 'update_user' || c.fields === 'id'),
    [
      { op: 'update_user', fields: 'id' },
      { op: 'user', fields: 'id' },
      { op: 'update_user', fields: 'id' }
    ]
  );
});

test('user-management: list_users respects groups.allow_view and roles.allow_view and filters out external group_ids', async () => {
  const capturedAllRolesFields: Array<string | undefined> = [];
  let capturedAllUsersFields: string | undefined;

  const sdk = buildMockLookerSdk({
    all_users: async (params: any) => {
      capturedAllUsersFields = params?.fields;
      return [
        {
          id: '200',
          first_name: 'Bob',
          last_name: 'Builder',
          email: 'bob@example.com',
          is_disabled: false,
          group_ids: ['10', '999'],
          role_ids: ['5', '6']
        }
      ];
    },
    all_roles: async (params: any) => {
      capturedAllRolesFields.push(params?.fields);
      return [
        { id: '5', name: 'Developer' },
        { id: '6', name: 'Viewer' }
      ];
    }
  });

  // 1. Both groups.allow_view and roles.allow_view disabled
  const hiddenCtx = makeContext(
    sdk,
    {
      profile: { allow_create: false },
      groups: { allow_view: false },
      roles: { allow_view: false }
    },
    '100'
  );

  const hiddenRes = await handler(hiddenCtx, 'list_users', {});
  assert.equal(
    capturedAllRolesFields.filter((f) => f === 'id,name').length,
    0
  );
  assert.ok(capturedAllUsersFields && !capturedAllUsersFields.includes('role_ids'));
  assert.equal(hiddenRes.users.length, 1);
  assert.deepEqual(hiddenRes.users[0].group_ids, []);
  assert.deepEqual(hiddenRes.users[0].shared_scope_group_ids, []);
  assert.deepEqual(hiddenRes.users[0].manageable_groups, []);
  assert.deepEqual(hiddenRes.users[0].role_ids, []);
  assert.deepEqual(hiddenRes.users[0].direct_roles, []);
  assert.deepEqual(hiddenRes.scope_info.manageable_groups, []);
  assert.deepEqual(hiddenRes.scope_info.active_scope_groups, []);

  // 2. groups.allow_view enabled: external group '999' is still excluded from group_ids
  const groupViewCtx = makeContext(
    sdk,
    {
      groups: { allow_view: true },
      roles: { allow_view: false }
    },
    '100'
  );
  const groupViewRes = await handler(groupViewCtx, 'list_users', {});
  assert.deepEqual(groupViewRes.users[0].group_ids, ['10']);
  assert.deepEqual(groupViewRes.users[0].role_ids, []);
  assert.deepEqual(groupViewRes.users[0].direct_roles, []);
  assert.equal(groupViewRes.scope_info.manageable_groups[0]?.role_ids, undefined);
});

test('user-management: get_user_detail requests minimal fields and enforces allow_view for groups, roles, and folders', async () => {
  const capturedUserFields: Array<{ id: string; fields?: string }> = [];
  const sdk = buildMockLookerSdk({
    user: async (id: string, fields?: string) => {
      capturedUserFields.push({ id: String(id), fields });
      return {
        id: String(id),
        first_name: 'Bob',
        last_name: 'Builder',
        display_name: 'Bob Builder',
        email: 'bob@example.com',
        is_disabled: false,
        group_ids: ['10', '999'],
        role_ids: ['5'],
        personal_folder_id: '123',
        home_folder_id: '456'
      };
    }
  });

  // 1. All allow_view flags disabled
  const restrictedCtx = makeContext(
    sdk,
    {
      groups: { allow_view: false },
      roles: { allow_view: false },
      folder_access: { allow_view: false }
    },
    '100'
  );
  const restrictedRes = await handler(restrictedCtx, 'get_user_detail', { user_id: '200' });
  const restrictedCall = capturedUserFields.find(
    (c) =>
      c.id === '200' &&
      c.fields !== 'id,group_ids' &&
      c.fields !== 'id,role_ids,group_ids' &&
      c.fields !== 'id,is_service_account,role_ids,group_ids'
  );
  assert.equal(restrictedCall?.fields, 'id,first_name,last_name,display_name,email,is_disabled');
  assert.deepEqual(restrictedRes.user.group_ids, []);
  assert.deepEqual(restrictedRes.user.role_ids, []);
  assert.equal(restrictedRes.user.personal_folder_id, null);
  assert.equal(restrictedRes.user.home_folder_id, null);

  // 2. All allow_view flags enabled: external group '999' is still filtered out
  capturedUserFields.length = 0;
  const allowedCtx = makeContext(
    sdk,
    {
      groups: { allow_view: true },
      roles: { allow_view: true },
      folder_access: { allow_view: true }
    },
    '100'
  );
  const allowedRes = await handler(allowedCtx, 'get_user_detail', { user_id: '200' });
  const allowedCall = capturedUserFields.find(
    (c) =>
      c.id === '200' &&
      c.fields !== 'id,group_ids' &&
      c.fields !== 'id,role_ids,group_ids' &&
      c.fields !== 'id,is_service_account,role_ids,group_ids'
  );
  assert.equal(
    allowedCall?.fields,
    'id,first_name,last_name,display_name,email,is_disabled,group_ids,role_ids,personal_folder_id,home_folder_id'
  );
  assert.deepEqual(allowedRes.user.group_ids, ['10']);
  assert.deepEqual(allowedRes.user.role_ids, ['5']);
  assert.equal(allowedRes.user.personal_folder_id, '123');
  assert.equal(allowedRes.user.home_folder_id, '456');
});

test('user-management: update_user_schedule and reassign_user_schedule request summary fields and strip destinations and query definitions', async () => {
  const capturedUpdateFields: Array<string | undefined> = [];
  const sensitivePlan = {
    id: '555',
    name: 'Weekly Export',
    enabled: false,
    crontab: '0 8 * * 1',
    datagroup: '',
    dashboard_id: '42',
    look_id: null,
    next_run_at: null,
    last_run_at: null,
    user_id: '200',
    scheduled_plan_destination: [
      { type: 'slack', address: 'https://hooks.slack.com/services/SECRET/TOKEN' }
    ],
    filters_string: '?region=EMEA',
    query: { model: 'finance', view: 'revenue', filters: { secret: '1' } }
  };

  const sdk = buildMockLookerSdk({
    scheduled_plan: async (id: string) => ({
      id,
      user_id: '200',
      dashboard_id: '42'
    }),
    update_scheduled_plan: async (_id: string, body: any, fields?: string) => {
      capturedUpdateFields.push(fields);
      return {
        ...sensitivePlan,
        ...body
      };
    }
  });

  const ctx = makeContext(sdk, { telemetry: { allow_manage_schedules: true } }, '100');

  const disableRes = await handler(ctx, 'update_user_schedule', {
    user_id: '200',
    scheduled_plan_id: '555',
    enabled: false
  });
  assert.equal(disableRes.scheduled_plan.id, '555');
  assert.equal(disableRes.scheduled_plan.scheduled_plan_destination, undefined);
  assert.equal(disableRes.scheduled_plan.filters_string, undefined);
  assert.equal(disableRes.scheduled_plan.query, undefined);

  const reassignRes = await handler(ctx, 'reassign_user_schedule', {
    user_id: '200',
    new_owner_user_id: '100',
    scheduled_plan_id: '555'
  });
  assert.equal(reassignRes.scheduled_plan.user_id, '100');
  assert.equal(reassignRes.scheduled_plan.scheduled_plan_destination, undefined);
  assert.equal(reassignRes.scheduled_plan.filters_string, undefined);
  assert.equal(reassignRes.scheduled_plan.query, undefined);

  assert.equal(capturedUpdateFields.length, 2);
  assert.ok(capturedUpdateFields.every((f) => typeof f === 'string' && f.includes('id')));
});

test('user-management: update_user_profile enforces email format, admin domain match, and duplicate check', async () => {
  let searchCalls = 0;
  const sdk = buildMockLookerSdk({
    search_users: async (params: any) => {
      searchCalls++;
      if (params?.email === 'existing@example.com') {
        return [{ id: '201', email: 'existing@example.com' }];
      }
      if (params?.email === 'bob@example.com') {
        return [{ id: '200', email: 'bob@example.com' }];
      }
      return [];
    },
    update_user_credentials_email: async () => ({})
  });

  const ctx = makeContext(sdk, { profile: { allow_update_email: true } }, '100');

  // 1. Wildcard/invalid/ReDoS emails rejected immediately with 400
  const startMs = Date.now();
  await assert.rejects(
    async () =>
      await handler(ctx, 'update_user_profile', {
        user_id: '200',
        email: `a@${'.'.repeat(80_000)}@`
      }),
    /400 Bad Request: A valid email address is required/
  );
  assert.ok(Date.now() - startMs < 200, 'ReDoS email input must be rejected in linear time');

  for (const invalidEmail of ['b%b@example.com', 'a@..example.com', 'a@.example.com', 'a@example.com.', `${'a'.repeat(245)}@example.com`]) {
    await assert.rejects(
      async () =>
        await handler(ctx, 'update_user_profile', {
          user_id: '200',
          email: invalidEmail
        }),
      /400 Bad Request: A valid email address is required/
    );
  }
  assert.equal(searchCalls, 0);

  // 2. Cross-domain email rejected with 403 before search_users
  await assert.rejects(
    async () =>
      await handler(ctx, 'update_user_profile', {
        user_id: '200',
        email: 'bob@other-tenant.com'
      }),
    /403 Forbidden: .*email domain must match/
  );
  assert.equal(searchCalls, 0);

  // 3. Duplicate email on a different user rejected with 409
  await assert.rejects(
    async () =>
      await handler(ctx, 'update_user_profile', {
        user_id: '200',
        email: 'existing@example.com'
      }),
    /409 Conflict: A user with this email already exists/
  );

  // 4. Updating with the target user's own email or a fresh same-domain email succeeds
  const selfRes = await handler(ctx, 'update_user_profile', {
    user_id: '200',
    email: 'bob@example.com'
  });
  assert.equal(selfRes.user.id, '200');

  const freshRes = await handler(ctx, 'update_user_profile', {
    user_id: '200',
    email: 'bobby@example.com'
  });
  assert.equal(freshRes.user.id, '200');
});


test('user-management: get_user_folder_access paginates to 25 and supports search and parent_id filtering', async () => {
  const folders: any[] = [
    { id: 'f_root', name: 'Marketing Root', parent_id: null, content_metadata_id: 'cm_root', is_personal: false }
  ];
  for (let i = 1; i <= 30; i++) {
    folders.push({
      id: `f_${i}`,
      name: i <= 5 ? `Alpha ${i}` : `Beta ${i}`,
      parent_id: 'f_root',
      content_metadata_id: `cm_${i}`,
      is_personal: false
    });
  }

  let metadataCalls = 0;
  let accessCalls = 0;
  const sdk = buildMockLookerSdk({
    all_folders: async (fields?: string) => {
      assert.ok(typeof fields === 'string' && fields.includes('content_metadata_id'));
      return folders;
    },
    content_metadata: async (cmId: string, fields?: string) => {
      metadataCalls++;
      assert.ok(typeof fields === 'string' && fields.includes('inherits'));
      return { id: cmId, inherits: cmId !== 'cm_root' };
    },
    all_content_metadata_accesses: async (cmId: string, fields?: string) => {
      accessCalls++;
      assert.ok(typeof fields === 'string' && fields.includes('permission_type'));
      if (cmId === 'cm_root') {
        return [{ id: 'a1', content_metadata_id: 'cm_root', group_id: '10', permission_type: 'edit' }];
      }
      return [];
    }
  });

  const ctx = makeContext(sdk, { folder_access: { allow_view: true, allow_edit: true } }, '100');

  // Default page limit is 25, checks 26th result via has_more, skips accesses on inherits:true folders
  const page1 = await handler(ctx, 'get_user_folder_access', { user_id: '200' });
  assert.equal(page1.folders.length, 25);
  assert.equal(page1.limit, 25);
  assert.equal(page1.has_more, true);
  assert.equal(accessCalls, 1); // Only cm_root has inherits: false
  assert.ok(page1.parent_options.some((p: any) => p.id === 'f_root'));

  // Search + parent_id narrows metadata calls to matching folders + ancestors
  metadataCalls = 0;
  accessCalls = 0;
  const searchRes = await handler(ctx, 'get_user_folder_access', {
    user_id: '200',
    parent_id: 'f_root',
    search: 'Alpha'
  });
  assert.equal(searchRes.folders.length, 5);
  assert.equal(searchRes.has_more, false);
  assert.equal(accessCalls, 1);
  // Only 5 matching folders + 1 ancestor (f_root) = 6 metadata calls instead of 31
  assert.equal(metadataCalls, 6);
});

test('user-management: get_user_telemetry skips folder stats and surfaces partial query warnings', async () => {
  let allFoldersCalled = false;
  const sdk = buildMockLookerSdk({
    all_folders: async () => {
      allFoldersCalled = true;
      return [];
    },
    scheduled_plans_for_user: async () => [
      { id: 'sp_1', name: 'Daily Report', enabled: true, user_id: '200' }
    ],
    run_inline_query: async (req: any) => {
      if (req?.body?.view === 'conversation') {
        throw new Error('conversation explore unavailable');
      }
      if (req?.body?.view === 'history') {
        return [{ 'history.query_run_count': 42, 'history.approximate_usage_in_minutes': 12 }];
      }
      return [];
    }
  });

  const ctx = makeContext(
    sdk,
    { telemetry: { allow_view_metrics: true, allow_manage_schedules: true } },
    '100'
  );
  const res = await handler(ctx, 'get_user_telemetry', { user_id: '200' });

  assert.equal(allFoldersCalled, false);
  assert.equal(res.metrics.accessible_folders_count, undefined);
  assert.equal(res.metrics.query_run_count_30d, 42);
  assert.equal(res.metrics.active_schedules_count, 1);
  assert.ok(Array.isArray(res.warnings) && res.warnings.length === 1);
  assert.match(res.warnings[0], /CA conversation telemetry failed/);
});


test('user-management: single-user actions verify scope directly without calling all_users or all_group_users', async () => {
  let allUsersCalled = false;
  let allGroupUsersCalled = false;

  const sdk = buildMockLookerSdk({
    all_users: async () => {
      allUsersCalled = true;
      return [];
    },
    all_group_users: async () => {
      allGroupUsersCalled = true;
      return [];
    }
  });

  const ctx = makeContext(sdk, { folder_access: { allow_view: true } }, '100');

  // In-scope regular user 200 succeeds without all_users or all_group_users
  const okRes = await handler(ctx, 'get_user_folder_access', { user_id: '200' });
  assert.equal(okRes.user_id, '200');
  assert.equal(allUsersCalled, false);
  assert.equal(allGroupUsersCalled, false);

  // Privileged user 300 (service account in Scope Group) is still blocked
  await assert.rejects(
    async () => await handler(ctx, 'get_user_folder_access', { user_id: '300' }),
    /403 Forbidden/
  );
  assert.equal(allUsersCalled, false);
  assert.equal(allGroupUsersCalled, false);

  // Out-of-scope user 999 is still blocked
  await assert.rejects(
    async () => await handler(ctx, 'get_user_folder_access', { user_id: '999' }),
    /403 Forbidden/
  );
});

test('user-management: user_attributes 3-tier policy resolution (attributes[] -> default_in_scope -> default_global), fail-closed prefix, and write-only', async () => {
  const setCalls: Array<{ userId: string; attrId: string; value: string }> = [];

  // 1. Default config (empty user_attributes) locks everything down (use_scope_prefix: false, all permissions false)
  const sdkMissingAttr = buildMockLookerSdk({
    all_user_attributes: async () => [
      { id: 'attr_scope', name: 'nano_admin_is_workflow_scope_group', is_system: false, value_is_hidden: false },
      { id: 'ua_a1', name: 'tenant_a_region', label: 'Tenant A Region', type: 'string', is_system: false, value_is_hidden: false }
    ]
  });
  const ctxDefaultEmpty = makeContext(sdkMissingAttr, {}, '100');
  await assert.rejects(
    async () => await handler(ctxDefaultEmpty, 'get_user_attributes', { user_id: '200' }),
    /not permitted/i
  );

  // 2. With use_scope_prefix: true, missing prefix attribute or wildcard "*" fails closed to default_global (all false)
  const ctxMissingAttr = makeContext(
    sdkMissingAttr,
    {
      user_attributes: {
        use_scope_prefix: true,
        default_in_scope: { allow_view_values: true, allow_set_values: true }
      }
    },
    '100'
  );
  const missingRes = await handler(ctxMissingAttr, 'get_user_attributes', { user_id: '200' });
  assert.equal(missingRes.use_scope_prefix, true);
  assert.deepEqual(missingRes.scope_prefixes, []);
  assert.equal(missingRes.attributes.length, 0);
  await assert.rejects(
    async () => await handler(ctxMissingAttr, 'set_user_attribute', { user_id: '200', attribute_id: 'ua_a1', value: 'us' }),
    /not found or is blocked/i
  );

  const sdkWildcard = buildMockLookerSdk({
    all_user_attributes: async () => [
      { id: 'attr_scope', name: 'nano_admin_is_workflow_scope_group', is_system: false, value_is_hidden: false },
      { id: 'attr_prefix', name: 'nano_admin_object_scope_prefix', is_system: false, value_is_hidden: false },
      { id: 'ua_a1', name: 'tenant_a_region', label: 'Tenant A Region', type: 'string', is_system: false, value_is_hidden: false }
    ],
    all_user_attribute_group_values: async (attrId: string) => {
      if (attrId === 'attr_scope') return [{ group_id: '10', value: 'yes' }];
      if (attrId === 'attr_prefix') return [{ group_id: '10', value: '*' }];
      return [];
    }
  });
  const ctxWildcard = makeContext(
    sdkWildcard,
    {
      user_attributes: {
        use_scope_prefix: true,
        default_in_scope: { allow_view_values: true, allow_set_values: true }
      }
    },
    '100'
  );
  const wildcardRes = await handler(ctxWildcard, 'get_user_attributes', { user_id: '200' });
  assert.equal(wildcardRes.attributes.length, 0);

  // 3. Full 3-tier test:
  //    - default_in_scope allows view+set on tenant_a_*
  //    - attributes[] explicitly denies tenant_a_secret (hides existence)
  //    - attributes[] allows global "locale" (unconditional) and "legacy_flag" (scoped to tenant_a_)
  //    - attributes[] configures "write_only_key" as write-only (allow_view_values: false, allow_set_values: true)
  //    - default_global stays all-false so tenant_b_region and tenant_id stay completely hidden
  const sdkWithPrefix = buildMockLookerSdk({
    all_user_attributes: async () => [
      { id: 'attr_scope', name: 'nano_admin_is_workflow_scope_group', is_system: false, value_is_hidden: false },
      { id: 'attr_prefix', name: 'nano_admin_object_scope_prefix', is_system: false, value_is_hidden: false },
      { id: 'ua_a1', name: 'tenant_a_region', label: 'Tenant A Region', type: 'string', is_system: false, value_is_hidden: false },
      { id: 'ua_a2', name: 'tenant_a_secret', label: 'Tenant A Secret', type: 'string', is_system: false, value_is_hidden: false },
      { id: 'ua_b1', name: 'tenant_b_region', label: 'Tenant B Region', type: 'string', is_system: false, value_is_hidden: false },
      { id: 'ua_global', name: 'tenant_id', label: 'Tenant ID', type: 'string', is_system: false, value_is_hidden: false },
      { id: 'ua_locale', name: 'locale', label: 'Locale', type: 'string', is_system: true, value_is_hidden: false },
      { id: 'ua_sys_other', name: 'models_dir', label: 'Models Dir', type: 'string', is_system: true, value_is_hidden: false },
      { id: 'ua_legacy', name: 'legacy_flag', label: 'Legacy Flag', type: 'string', is_system: false, value_is_hidden: false },
      { id: 'ua_wo', name: 'write_only_key', label: 'Write Only Key', type: 'string', is_system: false, value_is_hidden: false }
    ],
    all_user_attribute_group_values: async (attrId: string) => {
      if (attrId === 'attr_scope') return [{ group_id: '10', value: 'yes' }, { group_id: '99', value: 'yes' }];
      if (attrId === 'attr_prefix') return [{ group_id: '10', value: 'tenant_a_' }, { group_id: '99', value: 'tenant_b_' }];
      return [];
    },
    user_attribute_user_values: async () => [
      { user_attribute_id: 'ua_a1', value: 'US', source: 'From Group "All Users"' },
      { user_attribute_id: 'ua_wo', value: 'top-secret', source: 'User Setting' }
    ],
    set_user_attribute_user_value: async (userId: string, attrId: string, body: any) => {
      setCalls.push({ userId, attrId, value: body.value });
      return {};
    }
  });

  const ctx3Tier = makeContext(
    sdkWithPrefix,
    {
      user_attributes: {
        use_scope_prefix: true,
        default_in_scope: {
          allow_view_values: true,
          allow_set_values: true,
          allow_clear_values: true,
          value_rule: 'any'
        },
        attributes: [
          { name: 'tenant_a_secret', allow_view_values: false, allow_set_values: false },
          { name: 'tenant_b_region', allow_view_values: true, allow_set_values: true }, // in_scope omitted -> must NOT leak to tenant_a_ admin!
          { name: 'locale', in_scope: 'all', allow_view_values: true, allow_set_values: true, value_rule: 'allowed_values', allowed_values: ['en_US', 'fr_FR'] },
          { name: 'legacy_flag', in_scope: ['tenant_a_'], allow_view_values: true, allow_set_values: false },
          { name: 'write_only_key', in_scope: 'all', allow_view_values: false, allow_set_values: true, value_rule: 'any' }
        ]
      }
    },
    '100'
  );

  const res = await handler(ctx3Tier, 'get_user_attributes', { user_id: '200' });
  assert.deepEqual(res.scope_prefixes, ['tenant_a_']);
  assert.deepEqual(
    res.attributes.map((a: any) => a.name),
    ['tenant_a_region', 'locale', 'legacy_flag', 'write_only_key']
  );

  // Group named "All Users" must NOT be flagged as has_user_override; "User Setting" MUST be flagged
  const a1 = res.attributes.find((a: any) => a.name === 'tenant_a_region');
  assert.equal(a1.source, 'From Group "All Users"');
  assert.equal(a1.has_user_override, false);
  assert.equal(a1.editable, true);

  // Write-only attribute masks current_value even when Looker value_is_hidden is false
  const wo = res.attributes.find((a: any) => a.name === 'write_only_key');
  assert.equal(wo.can_view_value, false);
  assert.equal(wo.current_value, null);
  assert.equal(wo.has_user_override, true);
  assert.equal(wo.editable, true);

  // Permitted writes succeed; denied/out-of-scope/invalid-rule writes are rejected
  await handler(ctx3Tier, 'set_user_attribute', { user_id: '200', attribute_id: 'ua_a1', value: 'EMEA' });
  await handler(ctx3Tier, 'set_user_attribute', { user_id: '200', attribute_id: 'ua_locale', value: 'fr_FR' });
  assert.equal(setCalls.length, 2);

  await assert.rejects(
    async () => await handler(ctx3Tier, 'set_user_attribute', { user_id: '200', attribute_id: 'ua_locale', value: 'de_DE' }),
    /403 Forbidden/i
  );
  await assert.rejects(
    async () => await handler(ctx3Tier, 'set_user_attribute', { user_id: '200', attribute_id: 'ua_a2', value: 'x' }),
    /not found or is blocked/i
  );
  await assert.rejects(
    async () => await handler(ctx3Tier, 'set_user_attribute', { user_id: '200', attribute_id: 'ua_b1', value: 'US' }),
    /not found or is blocked/i
  );
  await assert.rejects(
    async () => await handler(ctx3Tier, 'set_user_attribute', { user_id: '200', attribute_id: 'ua_global', value: 'tenant_b' }),
    /not found or is blocked/i
  );
  await assert.rejects(
    async () => await handler(ctx3Tier, 'set_user_attribute', { user_id: '200', attribute_id: 'ua_legacy', value: 'on' }),
    /403 Forbidden/i
  );

  // 4. Omitted default_in_scope falls through to default_global, while implicit default_system still hides unconfigured is_system attributes (models_dir)
  const ctxFallthrough = makeContext(
    sdkWithPrefix,
    {
      user_attributes: {
        use_scope_prefix: true,
        default_global: { allow_view_values: true, allow_set_values: false }
      }
    },
    '100'
  );
  const fallthroughRes = await handler(ctxFallthrough, 'get_user_attributes', { user_id: '200' });
  const fallthroughNames = fallthroughRes.attributes.map((a: any) => a.name);
  assert.ok(fallthroughNames.includes('tenant_a_region'), 'omitted default_in_scope falls through to default_global');
  assert.ok(!fallthroughNames.includes('models_dir'), 'implicit default_system blocks is_system attributes from default_global');
  assert.ok(!fallthroughNames.includes('locale'), 'implicit default_system blocks locale when not explicitly listed in attributes[]');
});

test('user-management: resolveManageableGroupHierarchy honors include_subgroups: false', async () => {
  const sdk = buildMockLookerSdk();

  // With include_subgroups: false, child subgroups (11, 12) must not be manageable
  const ctxNoSubgroups = makeContext(
    sdk,
    {
      user_id_limitation: { mode: 'scope_groups_minus_privileged', include_subgroups: false },
      groups: { allow_view: true, allow_edit: true }
    },
    '100'
  );

  const groupsRes = await handler(ctxNoSubgroups, 'get_user_groups', { user_id: '200' });
  const manageableIds = groupsRes.manageable_groups.map((g: any) => g.id);
  assert.deepEqual(manageableIds, ['10']);

  await assert.rejects(
    async () => await handler(ctxNoSubgroups, 'add_user_to_group', { user_id: '200', group_id: '11' }),
    /403 Forbidden/i
  );
});

test('user-management: filterGroupsByAdminCapabilities fails closed when role or hierarchy lookups fail', async () => {
  const scopeGroupsParams = {
    user_id_limitation: { mode: 'scope_groups' },
    groups: { allow_view: true, allow_edit: true }
  };

  // 1. all_roles fails -> no groups manageable
  const sdkRolesFail = buildMockLookerSdk({
    all_roles: async () => {
      throw new Error('Looker all_roles transient 500');
    }
  });
  const ctxRolesFail = makeContext(sdkRolesFail, scopeGroupsParams, '100');
  const resRolesFail = await handler(ctxRolesFail, 'get_user_groups', { user_id: '200' });
  assert.deepEqual(resRolesFail.manageable_groups, []);
  await assert.rejects(
    async () => await handler(ctxRolesFail, 'add_user_to_group', { user_id: '200', group_id: '10' }),
    /403 Forbidden/i
  );

  // 2. search_groups_with_hierarchy fails -> no groups manageable
  const sdkHierarchyFail = buildMockLookerSdk({
    search_groups_with_hierarchy: async () => {
      throw new Error('Looker hierarchy lookup failed');
    }
  });
  const ctxHierarchyFail = makeContext(sdkHierarchyFail, scopeGroupsParams, '100');
  const resHierarchyFail = await handler(ctxHierarchyFail, 'get_user_groups', { user_id: '200' });
  assert.deepEqual(resHierarchyFail.manageable_groups, []);
  await assert.rejects(
    async () => await handler(ctxHierarchyFail, 'add_user_to_group', { user_id: '200', group_id: '10' }),
    /403 Forbidden/i
  );

  // 3. role_groups fails for a role -> no groups manageable
  const sdkRoleGroupsFail = buildMockLookerSdk({
    role_groups: async () => {
      throw new Error('Looker role_groups failed');
    }
  });
  const ctxRoleGroupsFail = makeContext(sdkRoleGroupsFail, scopeGroupsParams, '100');
  const resRoleGroupsFail = await handler(ctxRoleGroupsFail, 'get_user_groups', { user_id: '200' });
  assert.deepEqual(resRoleGroupsFail.manageable_groups, []);
  await assert.rejects(
    async () => await handler(ctxRoleGroupsFail, 'add_user_to_group', { user_id: '200', group_id: '10' }),
    /403 Forbidden/i
  );
});
