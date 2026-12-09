import {
  NormalizedUserManagementParameters,
  ResolvedScopeContext,
  WorkflowContext
} from '../types';
import { assertTargetUserInScope } from '../scope';

export interface ScopedFolderAccessItem {
  folder_id: string;
  folder_name: string;
  parent_id: string | null;
  content_metadata_id: string;
  inherits: boolean;
  max_grantable_permission: 'view' | 'edit' | null;
  editable: boolean;
  direct_access: {
    access_id: string;
    permission_type: 'view' | 'edit';
  } | null;
  group_accesses: Array<{
    group_id: string;
    group_name: string;
    permission_type: 'view' | 'edit';
  }>;
  effective_permission: 'edit' | 'view' | null;
}

const DEFAULT_FOLDER_PAGE_LIMIT = 25;
const MAX_FOLDER_PAGE_LIMIT = 50;
const FOLDER_METADATA_CONCURRENCY = 20;

export async function getUserFolderAccessAction(
  context: WorkflowContext,
  params: NormalizedUserManagementParameters,
  scope: ResolvedScopeContext,
  payload: any
): Promise<any> {
  if (!params.folder_access.allow_view) {
    throw new Error('Viewing folder access is not permitted for this workflow.');
  }

  const targetUserId = String(payload?.user_id || '').trim();
  assertTargetUserInScope(targetUserId, scope);

  const search = String(payload?.search || '').trim();
  const parentId = payload?.parent_id !== undefined && payload?.parent_id !== null && String(payload.parent_id).trim() !== ''
    ? String(payload.parent_id).trim()
    : null;
  const rawLimit = Number.parseInt(String(payload?.limit ?? DEFAULT_FOLDER_PAGE_LIMIT), 10);
  const limit = Number.isFinite(rawLimit) && rawLimit > 0
    ? Math.min(rawLimit, MAX_FOLDER_PAGE_LIMIT)
    : DEFAULT_FOLDER_PAGE_LIMIT;

  const scopedFolders = await evaluateScopedFoldersForUser(context, params, scope, targetUserId, {
    search: search || undefined,
    parentId: parentId || undefined,
    maxResults: limit + 1
  });

  const filteredFolders = filterScopedFolders(scopedFolders, search, parentId);
  const hasMore = filteredFolders.length > limit;
  const pagedFolders = filteredFolders.slice(0, limit);
  const parentOptions = buildParentFolderOptions(pagedFolders, parentId);

  return {
    user_id: targetUserId,
    allow_edit: params.folder_access.allow_edit,
    folders: pagedFolders,
    limit,
    has_more: hasMore,
    parent_options: parentOptions
  };
}

export async function setUserFolderAccessAction(
  context: WorkflowContext,
  params: NormalizedUserManagementParameters,
  scope: ResolvedScopeContext,
  payload: any
): Promise<any> {
  if (!params.folder_access.allow_edit) {
    throw new Error('403 Forbidden: Editing folder access is not permitted for this workflow.');
  }

  const targetUserId = String(payload?.user_id || '').trim();
  const folderId = String(payload?.folder_id || '').trim();
  const requestedPerm = String(payload?.permission_type || '').trim().toLowerCase();

  assertTargetUserInScope(targetUserId, scope);
  if (!folderId) {
    throw new Error('folder_id is required.');
  }
  if (requestedPerm !== 'view' && requestedPerm !== 'edit') {
    throw new Error('permission_type must be either "view" or "edit".');
  }

  const folders = await evaluateScopedFoldersForUser(context, params, scope, targetUserId, {
    targetFolderId: folderId
  });
  const targetFolder = folders.find((f) => f.folder_id === folderId);
  if (!targetFolder) {
    throw new Error(`403 Forbidden: Folder "${folderId}" is outside the admin's Scope Group folder hierarchy.`);
  }

  if (targetFolder.inherits) {
    throw new Error(
      `400 Bad Request: Folder "${targetFolder.folder_name}" inherits its access settings from a parent folder (` +
        `inherits: true). Direct user grants are only allowed on folders with custom access (inherits: false).`
    );
  }

  if (
    targetFolder.max_grantable_permission === 'view' &&
    requestedPerm === 'edit'
  ) {
    throw new Error(
      `403 Forbidden: Cannot grant "edit" access on folder "${targetFolder.folder_name}" because the admin's Scope Groups only hold "view" access.`
    );
  }

  if (!targetFolder.max_grantable_permission) {
    throw new Error(`403 Forbidden: No grantable permission available on folder "${targetFolder.folder_name}".`);
  }

  // Intentional design: delegated user-management admins may update/downgrade any direct
  // folder grant for an in-scope user on an in-scope folder up to max_grantable_permission
  // (e.g., 'edit' -> 'view'), as privileged users are already excluded by scope.
  if (targetFolder.direct_access?.access_id) {
    await context.sdk.ok(
      context.sdk.update_content_metadata_access(targetFolder.direct_access.access_id, {
        content_metadata_id: targetFolder.content_metadata_id,
        permission_type: requestedPerm,
        user_id: targetUserId
      })
    );
  } else {
    await context.sdk.ok(
      context.sdk.create_content_metadata_access({
        content_metadata_id: targetFolder.content_metadata_id,
        permission_type: requestedPerm,
        user_id: targetUserId
      })
    );
  }

  return {
    success: true,
    user_id: targetUserId,
    folder_id: folderId,
    permission_type: requestedPerm,
    message: `Granted "${requestedPerm}" access on folder "${targetFolder.folder_name}" to user ${targetUserId}.`
  };
}

export async function removeUserFolderAccessAction(
  context: WorkflowContext,
  params: NormalizedUserManagementParameters,
  scope: ResolvedScopeContext,
  payload: any
): Promise<any> {
  if (!params.folder_access.allow_edit) {
    throw new Error('403 Forbidden: Editing folder access is not permitted for this workflow.');
  }

  const targetUserId = String(payload?.user_id || '').trim();
  const folderId = String(payload?.folder_id || '').trim();
  assertTargetUserInScope(targetUserId, scope);

  if (!folderId) {
    throw new Error('folder_id is required.');
  }

  const folders = await evaluateScopedFoldersForUser(context, params, scope, targetUserId, {
    targetFolderId: folderId
  });
  const targetFolder = folders.find((f) => f.folder_id === folderId);
  if (!targetFolder) {
    throw new Error(`403 Forbidden: Folder "${folderId}" is outside the admin's Scope Group folder hierarchy.`);
  }

  if (targetFolder.inherits) {
    throw new Error(
      `400 Bad Request: Folder "${targetFolder.folder_name}" inherits access from a parent folder and cannot be modified directly.`
    );
  }

  if (!targetFolder.direct_access?.access_id) {
    throw new Error(`User ${targetUserId} does not have a direct access grant on folder "${targetFolder.folder_name}".`);
  }

  // Intentional design: delegated user-management admins may revoke any direct folder grant
  // (including 'edit') for an in-scope user on an in-scope folder, even if the admin's
  // Scope Groups only hold 'view' on that folder (privileged users are already excluded by scope).
  await context.sdk.ok(
    context.sdk.delete_content_metadata_access(targetFolder.direct_access.access_id)
  );

  return {
    success: true,
    user_id: targetUserId,
    folder_id: folderId,
    message: `Revoked direct access on folder "${targetFolder.folder_name}" for user ${targetUserId}.`
  };
}

// --- Hoisted Pure Helpers ---

export interface EvaluateScopedFoldersOptions {
  targetFolderId?: string;
  search?: string;
  parentId?: string;
  maxResults?: number;
}

export async function evaluateScopedFoldersForUser(
  context: WorkflowContext,
  params: NormalizedUserManagementParameters,
  scope: ResolvedScopeContext,
  targetUserId: string,
  options: EvaluateScopedFoldersOptions = {}
): Promise<ScopedFolderAccessItem[]> {
  const sdk = context.sdk;
  if (typeof sdk.all_folders !== 'function') {
    return [];
  }

  const [allFolders, targetUser, allGroups] = await Promise.all([
    sdk.ok(sdk.all_folders('id,name,parent_id,content_metadata_id,is_personal,is_personal_descendant')),
    sdk.ok(sdk.user(targetUserId, 'id,group_ids')),
    !scope.groupNameMap && typeof sdk.all_groups === 'function'
      ? sdk.ok(sdk.all_groups({ fields: 'id,name' }))
      : Promise.resolve([])
  ]);

  const userGroupIds = new Set<string>((targetUser?.group_ids || []).map((g: any) => String(g)));
  const groupNameMap = new Map<string, string>(scope.groupNameMap || []);
  for (const g of allGroups || []) {
    groupNameMap.set(String(g.id), g.name || `Group ${g.id}`);
  }
  for (const mg of scope.manageableGroups) {
    groupNameMap.set(mg.id, mg.name);
  }

  const nonPersonalFolders = (allFolders || []).filter(
    (f: any) => !f.is_personal && !f.is_personal_descendant && f.content_metadata_id
  );

  const folderById = new Map<string, any>();
  const childrenByParentId = new Map<string, string[]>();
  for (const f of nonPersonalFolders) {
    const fid = String(f.id);
    folderById.set(fid, f);
    if (f.parent_id !== undefined && f.parent_id !== null) {
      const pid = String(f.parent_id);
      if (!childrenByParentId.has(pid)) {
        childrenByParentId.set(pid, []);
      }
      childrenByParentId.get(pid)!.push(fid);
    }
  }

  const isUnrestrictedScope =
    scope.limitation.mode === 'none' || scope.limitation.mode === 'exclude_privileged';

  const { foldersToFetch, matchingCandidateIdSet } = selectFoldersForMetadataFetch(
    nonPersonalFolders,
    folderById,
    childrenByParentId,
    options,
    isUnrestrictedScope
  );

  // Phase 1: Fetch `inherits` flag (using all_content_metadatas in bulk when available)
  const metaByFolderId = new Map<string, { inherits: boolean; accesses: any[] }>();
  await populateFolderInheritsFlags(sdk, foldersToFetch, childrenByParentId, metaByFolderId, options);

  // Phase 2: Only fetch `all_content_metadata_accesses` for `inherits === false` folders,
  // stopping early once `maxResults` matching scoped folders are discovered.
  const customAccessFolders = foldersToFetch.filter((f: any) => !metaByFolderId.get(String(f.id))?.inherits);
  const scopedPermissionByFolderId = new Map<string, 'view' | 'edit'>();

  if (isUnrestrictedScope) {
    await runWithConcurrency(customAccessFolders, FOLDER_METADATA_CONCURRENCY, async (f: any) => {
      const fid = String(f.id);
      const accesses = await fetchContentMetadataAccesses(sdk, String(f.content_metadata_id));
      const existing = metaByFolderId.get(fid) || { inherits: false, accesses: [] };
      existing.accesses = accesses;
      metaByFolderId.set(fid, existing);
    });
    for (const f of foldersToFetch) {
      scopedPermissionByFolderId.set(String(f.id), 'edit');
    }
  } else {
    const maxResults = options.maxResults && options.maxResults > 0 ? options.maxResults : Infinity;
    const batchSize = FOLDER_METADATA_CONCURRENCY;
    for (let i = 0; i < customAccessFolders.length; i += batchSize) {
      const batch = customAccessFolders.slice(i, i + batchSize);
      await Promise.all(
        batch.map(async (f: any) => {
          const fid = String(f.id);
          const accesses = await fetchContentMetadataAccesses(sdk, String(f.content_metadata_id));
          const existing = metaByFolderId.get(fid) || { inherits: false, accesses: [] };
          existing.accesses = accesses;
          metaByFolderId.set(fid, existing);

          const scopePerm = computeHighestScopeGroupPermission(accesses, scope.manageableGroupIdsSet);
          if (scopePerm) {
            scopedPermissionByFolderId.set(fid, scopePerm);
          }
        })
      );

      propagateScopeToInheritingDescendants(
        scopedPermissionByFolderId,
        childrenByParentId,
        metaByFolderId
      );

      if (Number.isFinite(maxResults)) {
        let matchedCount = 0;
        for (const fid of scopedPermissionByFolderId.keys()) {
          if (!matchingCandidateIdSet || matchingCandidateIdSet.has(fid)) {
            matchedCount++;
            if (matchedCount >= maxResults) break;
          }
        }
        if (matchedCount >= maxResults) {
          break;
        }
      }
    }
  }

  const results: ScopedFolderAccessItem[] = [];

  for (const f of nonPersonalFolders) {
    const fid = String(f.id);
    if (!scopedPermissionByFolderId.has(fid)) continue;

    const maxPerm = scopedPermissionByFolderId.get(fid) || null;
    const meta = metaByFolderId.get(fid) || { inherits: false, accesses: [] };
    const effectiveAccesses = resolveEffectiveAccessListForFolder(
      fid,
      folderById,
      metaByFolderId
    );

    let directAccess: { access_id: string; permission_type: 'view' | 'edit' } | null = null;
    const groupAccesses: Array<{
      group_id: string;
      group_name: string;
      permission_type: 'view' | 'edit';
    }> = [];

    for (const acc of meta.accesses) {
      const perm = normalizePerm(acc.permission_type);
      if (!perm) continue;
      if (acc.user_id !== undefined && acc.user_id !== null && String(acc.user_id) === targetUserId) {
        directAccess = {
          access_id: String(acc.id),
          permission_type: perm
        };
      }
    }

    for (const acc of effectiveAccesses) {
      const perm = normalizePerm(acc.permission_type);
      if (!perm) continue;
      if (acc.group_id !== undefined && acc.group_id !== null) {
        const gid = String(acc.group_id);
        if (userGroupIds.has(gid)) {
          groupAccesses.push({
            group_id: gid,
            group_name: groupNameMap.get(gid) || `Group ${gid}`,
            permission_type: perm
          });
        }
      }
    }

    let effectivePermission: 'view' | 'edit' | null = directAccess?.permission_type || null;
    for (const ga of groupAccesses) {
      effectivePermission = mergeHigherPermission(effectivePermission, ga.permission_type);
    }

    // If folder inherits, check if target user has direct access on the ancestor folder
    if (meta.inherits && !effectivePermission) {
      for (const acc of effectiveAccesses) {
        const perm = normalizePerm(acc.permission_type);
        if (perm && acc.user_id !== undefined && String(acc.user_id) === targetUserId) {
          effectivePermission = mergeHigherPermission(effectivePermission, perm);
        }
      }
    }

    results.push({
      folder_id: fid,
      folder_name: f.name || `Folder ${fid}`,
      parent_id: f.parent_id !== undefined && f.parent_id !== null ? String(f.parent_id) : null,
      content_metadata_id: String(f.content_metadata_id),
      inherits: meta.inherits,
      max_grantable_permission: maxPerm,
      editable: Boolean(params.folder_access.allow_edit && !meta.inherits && maxPerm),
      direct_access: directAccess,
      group_accesses: groupAccesses,
      effective_permission: effectivePermission
    });
  }

  return results;
}

function computeHighestScopeGroupPermission(
  accesses: any[],
  manageableGroupIdsSet: Set<string>
): 'view' | 'edit' | null {
  let highest: 'view' | 'edit' | null = null;
  for (const acc of accesses || []) {
    if (acc.group_id !== undefined && acc.group_id !== null) {
      const gid = String(acc.group_id);
      if (manageableGroupIdsSet.has(gid)) {
        const perm = normalizePerm(acc.permission_type);
        highest = mergeHigherPermission(highest, perm);
      }
    }
  }
  return highest;
}

function resolveEffectiveAccessListForFolder(
  folderId: string,
  folderById: Map<string, any>,
  metaByFolderId: Map<string, { inherits: boolean; accesses: any[] }>
): any[] {
  const visited = new Set<string>();
  let currId: string | null = folderId;

  while (currId && !visited.has(currId)) {
    visited.add(currId);
    const meta = metaByFolderId.get(currId);
    if (!meta) break;
    if (!meta.inherits || meta.accesses.length > 0) {
      return meta.accesses;
    }
    const folder = folderById.get(currId);
    currId = folder?.parent_id ? String(folder.parent_id) : null;
  }

  return metaByFolderId.get(folderId)?.accesses || [];
}

function normalizePerm(raw: any): 'view' | 'edit' | null {
  const str = String(raw || '').trim().toLowerCase();
  if (str === 'edit') return 'edit';
  if (str === 'view') return 'view';
  return null;
}

function mergeHigherPermission(
  a: 'view' | 'edit' | null,
  b: 'view' | 'edit' | null
): 'view' | 'edit' | null {
  if (a === 'edit' || b === 'edit') return 'edit';
  if (a === 'view' || b === 'view') return 'view';
  return null;
}

async function fetchContentMetadataInherits(sdk: any, cmId: string): Promise<boolean> {
  if (typeof sdk.content_metadata !== 'function') {
    return false;
  }
  try {
    const cm = await sdk.ok(sdk.content_metadata(cmId, 'id,inherits'));
    return Boolean(cm?.inherits);
  } catch {
    return false;
  }
}

async function fetchContentMetadataAccesses(sdk: any, cmId: string): Promise<any[]> {
  if (typeof sdk.all_content_metadata_accesses !== 'function') {
    return [];
  }
  try {
    const accesses = await sdk.ok(
      sdk.all_content_metadata_accesses(cmId, 'id,content_metadata_id,permission_type,user_id,group_id')
    );
    return accesses || [];
  } catch {
    return [];
  }
}

async function runWithConcurrency<T>(
  items: T[],
  concurrency: number,
  workerFn: (item: T) => Promise<void>
): Promise<void> {
  if (items.length === 0) return;
  let index = 0;
  const workerCount = Math.min(Math.max(1, concurrency), items.length);
  const workers = Array.from({ length: workerCount }, async () => {
    while (index < items.length) {
      const current = items[index++];
      await workerFn(current);
    }
  });
  await Promise.all(workers);
}

function collectAncestorFolderIds(seedIds: string[], folderById: Map<string, any>): Set<string> {
  const needed = new Set<string>();
  const queue = [...seedIds];
  while (queue.length > 0) {
    const fid = queue.shift()!;
    if (needed.has(fid)) continue;
    const folder = folderById.get(fid);
    if (!folder) continue;
    needed.add(fid);
    if (folder.parent_id !== undefined && folder.parent_id !== null) {
      const pid = String(folder.parent_id);
      if (!needed.has(pid)) {
        queue.push(pid);
      }
    }
  }
  return needed;
}

function collectSubtreeFolderIds(rootId: string, childrenByParentId: Map<string, string[]>): Set<string> {
  const subtree = new Set<string>();
  const queue = [...(childrenByParentId.get(rootId) || [])];
  while (queue.length > 0) {
    const fid = queue.shift()!;
    if (subtree.has(fid)) continue;
    subtree.add(fid);
    for (const childId of childrenByParentId.get(fid) || []) {
      if (!subtree.has(childId)) {
        queue.push(childId);
      }
    }
  }
  return subtree;
}

async function populateFolderInheritsFlags(
  sdk: any,
  foldersToFetch: any[],
  childrenByParentId: Map<string, string[]>,
  metaByFolderId: Map<string, { inherits: boolean; accesses: any[] }>,
  options: EvaluateScopedFoldersOptions
): Promise<void> {
  const targetIdSet = new Set<string>(foldersToFetch.map((f: any) => String(f.id)));
  const parentFoldersToBulkFetch =
    !options.targetFolderId && typeof sdk.all_content_metadatas === 'function' && foldersToFetch.length > 10
      ? foldersToFetch.filter((f: any) => (childrenByParentId.get(String(f.id)) || []).length > 0)
      : [];

  if (parentFoldersToBulkFetch.length > 0) {
    await runWithConcurrency(parentFoldersToBulkFetch, FOLDER_METADATA_CONCURRENCY, async (parent: any) => {
      try {
        const children = await sdk.ok(
          sdk.all_content_metadatas(String(parent.content_metadata_id), 'id,folder_id,inherits')
        );
        for (const cm of children || []) {
          if (cm?.folder_id !== undefined && cm?.folder_id !== null) {
            const fid = String(cm.folder_id);
            if (targetIdSet.has(fid)) {
              metaByFolderId.set(fid, { inherits: Boolean(cm.inherits), accesses: [] });
            }
          }
        }
      } catch {
        // Fallback to per-folder lookup below
      }
    });
  }

  const remaining = foldersToFetch.filter((f: any) => !metaByFolderId.has(String(f.id)));
  await runWithConcurrency(remaining, FOLDER_METADATA_CONCURRENCY, async (f: any) => {
    const fid = String(f.id);
    const inherits = await fetchContentMetadataInherits(sdk, String(f.content_metadata_id));
    metaByFolderId.set(fid, { inherits, accesses: [] });
  });
}

function propagateScopeToInheritingDescendants(
  scopedPermissionByFolderId: Map<string, 'view' | 'edit'>,
  childrenByParentId: Map<string, string[]>,
  metaByFolderId: Map<string, { inherits: boolean; accesses: any[] }>
): void {
  const queue = Array.from(scopedPermissionByFolderId.keys());
  const visited = new Set<string>(queue);

  while (queue.length > 0) {
    const currentId = queue.shift()!;
    const parentPerm = scopedPermissionByFolderId.get(currentId)!;
    const children = childrenByParentId.get(currentId) || [];

    for (const childId of children) {
      const childMeta = metaByFolderId.get(childId);
      if (!childMeta?.inherits) {
        continue;
      }

      const existingCap = scopedPermissionByFolderId.get(childId);
      const mergedCap = mergeHigherPermission(existingCap || null, parentPerm);
      if (mergedCap) {
        scopedPermissionByFolderId.set(childId, mergedCap);
      }

      if (!visited.has(childId)) {
        visited.add(childId);
        queue.push(childId);
      }
    }
  }
}

function selectFoldersForMetadataFetch(
  nonPersonalFolders: any[],
  folderById: Map<string, any>,
  childrenByParentId: Map<string, string[]>,
  options: EvaluateScopedFoldersOptions,
  isUnrestrictedScope: boolean
): { foldersToFetch: any[]; matchingCandidateIdSet: Set<string> | null } {
  if (options.targetFolderId) {
    const needed = collectAncestorFolderIds([options.targetFolderId], folderById);
    return {
      foldersToFetch: nonPersonalFolders.filter((f: any) => needed.has(String(f.id))),
      matchingCandidateIdSet: new Set([options.targetFolderId])
    };
  }

  const searchLower = options.search ? options.search.toLowerCase() : '';
  const parentId = options.parentId || '';
  if (!searchLower && !parentId) {
    if (isUnrestrictedScope && options.maxResults && options.maxResults > 0) {
      const slicedIds = nonPersonalFolders.slice(0, options.maxResults).map((f: any) => String(f.id));
      const needed = collectAncestorFolderIds(slicedIds, folderById);
      return {
        foldersToFetch: nonPersonalFolders.filter((f: any) => needed.has(String(f.id))),
        matchingCandidateIdSet: new Set(slicedIds)
      };
    }
    return { foldersToFetch: nonPersonalFolders, matchingCandidateIdSet: null };
  }

  let candidateIds: string[];
  if (parentId) {
    if (searchLower) {
      const subtreeIds = collectSubtreeFolderIds(parentId, childrenByParentId);
      candidateIds = Array.from(subtreeIds).filter((fid) => {
        const f = folderById.get(fid);
        const name = String(f?.name || '').toLowerCase();
        return name.includes(searchLower) || fid.toLowerCase().includes(searchLower);
      });
    } else {
      candidateIds = childrenByParentId.get(parentId) || [];
    }
  } else {
    candidateIds = nonPersonalFolders
      .filter((f: any) => {
        const fid = String(f.id);
        const name = String(f.name || '').toLowerCase();
        return name.includes(searchLower) || fid.toLowerCase().includes(searchLower);
      })
      .map((f: any) => String(f.id));
  }

  const effectiveCandidateIds =
    isUnrestrictedScope && options.maxResults && options.maxResults > 0
      ? candidateIds.slice(0, options.maxResults)
      : candidateIds;

  const needed = collectAncestorFolderIds(effectiveCandidateIds, folderById);
  return {
    foldersToFetch: nonPersonalFolders.filter((f: any) => needed.has(String(f.id))),
    matchingCandidateIdSet: new Set(effectiveCandidateIds)
  };
}

function filterScopedFolders(
  scopedFolders: ScopedFolderAccessItem[],
  search: string,
  parentId: string | null
): ScopedFolderAccessItem[] {
  const searchLower = search.toLowerCase();
  if (!parentId && !searchLower) {
    return scopedFolders;
  }

  if (parentId && !searchLower) {
    return scopedFolders.filter((f) => f.parent_id === parentId);
  }

  let allowedIds: Set<string> | null = null;
  if (parentId) {
    const childrenByParent = new Map<string, string[]>();
    for (const f of scopedFolders) {
      if (f.parent_id) {
        if (!childrenByParent.has(f.parent_id)) {
          childrenByParent.set(f.parent_id, []);
        }
        childrenByParent.get(f.parent_id)!.push(f.folder_id);
      }
    }
    allowedIds = collectSubtreeFolderIds(parentId, childrenByParent);
  }

  return scopedFolders.filter((f) => {
    if (allowedIds && !allowedIds.has(f.folder_id)) {
      return false;
    }
    if (!searchLower) {
      return true;
    }
    return (
      f.folder_name.toLowerCase().includes(searchLower) ||
      f.folder_id.toLowerCase().includes(searchLower)
    );
  });
}

function buildParentFolderOptions(
  scopedFolders: ScopedFolderAccessItem[],
  selectedParentId: string | null
): Array<{ id: string; name: string; parent_id: string | null }> {
  const parentIdsWithChildren = new Set<string>();
  for (const f of scopedFolders) {
    if (f.parent_id) {
      parentIdsWithChildren.add(f.parent_id);
    }
  }
  return scopedFolders
    .filter((f) => parentIdsWithChildren.has(f.folder_id) || f.folder_id === selectedParentId)
    .map((f) => ({
      id: f.folder_id,
      name: f.folder_name,
      parent_id: f.parent_id
    }));
}
