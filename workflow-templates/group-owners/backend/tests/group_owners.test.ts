import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handler } from '../index';
import {
  parseGroupOwnerSpecifiers,
  formatGroupOwnerSpecifiers
} from '../../../../group_ownership';
import {
  parseGroupInvites,
  serializeGroupInvites
} from '../invites';

function buildMockLookerSdk(overrides: Record<string, any> = {}) {
  const groupOwnerValues = new Map<string, string>([
    ['20', JSON.stringify([{ u: '100' }, { g: '10' }])],
    ['30', JSON.stringify([{ u: '999' }])]
  ]);

  const groupUsers = new Map<string, string[]>([
    ['10', ['100']],
    ['20', ['100', '200']],
    ['21', ['200']],
    ['30', ['300']],
    ['40', []]
  ]);

  const defaultUsers: Record<string, any> = {
    '1': {
      id: '1',
      first_name: 'Super',
      last_name: 'Admin',
      display_name: 'Super Admin',
      email: 'admin@example.com',
      is_disabled: false,
      is_service_account: false,
      group_ids: ['10', '20'],
      role_ids: ['r_admin']
    },
    '2': {
      id: '2',
      first_name: 'Service',
      last_name: 'Bot',
      display_name: 'Service Bot',
      email: 'bot@example.com',
      is_disabled: false,
      is_service_account: true,
      group_ids: ['20'],
      role_ids: ['r_viewer']
    },
    '100': {
      id: '100',
      first_name: 'Alice',
      last_name: 'Owner',
      display_name: 'Alice Owner',
      email: 'alice@example.com',
      is_disabled: false,
      is_service_account: false,
      group_ids: ['10', '20'],
      role_ids: ['r_viewer']
    },
    '200': {
      id: '200',
      first_name: 'Bob',
      last_name: 'Member',
      display_name: 'Bob Member',
      email: 'bob@example.com',
      is_disabled: false,
      is_service_account: false,
      group_ids: ['20', '21'],
      role_ids: ['r_viewer']
    },
    '300': {
      id: '300',
      first_name: 'Charlie',
      last_name: 'Candidate',
      display_name: 'Charlie Candidate',
      email: 'charlie@example.com',
      is_disabled: false,
      is_service_account: false,
      group_ids: ['30'],
      role_ids: ['r_viewer']
    }
  };

  const defaultGroups: Record<string, any> = {
    '10': { id: '10', name: 'Marketing Managers', externally_managed: false },
    '20': { id: '20', name: 'Marketing Analysts', externally_managed: false },
    '21': { id: '21', name: 'Marketing Subteam', externally_managed: false },
    '30': { id: '30', name: 'Finance Analysts', externally_managed: false },
    '40': { id: '40', name: 'Available Subgroup', externally_managed: false }
  };

  const hierarchyParents = new Map<string, string[]>([
    ['10', []],
    ['20', ['10']],
    ['21', ['20']],
    ['30', []],
    ['40', ['10']]
  ]);

  const baseSdk: any = {
    ok: async (val: any) => await val,
    all_user_attributes: async () => [
      { id: 'attr_owners', name: 'nano_admin_group_owners', label: 'Group Owners', is_system: false, value_is_hidden: false },
      { id: 'attr_scope', name: 'nano_admin_is_workflow_scope_group', label: 'Scope Group', is_system: false, value_is_hidden: false }
    ],
    create_user_attribute: async (body: any) => ({
      id: `attr_${String(body?.name || 'custom')}`,
      name: body?.name || 'custom'
    }),
    update_user_attribute_group_value: async (_groupId: string, _attrId: string, body: { value: string }) => body,
    all_user_attribute_group_values: async (attrId: string) => {
      if (attrId === 'attr_owners') {
        return Array.from(groupOwnerValues.entries())
          .filter(([, val]) => Boolean(val))
          .map(([group_id, value]) => ({ group_id, value }));
      }
      if (attrId === 'attr_scope') {
        return [{ group_id: '10', value: 'yes' }];
      }
      return [];
    },
    update_user_attribute_group_values: async (attrId: string, body: Array<{ group_id: string; value: string }>) => {
      if (attrId === 'attr_owners') {
        groupOwnerValues.clear();
        for (const item of body) {
          groupOwnerValues.set(String(item.group_id), String(item.value));
        }
      }
      return body;
    },
    set_user_attribute_group_value: async (groupId: string, attrId: string, body: { value: string }) => {
      if (attrId === 'attr_owners') {
        groupOwnerValues.set(String(groupId), String(body?.value || ''));
      }
      return body;
    },
    delete_user_attribute_group_value: async (groupId: string, attrId: string) => {
      if (attrId === 'attr_owners') {
        groupOwnerValues.delete(String(groupId));
      }
      return '';
    },
    all_roles: async () => [
      {
        id: 'r_admin',
        name: 'Admin',
        permission_set: { id: 'ps_admin', name: 'Admin', all_access: true, permissions: ['administer'] }
      },
      {
        id: 'r_viewer',
        name: 'Viewer',
        permission_set: { id: 'ps_view', name: 'Viewer', all_access: false, permissions: ['access_data'] }
      }
    ],
    all_users: async () => Object.values(defaultUsers),
    user: async (id: string) => {
      const u = defaultUsers[String(id)];
      if (!u) throw new Error(`User ${id} not found`);
      return { ...u };
    },
    all_groups: async () => Object.values(defaultGroups),
    group: async (id: string) => {
      const g = defaultGroups[String(id)];
      if (!g) throw new Error(`Group ${id} not found`);
      return { ...g };
    },
    all_group_users: async (params: any) => {
      const gid = String(params.group_id);
      const memberIds = groupUsers.get(gid) || [];
      return memberIds.map((uid) => defaultUsers[uid]).filter(Boolean);
    },
    all_group_groups: async (groupId: string) => {
      const gid = String(groupId);
      const children: any[] = [];
      for (const [childId, parents] of hierarchyParents.entries()) {
        if (parents.includes(gid) && defaultGroups[childId]) {
          children.push(defaultGroups[childId]);
        }
      }
      return children;
    },
    search_groups_with_hierarchy: async () =>
      Object.values(defaultGroups).map((g: any) => ({
        id: g.id,
        name: g.name,
        externally_managed: g.externally_managed,
        parent_group_ids: hierarchyParents.get(g.id) || []
      })),
    add_group_user: async (groupId: string, body: { user_id: string }) => {
      const gid = String(groupId);
      const uid = String(body.user_id);
      const list = groupUsers.get(gid) || [];
      if (!list.includes(uid)) {
        list.push(uid);
        groupUsers.set(gid, list);
      }
      return defaultUsers[uid];
    },
    delete_group_user: async (groupId: string, userId: string) => {
      const gid = String(groupId);
      const uid = String(userId);
      const list = (groupUsers.get(gid) || []).filter((id) => id !== uid);
      groupUsers.set(gid, list);
      return '';
    },
    add_group_group: async (parentGroupId: string, body: { group_id: string }) => {
      const pid = String(parentGroupId);
      const cid = String(body.group_id);
      const parents = hierarchyParents.get(cid) || [];
      if (!parents.includes(pid)) {
        parents.push(pid);
        hierarchyParents.set(cid, parents);
      }
      return defaultGroups[cid];
    },
    delete_group_from_group: async (parentGroupId: string, childGroupId: string) => {
      const pid = String(parentGroupId);
      const cid = String(childGroupId);
      const parents = (hierarchyParents.get(cid) || []).filter((id) => id !== pid);
      hierarchyParents.set(cid, parents);
      return '';
    },
    create_group: async (body: { name: string }) => {
      const newId = '50';
      const newGroup = { id: newId, name: body.name, externally_managed: false };
      defaultGroups[newId] = newGroup;
      hierarchyParents.set(newId, []);
      groupUsers.set(newId, []);
      return newGroup;
    },
    ...overrides
  };

  return baseSdk;
}

function makeContext(sdk: any, parameters: any = {}, userId: string = '100') {
  return {
    sdk,
    userId,
    workflowId: 'test-go-wf',
    parameters,
    instanceHost: 'test.looker.app'
  };
}

test('group_ownership: strictly parses and formats JSON [{"u":...},{"g":...}] specifiers with no legacy fallback', () => {
  const parsed = parseGroupOwnerSpecifiers(
    JSON.stringify([
      { u: '10' },
      { g: '20' },
      { u: '10' },
      { u: '10', g: '20' },
      { user: '99' },
      { u: 'abc' },
      { g: '0' },
      'u:42',
      null,
      { g: '30' }
    ])
  );
  assert.deepEqual(parsed, [
    { type: 'user', id: '10' },
    { type: 'group', id: '20' },
    { type: 'group', id: '30' }
  ]);

  // Legacy comma-delimited format is rejected (no backward-compatibility fallback)
  assert.deepEqual(parseGroupOwnerSpecifiers('u:10,g:20'), []);

  const formatted = formatGroupOwnerSpecifiers([
    { type: 'user', id: '10' },
    { type: 'user', id: '10' },
    { type: 'user', id: '5' },
    { type: 'group', id: '20' },
    { type: 'group', id: '30' }
  ]);
  assert.equal(
    formatted,
    JSON.stringify([{ u: '10' }, { u: '5' }, { g: '20' }, { g: '30' }])
  );
  assert.equal(formatGroupOwnerSpecifiers([]), '');

  assert.throws(
    () => formatGroupOwnerSpecifiers([{ type: 'user', id: '123,u:999' }]),
    /Invalid owner ID/i
  );
  assert.throws(
    () => formatGroupOwnerSpecifiers([{ type: 'group', id: '123:456' }]),
    /Invalid owner ID/i
  );
});

test('group-owners invites: strictly parses/serializes JSON [{"u":...,"ts":...}] and blocks delimiter/future-timestamp injection', () => {
  const nowMs = 1_766_099_000_000;
  const expirationMs = 24 * 60 * 60 * 1000;

  // 1. Valid round-trip
  const serialized = serializeGroupInvites([
    { userId: '42', invitedAtMs: nowMs - 1000, expiresAtMs: nowMs - 1000 + expirationMs }
  ]);
  assert.equal(serialized, JSON.stringify([{ u: '42', ts: nowMs - 1000 }]));
  assert.equal(serializeGroupInvites([]), '');

  const parsed = parseGroupInvites(serialized, nowMs, expirationMs);
  assert.equal(parsed.expiredCount, 0);
  assert.equal(parsed.active.length, 1);
  assert.equal(parsed.active[0].userId, '42');
  assert.equal(parsed.active[0].invitedAtMs, nowMs - 1000);

  // 2. Rejects delimiter injection, non-numeric IDs, and invalid timestamps on serialize
  assert.throws(
    () =>
      serializeGroupInvites([
        { userId: '42@999999999999999,x', invitedAtMs: nowMs, expiresAtMs: nowMs + expirationMs }
      ]),
    (err: any) => err?.status === 400 && /Invalid invite user ID/i.test(err?.message)
  );
  assert.throws(
    () =>
      serializeGroupInvites([
        { userId: '0', invitedAtMs: nowMs, expiresAtMs: nowMs + expirationMs }
      ]),
    (err: any) => err?.status === 400 && /Invalid invite user ID/i.test(err?.message)
  );
  assert.throws(
    () =>
      serializeGroupInvites([
        { userId: '42', invitedAtMs: -5, expiresAtMs: nowMs }
      ]),
    (err: any) => err?.status === 400 && /Invalid invite timestamp/i.test(err?.message)
  );
  assert.throws(
    () =>
      serializeGroupInvites([
        { userId: '42', invitedAtMs: 1.5, expiresAtMs: nowMs }
      ]),
    (err: any) => err?.status === 400 && /Invalid invite timestamp/i.test(err?.message)
  );

  // 3. Rejects legacy comma/@ format and future timestamps on parse
  const legacyParsed = parseGroupInvites(`u:42@${nowMs - 1000}`, nowMs, expirationMs);
  assert.deepEqual(legacyParsed.active, []);
  assert.equal(legacyParsed.expiredCount, 1);

  const futureParsed = parseGroupInvites(
    JSON.stringify([
      { u: '42', ts: nowMs + 60_000 },
      { u: '43', ts: 999_999_999_999_999 },
      { u: '44', ts: nowMs - 5000 }
    ]),
    nowMs,
    expirationMs
  );
  assert.equal(futureParsed.active.length, 1);
  assert.equal(futureParsed.active[0].userId, '44');
  assert.equal(futureParsed.expiredCount, 2);
});

test('group-owners: list_owned_groups resolves direct and inherited subgroup ownership', async () => {
  const sdk = buildMockLookerSdk();

  // 1. Default include_subgroups: true returns directly owned group 20 (depth 0) with child group 21 (depth 1) nested inside subgroups
  const ctxWithSubgroups = makeContext(sdk, {}, '100');
  const resWithSub = await handler(ctxWithSubgroups, 'list_owned_groups', {});
  assert.equal(resWithSub.direct_owned_count, 1);
  assert.equal(resWithSub.total_manageable_count, 2);
  assert.equal(resWithSub.groups.length, 1);
  assert.equal(resWithSub.groups[0].id, '20');
  assert.equal(resWithSub.groups[0].subgroups.length, 1);
  assert.equal(resWithSub.groups[0].subgroups[0].id, '21');
  assert.equal(resWithSub.groups[0].subgroups[0].depth, 1);

  // 2. include_subgroups: false returns only directly owned group 20 with no subgroups
  const ctxDirectOnly = makeContext(sdk, { include_subgroups: false }, '100');
  const resDirect = await handler(ctxDirectOnly, 'list_owned_groups', {});
  assert.equal(resDirect.total_manageable_count, 1);
  assert.equal(resDirect.groups[0].subgroups.length, 0);
});

test('group-owners: default scope_groups_minus_privileged blocks cross-scope users when no Scope Groups are configured', async () => {
  const sdk = buildMockLookerSdk();
  const ctx = makeContext(sdk, {}, '100');

  const detail = await handler(ctx, 'get_group_details', { group_id: '20' });
  assert.deepEqual(detail.addable_users, []);

  await assert.rejects(
    async () => await handler(ctx, 'add_user_to_group', { group_id: '20', user_id: '300' }),
    /403 Forbidden: User "300" is outside the allowed user_id_limitation \(scope_groups_minus_privileged\)/i
  );
});

test('group-owners: get_group_details & user membership mutations enforce exclude_privileged when configured', async () => {
  const sdk = buildMockLookerSdk();
  const ctx = makeContext(sdk, { user_id_limitation: { mode: 'exclude_privileged' } }, '100');

  // 1. get_group_details succeeds for owned group '20' and excludes Super Admin ('1') & Service Bot ('2') from addable_users
  const detail = await handler(ctx, 'get_group_details', { group_id: '20' });
  assert.equal(detail.group.id, '20');
  assert.deepEqual(detail.addable_users.map((u: any) => u.id), ['300']);

  // 2. Adding Charlie ('300') succeeds
  const addOk = await handler(ctx, 'add_user_to_group', { group_id: '20', user_id: '300' });
  assert.equal(addOk.success, true);

  // 3. Adding Super Admin ('1') or Service Bot ('2') is rejected by exclude_privileged limitation
  await assert.rejects(
    async () => await handler(ctx, 'add_user_to_group', { group_id: '20', user_id: '1' }),
    /403 Forbidden: User "1" is outside the allowed user_id_limitation/i
  );
  await assert.rejects(
    async () => await handler(ctx, 'add_user_to_group', { group_id: '20', user_id: '2' }),
    /403 Forbidden: User "2" is outside the allowed user_id_limitation/i
  );

  // 4. Accessing unowned group '30' is rejected
  await assert.rejects(
    async () => await handler(ctx, 'get_group_details', { group_id: '30' }),
    /403 Forbidden: Group "30" is not in the invoking user's owned group hierarchy/i
  );
});

test('group-owners: update_group_owner adds/removes owners and blocks privileged user owners', async () => {
  const sdk = buildMockLookerSdk();
  const ctx = makeContext(sdk, { user_id_limitation: { mode: 'exclude_privileged' } }, '100');

  // 1. Add user '300' as an owner of group '20'
  const addOwnerRes = await handler(ctx, 'update_group_owner', {
    group_id: '20',
    owner_type: 'user',
    owner_id: '300',
    operation: 'add'
  });
  assert.equal(addOwnerRes.raw_value, JSON.stringify([{ u: '100' }, { g: '10' }, { u: '300' }]));

  // 2. Adding Super Admin ('1') as owner is rejected by exclude_privileged
  await assert.rejects(
    async () =>
      await handler(ctx, 'update_group_owner', {
        group_id: '20',
        owner_type: 'user',
        owner_id: '1',
        operation: 'add'
      }),
    /403 Forbidden: User "1" is outside the allowed user_id_limitation/i
  );

  // 3. Removing owner '300' succeeds
  const remOwnerRes = await handler(ctx, 'update_group_owner', {
    group_id: '20',
    owner_type: 'user',
    owner_id: '300',
    operation: 'remove'
  });
  assert.equal(remOwnerRes.raw_value, JSON.stringify([{ u: '100' }, { g: '10' }]));

  // 4. Adding/removing group owners under exclude_privileged is unsupported
  await assert.rejects(
    async () =>
      await handler(ctx, 'update_group_owner', {
        group_id: '20',
        owner_type: 'group',
        owner_id: '40',
        operation: 'add'
      }),
    /403 Forbidden: Group owner operations are not supported under user_id_limitation mode "exclude_privileged"/i
  );

  // 5. Under scope_groups (with include_subgroups: true):
  //    - delimiter/specifier injection & out-of-scope groups are rejected
  //    - unowned groups inside the active Scope Group ('40' under '10') CAN be added as group owner
  //    - with include_subgroups: false, descendant subgroup '21' is outside allowed scope groups
  const scopedCtx = makeContext(sdk, { user_id_limitation: { mode: 'scope_groups', include_subgroups: true } }, '100');
  await assert.rejects(
    async () =>
      await handler(scopedCtx, 'update_group_owner', {
        group_id: '20',
        owner_type: 'group',
        owner_id: '30,u:999',
        operation: 'add'
      }),
    /403 Forbidden: Group "30,u:999" is outside the allowed scope groups/i
  );
  await assert.rejects(
    async () =>
      await handler(scopedCtx, 'update_group_owner', {
        group_id: '20',
        owner_type: 'group',
        owner_id: '30',
        operation: 'add'
      }),
    /403 Forbidden: Group "30" is outside the allowed scope groups/i
  );

  const addScopedGroupOwnerRes = await handler(scopedCtx, 'update_group_owner', {
    group_id: '20',
    owner_type: 'group',
    owner_id: '40',
    operation: 'add'
  });
  assert.equal(addScopedGroupOwnerRes.raw_value, JSON.stringify([{ u: '100' }, { g: '10' }, { g: '40' }]));

  const scopedNoSubgroupsCtx = makeContext(
    sdk,
    { user_id_limitation: { mode: 'scope_groups', include_subgroups: false } },
    '100'
  );
  await assert.rejects(
    async () =>
      await handler(scopedNoSubgroupsCtx, 'update_group_owner', {
        group_id: '20',
        owner_type: 'group',
        owner_id: '21',
        operation: 'add'
      }),
    /403 Forbidden: Group "21" is outside the allowed scope groups/i
  );

  // 7. Removing an out-of-scope/privileged user owner ('1') is rejected
  await assert.rejects(
    async () =>
      await handler(ctx, 'update_group_owner', {
        group_id: '20',
        owner_type: 'user',
        owner_id: '1',
        operation: 'remove'
      }),
    /403 Forbidden: User "1" is outside the allowed user_id_limitation/i
  );

  // 4. Case-varied or invalid operation/owner_type cannot bypass limitation checks
  await assert.rejects(
    async () =>
      await handler(ctx, 'update_group_owner', {
        group_id: '20',
        owner_type: 'User',
        owner_id: '1',
        operation: 'ADD'
      }),
    /403 Forbidden: User "1" is outside the allowed user_id_limitation/i
  );
  await assert.rejects(
    async () =>
      await handler(ctx, 'update_group_owner', {
        group_id: '20',
        owner_type: 'user',
        owner_id: '1',
        operation: 'add\0'
      }),
    /Invalid operation/i
  );
  await assert.rejects(
    async () =>
      await handler(ctx, 'update_group_owner', {
        group_id: '20',
        owner_type: 'admin',
        owner_id: '1',
        operation: 'add'
      }),
    /Invalid owner_type/i
  );
});

test('group-owners: child subgroup mutations enforce hierarchy cycle detection and capability flags', async () => {
  const sdk = buildMockLookerSdk();
  const ctx = makeContext(
    sdk,
    {
      user_id_limitation: { mode: 'scope_groups', include_subgroups: true },
      memberships: {
        allow_add_existing_groups: true,
        allow_remove_child_groups: true,
        allow_create_subgroups: true
      }
    },
    '100'
  );

  // 1. Adding group '20' as a child of its own child '21' is blocked (cycle detection)
  await assert.rejects(
    async () => await handler(ctx, 'add_child_group', { parent_group_id: '21', child_group_id: '20' }),
    /400 Bad Request: Cannot add an ancestor group as a child subgroup \(cycle detected\)/i
  );

  // 2. Adding unowned group '40' or another owner's group '30' as a child is blocked (403)
  await assert.rejects(
    async () => await handler(ctx, 'add_child_group', { parent_group_id: '20', child_group_id: '40' }),
    /403 Forbidden: Group "40" is not in the invoking user's owned group hierarchy/i
  );
  await assert.rejects(
    async () => await handler(ctx, 'add_child_group', { parent_group_id: '20', child_group_id: '30' }),
    /403 Forbidden: Child group "30" is outside the allowed scope groups/i
  );

  // 3. Adding a group that the invoking user also owns (within Scope Group) succeeds under include_subgroups: true
  const sdkBothOwned = buildMockLookerSdk({
    all_user_attribute_group_values: async (attrId: string) => {
      if (attrId === 'attr_scope') {
        return [{ group_id: '10', value: 'yes' }];
      }
      return [
        { group_id: '20', value: JSON.stringify([{ u: '100' }, { g: '10' }]) },
        { group_id: '30', value: JSON.stringify([{ u: '999' }]) },
        { group_id: '40', value: JSON.stringify([{ u: '100' }]) }
      ];
    }
  });
  const ctxBothOwned = makeContext(
    sdkBothOwned,
    {
      user_id_limitation: { mode: 'scope_groups', include_subgroups: true },
      memberships: {
        allow_add_existing_groups: true,
        allow_remove_child_groups: true,
        allow_create_subgroups: true
      }
    },
    '100'
  );
  const addChildRes = await handler(ctxBothOwned, 'add_child_group', {
    parent_group_id: '20',
    child_group_id: '40'
  });
  assert.equal(addChildRes.success, true);

  // 4. When include_subgroups: false under scope_groups, unowned group '40' inside Scope Group '10' CAN be added as child and appears in addable_child_groups
  const sdkUnownedInScope = buildMockLookerSdk();
  const ctxNoInherit = makeContext(
    sdkUnownedInScope,
    {
      include_subgroups: false,
      user_id_limitation: { mode: 'scope_groups', include_subgroups: true },
      memberships: {
        allow_add_existing_groups: true,
        allow_remove_child_groups: true,
        allow_create_subgroups: true
      }
    },
    '100'
  );
  const detailsNoInherit = await handler(ctxNoInherit, 'get_group_details', { group_id: '20' });
  assert.ok(detailsNoInherit.candidate_groups.some((g: any) => g.id === '40'));
  assert.ok(!detailsNoInherit.candidate_groups.some((g: any) => g.id === '30'));
  assert.ok(detailsNoInherit.addable_child_groups.some((g: any) => g.id === '40'));

  const addUnownedInScopeRes = await handler(ctxNoInherit, 'add_child_group', {
    parent_group_id: '20',
    child_group_id: '40'
  });
  assert.equal(addUnownedInScopeRes.success, true);

  // 5. Under mode: 'self' and 'scope_groups_minus_privileged', candidate_groups and addable_child_groups are empty and add_child_group is rejected
  for (const blockedMode of ['self', 'scope_groups_minus_privileged'] as const) {
    const ctxBlocked = makeContext(
      buildMockLookerSdk(),
      {
        include_subgroups: false,
        user_id_limitation: { mode: blockedMode },
        memberships: { allow_add_existing_groups: true }
      },
      '100'
    );
    const detailsBlocked = await handler(ctxBlocked, 'get_group_details', { group_id: '20' });
    assert.deepEqual(detailsBlocked.candidate_groups, []);
    assert.deepEqual(detailsBlocked.addable_child_groups, []);
    await assert.rejects(
      async () => await handler(ctxBlocked, 'add_child_group', { parent_group_id: '20', child_group_id: '40' }),
      new RegExp(`403 Forbidden: Adding existing child groups is not supported under user_id_limitation mode "${blockedMode}"`, 'i')
    );
  }

  // 6. Creating a new child group under '20' creates group '50' and attaches it
  const createChildRes = await handler(ctx, 'create_child_group', {
    parent_group_id: '20',
    group_name: 'Marketing Regional Subgroup'
  });
  assert.equal(createChildRes.success, true);
  assert.equal(createChildRes.group.id, '50');
});

test('group-owners: invitee_approval direct flow auto-creates attribute, prunes <=10 expired groups, and supports accept/decline/cancel', async () => {
  const inviteValues = new Map<string, string>();
  const now = Date.now();
  const expiredTs = now - 200 * 60 * 60 * 1000; // 200 hours ago (> 168h default)
  // Seed 12 groups with expired invites to verify max 10 are pruned per write
  for (let i = 1; i <= 12; i++) {
    inviteValues.set(`expired_${i}`, JSON.stringify([{ u: '300', ts: expiredTs }]));
  }

  let createdAttrCount = 0;
  let hasInviteAttr = false;
  let addedMembers: Array<{ groupId: string; userId: string }> = [];
  let deletedGroupAttrs: string[] = [];

  const sdk = buildMockLookerSdk({
    all_user_attributes: async () => {
      const base = [
        { id: 'attr_owners', name: 'nano_admin_group_owners' },
        { id: 'attr_scope', name: 'nano_admin_is_workflow_scope_group' }
      ];
      if (hasInviteAttr) {
        base.push({ id: 'attr_invites', name: 'nano_admin_group_invites' });
      }
      return base;
    },
    create_user_attribute: async (body: any) => {
      createdAttrCount++;
      hasInviteAttr = true;
      return { id: 'attr_invites', name: body.name };
    },
    all_user_attribute_group_values: async (attrId: string) => {
      if (attrId === 'attr_owners') {
        return [{ group_id: '20', value: JSON.stringify([{ u: '100' }, { g: '10' }]) }];
      }
      if (attrId === 'attr_scope') {
        return [{ group_id: '10', value: 'yes' }];
      }
      if (attrId === 'attr_invites') {
        return Array.from(inviteValues.entries()).map(([group_id, value]) => ({ group_id, value }));
      }
      return [];
    },
    update_user_attribute_group_value: async (groupId: string, _attrId: string, body: any) => {
      inviteValues.set(String(groupId), String(body?.value || ''));
      return {};
    },
    delete_user_attribute_group_value: async (groupId: string) => {
      deletedGroupAttrs.push(String(groupId));
      inviteValues.delete(String(groupId));
      return {};
    },
    add_group_user: async (groupId: string, body: any) => {
      addedMembers.push({ groupId: String(groupId), userId: String(body.user_id) });
      return {};
    }
  });

  const ownerCtx = makeContext(sdk, { user_id_limitation: { mode: 'exclude_privileged' } }, '100');

  // 1. Default invitee_approval is 'direct': sending invite auto-creates attribute and does NOT immediately add_group_user
  const inviteRes = await handler(ownerCtx, 'add_user_to_group', {
    group_id: '20',
    user_id: '300'
  });
  assert.equal(createdAttrCount, 1);
  assert.equal(inviteRes.pending_invite, true);
  assert.equal(inviteRes.invite_subroute, 'invites');
  assert.equal(addedMembers.length, 0);
  // Bounded pruning: exactly 10 expired groups were pruned on this write
  assert.equal(deletedGroupAttrs.length, 10);

  // 2. Invitee ('300') sees pending_invites_count = 1 and can list_my_invites
  const inviteeCtx = makeContext(sdk, { user_id_limitation: { mode: 'exclude_privileged' } }, '300');
  const landing = await handler(inviteeCtx, 'list_owned_groups', {});
  assert.equal(landing.pending_invites_count, 1);

  const myInvites = await handler(inviteeCtx, 'list_my_invites', {});
  assert.equal(myInvites.invites.length, 1);
  assert.equal(myInvites.invites[0].group_id, '20');

  // 3. Invitee accepts invite -> add_group_user is called and invite is cleared
  const acceptRes = await handler(inviteeCtx, 'respond_to_invite', {
    group_id: '20',
    decision: 'accept'
  });
  assert.equal(acceptRes.success, true);
  assert.deepEqual(addedMembers, [{ groupId: '20', userId: '300' }]);
  assert.equal(inviteValues.has('20'), false);

  // 4. Owner sends another invite, then cancels it
  await handler(ownerCtx, 'add_user_to_group', { group_id: '20', user_id: '300' });
  assert.ok(inviteValues.has('20'));
  const cancelRes = await handler(ownerCtx, 'cancel_group_invite', { group_id: '20', user_id: '300' });
  assert.equal(cancelRes.success, true);
  assert.equal(inviteValues.has('20'), false);

  // 5. Invitee declines an invite -> add_group_user is NOT called and invite is cleared
  await handler(ownerCtx, 'add_user_to_group', { group_id: '20', user_id: '300' });
  const declineRes = await handler(inviteeCtx, 'respond_to_invite', {
    group_id: '20',
    decision: 'decline'
  });
  assert.equal(declineRes.success, true);
  assert.equal(addedMembers.length, 1); // still only from step 3
  assert.equal(inviteValues.has('20'), false);

  // 6. invitee_approval: 'auto' adds immediately
  const autoCtx = makeContext(
    sdk,
    { invitee_approval: 'auto', user_id_limitation: { mode: 'exclude_privileged' } },
    '100'
  );
  const autoRes = await handler(autoCtx, 'add_user_to_group', { group_id: '20', user_id: '300' });
  assert.equal(autoRes.pending_invite, false);
  assert.equal(addedMembers.length, 2);

  // End-to-end: forged delimiter user_id under mode: 'none' is rejected with 400 before writing
  const noneCtx = makeContext(sdk, { user_id_limitation: { mode: 'none' } }, '100');
  await assert.rejects(
    async () =>
      await handler(noneCtx, 'add_user_to_group', {
        group_id: '20',
        user_id: '42@999999999999999,x'
      }),
    (err: any) => err?.status === 400 && /Invalid user_id/i.test(err?.message)
  );
});


test('group-owners: search_candidate_users uses search_users_names / search_users with limit 25 and avoids all_users', async () => {
  let allUsersCalled = false;
  let searchNamesParams: any = null;
  let searchUsersParams: any = null;

  const manyUsers = Array.from({ length: 30 }, (_, idx) => ({
    id: String(400 + idx),
    first_name: `Alice${idx}`,
    last_name: 'Smith',
    display_name: `Alice${idx} Smith`,
    email: `alice${idx}@example.com`,
    is_disabled: false,
    is_service_account: false,
    role_ids: [],
    group_ids: ['10']
  }));

  const sdk = buildMockLookerSdk({
    all_users: async () => {
      allUsersCalled = true;
      return [];
    },
    search_users_names: async (p: any) => {
      searchNamesParams = p;
      return manyUsers;
    },
    search_users: async (p: any) => {
      searchUsersParams = p;
      return manyUsers;
    }
  });

  const ctx = makeContext(sdk, { user_id_limitation: { mode: 'none' } }, '100');

  // 1. Search by name uses search_users_names, caps at 25, sets has_more=true, never calls all_users
  const res = await handler(ctx, 'search_candidate_users', {
    group_id: '20',
    search: 'Alice%',
    exclude_members: true,
    limit: 25
  });
  assert.equal(allUsersCalled, false);
  assert.equal(searchNamesParams.pattern, '%Alice%');
  assert.equal(searchNamesParams.is_disabled, false);
  assert.equal(res.users.length, 25);
  assert.equal(res.has_more, true);

  // 2. Empty search uses search_users without all_users
  const emptyRes = await handler(ctx, 'search_candidate_users', {
    group_id: '20',
    search: '',
    exclude_members: false,
    limit: 25
  });
  assert.equal(allUsersCalled, false);
  assert.equal(searchUsersParams.is_disabled, false);
  assert.equal(emptyRes.users.length, 25);
  assert.equal(emptyRes.has_more, true);
});
