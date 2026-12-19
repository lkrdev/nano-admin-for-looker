process.env.GCF_HMAC_SECRET = process.env.GCF_HMAC_SECRET || 'test_secret_for_tests_12345678901234567890';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveAuthorizedGroups, isUserAuthorized, clearWorkflowCache, setCachedWorkflows, getPrivilegedUserIds, resolveUserIdLimitation } from '../auth_utils';
import { isHostAllowed, authenticateRequest } from '../auth';
import {
  getChallengeAttributeId,
  refreshChallenge,
  clearChallengeAttributeIdCache,
  checkRateLimit,
  checkChallengeRefreshRateLimits,
  releaseChallengeRefreshSlot,
  clearRateLimitsForTest,
  getRateLimitMapSizeForTest,
  MAX_RATE_LIMIT_ENTRIES
} from '../challenge';
import { validateWorkflowsSchema } from '../actions/validate_dev_index';
import { formatHostForLog, wrapLookerSDKWithLogging } from '../looker_logging_sdk';
import {
  inspectGroupHierarchyForScopeGroups,
  inspectPrivilegedScopeGroupMembers,
  inspectGroupOwnersScopeOverlapWarnings,
  inspectRoleBearingSubgroups,
  inspectUnfilteredUserManagementModeWarnings
} from '../workflow-templates/workflow-groups-manager/backend/audit_warnings';
import { handler as wgmHandler } from '../workflow-templates/workflow-groups-manager/backend/index';
// @ts-ignore
const { resolveAllowedInstances, sanitizeHostForSecret: gcpSanitizeHostForSecret } = require('../../../scripts/lib/gcp');

test('resolveAuthorizedGroups — single-instance array format', () => {
  assert.deepEqual(resolveAuthorizedGroups(['1', '2', '3']), ['1', '2', '3']);
  // Coerces numbers to strings
  assert.deepEqual(resolveAuthorizedGroups([10, 20]), ['10', '20']);
  // Trims whitespace and ignores empty items
  assert.deepEqual(resolveAuthorizedGroups([' 5 ', '']), ['5']);
});

test('resolveAuthorizedGroups — multi-instance dictionary format', () => {
  const config = {
    'dev.looker.app': ['1', '2'],
    'prod.looker.app': ['3', '4'],
    'custom.looker.app:8443': ['5']
  };

  // Resolves dev host
  assert.deepEqual(resolveAuthorizedGroups(config, 'dev.looker.app'), ['1', '2']);
  // Case-insensitive host matching
  assert.deepEqual(resolveAuthorizedGroups(config, 'DEV.LOOKER.APP'), ['1', '2']);
  // Resolves prod host
  assert.deepEqual(resolveAuthorizedGroups(config, 'prod.looker.app'), ['3', '4']);
  // Literal host:port match
  assert.deepEqual(resolveAuthorizedGroups(config, 'custom.looker.app:8443'), ['5']);
  // Unmatched host returns empty array (default-deny)
  assert.deepEqual(resolveAuthorizedGroups(config, 'other.looker.app'), []);
  // Missing instanceHost parameter returns empty array (default-deny)
  assert.deepEqual(resolveAuthorizedGroups(config, undefined), []);
  assert.deepEqual(resolveAuthorizedGroups(config, ''), []);
});

test('resolveAuthorizedGroups — default-deny on missing, null, or invalid input', () => {
  assert.deepEqual(resolveAuthorizedGroups(undefined, 'dev.looker.app'), []);
  assert.deepEqual(resolveAuthorizedGroups(null, 'dev.looker.app'), []);
  assert.deepEqual(resolveAuthorizedGroups([], 'dev.looker.app'), []);
  assert.deepEqual(resolveAuthorizedGroups({}, 'dev.looker.app'), []);
  assert.deepEqual(resolveAuthorizedGroups('invalid-string', 'dev.looker.app'), []);
  assert.deepEqual(resolveAuthorizedGroups(12345, 'dev.looker.app'), []);
});

test('isUserAuthorized — enforces default-deny and multi-instance authorization', async () => {
  const mockSdk = {
    authSession: {
      settings: { base_url: 'https://test.looker.com' },
      authenticate: async () => ({ headers: {} })
    },
    ok: async (promiseOrVal: any) => await promiseOrVal,
    user: async (userId: string) => ({ id: userId, group_ids: ['10', '20'] })
  };

  // Helper to mock SDK index.md loading
  clearWorkflowCache();

  // Test 1: Workflow with single-instance array
  const mockWorkflows = {
    workflows: [
      { id: 'single-wf', authorized_groups: ['10'] },
      { id: 'unauthorized-wf', authorized_groups: ['99'] },
      { id: 'empty-groups-wf', authorized_groups: [] },
      { id: 'missing-groups-wf' },
      {
        id: 'multi-instance-wf',
        authorized_groups: {
          'dev.looker.app': ['10'],
          'prod.looker.app': ['99']
        }
      }
    ],
    indexFileLoaded: true,
    parseError: null
  };

  setCachedWorkflows('dev.looker.app', mockWorkflows);
  setCachedWorkflows('prod.looker.app', mockWorkflows);
  setCachedWorkflows('stage.looker.app', mockWorkflows);

  // Single-wf: group 10 matches user -> true
  const singleResult = await isUserAuthorized(mockSdk, 'user1', 'single-wf', 'dev.looker.app');
  assert.equal(singleResult, true);

  // Unauthorized-wf: group 99 does not match user -> false
  const unauthorizedResult = await isUserAuthorized(mockSdk, 'user1', 'unauthorized-wf', 'dev.looker.app');
  assert.equal(unauthorizedResult, false);

  // Empty-groups-wf: DEFAULT-DENY -> false
  const emptyResult = await isUserAuthorized(mockSdk, 'user1', 'empty-groups-wf', 'dev.looker.app');
  assert.equal(emptyResult, false);

  // Missing-groups-wf: DEFAULT-DENY -> false
  const missingResult = await isUserAuthorized(mockSdk, 'user1', 'missing-groups-wf', 'dev.looker.app');
  assert.equal(missingResult, false);

  // Multi-instance-wf on dev.looker.app: group 10 matches user -> true
  const devResult = await isUserAuthorized(mockSdk, 'user1', 'multi-instance-wf', 'dev.looker.app');
  assert.equal(devResult, true);

  // Multi-instance-wf on prod.looker.app: group 99 does not match user -> false
  const prodResult = await isUserAuthorized(mockSdk, 'user1', 'multi-instance-wf', 'prod.looker.app');
  assert.equal(prodResult, false);

  // Multi-instance-wf on stage.looker.app: host not configured -> DEFAULT-DENY -> false
  const stageResult = await isUserAuthorized(mockSdk, 'user1', 'multi-instance-wf', 'stage.looker.app');
  assert.equal(stageResult, false);
});

test('isHostAllowed — enforces LOOKER_ALLOWED_INSTANCES allowlist', () => {
  // 1. Fail-closed (default-deny) when env var is not set, empty, or whitespace
  assert.equal(isHostAllowed('any.host.com', undefined), false);
  assert.equal(isHostAllowed('any.host.com', ''), false);
  assert.equal(isHostAllowed('any.host.com', '   '), false);
  assert.equal(isHostAllowed('', 'dev.looker.app'), false);

  // 2. Strict when env var is configured
  const allowlist = 'dev.looker.app, prod.looker.app, custom.looker.app:8443';
  assert.equal(isHostAllowed('dev.looker.app', allowlist), true);
  assert.equal(isHostAllowed('DEV.LOOKER.APP', allowlist), true);
  assert.equal(isHostAllowed('prod.looker.app', allowlist), true);
  assert.equal(isHostAllowed('custom.looker.app:8443', allowlist), true);

  // Disallowed hosts
  assert.equal(isHostAllowed('evil.attacker.com', allowlist), false);
  assert.equal(isHostAllowed('localhost:8080', allowlist), false);
  assert.equal(isHostAllowed('stage.looker.app', allowlist), false);
});

test('validateIndexWorkflows — rejects protocol in authorized_groups host keys', () => {
  // Protocol in key (e.g. https://dev.looker.app) must be rejected
  const invalidWorkflows = [
    {
      id: 'test-wf',
      label: 'Test Workflow',
      template: 'crud',
      authorized_groups: {
        'https://dev.looker.app': ['1']
      }
    }
  ];

  const result = validateWorkflowsSchema({ workflows: invalidWorkflows });
  assert.equal(result.valid, false);
  assert.match(result.error || '', /protocol \(https:\/\/\) is not allowed/i);
});

test('validateWorkflowsSchema — accepts valid multi-instance dictionary without protocol', () => {
  const validWorkflows = [
    {
      id: 'test-wf',
      label: 'Test Workflow',
      template: 'crud',
      authorized_groups: {
        'dev.looker.app': ['1', '2'],
        'prod.looker.app': ['3']
      }
    }
  ];

  const result = validateWorkflowsSchema({ workflows: validWorkflows });
  assert.equal(result.valid, true);
  assert.equal(result.workflows[0].authorized_groups_count, 3);
});

test('resolveAllowedInstances — generates comma-separated list from config', () => {
  // Single instance fallback
  assert.equal(resolveAllowedInstances([], 'single.looker.app', '443'), 'single.looker.app');
  assert.equal(resolveAllowedInstances([], 'single.looker.app', '8443'), 'single.looker.app,single.looker.app:8443');

  // Multiple instances
  const instances = [
    { looker_host: 'dev.looker.app', looker_port: '443' },
    { looker_host: 'prod.looker.app', looker_port: '443' },
    { looker_host: 'custom.looker.app', looker_port: '8443' }
  ];
  const resolved = resolveAllowedInstances(instances, 'fallback.looker.app', '443');
  assert.ok(resolved.includes('dev.looker.app'));
  assert.ok(resolved.includes('prod.looker.app'));
  assert.ok(resolved.includes('custom.looker.app'));
  assert.ok(resolved.includes('custom.looker.app:8443'));
});

test('getChallengeAttributeId & refreshChallenge — caches user attribute ID per instanceHost without cross-instance pollution', async () => {
  clearChallengeAttributeIdCache();

  const updatedCalls: Array<{ host: string; userId: string; attrId: string; value: string }> = [];

  function createMockSdk(host: string, attrId: string) {
    let lookupCount = 0;
    return {
      getLookupCount: () => lookupCount,
      ok: async (val: any) => await val,
      all_user_attributes: async () => {
        lookupCount++;
        return [{ id: attrId, name: 'nano_admin_admin_extension_nano_admin_challenge' }];
      },
      user_attribute: async (id: string) => ({
        id,
        name: 'nano_admin_admin_extension_nano_admin_challenge',
        value_is_hidden: true,
        hidden_value_domain_whitelist: 'https://backend.example.run.app'
      }),
      set_user_attribute_user_value: async (userId: string, id: string, body: { value: string }) => {
        updatedCalls.push({ host, userId, attrId: id, value: body.value });
        return {};
      }
    };
  }

  const sdkLatam = createMockSdk('demolatam.cloud.looker.com', '20');
  const sdkEmea = createMockSdk('demoemea.cloud.looker.com', '27');

  // 1. First request on demolatam resolves and sets attribute ID 20
  await refreshChallenge(sdkLatam, 'demolatam.cloud.looker.com', '1762');
  assert.equal(sdkLatam.getLookupCount(), 1);
  assert.equal(updatedCalls.length, 1);
  assert.equal(updatedCalls[0].host, 'demolatam.cloud.looker.com');
  assert.equal(updatedCalls[0].attrId, '20');

  // 2. Subsequent request on demoemea resolves and sets its own attribute ID 27 (not 20)
  await refreshChallenge(sdkEmea, 'demoemea.cloud.looker.com', '2016');
  assert.equal(sdkEmea.getLookupCount(), 1);
  assert.equal(updatedCalls.length, 2);
  assert.equal(updatedCalls[1].host, 'demoemea.cloud.looker.com');
  assert.equal(updatedCalls[1].attrId, '27');

  // 3. Second call on demolatam uses cached ID 20 without re-querying all_user_attributes
  const cachedLatamId = await getChallengeAttributeId(sdkLatam, 'DEMOLATAM.CLOUD.LOOKER.COM');
  assert.equal(cachedLatamId, '20');
  assert.equal(sdkLatam.getLookupCount(), 1);

  // 4. Second call on demoemea uses cached ID 27 without re-querying all_user_attributes
  const cachedEmeaId = await getChallengeAttributeId(sdkEmea, 'demoemea.cloud.looker.com');
  assert.equal(cachedEmeaId, '27');
  assert.equal(sdkEmea.getLookupCount(), 1);
});

test('LookerBackendSDK wrapper — blocks update_session and /session mutations at runtime', async () => {
  const rawMockSdk: any = {
    ok: async (val: any) => await val,
    me: async () => ({ id: '1' }),
    update_session: async () => ({ workspace_id: 'dev' }),
    patch: async (path: string) => ({ path }),
    put: async (path: string) => ({ path })
  };

  const wrappedSdk: any = wrapLookerSDKWithLogging(rawMockSdk, {
    instanceHost: 'demoemea.cloud.looker.com',
    userId: '2016',
    action: 'test_action'
  });

  // Safe methods continue to work
  const meRes = await wrappedSdk.ok(wrappedSdk.me());
  assert.equal(meRes.id, '1');

  // Calling update_session throws immediately
  assert.throws(
    () => wrappedSdk.update_session({ workspace_id: 'dev' }),
    /Security Violation: Calling update_session or switching the backend Looker SDK session to the "dev" workspace is strictly forbidden/
  );

  // Calling patch or put targeting /session throws immediately
  assert.throws(
    () => wrappedSdk.patch('/session', { workspace_id: 'dev' }),
    /Security Violation: Mutating the backend Looker SDK session workspace is strictly forbidden/
  );
  assert.throws(
    () => wrappedSdk.put('/api/4.0/session', { workspace_id: 'dev' }),
    /Security Violation: Mutating the backend Looker SDK session workspace is strictly forbidden/
  );
  // String objects and percent-encoded paths are also blocked
  assert.throws(
    () => wrappedSdk.patch(new String('/session'), { workspace_id: 'dev' }),
    /Security Violation: Mutating the backend Looker SDK session workspace is strictly forbidden/
  );
  assert.throws(
    () => wrappedSdk.patch('/sessi%6fn', { workspace_id: 'dev' }),
    /Security Violation: Mutating the backend Looker SDK session workspace is strictly forbidden/
  );
  assert.throws(
    () => wrappedSdk.put('/api/4.0/%73ession', { workspace_id: 'dev' }),
    /Security Violation: Mutating the backend Looker SDK session workspace is strictly forbidden/
  );
  // Non-session paths remain allowed
  const safePatch = await wrappedSdk.patch('/api/4.0/users/1', { first_name: 'Safe' });
  assert.equal(safePatch.path, '/api/4.0/users/1');

  // _rawTarget escape hatch is not exposed, and re-wrapping preserves guards and merges context
  assert.equal(wrappedSdk._rawTarget, undefined);
  const rewrappedSdk: any = wrapLookerSDKWithLogging(wrappedSdk, { workflowId: 'wf_1' });
  assert.equal(rewrappedSdk._rawTarget, undefined);
  assert.deepEqual(rewrappedSdk._loggingContext, {
    instanceHost: 'demoemea.cloud.looker.com',
    userId: '2016',
    action: 'test_action',
    workflowId: 'wf_1'
  });
  assert.throws(
    () => rewrappedSdk.update_session({ workspace_id: 'dev' }),
    /Security Violation: Calling update_session or switching the backend Looker SDK session to the "dev" workspace is strictly forbidden/
  );
});

test('formatHostForLog — limits logged hostnames to max 16 chars (12 leading + 4 hex hash when longer)', () => {
  // <= 16 chars returned as-is (lowercased/trimmed)
  assert.equal(formatHostForLog('short.host.com'), 'short.host.com');
  assert.equal(formatHostForLog('1234567890123456'), '1234567890123456');
  assert.equal(formatHostForLog('1234567890123456').length, 16);

  // > 16 chars truncated to 12 leading + 4 hex hash = 16 chars
  const longHost1 = 'demoemea.cloud.looker.com';
  const formatted1 = formatHostForLog(longHost1);
  assert.equal(formatted1.length, 16);
  assert.ok(formatted1.startsWith('demoemea.clo'));
  assert.match(formatted1.slice(12), /^[0-9a-f]{4}$/);

  const longHost2 = 'demowest.cloud.looker.com';
  const formatted2 = formatHostForLog(longHost2);
  assert.equal(formatted2.length, 16);
  assert.ok(formatted2.startsWith('demowest.clo'));
  assert.notEqual(formatted1, formatted2);

  // Two long hosts with identical 12-char prefixes still differ in their 4-char hash suffix
  const prefixA = '3ad6a770-cb93-1111.looker.app';
  const prefixB = '3ad6a770-cb93-2222.looker.app';
  assert.equal(formatHostForLog(prefixA).slice(0, 12), formatHostForLog(prefixB).slice(0, 12));
  assert.notEqual(formatHostForLog(prefixA), formatHostForLog(prefixB));
});

test('gcp.sanitizeHostForSecret — consistently strips port for secret lookup', () => {
  assert.equal(gcpSanitizeHostForSecret('custom.looker.app:8443'), 'custom_looker_app');
  assert.equal(gcpSanitizeHostForSecret('custom.looker.app'), 'custom_looker_app');
});

test('getChallengeAttributeId — enforces value_is_hidden: true and auto-remediates or throws if unhideable', async () => {
  clearChallengeAttributeIdCache();
  let updatedHiddenFlag = false;

  const sdkAutoRemediate: any = {
    ok: async (val: any) => await val,
    all_user_attributes: async () => [{ id: '88', name: 'nano_admin_challenge' }],
    user_attribute: async () => ({
      id: '88',
      name: 'nano_admin_challenge',
      value_is_hidden: false,
      hidden_value_domain_whitelist: 'https://backend.example.run.app'
    }),
    update_user_attribute: async (_id: string, body: any) => {
      if (body.value_is_hidden === true) {
        updatedHiddenFlag = true;
      }
      return { id: '88', name: 'nano_admin_challenge', value_is_hidden: true };
    }
  };

  const resolvedId = await getChallengeAttributeId(sdkAutoRemediate, 'unhidden.looker.app');
  assert.equal(resolvedId, '88');
  assert.equal(updatedHiddenFlag, true);

  // If update_user_attribute fails to set value_is_hidden: true, must refuse to proceed
  clearChallengeAttributeIdCache();
  const sdkCannotHide: any = {
    ok: async (val: any) => await val,
    all_user_attributes: async () => [{ id: '89', name: 'nano_admin_challenge' }],
    user_attribute: async () => ({
      id: '89',
      name: 'nano_admin_challenge',
      value_is_hidden: false
    }),
    update_user_attribute: async () => ({
      id: '89',
      name: 'nano_admin_challenge',
      value_is_hidden: false
    })
  };

  await assert.rejects(
    async () => await getChallengeAttributeId(sdkCannotHide, 'failhide.looker.app'),
    /Security error: Failed to enforce value_is_hidden=true/i
  );
});

test('workflow-groups-manager audit_warnings — detects deep (>1 level) subgroup hierarchy and privileged accounts in Scope Groups', async () => {
  const mockSdk: any = {
    ok: async (val: any) => await val,
    search_groups_with_hierarchy: async () => [
      { id: '10', name: 'Scope Group A', parent_group_ids: [] },
      { id: '11', name: 'Child L1', parent_group_ids: ['10'] },
      { id: '12', name: 'Grandchild L2', parent_group_ids: ['11'] }
    ],
    all_roles: async () => [
      {
        id: 'r_admin',
        name: 'Admin',
        permission_set: { id: 'ps1', name: 'Admin', all_access: true, permissions: ['administer'] }
      },
      {
        id: 'r_user',
        name: 'Standard User',
        permission_set: { id: 'ps2', name: 'User', all_access: false, permissions: ['access_data'] }
      }
    ]
  };

  const groupsMap = new Map<string, any>([
    ['10', { id: '10', name: 'Scope Group A' }],
    ['11', { id: '11', name: 'Child L1' }],
    ['12', { id: '12', name: 'Grandchild L2' }]
  ]);

  const activeScopeGroups = [
    { group_id: '10', group_name: 'Scope Group A', attribute_name: 'nano_admin_is_workflow_scope_group' }
  ];

  const hierarchyRes = await inspectGroupHierarchyForScopeGroups(mockSdk, activeScopeGroups, groupsMap);
  assert.equal(hierarchyRes.deepSubgroupWarnings.length, 1);
  assert.equal(hierarchyRes.deepSubgroupWarnings[0].group_id, '10');
  assert.equal(hierarchyRes.deepSubgroupWarnings[0].max_depth, 2);

  const workflows = [
    { id: 'um-wf', label: 'User Mgmt', template: 'user-management', parameters: {} }
  ];
  const activeScopeGroupsWithUsers = [
    {
      group_id: '10',
      group_name: 'Scope Group A',
      attribute_name: 'nano_admin_is_workflow_scope_group',
      users: [
        { id: '1', name: 'Super Admin', email: 'admin@example.com' },
        { id: '2', name: 'Automation Bot', email: 'bot@example.com' }
      ]
    }
  ];
  const usersMap = new Map<string, any>([
    ['1', { id: '1', role_ids: ['r_admin'], is_service_account: false }],
    ['2', { id: '2', role_ids: ['r_user'], is_service_account: true }]
  ]);

  const privRes = await inspectPrivilegedScopeGroupMembers(
    mockSdk,
    workflows,
    activeScopeGroupsWithUsers,
    usersMap
  );
  assert.equal(privRes.userMutationWorkflows.length, 1);
  assert.equal(privRes.privilegedScopeMembers.length, 2);
  assert.ok(privRes.privilegedScopeMembers.some((m) => m.user_id === '1' && m.is_admin));
  assert.ok(privRes.privilegedScopeMembers.some((m) => m.user_id === '2' && m.is_service_account));
});

test('workflow-groups-manager audit_warnings — detects group-owners overlap with mutating Scope Groups and unsafe user-management mode', () => {
  const workflows = [
    {
      id: 'go-wf',
      label: 'Group Owners Delegation',
      template: 'group-owners',
      parameters: {
        invitee_approval: 'auto',
        group_ownership: { attribute_name: 'nano_admin_group_owners' }
      }
    },
    {
      id: 'um-safe',
      label: 'Safe User Mgmt',
      template: 'user-management',
      parameters: {}
    },
    {
      id: 'um-unsafe',
      label: 'Unsafe User Mgmt',
      template: 'user-management',
      parameters: { user_id_limitation: { mode: 'scope_groups' } }
    }
  ];

  const activeScopeGroups = [
    { group_id: '10', group_name: 'Marketing Scope Group', attribute_name: 'nano_admin_is_workflow_scope_group' },
    { group_id: '20', group_name: 'Finance Scope Group', attribute_name: 'nano_admin_is_workflow_scope_group' }
  ];

  const ownershipByAttr = new Map([
    [
      'nano_admin_group_owners',
      new Map([
        [
          '10',
          {
            group_id: '10',
            attribute_id: 'attr_owners',
            attribute_name: 'nano_admin_group_owners',
            raw_value: JSON.stringify([{ u: '100' }, { g: '5' }]),
            specifiers: [
              { type: 'user' as const, id: '100' },
              { type: 'group' as const, id: '5' }
            ],
            owners: [
              { type: 'user' as const, id: '100', name: 'Alice', exists: true },
              { type: 'group' as const, id: '5', name: 'Leads', exists: true }
            ],
            owner_count: 2
          }
        ]
      ])
    ]
  ]);

  const hierarchyByGroupId = new Map([
    ['10', { max_depth: 0, subgroups: [] }],
    ['20', { max_depth: 0, subgroups: [] }]
  ]);

  const overlapWarnings = inspectGroupOwnersScopeOverlapWarnings(
    workflows,
    ownershipByAttr,
    activeScopeGroups,
    hierarchyByGroupId
  );
  assert.equal(overlapWarnings.length, 1);
  assert.equal(overlapWarnings[0].group_id, '10');
  assert.equal(overlapWarnings[0].owner_count, 2);

  const unsafeWarnings = inspectUnfilteredUserManagementModeWarnings(workflows);
  assert.equal(unsafeWarnings.length, 1);
  assert.equal(unsafeWarnings[0].workflow_id, 'um-unsafe');
  assert.equal(unsafeWarnings[0].configured_mode, 'scope_groups');
});

test('workflow-groups-manager handler — supports dev index_content override, inspect_group, and update_group_owners', async () => {
  const ownerValues = new Map<string, string>([['10', JSON.stringify([{ u: '100' }])]]);
  const mockSdk: any = {
    ok: async (val: any) => await val,
    all_groups: async () => [
      { id: '10', name: 'Marketing', user_count: 1, externally_managed: false },
      { id: '20', name: 'Sales', user_count: 1, externally_managed: false }
    ],
    all_users: async () => [
      { id: '100', first_name: 'Alice', last_name: 'Owner', email: 'alice@example.com', role_ids: [], is_service_account: false }
    ],
    all_user_attributes: async () => [
      { id: 'attr_scope', name: 'nano_admin_is_workflow_scope_group', label: 'Scope Group', type: 'string' },
      { id: 'attr_owners', name: 'nano_admin_group_owners', label: 'Group Owners', type: 'string' }
    ],
    all_user_attribute_group_values: async (attrId: string) => {
      if (attrId === 'attr_scope') return [{ group_id: '10', value: 'yes' }];
      if (attrId === 'attr_owners') {
        return Array.from(ownerValues.entries()).map(([group_id, value]) => ({ group_id, value }));
      }
      return [];
    },
    update_user_attribute_group_value: async (groupId: string, attrId: string, body: { value: string }) => {
      if (attrId === 'attr_owners') {
        ownerValues.set(String(groupId), String(body?.value || ''));
      }
      return body;
    },
    all_group_users: async () => [{ id: '100', first_name: 'Alice', last_name: 'Owner', email: 'alice@example.com' }],
    all_group_groups: async () => [],
    search_groups_with_hierarchy: async () => [
      { id: '10', name: 'Marketing', parent_group_ids: [] },
      { id: '20', name: 'Sales', parent_group_ids: [] }
    ],
    all_roles: async () => []
  };

  const ctx: any = {
    sdk: mockSdk,
    userId: '100',
    workflowId: 'wgm',
    parameters: { allow_mutations: true, restrict_to_users: ['100'] },
    instanceHost: 'dev.looker.app'
  };

  const devIndexMd = [
    'workflows:',
    '  - id: dev-only-wf',
    '    label: Dev Only Group Owners',
    '    template: group-owners',
    '    authorized_groups:',
    '      - "10"'
  ].join('\n');

  const auditRes = await wgmHandler(ctx, 'get_groups_audit', { index_content: devIndexMd });
  assert.equal(auditRes.audit_source, 'dev_override');
  assert.equal(auditRes.workflow_access_matrix.length, 1);
  assert.equal(auditRes.workflow_access_matrix[0].workflow_id, 'dev-only-wf');
  assert.equal(auditRes.workflow_access_matrix[0].authorized_groups[0].owner_count, 1);
  assert.equal('value' in auditRes.scope_attributes[0].tagged_groups[0], false);
  assert.equal(auditRes.scope_attributes[0].tagged_groups[0].value_classification, 'yes');

  const blockedIndexMd = [
    'workflows:',
    '  - id: bad-attr-wf',
    '    template: user-management',
    '    parameters:',
    '      user_id_limitation:',
    '        mode: scope_groups',
    '        attribute_name: nano_admin_challenge'
  ].join('\n');
  const blockedAuditRes = await wgmHandler(ctx, 'get_groups_audit', { index_content: blockedIndexMd });
  const blockedAttr = blockedAuditRes.scope_attributes.find(
    (a: any) => a.attribute_name === 'nano_admin_challenge'
  );
  assert.equal(blockedAttr?.blocked, true);
  assert.match(blockedAttr?.blocked_reason || '', /system-protected/i);
  assert.deepEqual(blockedAttr?.tagged_groups, []);

  const inspectRes = await wgmHandler(ctx, 'inspect_group', { group_id: '10' });
  assert.equal(inspectRes.group.id, '10');
  assert.equal(inspectRes.group.owner_count, 1);

  const updateOwnersRes = await wgmHandler(ctx, 'update_group_owners', {
    group_id: '10',
    owner_type: 'group',
    owner_id: '20',
    operation: 'add'
  });
  assert.equal(updateOwnersRes.raw_value, JSON.stringify([{ u: '100' }, { g: '20' }]));
});

test('workflow-groups-manager handler — enforces index.md allowlist and internal blocklist on attribute mutations', async () => {
  clearWorkflowCache();
  setCachedWorkflows('dev.looker.app', {
    workflows: [
      {
        id: 'um-custom',
        template: 'user-management',
        parameters: {
          user_id_limitation: { mode: 'scope_groups', attribute_name: 'custom_scope_attr' }
        }
      }
    ]
  });

  const deletedOverrides: string[] = [];
  const toggledGroupAttrs: string[] = [];
  const mockSdk: any = {
    ok: async (val: any) => await val,
    all_user_attributes: async () => [
      { id: 'attr_scope', name: 'nano_admin_is_workflow_scope_group', is_system: false },
      { id: 'attr_custom_scope', name: 'custom_scope_attr', is_system: false },
      { id: 'attr_owners', name: 'nano_admin_group_owners', is_system: false },
      { id: 'attr_rls', name: 'tenant_access_filter', is_system: false },
      { id: 'attr_challenge', name: 'nano_admin_challenge', is_system: false },
      { id: 'attr_system', name: 'looker_internal_sys', is_system: true }
    ],
    update_user_attribute_group_value: async (groupId: string, attrId: string, body: { value: string }) => {
      toggledGroupAttrs.push(`${groupId}:${attrId}:${body.value}`);
      return body;
    },
    delete_user_attribute_group_value: async (groupId: string, attrId: string) => {
      toggledGroupAttrs.push(`${groupId}:${attrId}:deleted`);
      return {};
    },
    delete_user_attribute_user_value: async (userId: string, attrId: string) => {
      deletedOverrides.push(`${userId}:${attrId}`);
      return {};
    },
    all_roles: async () => []
  };

  const ctx: any = {
    sdk: mockSdk,
    userId: '100',
    workflowId: 'wgm',
    parameters: { allow_mutations: true, restrict_to_users: ['100'] },
    instanceHost: 'dev.looker.app'
  };

  // Blocked: arbitrary access_filter or challenge attribute in toggle_group_scope
  await assert.rejects(
    async () => await wgmHandler(ctx, 'toggle_group_scope', { group_id: '10', attribute_name: 'tenant_access_filter', enable: false }),
    (err: any) => err?.status === 403
  );
  await assert.rejects(
    async () => await wgmHandler(ctx, 'toggle_group_scope', { group_id: '10', attribute_name: 'nano_admin_challenge', enable: false }),
    (err: any) => err?.status === 403
  );

  // Blocked: remove_user_attribute_override targeting access_filter, challenge, or system attribute
  await assert.rejects(
    async () => await wgmHandler(ctx, 'remove_user_attribute_override', { user_id: '5', attribute_id: 'attr_rls' }),
    (err: any) => err?.status === 403
  );
  await assert.rejects(
    async () => await wgmHandler(ctx, 'remove_user_attribute_override', { user_id: '5', attribute_id: 'attr_challenge' }),
    (err: any) => err?.status === 403
  );
  await assert.rejects(
    async () => await wgmHandler(ctx, 'remove_user_attribute_override', { user_id: '5', attribute_id: 'attr_system' }),
    (err: any) => err?.status === 403
  );

  // Blocked: update_group_owners / create_user_attribute / create_scope_group with unconfigured attribute
  await assert.rejects(
    async () => await wgmHandler(ctx, 'update_group_owners', { group_id: '10', ownership_attribute_name: 'tenant_access_filter', owner_id: '20', operation: 'add' }),
    (err: any) => err?.status === 403
  );
  await assert.rejects(
    async () => await wgmHandler(ctx, 'create_user_attribute', { attribute_name: 'tenant_access_filter' }),
    (err: any) => err?.status === 403
  );
  await assert.rejects(
    async () => await wgmHandler(ctx, 'create_scope_group', { group_name: 'Test', attribute_name: 'tenant_access_filter' }),
    (err: any) => err?.status === 403
  );

  // Allowed: default scope attribute and index.md-configured scope attribute
  await wgmHandler(ctx, 'toggle_group_scope', { group_id: '10', attribute_name: 'custom_scope_attr', enable: true });
  await wgmHandler(ctx, 'remove_user_attribute_override', { user_id: '5', attribute_id: 'attr_scope' });
  assert.deepEqual(toggledGroupAttrs, ['10:attr_custom_scope:yes']);
  assert.deepEqual(deletedOverrides, ['5:attr_scope']);

  clearWorkflowCache();
});

test('workflow-groups-manager audit_warnings — detects role-bearing and Admin-role subgroups under Scope Groups', () => {
  const activeScopeGroups = [
    { group_id: '10', group_name: 'Marketing', attribute_name: 'nano_admin_is_workflow_scope_group' }
  ];
  const hierarchyByGroupId = new Map([
    [
      '10',
      {
        max_depth: 1,
        subgroups: [
          { group_id: '11', group_name: 'Marketing Safe', depth: 1, parent_group_ids: ['10'], role_ids: [] },
          { group_id: '12', group_name: 'Marketing Admins', depth: 1, parent_group_ids: ['10'], role_ids: ['r_admin'] }
        ]
      }
    ]
  ]);
  const allRoles = [
    { id: 'r_admin', name: 'Admin', permission_set: { all_access: true, permissions: ['administer'] } }
  ];
  const groupRoleIdsMap = new Map<string, string[]>([
    ['10', []],
    ['11', []],
    ['12', ['r_admin']]
  ]);

  const warnings = inspectRoleBearingSubgroups(
    activeScopeGroups,
    hierarchyByGroupId,
    allRoles,
    groupRoleIdsMap
  );

  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].subgroup_id, '12');
  assert.equal(warnings[0].has_admin_role, true);
  assert.deepEqual(warnings[0].roles, [{ id: 'r_admin', name: 'Admin', is_admin: true }]);
});

test('getPrivilegedUserIds — detects group-inherited Admin roles and fails closed on API errors', async () => {
  const sdkWithGroupAdmin: any = {
    ok: async (val: any) => await val,
    all_roles: async () => [
      { id: 'r_admin', name: 'Admin', permission_set: { all_access: true, permissions: ['administer'] } },
      { id: 'r_viewer', name: 'Viewer', permission_set: { permissions: ['access_data'] } }
    ],
    role_groups: async (roleId: string) => {
      if (roleId === 'r_admin') return [{ id: 'g_admins', name: 'Looker Admins' }];
      return [];
    },
    search_groups_with_hierarchy: async () => [
      { id: 'g_admins', name: 'Looker Admins', parent_group_ids: [], role_ids: ['r_admin'] },
      { id: 'g_admins_sub', name: 'Looker Admins Sub', parent_group_ids: ['g_admins'], role_ids: [] },
      { id: 'g_regular', name: 'Regular', parent_group_ids: [], role_ids: ['r_viewer'] }
    ],
    all_users: async () => [
      { id: '1', is_service_account: false, role_ids: [], group_ids: ['g_admins'] },
      { id: '2', is_service_account: false, role_ids: [], group_ids: ['g_admins_sub'] },
      { id: '3', is_service_account: true, role_ids: [], group_ids: ['g_regular'] },
      { id: '4', is_service_account: false, role_ids: ['r_viewer'], group_ids: ['g_regular'] }
    ]
  };

  const privileged = await getPrivilegedUserIds(sdkWithGroupAdmin);
  assert.equal(privileged.has('1'), true);
  assert.equal(privileged.has('2'), true);
  assert.equal(privileged.has('3'), true);
  assert.equal(privileged.has('4'), false);

  // Fail closed when all_roles or all_users throws
  const failingRolesSdk: any = {
    ...sdkWithGroupAdmin,
    all_roles: async () => {
      throw new Error('403 Forbidden: missing see_roles');
    }
  };
  await assert.rejects(async () => await getPrivilegedUserIds(failingRolesSdk), /403 Forbidden/);

  const failingUsersSdk: any = {
    ...sdkWithGroupAdmin,
    all_users: async () => {
      throw new Error('429 Too Many Requests');
    }
  };
  await assert.rejects(async () => await getPrivilegedUserIds(failingUsersSdk), /429 Too Many Requests/);
});

test('checkRateLimit & authenticateRequest — reject >10 char X-Looker-User-ID and bound refreshLimits map', () => {
  const prevAllowed = process.env.LOOKER_ALLOWED_INSTANCES;
  process.env.LOOKER_ALLOWED_INSTANCES = 'dev.looker.app';
  clearRateLimitsForTest();

  try {
    // 1. Non-canonical or >10 char X-Looker-User-ID is rejected early in authenticateRequest
    for (const badId of ['12345678901', '00042', 'abc', '0']) {
      const badIdRes = authenticateRequest({
        headers: {
          'authorization': 'looker-attribute-challenge bad',
          'x-looker-user-id': badId,
          'x-looker-instance-host': 'dev.looker.app'
        }
      } as any);
      assert.equal(badIdRes.status, 'invalid');
      assert.equal(badIdRes.trustedUserId, null);
    }

    // 2. Per-IP limit (10 / 5min) blocks rotating X-Looker-User-ID from same IP,
    //    and global limit (100 / 1min) blocks distributed failures across IPs
    for (let i = 1; i <= 10; i++) {
      assert.equal(checkChallengeRefreshRateLimits('dev.looker.app', String(i), '1.2.3.4'), true);
    }
    assert.equal(checkChallengeRefreshRateLimits('dev.looker.app', '11', '1.2.3.4'), false);

    // Completing a valid handshake refunds a global/IP slot once per token, allowing another login
    releaseChallengeRefreshSlot('looker-attribute-challenge valid_tok_1', '1.2.3.4');
    // Replaying the exact same token (or with extra whitespace / uppercase hex / stripped prefix) does not refund a second slot
    releaseChallengeRefreshSlot('looker-attribute-challenge valid_tok_1', '1.2.3.4');
    releaseChallengeRefreshSlot('looker-attribute-challenge    VALID_TOK_1   ', '1.2.3.4');
    releaseChallengeRefreshSlot('valid_tok_1', '1.2.3.4');
    assert.equal(checkChallengeRefreshRateLimits('dev.looker.app', '11', '1.2.3.4'), true);
    assert.equal(checkChallengeRefreshRateLimits('dev.looker.app', '12', '1.2.3.4'), false);
    clearRateLimitsForTest();

    // Global 100/min cap across different IPs
    for (let i = 1; i <= 100; i++) {
      assert.equal(checkChallengeRefreshRateLimits('dev.looker.app', String(i), `10.0.${Math.floor(i / 250)}.${i % 250}`), true);
    }
    assert.equal(checkChallengeRefreshRateLimits('dev.looker.app', '101', '9.9.9.9'), false);
    clearRateLimitsForTest();

    // Rejected per-IP requests do NOT consume global refresh budget
    for (let i = 1; i <= 10; i++) {
      assert.equal(checkChallengeRefreshRateLimits('dev.looker.app', String(i), '203.0.113.5'), true);
    }
    for (let i = 11; i <= 200; i++) {
      assert.equal(checkChallengeRefreshRateLimits('dev.looker.app', String(i), '203.0.113.5'), false);
    }
    // Another IP/user still succeeds because global budget only used 10/100
    assert.equal(checkChallengeRefreshRateLimits('dev.looker.app', '500', '198.51.100.2'), true);
    clearRateLimitsForTest();

    // 2. Oversized key is rejected in checkRateLimit
    assert.equal(checkRateLimit('x'.repeat(257)), false);

    // 3. Map is bounded at MAX_RATE_LIMIT_ENTRIES and fails closed when full
    for (let i = 0; i < MAX_RATE_LIMIT_ENTRIES; i++) {
      assert.equal(checkRateLimit(`dev.looker.app_${i}`), true);
    }
    assert.equal(getRateLimitMapSizeForTest(), MAX_RATE_LIMIT_ENTRIES);
    assert.equal(checkRateLimit('dev.looker.app_overflow'), false);
    assert.equal(getRateLimitMapSizeForTest(), MAX_RATE_LIMIT_ENTRIES);
  } finally {
    clearRateLimitsForTest();
    process.env.LOOKER_ALLOWED_INSTANCES = prevAllowed;
  }
});

test('workflow-groups-manager handler — manage_group_members blocks add and restricts remove to active Scope Groups', async () => {
  let addedCalls = 0;
  let removedCalls: Array<{ groupId: string; userId: string }> = [];

  const mockSdk: any = {
    ok: async (val: any) => await val,
    all_user_attributes: async () => [
      { id: 'attr_scope', name: 'nano_admin_is_workflow_scope_group' }
    ],
    all_user_attribute_group_values: async () => [
      { group_id: '10', value: 'yes' },
      { group_id: '2', value: '' }
    ],
    add_group_user: async () => {
      addedCalls++;
      return {};
    },
    delete_group_user: async (groupId: string, userId: string) => {
      removedCalls.push({ groupId, userId });
      return {};
    }
  };

  const ctx: any = {
    sdk: mockSdk,
    userId: '100',
    workflowId: 'groups-manager',
    instanceHost: 'dev.looker.app',
    parameters: { allow_mutations: true, restrict_to_users: ['100'] }
  };

  // 1. Adding users to any group is rejected
  await assert.rejects(
    async () =>
      await wgmHandler(ctx, 'manage_group_members', {
        group_id: '2',
        user_id: '100',
        operation: 'add'
      }),
    /403 Forbidden: Adding users to existing groups is disabled/i
  );
  assert.equal(addedCalls, 0);

  // 2. Removing from a non-Scope Group (e.g. Looker Admin group '2') is rejected
  await assert.rejects(
    async () =>
      await wgmHandler(ctx, 'manage_group_members', {
        group_id: '2',
        user_id: '1',
        operation: 'remove'
      }),
    /403 Forbidden: Group "2" is not an active Scope Group/i
  );

  // 3. Removing a member from an active Scope Group ('10') for remediation succeeds
  const res = await wgmHandler(ctx, 'manage_group_members', {
    group_id: '10',
    user_id: '1',
    operation: 'remove'
  });
  assert.equal(res.success, true);
  assert.deepEqual(removedCalls, [{ groupId: '10', userId: '1' }]);
});

test('resolveUserIdLimitation — scopeGroupIds respects limitation.include_subgroups flag', async () => {
  const sdk: any = {
    ok: async (val: any) => await val,
    user: async () => ({ id: '100', group_ids: ['10'] }),
    all_user_attributes: async () => [
      { id: 'attr_scope', name: 'nano_admin_is_workflow_scope_group' }
    ],
    all_user_attribute_group_values: async () => [{ group_id: '10', value: 'yes' }],
    search_groups_with_hierarchy: async () => [
      { id: '10', name: 'Scope Root', parent_group_ids: [] },
      { id: '11', name: 'Scope Child', parent_group_ids: ['10'] }
    ],
    all_group_users: async ({ group_id }: any) =>
      String(group_id) === '10' ? [{ id: '100' }] : [{ id: '200' }]
  };

  const withoutSubgroups = await resolveUserIdLimitation(sdk, '100', {
    mode: 'scope_groups',
    include_subgroups: false
  });
  assert.deepEqual(withoutSubgroups.scopeGroupIds, ['10']);
  assert.deepEqual(withoutSubgroups.userIds, ['100']);

  const withSubgroups = await resolveUserIdLimitation(sdk, '100', {
    mode: 'scope_groups',
    include_subgroups: true
  });
  assert.deepEqual(withSubgroups.scopeGroupIds, ['10', '11']);
  assert.deepEqual(withSubgroups.userIds, ['100', '200']);
});

