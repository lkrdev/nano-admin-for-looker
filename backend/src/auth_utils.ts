import yaml from 'js-yaml';
import * as https from 'https';
import { URL } from 'url';

import { LookerBackendSDK } from './looker_logging_sdk';

const cachedWorkflowsByHost = new Map<string, { data: any; expiration: number }>();

const DEFAULT_WORKFLOW_CACHE_DURATION_MS = 60_000;

export function getWorkflowCacheDurationMs(): number {
  const raw = process.env.ADMIN_PAGES_CACHE_DURATION_MS;
  if (raw === undefined || raw === null || raw.trim() === '') {
    return DEFAULT_WORKFLOW_CACHE_DURATION_MS;
  }
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return DEFAULT_WORKFLOW_CACHE_DURATION_MS;
  }
  return parsed;
}

export function clearWorkflowCache(instanceHost?: string): number {
  if (instanceHost && instanceHost.trim()) {
    const cacheKey = instanceHost.trim().toLowerCase();
    return cachedWorkflowsByHost.delete(cacheKey) ? 1 : 0;
  }
  const size = cachedWorkflowsByHost.size;
  cachedWorkflowsByHost.clear();
  return size;
}

export function setCachedWorkflows(instanceHost: string, data: any, durationMs: number = 60000): void {
  const cacheKey = instanceHost ? instanceHost.trim().toLowerCase() : '__default__';
  cachedWorkflowsByHost.set(cacheKey, { data, expiration: Date.now() + durationMs });
}

export interface YamlParseResult {
  data: any;
  parseError: string | null;
}

export function parseYamlWithStatus(yamlStr: string): YamlParseResult {
  try {
    const data = yaml.load(yamlStr) || {};
    return { data, parseError: null };
  } catch (e: any) {
    const errMsg = e?.message || String(e);
    console.error('Error parsing YAML configuration:', errMsg);
    return { data: {}, parseError: errMsg };
  }
}

export function parseYaml(yamlStr: string): any {
  return parseYamlWithStatus(yamlStr).data;
}

/**
 * Resolves the effective authorized Looker group IDs for a given workflow and instance host.
 *
 * Rules:
 * - Missing, null, or empty configurations return [] (Default-Deny).
 * - Array format: Returns all group IDs as strings (unqualified, single-instance).
 * - Dictionary format: Matches against instanceHost (literal string match, case-insensitive).
 *   - If instanceHost matches a key, returns that key's group IDs as strings.
 *   - If instanceHost is missing, empty, or not found in the dictionary, returns [] (Default-Deny).
 */
export function resolveAuthorizedGroups(
  authorizedGroupsConfig: any,
  instanceHost?: string
): string[] {
  if (!authorizedGroupsConfig) {
    return [];
  }

  // 1. Array format: Unqualified IDs for single-instance
  if (Array.isArray(authorizedGroupsConfig)) {
    return authorizedGroupsConfig.map((gid) => String(gid).trim()).filter(Boolean);
  }

  // 2. Dictionary format: host-keyed map
  if (typeof authorizedGroupsConfig === 'object') {
    if (!instanceHost) {
      return [];
    }
    const cleanHost = instanceHost.trim().toLowerCase();

    // Direct lookup or case-insensitive key lookup
    let hostGroups = authorizedGroupsConfig[instanceHost];
    if (!hostGroups) {
      const matchingKey = Object.keys(authorizedGroupsConfig).find(
        (k) => k.trim().toLowerCase() === cleanHost
      );
      if (matchingKey) {
        hostGroups = authorizedGroupsConfig[matchingKey];
      }
    }

    if (Array.isArray(hostGroups)) {
      return hostGroups.map((gid) => String(gid).trim()).filter(Boolean);
    }
    return [];
  }

  return [];
}

export async function getWorkflows(sdk: LookerBackendSDK | any, instanceHost?: string): Promise<any> {
  const cacheDurationMs = getWorkflowCacheDurationMs();
  const now = Date.now();
  const cacheKey = instanceHost
    ? instanceHost.trim().toLowerCase()
    : (sdk?.authSession?.settings?.base_url || '__default__');

  const cached = cachedWorkflowsByHost.get(cacheKey);
  if (cached && now < cached.expiration) {
    return cached.data;
  }

  console.log('Fetching index.md from project nano_admin...');
  const baseUrl = sdk.authSession.settings.base_url;
  const authProps = await sdk.authSession.authenticate({ headers: {} });
  const authHeaders = authProps.headers;

  try {
    const url = `${baseUrl}/api/4.0/projects/nano_admin/file/content?file_path=index.md`;
    const text = await fetchRawText(url, authHeaders);
    const { data, parseError } = parseYamlWithStatus(text);
    const result = {
      ...data,
      indexFileLoaded: true,
      parseError: parseError || null
    };
    if (cacheDurationMs > 0) {
      cachedWorkflowsByHost.set(cacheKey, { data: result, expiration: now + cacheDurationMs });
    }
    return result;
  } catch (err: any) {
    console.warn('Failed to load index.md from project nano_admin:', err.message || err);
    return { workflows: [], indexFileLoaded: false, parseError: null };
  }
}

export async function getUserGroups(sdk: LookerBackendSDK | any, userId: string): Promise<string[]> {
  console.log(`Fetching group memberships for user ID: ${userId}`);
  const userDetails = await sdk.ok(sdk.user(userId, 'id,group_ids'));
  return (userDetails?.group_ids || []).map((g: any) => String(g));
}

export async function isUserAuthorized(
  sdk: LookerBackendSDK | any,
  userId: string,
  identifier: string,
  instanceHost?: string
): Promise<boolean> {
  const configData = await getWorkflows(sdk, instanceHost);
  const cleanId = identifier.replace(/^\//, '');
  const workflow = (configData.workflows || []).find((w: any) => w.id === identifier || w.id === cleanId);

  if (!workflow) return false;

  const allowedGroupIds = resolveAuthorizedGroups(workflow.authorized_groups, instanceHost);
  // DEFAULT-DENY: Workflows without valid group authorization are denied to everyone
  if (allowedGroupIds.length === 0) return false;

  const userGroups = await getUserGroups(sdk, userId);
  return allowedGroupIds.some((groupId: string) => userGroups.includes(groupId));
}

/**
 * Resolves all Looker user IDs for Scope Group(s) that a given user belongs to.
 * Finds groups of the user that have the specified user attribute set to "yes".
 * When includeSubgroups is true, also includes users belonging to descendant child groups.
 * Returns an array of string user IDs.
 */
export async function getScopeGroupIds(
  sdk: any,
  userId: string,
  attributeName: string = 'nano_admin_is_workflow_scope_group',
  includeSubgroups: boolean = true
): Promise<string[]> {
  const userGroupIds = await getUserGroups(sdk, userId);
  if (!userGroupIds || userGroupIds.length === 0) {
    return [];
  }

  const allAttributes = await sdk.ok(sdk.all_user_attributes({ fields: 'id,name' }));
  const targetAttr = (allAttributes || []).find((attr: any) => attr.name === attributeName);
  if (!targetAttr) {
    console.warn(`User attribute "${attributeName}" not found in Looker instance.`);
    return [];
  }

  const groupValues = await sdk.ok(sdk.all_user_attribute_group_values(targetAttr.id, 'group_id,value'));

  const matchingGroupIds = (groupValues || [])
    .filter((gv: any) => String(gv.value || '').trim().toLowerCase() === 'yes')
    .map((gv: any) => String(gv.group_id))
    .filter((groupId: string) => userGroupIds.includes(groupId));

  if (matchingGroupIds.length === 0) {
    return [];
  }

  const targetGroupIdSet = new Set<string>(matchingGroupIds);

  if (includeSubgroups && typeof sdk.search_groups_with_hierarchy === 'function') {
    try {
      const hierarchyItems = await sdk.ok(sdk.search_groups_with_hierarchy({ fields: 'id,parent_group_ids' }));
      const childrenByParentId = new Map<string, string[]>();
      for (const item of hierarchyItems || []) {
        const childId = String(item.id);
        const parentIds: string[] = Array.isArray(item.parent_group_ids)
          ? item.parent_group_ids.map((p: any) => String(p))
          : [];
        for (const parentId of parentIds) {
          if (!childrenByParentId.has(parentId)) {
            childrenByParentId.set(parentId, []);
          }
          childrenByParentId.get(parentId)!.push(childId);
        }
      }

      const queue = [...matchingGroupIds];
      while (queue.length > 0) {
        const currentGroupId = queue.shift()!;
        const childIds = childrenByParentId.get(currentGroupId) || [];
        for (const cid of childIds) {
          if (!targetGroupIdSet.has(cid)) {
            targetGroupIdSet.add(cid);
            queue.push(cid);
          }
        }
      }
    } catch (err) {
      // Ignore subgroup hierarchy lookup error
    }
  }

  return Array.from(targetGroupIdSet);
}

async function fetchUserIdsForGroups(sdk: any, targetGroupIds: string[]): Promise<string[]> {
  if (targetGroupIds.length === 0) {
    return [];
  }

  const scopeUserIdSet = new Set<string>();
  const results = await Promise.all(
    targetGroupIds.map(async (groupId) => {
      try {
        return await sdk.ok(sdk.all_group_users({ group_id: groupId, fields: 'id' }));
      } catch (err: any) {
        console.error(`Failed to fetch users for scope group ${groupId}:`, err);
        return [];
      }
    })
  );

  for (const groupUsers of results) {
    (groupUsers || []).forEach((u: any) => {
      if (u.id !== undefined && u.id !== null) {
        scopeUserIdSet.add(String(u.id));
      }
    });
  }

  return Array.from(scopeUserIdSet);
}

export async function getScopeGroupUserIds(
  sdk: any,
  userId: string,
  attributeName: string = 'nano_admin_is_workflow_scope_group',
  includeSubgroups: boolean = true
): Promise<string[]> {
  console.log(`Resolving scope group user IDs for user ${userId} with attribute "${attributeName}"...`);

  const targetGroupIds = await getScopeGroupIds(sdk, userId, attributeName, includeSubgroups);
  return fetchUserIdsForGroups(sdk, targetGroupIds);
}

/**
 * Resolves the set of Looker User IDs that are privileged accounts:
 * - Service Accounts (is_service_account === true)
 * - Looker Admins (holding the 'Admin' role or a role with 'administer', 'all_access', or 'unlimited' permissions,
 *   either directly or inherited via Looker Group memberships)
 *
 * Fails closed (throws) if role or user lookups are unavailable or fail.
 */
export async function resolveAdminRoleAndGroupIds(
  sdk: any
): Promise<{ adminRoleIds: Set<string>; adminGroupIds: Set<string> }> {
  if (typeof sdk?.all_roles !== 'function') {
    throw new Error('Cannot resolve privileged users: Looker SDK all_roles is unavailable.');
  }

  const adminRoleIds = new Set<string>();
  const allRoles = await sdk.ok(sdk.all_roles({ fields: 'id,name,permission_set' }));
  for (const r of allRoles || []) {
    if (isRoleAdmin(r) && r.id !== undefined && r.id !== null) {
      adminRoleIds.add(String(r.id));
    }
  }

  const adminGroupIds = new Set<string>();
  if (typeof sdk.role_groups === 'function' && adminRoleIds.size > 0) {
    const roleGroupLists = await Promise.all(
      Array.from(adminRoleIds).map((roleId) => sdk.ok(sdk.role_groups(roleId, 'id')))
    );
    for (const roleGroups of roleGroupLists) {
      for (const g of roleGroups || []) {
        if (g?.id !== undefined && g?.id !== null) {
          adminGroupIds.add(String(g.id));
        }
      }
    }
  }

  if (typeof sdk.search_groups_with_hierarchy === 'function') {
    const hierarchyItems = await sdk.ok(
      sdk.search_groups_with_hierarchy({ fields: 'id,parent_group_ids,role_ids' })
    );
    const childrenByParentId = new Map<string, string[]>();
    for (const item of hierarchyItems || []) {
      const gid = String(item.id);
      const itemRoleIds: string[] = Array.isArray(item.role_ids)
        ? item.role_ids.map((rid: any) => String(rid))
        : [];
      if (itemRoleIds.some((rid) => adminRoleIds.has(rid))) {
        adminGroupIds.add(gid);
      }
      const parentIds: string[] = Array.isArray(item.parent_group_ids)
        ? item.parent_group_ids.map((pid: any) => String(pid))
        : [];
      for (const pid of parentIds) {
        if (!childrenByParentId.has(pid)) childrenByParentId.set(pid, []);
        childrenByParentId.get(pid)!.push(gid);
      }
    }

    const queue = Array.from(adminGroupIds);
    while (queue.length > 0) {
      const current = queue.shift()!;
      for (const childId of childrenByParentId.get(current) || []) {
        if (!adminGroupIds.has(childId)) {
          adminGroupIds.add(childId);
          queue.push(childId);
        }
      }
    }
  }

  return { adminRoleIds, adminGroupIds };
}

async function resolvePrivilegedAndAllUserIds(
  sdk: any
): Promise<{ privilegedIds: Set<string>; allUserIds: string[] }> {
  if (typeof sdk?.all_roles !== 'function' || typeof sdk?.all_users !== 'function') {
    throw new Error('Cannot resolve privileged users: Looker SDK all_roles or all_users is unavailable.');
  }

  const { adminRoleIds, adminGroupIds } = await resolveAdminRoleAndGroupIds(sdk);
  const privilegedIds = new Set<string>();

  const allUsers = await sdk.ok(
    sdk.all_users({
      fields: 'id,is_service_account,role_ids,group_ids'
    })
  );
  const allUserIds: string[] = [];
  for (const u of allUsers || []) {
    if (u.id === undefined || u.id === null) continue;
    const uid = String(u.id);
    allUserIds.push(uid);
    const isServiceAccount = Boolean(u.is_service_account);
    const userRoleIds: string[] = Array.isArray(u.role_ids)
      ? u.role_ids.map((rid: any) => String(rid))
      : [];
    const userGroupIds: string[] = Array.isArray(u.group_ids)
      ? u.group_ids.map((gid: any) => String(gid))
      : [];
    const isAdmin =
      Boolean(u.is_admin) ||
      userRoleIds.some((rid) => adminRoleIds.has(rid)) ||
      userGroupIds.some((gid) => adminGroupIds.has(gid));
    if (isServiceAccount || isAdmin) {
      privilegedIds.add(uid);
    }
  }

  return { privilegedIds, allUserIds };
}

export async function getPrivilegedUserIds(sdk: any): Promise<Set<string>> {
  const { privilegedIds } = await resolvePrivilegedAndAllUserIds(sdk);
  return privilegedIds;
}

export type UserIdLimitationMode =
  | 'self'
  | 'scope_groups'
  | 'scope_groups_minus_privileged'
  | 'exclude_privileged'
  | 'none';

export interface UserIdLimitation {
  mode?: UserIdLimitationMode;
  attribute_name?: string;
  include_subgroups?: boolean;
}

export interface UserIdLimitationResult {
  active: boolean;
  userIds: string[];
  mode: UserIdLimitationMode;
  scopeGroupIds?: string[];
}

export async function resolveUserIdLimitation(
  sdk: any,
  currentUserId: string,
  limitation?: UserIdLimitation,
  defaultMode: UserIdLimitationMode = 'self'
): Promise<UserIdLimitationResult> {
  const mode: UserIdLimitationMode = limitation?.mode || defaultMode;

  if (mode === 'none') {
    return { active: false, userIds: [], mode: 'none' };
  }

  if (mode === 'self') {
    return { active: true, userIds: [String(currentUserId)], mode: 'self' };
  }

  if (mode === 'exclude_privileged') {
    const { privilegedIds, allUserIds } = await resolvePrivilegedAndAllUserIds(sdk);
    const allowedIds = allUserIds.filter((uid) => Boolean(uid) && !privilegedIds.has(uid));
    return { active: true, userIds: allowedIds, mode: 'exclude_privileged' };
  }

  if (mode === 'scope_groups' || mode === 'scope_groups_minus_privileged') {
    const attributeName = limitation?.attribute_name || 'nano_admin_is_workflow_scope_group';
    const includeSubgroups =
      limitation?.include_subgroups !== undefined ? Boolean(limitation.include_subgroups) : true;
    const scopeGroupIds = await getScopeGroupIds(sdk, currentUserId, attributeName, includeSubgroups);
    const scopeUserIds = await fetchUserIdsForGroups(sdk, scopeGroupIds);

    if (mode === 'scope_groups_minus_privileged') {
      const privilegedIds = await getPrivilegedUserIds(sdk);
      const filteredIds = scopeUserIds.filter((uid) => !privilegedIds.has(String(uid)));
      return {
        active: true,
        userIds: filteredIds,
        mode: 'scope_groups_minus_privileged',
        scopeGroupIds
      };
    }

    return { active: true, userIds: scopeUserIds, mode: 'scope_groups', scopeGroupIds };
  }

  throw new Error(`Unsupported user_id_limitation mode: "${String(mode)}"`);
}

/**
 * Filters an already-fetched list of candidate Looker user objects (containing
 * `id,is_service_account,role_ids,group_ids`) against `user_id_limitation`
 * without calling `all_users` or `all_group_users`.
 */
export async function filterCandidateUsersByLimitation(
  sdk: any,
  currentUserId: string,
  candidates: any[],
  limitation?: UserIdLimitation,
  defaultMode: UserIdLimitationMode = 'self'
): Promise<any[]> {
  const mode: UserIdLimitationMode = limitation?.mode || defaultMode;

  if (mode === 'none') {
    return candidates || [];
  }

  if (mode === 'self') {
    const selfId = String(currentUserId);
    return (candidates || []).filter((u: any) => String(u?.id ?? '') === selfId);
  }

  const needsScopeGroups = mode === 'scope_groups' || mode === 'scope_groups_minus_privileged';
  const needsPrivilegeCheck = mode === 'exclude_privileged' || mode === 'scope_groups_minus_privileged';

  if (
    mode !== 'exclude_privileged' &&
    mode !== 'scope_groups' &&
    mode !== 'scope_groups_minus_privileged'
  ) {
    throw new Error(`Unsupported user_id_limitation mode: "${String(mode)}"`);
  }

  const attributeName = limitation?.attribute_name || 'nano_admin_is_workflow_scope_group';
  const includeSubgroups =
    limitation?.include_subgroups !== undefined ? Boolean(limitation.include_subgroups) : true;

  const [scopeGroupIds, privSets] = await Promise.all([
    needsScopeGroups
      ? getScopeGroupIds(sdk, currentUserId, attributeName, includeSubgroups)
      : Promise.resolve(undefined),
    needsPrivilegeCheck ? resolveAdminRoleAndGroupIds(sdk) : Promise.resolve(null)
  ]);

  const scopeGroupSet = scopeGroupIds ? new Set(scopeGroupIds) : null;

  return (candidates || []).filter((u: any) => {
    if (!u || u.id === undefined || u.id === null) return false;
    const userGroupIds: string[] = Array.isArray(u.group_ids)
      ? u.group_ids.map((gid: any) => String(gid))
      : [];

    if (scopeGroupSet && !userGroupIds.some((gid) => scopeGroupSet.has(gid))) {
      return false;
    }

    if (privSets) {
      const userRoleIds: string[] = Array.isArray(u.role_ids)
        ? u.role_ids.map((rid: any) => String(rid))
        : [];
      const isPrivileged =
        Boolean(u.is_service_account) ||
        Boolean(u.is_admin) ||
        userRoleIds.some((rid) => privSets.adminRoleIds.has(rid)) ||
        userGroupIds.some((gid) => privSets.adminGroupIds.has(gid));
      if (isPrivileged) return false;
    }

    return true;
  });
}

/**
 * Direct single-user scope check that avoids `all_users` and `all_group_users`
 * by verifying only the specified `targetUserIds` via `sdk.user(uid, ...)`.
 */
export async function resolveSingleUsersLimitation(
  sdk: any,
  currentUserId: string,
  targetUserIds: string[],
  limitation?: UserIdLimitation,
  defaultMode: UserIdLimitationMode = 'self'
): Promise<UserIdLimitationResult> {
  const mode: UserIdLimitationMode = limitation?.mode || defaultMode;

  if (mode === 'none') {
    return { active: false, userIds: [], mode: 'none' };
  }

  if (mode === 'self') {
    return { active: true, userIds: [String(currentUserId)], mode: 'self' };
  }

  const cleanTargets = Array.from(
    new Set(targetUserIds.map((id) => String(id || '').trim()).filter(Boolean))
  );

  const needsScopeGroups = mode === 'scope_groups' || mode === 'scope_groups_minus_privileged';
  const needsPrivilegeCheck = mode === 'exclude_privileged' || mode === 'scope_groups_minus_privileged';

  if (
    mode !== 'exclude_privileged' &&
    mode !== 'scope_groups' &&
    mode !== 'scope_groups_minus_privileged'
  ) {
    throw new Error(`Unsupported user_id_limitation mode: "${String(mode)}"`);
  }

  const attributeName = limitation?.attribute_name || 'nano_admin_is_workflow_scope_group';
  const includeSubgroups =
    limitation?.include_subgroups !== undefined ? Boolean(limitation.include_subgroups) : true;

  const [scopeGroupIds, privSets] = await Promise.all([
    needsScopeGroups
      ? getScopeGroupIds(sdk, currentUserId, attributeName, includeSubgroups)
      : Promise.resolve(undefined),
    needsPrivilegeCheck ? resolveAdminRoleAndGroupIds(sdk) : Promise.resolve(null)
  ]);

  const scopeGroupSet = scopeGroupIds ? new Set(scopeGroupIds) : null;
  const allowedIds: string[] = [];

  await Promise.all(
    cleanTargets.map(async (uid) => {
      try {
        const u = await sdk.ok(sdk.user(uid, 'id,is_service_account,role_ids,group_ids'));
        if (!u) return;

        const userGroupIds: string[] = Array.isArray(u.group_ids)
          ? u.group_ids.map((gid: any) => String(gid))
          : [];

        if (scopeGroupSet && !userGroupIds.some((gid) => scopeGroupSet.has(gid))) {
          return;
        }

        if (privSets) {
          const userRoleIds: string[] = Array.isArray(u.role_ids)
            ? u.role_ids.map((rid: any) => String(rid))
            : [];
          const isPrivileged =
            Boolean(u.is_service_account) ||
            Boolean(u.is_admin) ||
            userRoleIds.some((rid) => privSets.adminRoleIds.has(rid)) ||
            userGroupIds.some((gid) => privSets.adminGroupIds.has(gid));
          if (isPrivileged) return;
        }

        allowedIds.push(uid);
      } catch {
        // User not found or inaccessible -> excluded from scope
      }
    })
  );

  return {
    active: true,
    userIds: allowedIds,
    mode,
    ...(scopeGroupIds ? { scopeGroupIds } : {})
  };
}

/**
 * Returns true if a Looker role grants administrative privileges (named "Admin",
 * has all_access / unlimited permissions, or includes the "administer" permission).
 */
export function isRoleAdmin(role: any): boolean {
  if (!role) return false;
  if (String(role.name || '').trim().toLowerCase() === 'admin') return true;
  if (role.permission_set?.all_access === true || role.permission_set?.unlimited === true) return true;
  const perms: string[] = Array.isArray(role.permission_set?.permissions)
    ? role.permission_set.permissions
    : [];
  return perms.includes('administer');
}



export async function isUserLookerAdmin(sdk: any, userId: string): Promise<boolean> {
  const cleanUserId = String(userId || '').trim();
  if (!cleanUserId || typeof sdk?.user !== 'function') {
    return false;
  }
  const [{ adminRoleIds, adminGroupIds }, userObj] = await Promise.all([
    resolveAdminRoleAndGroupIds(sdk),
    sdk.ok(sdk.user(cleanUserId, 'id,role_ids,group_ids'))
  ]);
  if (!userObj) return false;
  const userRoleIds: string[] = Array.isArray(userObj.role_ids)
    ? userObj.role_ids.map((r: any) => String(r))
    : [];
  const userGroupIds: string[] = Array.isArray(userObj.group_ids)
    ? userObj.group_ids.map((g: any) => String(g))
    : [];
  return (
    userRoleIds.some((rid) => adminRoleIds.has(rid)) ||
    userGroupIds.some((gid) => adminGroupIds.has(gid))
  );
}

export const CORE_PROTECTED_ATTRIBUTE_NAMES = {
  challenge: [
    'nano_admin_challenge',
    'nano_admin_admin_extension_nano_admin_challenge'
  ],
  scope: ['nano_admin_is_workflow_scope_group'],
  ownership: ['nano_admin_group_owners'],
  scopePrefix: ['nano_admin_object_scope_prefix']
} as const;

export function isChallengeAttributeName(attrName: string): boolean {
  const lower = String(attrName || '').trim().toLowerCase();
  if (!lower) return false;
  return (
    (CORE_PROTECTED_ATTRIBUTE_NAMES.challenge as readonly string[]).includes(lower) ||
    lower.endsWith('_nano_admin_challenge')
  );
}

export interface ProtectedAttributeSets {
  challengeAttributes: Set<string>;
  scopeAttributes: Set<string>;
  ownershipAttributes: Set<string>;
  scopePrefixAttributes: Set<string>;
  allProtectedAttributes: Set<string>;
}

/**
 * Collects all Nano-Admin internal/control user attribute names (lowercased), combining
 * built-in control attributes with workflow-configured scope, ownership, and scope-prefix
 * attribute names discovered from `index.md`.
 */
export async function collectProtectedAttributeNames(
  sdk: any,
  options: { instanceHost?: string; extraProtectedNames?: string[] } = {}
): Promise<ProtectedAttributeSets> {
  const challengeAttributes = new Set<string>(CORE_PROTECTED_ATTRIBUTE_NAMES.challenge);
  const scopeAttributes = new Set<string>(CORE_PROTECTED_ATTRIBUTE_NAMES.scope);
  const ownershipAttributes = new Set<string>(CORE_PROTECTED_ATTRIBUTE_NAMES.ownership);
  const scopePrefixAttributes = new Set<string>(CORE_PROTECTED_ATTRIBUTE_NAMES.scopePrefix);
  const allProtectedAttributes = new Set<string>([
    ...challengeAttributes,
    ...scopeAttributes,
    ...ownershipAttributes,
    ...scopePrefixAttributes
  ]);

  for (const extra of options.extraProtectedNames || []) {
    const clean = String(extra || '').trim().toLowerCase();
    if (clean) {
      allProtectedAttributes.add(clean);
    }
  }

  try {
    const workflowsData = await getWorkflows(sdk, options.instanceHost);
    for (const wf of workflowsData?.workflows || []) {
      const wfAttr = wf.parameters?.user_id_limitation?.attribute_name;
      if (wfAttr && typeof wfAttr === 'string' && wfAttr.trim()) {
        const lower = wfAttr.trim().toLowerCase();
        scopeAttributes.add(lower);
        allProtectedAttributes.add(lower);
      }
      const ownerAttr = wf.parameters?.ownership_attribute_name;
      if (ownerAttr && typeof ownerAttr === 'string' && ownerAttr.trim()) {
        const lower = ownerAttr.trim().toLowerCase();
        ownershipAttributes.add(lower);
        allProtectedAttributes.add(lower);
      }
      const prefixAttr = wf.parameters?.user_attributes?.scope_prefix_attribute;
      if (prefixAttr && typeof prefixAttr === 'string' && prefixAttr.trim()) {
        const lower = prefixAttr.trim().toLowerCase();
        scopePrefixAttributes.add(lower);
        allProtectedAttributes.add(lower);
      }
    }
  } catch (err) {
    // Ignore workflow fetch error during protected attribute discovery
  }

  return {
    challengeAttributes,
    scopeAttributes,
    ownershipAttributes,
    scopePrefixAttributes,
    allProtectedAttributes
  };
}

function fetchRawText(urlStr: string, headers: any): Promise<string> {
  return new Promise((resolve, reject) => {
    const url = new URL(urlStr);
    const options = {
      method: 'GET',
      headers: headers,
      rejectUnauthorized: true
    };

    const req = https.request(url, options, (res) => {
      let data = '';
      res.on('data', (chunk) => {
        data += chunk;
      });
      res.on('end', () => {
        if (res.statusCode && res.statusCode >= 400) {
          reject(new Error(`HTTP Error ${res.statusCode}: ${data}`));
        } else {
          resolve(data);
        }
      });
    });

    req.on('error', (err) => {
      reject(err);
    });

    req.end();
  });
}
