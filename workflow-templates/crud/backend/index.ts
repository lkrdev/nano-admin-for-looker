import {
  resolveSingleUsersLimitation,
  resolveUserIdLimitation,
  UserIdLimitation,
  UserIdLimitationMode,
  UserIdLimitationResult
} from '../../../auth_utils';
import { LookerBackendSDK } from '../../../looker_logging_sdk';

export interface WorkflowContext {
  sdk: LookerBackendSDK | any;
  userId: string;
  workflowId: string;
  parameters: {
    target_object?: string;
    supported_operations?: Array<{
      name: string;
      fields?: string[];
      values?: Record<string, any>;
      limit?: number;
    }>;
    user_id_limitation?: UserIdLimitation;
  };
  helpers?: {
    getScopeGroupUserIds: (attributeName?: string, includeSubgroups?: boolean) => Promise<string[]>;
    resolveUserIdLimitation: (
      limitationConfig?: UserIdLimitation,
      defaultMode?: UserIdLimitationMode
    ) => Promise<UserIdLimitationResult>;
  };
}

interface SearchConfig {
  textFields: string[];
  exactIdField?: string;
  exactSlugField?: string;
  supportsUserIdFilter?: boolean;
  allUsersParam?: boolean;
}

interface TargetMeta {
  singular: string;
  idParamName: string;
  userIdParamName?: string;
  searchConfig?: SearchConfig;
  operations: {
    list?: string;
    search?: string;
    read?: string;
    create?: string;
    update?: string;
    delete?: string;
  };
}

const TARGETS: Record<string, TargetMeta> = {
  users: {
    singular: 'user',
    idParamName: 'user_id',
    userIdParamName: 'id',
    searchConfig: {
      textFields: ['full_name', 'email'],
      exactIdField: 'id'
    },
    operations: {
      list: 'all_users',
      search: 'search_users',
      read: 'user',
      create: 'create_user',
      update: 'update_user',
      delete: 'delete_user'
    }
  },
  groups: {
    singular: 'group',
    idParamName: 'group_id',
    searchConfig: {
      textFields: ['name'],
      exactIdField: 'id'
    },
    operations: {
      list: 'all_groups',
      search: 'search_groups',
      read: 'group',
      create: 'create_group',
      update: 'update_group',
      delete: 'delete_group'
    }
  },
  roles: {
    singular: 'role',
    idParamName: 'role_id',
    searchConfig: {
      textFields: ['name'],
      exactIdField: 'id'
    },
    operations: {
      list: 'all_roles',
      search: 'search_roles',
      read: 'role',
      create: 'create_role',
      update: 'update_role',
      delete: 'delete_role'
    }
  },
  connections: {
    singular: 'connection',
    idParamName: 'connection_name',
    operations: {
      list: 'all_connections',
      read: 'connection',
      create: 'create_connection',
      update: 'update_connection',
      delete: 'delete_connection'
    }
  },
  folders: {
    singular: 'folder',
    idParamName: 'folder_id',
    userIdParamName: 'user_id',
    searchConfig: {
      textFields: ['name'],
      exactIdField: 'id'
    },
    operations: {
      list: 'all_folders',
      search: 'search_folders',
      read: 'folder',
      create: 'create_folder',
      update: 'update_folder',
      delete: 'delete_folder'
    }
  },
  looks: {
    singular: 'look',
    idParamName: 'look_id',
    userIdParamName: 'user_id',
    searchConfig: {
      textFields: ['title'],
      exactIdField: 'id',
      supportsUserIdFilter: true
    },
    operations: {
      list: 'all_looks',
      search: 'search_looks',
      read: 'look',
      create: 'create_look',
      update: 'update_look',
      delete: 'delete_look'
    }
  },
  dashboards: {
    singular: 'dashboard',
    idParamName: 'dashboard_id',
    userIdParamName: 'user_id',
    searchConfig: {
      textFields: ['title'],
      exactIdField: 'id',
      exactSlugField: 'slug',
      supportsUserIdFilter: true
    },
    operations: {
      list: 'all_dashboards',
      search: 'search_dashboards',
      read: 'dashboard',
      create: 'create_dashboard',
      update: 'update_dashboard',
      delete: 'delete_dashboard'
    }
  },
  scheduled_plans: {
    singular: 'scheduled_plan',
    idParamName: 'scheduled_plan_id',
    userIdParamName: 'user_id',
    searchConfig: {
      textFields: ['name'],
      supportsUserIdFilter: true,
      allUsersParam: true
    },
    operations: {
      list: 'all_scheduled_plans',
      search: 'search_scheduled_plans',
      read: 'scheduled_plan',
      create: 'create_scheduled_plan',
      update: 'update_scheduled_plan',
      delete: 'delete_scheduled_plan'
    }
  },
  queries: {
    singular: 'query',
    idParamName: 'query_id',
    operations: {
      read: 'query',
      create: 'create_query'
    }
  },
  permissions: {
    singular: 'permission',
    idParamName: 'permission_id',
    operations: {
      list: 'all_permissions'
    }
  },
  content_metadata: {
    singular: 'content_metadata',
    idParamName: 'content_metadata_id',
    operations: {
      read: 'content_metadata',
      update: 'update_content_metadata'
    }
  }
};

export const handler = async (
  context: WorkflowContext,
  action: string,
  payload: any
): Promise<any> => {
  const sdk = context.sdk;
  const target = context.parameters?.target_object || '';
  const operations = context.parameters.supported_operations || [];

  // Verify that the requested action is one of the supported operations configured
  const opConfig = operations.find(op => op.name === action);
  if (!opConfig) {
    throw new Error(`Operation "${action}" is not permitted for workflow "${context.workflowId}"`);
  }

  // Look up metadata for the target object
  const meta = TARGETS[target];
  if (!meta) {
    throw new Error(`Unsupported target object: "${target}". Supported types are: ${Object.keys(TARGETS).join(', ')}`);
  }

  // Determine whether user_id_limitation is active (reject global non-user-owned objects early)
  const effectiveLimitationMode = getEffectiveLimitationMode(context, Boolean(meta.userIdParamName));
  const limitationActive = effectiveLimitationMode !== 'none';

  // Reject configuration if user_id_limitation is enabled on a global non-user-owned object
  if (limitationActive && !meta.userIdParamName) {
    throw new Error(`Target object "${target}" is a global resource and cannot be scoped by user_id_limitation`);
  }

  // Only resolve full user list up-front for list/search/create, target === 'users' (to avoid calling
  // sdk.user on out-of-scope IDs), or self/none modes; read/update/delete on non-user resources
  // verify only the specific owner ID via resolveSingleUsersLimitation.
  const needsFullLimitationUpFront =
    action === 'list' ||
    action === 'search' ||
    action === 'create' ||
    target === 'users' ||
    effectiveLimitationMode === 'none' ||
    effectiveLimitationMode === 'self';
  const limitation: UserIdLimitationResult = needsFullLimitationUpFront
    ? await resolveLimitation(context, Boolean(meta.userIdParamName))
    : { active: true, userIds: [], mode: effectiveLimitationMode };

  const methodName = meta.operations[action as keyof typeof meta.operations];
  if (!methodName) {
    throw new Error(`Operation "${action}" is not supported by Looker for target type "${target}" (this resource type may be read-only or immutable)`);
  }

  const sdkMethod = sdk[methodName];
  if (typeof sdkMethod !== 'function') {
    throw new Error(`Looker SDK method "${methodName}" not found on client`);
  }

  const { fields, injectedOwnerField } = resolveReadFieldsWithOwnerGuard(
    opConfig.fields,
    limitation.active,
    meta.userIdParamName
  );

  console.log(`[CRUD Backend] Executing "${action}" (${methodName}) on "${target}" for workflow: ${context.workflowId}`);

  // 1. LIST Operation
  if (action === 'list') {
    let items: any[];
    const objectBasedTargets = ['users', 'groups', 'roles', 'scheduled_plans'];
    const positionalTargets = ['connections', 'folders', 'looks', 'dashboards'];

    if (objectBasedTargets.includes(target)) {
      const listParams = fields ? { fields } : {};
      items = await sdk.ok(sdkMethod.call(sdk, listParams));
    } else if (positionalTargets.includes(target)) {
      items = await sdk.ok(sdkMethod.call(sdk, fields));
    } else {
      items = await sdk.ok(sdkMethod.call(sdk));
    }

    if (limitation.active && meta.userIdParamName && Array.isArray(items)) {
      items = items.filter(item => {
        const ownerId = extractOwnerUserId(item, meta);
        return ownerId !== '' && limitation.userIds.includes(ownerId);
      });
    }

    if (injectedOwnerField && meta.userIdParamName && Array.isArray(items)) {
      return items.map(item => stripInjectedOwnerField(item, meta.userIdParamName!));
    }

    return items;
  }

  // 1b. SEARCH Operation
  if (action === 'search') {
    return await executeSearchOperation(
      sdk,
      sdkMethod,
      target,
      meta,
      opConfig,
      limitation,
      context.userId,
      payload
    );
  }

  // 2. READ Operation
  if (action === 'read') {
    const id = String(payload?.id || '').trim();
    if (!id) {
      throw new Error(`Object ID is required for operation "read" on target "${target}"`);
    }
    if (limitation.active && target === 'users') {
      const allowed = await isOwnerInScope(context, limitation, needsFullLimitationUpFront, id, Boolean(meta.userIdParamName));
      if (!allowed) {
        throw new Error(`403 Forbidden: Target ${meta.singular} does not belong to an allowed user scope`);
      }
    }
    const item = await sdk.ok(sdkMethod.call(sdk, id, fields));

    if (limitation.active && meta.userIdParamName && item) {
      const ownerId = extractOwnerUserId(item, meta);
      const allowed = ownerId
        ? await isOwnerInScope(context, limitation, needsFullLimitationUpFront, ownerId, Boolean(meta.userIdParamName))
        : false;
      if (!allowed) {
        throw new Error(`403 Forbidden: Target ${meta.singular} does not belong to an allowed user scope`);
      }
    }

    if (injectedOwnerField && meta.userIdParamName && item && typeof item === 'object') {
      return stripInjectedOwnerField(item, meta.userIdParamName);
    }

    return item;
  }

  // 3. CREATE Operation
  if (action === 'create') {
    const createBody = buildMutationBody(payload, opConfig, meta, action, context.workflowId);

    if (limitation.active && meta.userIdParamName) {
      const userKey = meta.userIdParamName;
      if (userKey === 'id') {
        throw new Error(
          `403 Forbidden: Creating "${target}" is not permitted when user_id_limitation is active (mode: "${limitation.mode}").`
        );
      }
      if (createBody[userKey] !== undefined && createBody[userKey] !== null) {
        const specifiedOwner = String(createBody[userKey]);
        if (!limitation.userIds.includes(specifiedOwner)) {
          throw new Error(`403 Forbidden: Specified owner user_id "${specifiedOwner}" is outside allowed user scope`);
        }
      } else if (userKey === 'user_id') {
        const invokingUserId = String(context.userId || '').trim();
        if (!invokingUserId || !limitation.userIds.includes(invokingUserId)) {
          throw new Error(`403 Forbidden: Invoking user "${invokingUserId}" is outside allowed user scope`);
        }
        createBody.user_id = invokingUserId;
      }
    }

    return await sdk.ok(sdkMethod.call(sdk, createBody));
  }

  // 4. UPDATE Operation
  if (action === 'update') {
    const id = String(payload?.id || '').trim();
    if (!id) {
      throw new Error(`Object ID is required for operation "update" on target "${target}"`);
    }
    if (limitation.active && target === 'users') {
      const allowed = await isOwnerInScope(context, limitation, needsFullLimitationUpFront, id, Boolean(meta.userIdParamName));
      if (!allowed) {
        throw new Error(`403 Forbidden: Target ${meta.singular} does not belong to an allowed user scope`);
      }
    }

    if (limitation.active && meta.userIdParamName) {
      const readMethodName = meta.operations.read;
      if (readMethodName && typeof sdk[readMethodName] === 'function') {
        const ownerCheckFields = meta.userIdParamName === 'id' ? 'id' : `id,${meta.userIdParamName},user`;
        const existing = await sdk.ok(sdk[readMethodName].call(sdk, id, ownerCheckFields));
        const ownerId = extractOwnerUserId(existing, meta);
        const allowed = ownerId
          ? await isOwnerInScope(context, limitation, needsFullLimitationUpFront, ownerId, Boolean(meta.userIdParamName))
          : false;
        if (!allowed) {
          throw new Error(`403 Forbidden: Target ${meta.singular} does not belong to an allowed user scope`);
        }
      }
    }

    const updateBody = buildMutationBody(payload, opConfig, meta, action, context.workflowId);

    if (limitation.active && meta.userIdParamName && updateBody[meta.userIdParamName] !== undefined) {
      const newOwnerId = String(updateBody[meta.userIdParamName]);
      const allowed = await isOwnerInScope(context, limitation, needsFullLimitationUpFront, newOwnerId, Boolean(meta.userIdParamName));
      if (!allowed) {
        throw new Error(`403 Forbidden: Target owner user_id "${newOwnerId}" is outside allowed user scope`);
      }
    }

    return await sdk.ok(sdkMethod.call(sdk, id, updateBody));
  }

  // 5. DELETE Operation
  if (action === 'delete') {
    const id = String(payload?.id || '').trim();
    if (!id) {
      throw new Error(`Object ID is required for operation "delete" on target "${target}"`);
    }
    if (limitation.active && target === 'users') {
      const allowed = await isOwnerInScope(context, limitation, needsFullLimitationUpFront, id, Boolean(meta.userIdParamName));
      if (!allowed) {
        throw new Error(`403 Forbidden: Target ${meta.singular} does not belong to an allowed user scope`);
      }
    }

    if (limitation.active && meta.userIdParamName) {
      const readMethodName = meta.operations.read;
      if (readMethodName && typeof sdk[readMethodName] === 'function') {
        const ownerCheckFields = meta.userIdParamName === 'id' ? 'id' : `id,${meta.userIdParamName},user`;
        const existing = await sdk.ok(sdk[readMethodName].call(sdk, id, ownerCheckFields));
        const ownerId = extractOwnerUserId(existing, meta);
        const allowed = ownerId
          ? await isOwnerInScope(context, limitation, needsFullLimitationUpFront, ownerId, Boolean(meta.userIdParamName))
          : false;
        if (!allowed) {
          throw new Error(`403 Forbidden: Target ${meta.singular} does not belong to an allowed user scope`);
        }
      }
    }

    await sdk.ok(sdkMethod.call(sdk, id));
    return { message: `Successfully deleted ${meta.singular} "${id}"` };
  }

  throw new Error(`Unknown or unhandled operation: "${action}"`);
};

// --- Helper Functions ---

function resolveReadFieldsWithOwnerGuard(
  configuredFields: string[] | undefined,
  limitationActive: boolean,
  userIdParamName?: string
): { fields?: string; injectedOwnerField: boolean } {
  const allowedFields = configuredFields || [];
  const hasExplicitFields = allowedFields.length > 0 && !allowedFields.includes('*');
  const injectedOwnerField =
    hasExplicitFields &&
    limitationActive &&
    Boolean(userIdParamName) &&
    !allowedFields.includes(userIdParamName!);

  const effectiveFieldsList = injectedOwnerField
    ? [...allowedFields, userIdParamName!]
    : allowedFields;

  return {
    fields: hasExplicitFields ? effectiveFieldsList.join(',') : undefined,
    injectedOwnerField
  };
}

function stripInjectedOwnerField<T>(item: T, ownerKey: string): T {
  if (!item || typeof item !== 'object') return item;
  const clone: any = { ...item };
  delete clone[ownerKey];
  return clone;
}

function escapeLikePattern(value: string): string {
  return value.replace(/[%_]/g, char => `\\${char}`);
}

function looksLikeRecordId(query: string, target: string): boolean {
  if (/^\d+$/.test(query)) return true;
  if (target === 'dashboards' && /^[^\s]+::[^\s]+$/.test(query)) return true;
  return false;
}

function looksLikeSlug(query: string): boolean {
  return query.length >= 2 && /^[A-Za-z0-9_-]+$/.test(query) && !/^\d+$/.test(query);
}

function unionByRecordKey(primaryFirst: any[], secondary: any[]): any[] {
  const seen = new Set<string>();
  const merged: any[] = [];
  for (const item of [...primaryFirst, ...secondary]) {
    const key =
      item && item.id !== undefined && item.id !== null
        ? `id:${String(item.id)}`
        : JSON.stringify(item);
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(item);
    }
  }
  return merged;
}

const MAX_SEARCH_LIMIT = 100;
const MAX_SEARCH_OFFSET = 10000;
const MAX_SEARCH_QUERY_LENGTH = 256;

function createBadRequestError(message: string): Error & { status: number } {
  const err = new Error(message) as Error & { status: number };
  err.status = 400;
  return err;
}

async function executeSearchOperation(
  sdk: any,
  sdkMethod: Function,
  target: string,
  meta: TargetMeta,
  opConfig: { fields?: string[]; limit?: number },
  limitation: UserIdLimitationResult,
  invokingUserId: string,
  payload: any
): Promise<{
  items: any[];
  limit: number;
  offset: number;
  has_more: boolean;
  scope_filtered: boolean;
}> {
  const searchConfig = meta.searchConfig;
  if (!searchConfig) {
    throw new Error(`Operation "search" is not supported by Looker for target type "${target}"`);
  }

  const configuredLimit = Math.min(
    MAX_SEARCH_LIMIT,
    Math.max(1, Number(opConfig.limit) > 0 ? Math.floor(Number(opConfig.limit)) : 25)
  );

  let effectiveLimit = configuredLimit;
  if (payload?.limit !== undefined && payload?.limit !== null) {
    if (
      typeof payload.limit !== 'number' ||
      !Number.isInteger(payload.limit) ||
      payload.limit < 1 ||
      payload.limit > configuredLimit
    ) {
      throw createBadRequestError(
        `Invalid "limit": must be an integer between 1 and ${configuredLimit}.`
      );
    }
    effectiveLimit = payload.limit;
  }

  let offset = 0;
  if (payload?.offset !== undefined && payload?.offset !== null) {
    if (
      typeof payload.offset !== 'number' ||
      !Number.isInteger(payload.offset) ||
      payload.offset < 0 ||
      payload.offset > MAX_SEARCH_OFFSET
    ) {
      throw createBadRequestError(
        `Invalid "offset": must be an integer between 0 and ${MAX_SEARCH_OFFSET}.`
      );
    }
    offset = payload.offset;
  }

  if (payload?.query !== undefined && payload?.query !== null) {
    if (typeof payload.query !== 'string' || payload.query.length > MAX_SEARCH_QUERY_LENGTH) {
      throw createBadRequestError(
        `Invalid "query": must be a string of at most ${MAX_SEARCH_QUERY_LENGTH} characters.`
      );
    }
  }
  const query = (payload?.query || '').trim();
  const { fields, injectedOwnerField } = resolveReadFieldsWithOwnerGuard(
    opConfig.fields,
    limitation.active,
    meta.userIdParamName
  );

  const searchParams: Record<string, any> = {
    limit: effectiveLimit + 1,
    offset
  };
  if (fields) {
    searchParams.fields = fields;
  }

  const restrictToSelfServerSide =
    limitation.active &&
    limitation.mode === 'self' &&
    Boolean(searchConfig.supportsUserIdFilter);
  const scopeFiltered = limitation.active && !restrictToSelfServerSide;

  if (searchConfig.allUsersParam && !restrictToSelfServerSide) {
    searchParams.all_users = true;
  }

  if (restrictToSelfServerSide) {
    // Combine user_id with a single text field via default AND (never filter_or)
    searchParams.user_id = String(invokingUserId);
    if (query && searchConfig.textFields.length > 0) {
      searchParams[searchConfig.textFields[0]] = `%${escapeLikePattern(query)}%`;
    }
  } else if (query) {
    const likeValue = `%${escapeLikePattern(query)}%`;
    let filterFieldCount = 0;
    for (const fieldName of searchConfig.textFields) {
      searchParams[fieldName] = likeValue;
      filterFieldCount++;
    }
    if (searchConfig.exactIdField && looksLikeRecordId(query, target)) {
      searchParams[searchConfig.exactIdField] = query;
      filterFieldCount++;
    }
    if (filterFieldCount > 1) {
      searchParams.filter_or = true;
    }
  }

  const shouldRunSlugLookup =
    offset === 0 && Boolean(searchConfig.exactSlugField) && Boolean(query) && looksLikeSlug(query);

  const primaryPromise = sdk.ok(sdkMethod.call(sdk, searchParams));
  const slugPromise = shouldRunSlugLookup
    ? (() => {
        const slugParams: Record<string, any> = {
          [searchConfig.exactSlugField!]: query,
          limit: 1
        };
        if (fields) {
          slugParams.fields = fields;
        }
        if (restrictToSelfServerSide) {
          slugParams.user_id = String(invokingUserId);
        }
        return sdk.ok(sdkMethod.call(sdk, slugParams));
      })()
    : Promise.resolve([]);

  const [rawResult, rawSlugResult] = await Promise.all([primaryPromise, slugPromise]);
  const rawItems = Array.isArray(rawResult) ? rawResult : [];
  const rawSlugItems = Array.isArray(rawSlugResult) ? rawSlugResult : [];

  // Filter by user_id_limitation BEFORE unioning, slicing, and computing has_more
  // so out-of-scope records can never influence has_more (preventing an existence/substring oracle).
  const filterByScope = (list: any[]): any[] => {
    if (!limitation.active || !meta.userIdParamName) {
      return list;
    }
    return list.filter(item => {
      const ownerId = extractOwnerUserId(item, meta);
      return ownerId !== '' && limitation.userIds.includes(ownerId);
    });
  };

  const scopedPrimary = filterByScope(rawItems);
  const scopedSlug = filterByScope(rawSlugItems);
  const merged =
    scopedSlug.length > 0 ? unionByRecordKey(scopedSlug, scopedPrimary) : scopedPrimary;
  const hasMore = merged.length > effectiveLimit;
  let items = hasMore ? merged.slice(0, effectiveLimit) : merged;

  if (injectedOwnerField && meta.userIdParamName) {
    items = items.map(item => stripInjectedOwnerField(item, meta.userIdParamName!));
  }

  return {
    items,
    limit: effectiveLimit,
    offset,
    has_more: hasMore,
    scope_filtered: scopeFiltered
  };
}

/**
 * Extracts the owning user ID for a Looker resource without falling back to the
 * resource's own `id` on non-user objects (preventing ID collision bypasses on unowned/global resources).
 */
function extractOwnerUserId(item: any, meta: TargetMeta): string {
  if (!item || !meta.userIdParamName) return '';
  const direct = item[meta.userIdParamName];
  if (direct !== undefined && direct !== null && String(direct) !== '') {
    return String(direct);
  }
  if (meta.userIdParamName !== 'id' && item.user?.id !== undefined && item.user?.id !== null && String(item.user.id) !== '') {
    return String(item.user.id);
  }
  return '';
}

/**
 * Validates and constructs a Looker mutation body from untrusted payload input,
 * enforcing `opConfig.fields` as a strict allowlist (fail-closed when omitted)
 * and applying admin-configured `opConfig.values` last.
 */
function buildMutationBody(
  rawPayload: any,
  opConfig: { fields?: string[]; values?: Record<string, any> },
  meta: TargetMeta,
  action: string,
  workflowId: string
): Record<string, any> {
  const bodySource = rawPayload?.body !== undefined ? rawPayload.body : rawPayload;
  if (bodySource !== undefined && (bodySource === null || typeof bodySource !== 'object' || Array.isArray(bodySource))) {
    throw new Error(`Invalid payload body for operation "${action}" on workflow "${workflowId}"`);
  }

  const input = bodySource || {};
  const configuredFields = opConfig.fields;
  const allowAll = Array.isArray(configuredFields) && configuredFields.includes('*');
  const allowedSet = new Set(
    (Array.isArray(configuredFields) ? configuredFields : []).filter(
      f => f !== 'id' && f !== meta.idParamName
    )
  );

  const sanitized: Record<string, any> = {};
  const blockedKeys: string[] = [];

  for (const key of Object.keys(input)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
      blockedKeys.push(key);
      continue;
    }
    if (key === 'id' || key === meta.idParamName) {
      continue;
    }
    if (!allowAll && !allowedSet.has(key)) {
      blockedKeys.push(key);
      continue;
    }
    sanitized[key] = input[key];
  }

  if (blockedKeys.length > 0) {
    throw new Error(
      `403 Forbidden: Field(s) "${blockedKeys.join(', ')}" are not permitted for operation "${action}" on workflow "${workflowId}"`
    );
  }

  const forcedValues = opConfig.values || {};
  const result = { ...sanitized, ...forcedValues };
  delete result.id;
  delete result[meta.idParamName];
  return result;
}

function getEffectiveLimitationMode(
  context: WorkflowContext,
  isUserOwnedResource: boolean
): UserIdLimitationMode {
  const userLimitationConfig = context.parameters?.user_id_limitation;
  const defaultMode: UserIdLimitationMode =
    userLimitationConfig || isUserOwnedResource ? 'self' : 'none';
  return userLimitationConfig?.mode || defaultMode;
}

async function isOwnerInScope(
  context: WorkflowContext,
  limitation: UserIdLimitationResult,
  hasFullLimitation: boolean,
  ownerId: string,
  isUserOwnedResource: boolean
): Promise<boolean> {
  if (!limitation.active) return true;
  if (hasFullLimitation) {
    return limitation.userIds.includes(ownerId);
  }
  const userLimitationConfig = context.parameters?.user_id_limitation;
  const defaultMode: UserIdLimitationMode =
    userLimitationConfig || isUserOwnedResource ? 'self' : 'none';
  const singleResult = await resolveSingleUsersLimitation(
    context.sdk,
    context.userId,
    [ownerId],
    userLimitationConfig,
    defaultMode
  );
  return singleResult.userIds.includes(ownerId);
}

async function resolveLimitation(
  context: WorkflowContext,
  isUserOwnedResource: boolean
): Promise<UserIdLimitationResult> {
  const userLimitationConfig = context.parameters?.user_id_limitation;
  const defaultMode: UserIdLimitationMode =
    userLimitationConfig || isUserOwnedResource ? 'self' : 'none';
  if (context.helpers?.resolveUserIdLimitation) {
    return await context.helpers.resolveUserIdLimitation(userLimitationConfig, defaultMode);
  }
  return await resolveUserIdLimitation(context.sdk, context.userId, userLimitationConfig, defaultMode);
}

