import {
  filterCandidateUsersByLimitation,
  resolveSingleUsersLimitation,
  resolveUserIdLimitation
} from '../../../../auth_utils';
import {
  mutateGroupOwnerSpecifier,
  resolveAllGroupsOwnershipMap,
  resolveOwnedGroupHierarchy
} from '../../../../group_ownership';
import {
  ensureInviteAttribute,
  findInviteAttribute,
  isValidLookerId,
  parseGroupInvites,
  pruneExpiredInvitesBounded,
  resolveScopeGroupUsageByGroupId,
  writeGroupInvitesValue
} from '../invites';
import {
  NormalizedGroupOwnersParameters,
  ResolvedGroupOwnersContext,
  WorkflowContext
} from '../types';

export async function resolveGroupOwnersContext(
  context: WorkflowContext,
  params: NormalizedGroupOwnersParameters,
  options: { singleUserTargetIds?: string[] } = {}
): Promise<ResolvedGroupOwnersContext> {
  const [limitation, hierarchy] = await Promise.all([
    resolveLimitationForGroupOwners(context, params, options.singleUserTargetIds),
    resolveOwnedGroupHierarchy(
      context.sdk,
      context.userId,
      params.ownership_attribute_name,
      params.include_subgroups
    )
  ]);

  return {
    limitation,
    ownershipAttributeName: params.ownership_attribute_name,
    attributeExists: hierarchy.attributeExists,
    includeSubgroups: params.include_subgroups,
    directOwnedGroupIds: hierarchy.directOwnedGroupIds,
    allManageableGroupIdsSet: hierarchy.allManageableGroupIdsSet,
    ownedGroupsById: hierarchy.ownedGroupsById,
    rootOwnedGroups: hierarchy.rootOwnedGroups
  };
}

export async function listOwnedGroupsAction(
  context: WorkflowContext,
  params: NormalizedGroupOwnersParameters,
  ownedContext: ResolvedGroupOwnersContext
): Promise<any> {
  const rolesMap = await fetchRolesNameMap(context.sdk);
  const enrichNode = (node: any): any => ({
    ...node,
    roles: (node.role_ids || []).map((rid: string) => ({
      id: rid,
      name: rolesMap.get(rid) || `Role ${rid}`
    })),
    subgroups: (node.subgroups || []).map(enrichNode)
  });

  const pendingInvitesCount = await countPendingInvitesForUser(
    context.sdk,
    context.userId,
    params
  );

  return {
    ownership_attribute_name: ownedContext.ownershipAttributeName,
    attribute_exists: ownedContext.attributeExists,
    include_subgroups: ownedContext.includeSubgroups,
    invitee_approval: params.invitee_approval,
    invite_attribute_name: params.invite_attribute_name,
    invite_expiration_hours: params.invite_expiration_hours,
    pending_invites_count: pendingInvitesCount,
    capabilities: params,
    direct_owned_count: ownedContext.directOwnedGroupIds.length,
    total_manageable_count: ownedContext.allManageableGroupIdsSet.size,
    groups: ownedContext.rootOwnedGroups.map(enrichNode)
  };
}

const DEFAULT_USER_SEARCH_LIMIT = 25;
const MAX_USER_SEARCH_LIMIT = 50;
const CANDIDATE_USER_FIELDS =
  'id,first_name,last_name,display_name,email,is_disabled,is_service_account,role_ids,group_ids';

export async function searchCandidateUsersAction(
  context: WorkflowContext,
  params: NormalizedGroupOwnersParameters,
  ownedContext: ResolvedGroupOwnersContext,
  payload: any
): Promise<any> {
  const groupId = String(payload?.group_id || '').trim();
  assertGroupIsManageable(groupId, ownedContext);

  const search = String(payload?.search || '').trim();
  const excludeMembers = payload?.exclude_members !== false;
  const rawLimit = Number.parseInt(String(payload?.limit ?? DEFAULT_USER_SEARCH_LIMIT), 10);
  const limit =
    Number.isFinite(rawLimit) && rawLimit > 0
      ? Math.min(rawLimit, MAX_USER_SEARCH_LIMIT)
      : DEFAULT_USER_SEARCH_LIMIT;

  const currentMemberIds = new Set<string>();
  if (excludeMembers && typeof context.sdk.all_group_users === 'function') {
    const groupUsers = await context.sdk.ok(
      context.sdk.all_group_users({ group_id: groupId, fields: 'id' })
    );
    for (const m of groupUsers || []) {
      if (m?.id !== undefined && m?.id !== null) {
        currentMemberIds.add(String(m.id));
      }
    }
  }

  const { users, hasMore } = await fetchBoundedCandidateUsers(
    context,
    params,
    search,
    limit,
    excludeMembers ? currentMemberIds : undefined
  );

  return {
    group_id: groupId,
    users,
    has_more: hasMore,
    limit
  };
}

export async function getOwnedGroupDetailsAction(
  context: WorkflowContext,
  params: NormalizedGroupOwnersParameters,
  ownedContext: ResolvedGroupOwnersContext,
  payload: any
): Promise<any> {
  const groupId = String(payload?.group_id || '').trim();
  assertGroupIsManageable(groupId, ownedContext);

  const sdk = context.sdk;
  const node = ownedContext.ownedGroupsById.get(groupId)!;

  const [groupUsers, allGroups, ownershipData] = await Promise.all([
    typeof sdk.all_group_users === 'function'
      ? sdk.ok(sdk.all_group_users({ group_id: groupId, fields: 'id,first_name,last_name,display_name,email,is_disabled' }))
      : Promise.resolve([]),
    typeof sdk.all_groups === 'function'
      ? sdk.ok(sdk.all_groups({ fields: 'id,name,user_count' }))
      : Promise.resolve([]),
    resolveAllGroupsOwnershipMap(sdk, params.ownership_attribute_name)
  ]);

  const currentMembers = (groupUsers || []).map(formatBasicUser);
  const currentMemberIds = new Set<string>(currentMembers.map((m: any) => m.id));

  const [eligibleResult, addableResult] = await Promise.all([
    fetchBoundedCandidateUsers(context, params, '', DEFAULT_USER_SEARCH_LIMIT),
    fetchBoundedCandidateUsers(context, params, '', DEFAULT_USER_SEARCH_LIMIT, currentMemberIds)
  ]);

  const eligibleUsers = eligibleResult.users;
  const addableUsers = addableResult.users;

  const currentSubgroups = node.subgroups || [];
  const currentSubgroupIds = new Set<string>(currentSubgroups.map((sg) => sg.id));

  // Determine which existing groups can be added as a child subgroup without creating a cycle
  const candidateGroupIdsSet = resolveCandidateGroupIdsSet(ownedContext);
  const ancestorIds = await resolveAncestorGroupIds(sdk, groupId);
  const candidateGroups = (allGroups || [])
    .filter(
      (g: any) =>
        candidateGroupIdsSet.has(String(g.id)) &&
        g.name !== 'All Users'
    )
    .map((g: any) => ({
      id: String(g.id),
      name: g.name || `Group ${g.id}`
    }));

  const addableChildGroups = (allGroups || [])
    .map((g: any) => ({
      id: String(g.id),
      name: g.name || `Group ${g.id}`,
      user_count: typeof g.user_count === 'number' ? g.user_count : 0
    }))
    .filter(
      (g: any) =>
        candidateGroupIdsSet.has(g.id) &&
        (!ownedContext.includeSubgroups || ownedContext.allManageableGroupIdsSet.has(g.id)) &&
        g.id !== groupId &&
        !currentSubgroupIds.has(g.id) &&
        !ancestorIds.has(g.id) &&
        g.name !== 'All Users'
    );

  const latestOwnRecord = ownershipData.ownershipByGroupId.get(groupId);
  const owners = latestOwnRecord ? latestOwnRecord.owners : node.owners;

  const userById = new Map<string, any>([
    ...currentMembers.map((u: any) => [u.id, u] as [string, any]),
    ...eligibleUsers.map((u: any) => [u.id, u] as [string, any])
  ]);
  const pendingInvites = await fetchPendingInvitesForGroup(sdk, groupId, params, userById);

  return {
    group: {
      id: node.id,
      name: node.name,
      is_direct_owner: node.is_direct_owner,
      depth: node.depth,
      parent_group_ids: node.parent_group_ids,
      owners,
      owner_count: owners.length
    },
    members: currentMembers,
    pending_invites: pendingInvites,
    subgroups: currentSubgroups.map((sg) => ({
      id: sg.id,
      name: sg.name,
      user_count: sg.user_count,
      owner_count: sg.owner_count,
      depth: sg.depth
    })),
    eligible_users: eligibleUsers,
    eligible_users_has_more: eligibleResult.hasMore,
    addable_users: addableUsers,
    addable_users_has_more: addableResult.hasMore,
    candidate_groups: candidateGroups,
    addable_child_groups: addableChildGroups,
    capabilities: params
  };
}

export async function addUserToOwnedGroupAction(
  context: WorkflowContext,
  params: NormalizedGroupOwnersParameters,
  ownedContext: ResolvedGroupOwnersContext,
  payload: any
): Promise<any> {
  if (!params.memberships.allow_add_users) {
    throw new Error('403 Forbidden: Adding users to groups is not permitted for this workflow.');
  }

  const groupId = String(payload?.group_id || '').trim();
  const targetUserId = String(payload?.user_id || '').trim();
  assertGroupIsManageable(groupId, ownedContext);
  assertUserAllowedByLimitation(targetUserId, ownedContext);

  if (params.invitee_approval === 'auto') {
    await context.sdk.ok(context.sdk.add_group_user(groupId, { user_id: targetUserId }));
    return {
      success: true,
      pending_invite: false,
      group_id: groupId,
      user_id: targetUserId,
      message: `Added user ${targetUserId} to group ${groupId}.`
    };
  }

  const nowMs = Date.now();
  const expirationMs = params.invite_expiration_hours * 60 * 60 * 1000;
  const inviteAttr = await ensureInviteAttribute(context.sdk, params.invite_attribute_name);
  const groupValues = await context.sdk.ok(context.sdk.all_user_attribute_group_values(inviteAttr.id, 'group_id,value'));

  // Prune up to 10 groups with expired invites before writing a new invite
  const valueByGroupId = await pruneExpiredInvitesBounded(
    context.sdk,
    String(inviteAttr.id),
    groupValues || [],
    nowMs,
    expirationMs,
    10
  );

  const currentRaw = valueByGroupId.get(groupId) || '';
  const { active } = parseGroupInvites(currentRaw, nowMs, expirationMs);
  const expiresAtMs = nowMs + expirationMs;
  const nextInvites = active
    .filter((inv) => inv.userId !== targetUserId)
    .concat([{ userId: targetUserId, invitedAtMs: nowMs, expiresAtMs }]);

  await writeGroupInvitesValue(context.sdk, groupId, String(inviteAttr.id), nextInvites);

  return {
    success: true,
    pending_invite: true,
    group_id: groupId,
    user_id: targetUserId,
    expires_at: new Date(expiresAtMs).toISOString(),
    invite_subroute: 'invites',
    message: `Sent group membership invite to user ${targetUserId} for group ${groupId}. Share the Pending Invites page so they can approve it.`
  };
}

export async function cancelGroupInviteAction(
  context: WorkflowContext,
  params: NormalizedGroupOwnersParameters,
  ownedContext: ResolvedGroupOwnersContext,
  payload: any
): Promise<any> {
  if (!params.memberships.allow_add_users) {
    throw new Error('403 Forbidden: Managing group invites is not permitted for this workflow.');
  }

  const groupId = String(payload?.group_id || '').trim();
  const targetUserId = String(payload?.user_id || '').trim();
  assertGroupIsManageable(groupId, ownedContext);
  if (!targetUserId) {
    throw new Error('400 Bad Request: user_id is required.');
  }

  const inviteAttr = await findInviteAttribute(context.sdk, params.invite_attribute_name);
  if (!inviteAttr) {
    return { success: true, group_id: groupId, user_id: targetUserId, message: 'No pending invite found.' };
  }

  const nowMs = Date.now();
  const expirationMs = params.invite_expiration_hours * 60 * 60 * 1000;
  const groupValues = await context.sdk.ok(context.sdk.all_user_attribute_group_values(inviteAttr.id, 'group_id,value'));
  const entry = (groupValues || []).find((gv: any) => String(gv?.group_id || '').trim() === groupId);
  const { active } = parseGroupInvites(entry?.value || '', nowMs, expirationMs);
  const nextInvites = active.filter((inv) => inv.userId !== targetUserId);
  await writeGroupInvitesValue(context.sdk, groupId, String(inviteAttr.id), nextInvites);

  return {
    success: true,
    group_id: groupId,
    user_id: targetUserId,
    message: `Cancelled pending invite for user ${targetUserId} on group ${groupId}.`
  };
}

export async function listMyInvitesAction(
  context: WorkflowContext,
  params: NormalizedGroupOwnersParameters
): Promise<any> {
  const sdk = context.sdk;
  const userId = String(context.userId || '').trim();
  if (params.invitee_approval !== 'direct') {
    return {
      invites: [],
      invitee_approval: params.invitee_approval
    };
  }

  const inviteAttr = await findInviteAttribute(sdk, params.invite_attribute_name);
  if (!inviteAttr) {
    return {
      invites: [],
      invitee_approval: params.invitee_approval
    };
  }

  const nowMs = Date.now();
  const expirationMs = params.invite_expiration_hours * 60 * 60 * 1000;
  const groupValues = await sdk.ok(sdk.all_user_attribute_group_values(inviteAttr.id, 'group_id,value'));

  const matchingEntries: Array<{ groupId: string; invitedAtMs: number; expiresAtMs: number }> = [];
  for (const gv of groupValues || []) {
    const gid = String(gv?.group_id || '').trim();
    if (!gid) continue;
    const { active } = parseGroupInvites(gv?.value || '', nowMs, expirationMs);
    const mine = active.find((inv) => inv.userId === userId);
    if (mine) {
      matchingEntries.push({
        groupId: gid,
        invitedAtMs: mine.invitedAtMs,
        expiresAtMs: mine.expiresAtMs
      });
    }
  }

  if (matchingEntries.length === 0) {
    return {
      invites: [],
      invitee_approval: params.invitee_approval
    };
  }

  const [allGroups, rolesMap, hierarchyItems, scopeUsageByGroupId] = await Promise.all([
    typeof sdk.all_groups === 'function'
      ? sdk.ok(sdk.all_groups({ fields: 'id,name' }))
      : Promise.resolve([]),
    fetchRolesNameMap(sdk),
    typeof sdk.search_groups_with_hierarchy === 'function'
      ? sdk.ok(sdk.search_groups_with_hierarchy({ fields: 'id,name,role_ids' })).catch(() => [])
      : Promise.resolve([]),
    resolveScopeGroupUsageByGroupId(sdk, (context as any).instanceHost)
  ]);

  const groupNameById = new Map<string, string>();
  for (const g of allGroups || []) {
    groupNameById.set(String(g.id), g.name || `Group ${g.id}`);
  }
  const roleIdsByGroupId = new Map<string, string[]>();
  for (const h of hierarchyItems || []) {
    const hid = String(h?.id || '').trim();
    if (hid && Array.isArray(h.role_ids)) {
      roleIdsByGroupId.set(hid, h.role_ids.map((rid: any) => String(rid)));
    }
  }

  const invites = matchingEntries.map((entry) => {
    const roleIds = roleIdsByGroupId.get(entry.groupId) || [];
    return {
      group_id: entry.groupId,
      group_name: groupNameById.get(entry.groupId) || `Group ${entry.groupId}`,
      invited_at: new Date(entry.invitedAtMs).toISOString(),
      expires_at: new Date(entry.expiresAtMs).toISOString(),
      roles: roleIds.map((rid) => ({
        id: rid,
        name: rolesMap.get(rid) || `Role ${rid}`
      })),
      scope_usage: scopeUsageByGroupId.get(entry.groupId) || []
    };
  });

  return {
    invites,
    invitee_approval: params.invitee_approval
  };
}

export async function respondToInviteAction(
  context: WorkflowContext,
  params: NormalizedGroupOwnersParameters,
  payload: any
): Promise<any> {
  if (params.invitee_approval !== 'direct') {
    throw new Error('400 Bad Request: Invitee approval is not enabled for this workflow.');
  }

  const groupId = String(payload?.group_id || '').trim();
  const decision = String(payload?.decision || '').trim().toLowerCase();
  if (!groupId) {
    throw new Error('400 Bad Request: group_id is required.');
  }
  if (decision !== 'accept' && decision !== 'decline') {
    throw new Error('400 Bad Request: decision must be "accept" or "decline".');
  }

  const userId = String(context.userId || '').trim();
  const inviteAttr = await findInviteAttribute(context.sdk, params.invite_attribute_name);
  if (!inviteAttr) {
    throw new Error('404 Not Found: No pending invite found for this group.');
  }

  const nowMs = Date.now();
  const expirationMs = params.invite_expiration_hours * 60 * 60 * 1000;
  const groupValues = await context.sdk.ok(context.sdk.all_user_attribute_group_values(inviteAttr.id, 'group_id,value'));
  const entry = (groupValues || []).find((gv: any) => String(gv?.group_id || '').trim() === groupId);
  const { active } = parseGroupInvites(entry?.value || '', nowMs, expirationMs);
  const myInvite = active.find((inv) => inv.userId === userId);
  if (!myInvite) {
    throw new Error('404 Not Found: No active (non-expired) invite found for this user and group.');
  }

  if (decision === 'accept') {
    await context.sdk.ok(context.sdk.add_group_user(groupId, { user_id: userId }));
  }

  const remaining = active.filter((inv) => inv.userId !== userId);
  await writeGroupInvitesValue(context.sdk, groupId, String(inviteAttr.id), remaining);

  return {
    success: true,
    group_id: groupId,
    decision,
    message:
      decision === 'accept'
        ? `Accepted invite and joined group ${groupId}.`
        : `Declined invite for group ${groupId}.`
  };
}

export async function removeUserFromOwnedGroupAction(
  context: WorkflowContext,
  params: NormalizedGroupOwnersParameters,
  ownedContext: ResolvedGroupOwnersContext,
  payload: any
): Promise<any> {
  if (!params.memberships.allow_remove_users) {
    throw new Error('403 Forbidden: Removing users from groups is not permitted for this workflow.');
  }

  const groupId = String(payload?.group_id || '').trim();
  const targetUserId = String(payload?.user_id || '').trim();
  assertGroupIsManageable(groupId, ownedContext);
  assertUserAllowedByLimitation(targetUserId, ownedContext);

  await context.sdk.ok(context.sdk.delete_group_user(groupId, targetUserId));
  return {
    success: true,
    group_id: groupId,
    user_id: targetUserId,
    message: `Removed user ${targetUserId} from group ${groupId}.`
  };
}

export async function updateOwnedGroupOwnerAction(
  context: WorkflowContext,
  params: NormalizedGroupOwnersParameters,
  ownedContext: ResolvedGroupOwnersContext,
  payload: any
): Promise<any> {
  if (!params.memberships.allow_edit_owners) {
    throw new Error('403 Forbidden: Editing group owners is not permitted for this workflow.');
  }

  const groupId = String(payload?.group_id || '').trim();
  const rawOperation = String(payload?.operation || 'add').trim().toLowerCase();
  if (rawOperation !== 'add' && rawOperation !== 'remove') {
    throw new Error(`Invalid operation "${rawOperation}". Must be "add" or "remove".`);
  }
  const operation: 'add' | 'remove' = rawOperation;

  const rawOwnerType = String(payload?.owner_type || 'user').trim().toLowerCase();
  if (rawOwnerType !== 'user' && rawOwnerType !== 'group') {
    throw new Error(`Invalid owner_type "${rawOwnerType}". Must be "user" or "group".`);
  }
  const ownerType: 'user' | 'group' = rawOwnerType;

  const ownerId = String(payload?.owner_id || '').trim();

  assertGroupIsManageable(groupId, ownedContext);

  if (ownerType === 'user') {
    assertUserAllowedByLimitation(ownerId, ownedContext);
  } else {
    const candidateGroupIdsSet = resolveCandidateGroupIdsSet(ownedContext);
    if (candidateGroupIdsSet.size === 0) {
      throw new Error(
        `403 Forbidden: Group owner operations are not supported under user_id_limitation mode "${ownedContext.limitation.mode}".`
      );
    }
    if (!candidateGroupIdsSet.has(ownerId)) {
      throw new Error(
        `403 Forbidden: Group "${ownerId}" is outside the allowed scope groups.`
      );
    }
    if (operation === 'add' && ownedContext.limitation.active && typeof context.sdk.all_group_users === 'function') {
      const targetMembers = await context.sdk.ok(
        context.sdk.all_group_users({ group_id: ownerId, fields: 'id' })
      );
      const allowedSet = new Set<string>(ownedContext.limitation.userIds.map((id) => String(id)));
      for (const m of targetMembers || []) {
        const mid = String(m?.id || '').trim();
        if (mid && !allowedSet.has(mid)) {
          throw new Error(
            `403 Forbidden: Group "${ownerId}" contains user "${mid}" outside the allowed user_id_limitation (${ownedContext.limitation.mode}).`
          );
        }
      }
    }
  }

  const res = await mutateGroupOwnerSpecifier(
    context.sdk,
    groupId,
    params.ownership_attribute_name,
    operation,
    ownerType,
    ownerId
  );

  return {
    ...res,
    message: `${operation === 'add' ? 'Added' : 'Removed'} ${ownerType} owner ${ownerId} on group ${groupId}.`
  };
}

export async function addChildGroupAction(
  context: WorkflowContext,
  params: NormalizedGroupOwnersParameters,
  ownedContext: ResolvedGroupOwnersContext,
  payload: any
): Promise<any> {
  if (!params.memberships.allow_add_existing_groups) {
    throw new Error('403 Forbidden: Adding existing child groups is not permitted for this workflow.');
  }

  const parentGroupId = String(payload?.parent_group_id || payload?.group_id || '').trim();
  const childGroupId = String(payload?.child_group_id || '').trim();
  assertGroupIsManageable(parentGroupId, ownedContext);

  if (!childGroupId) {
    throw new Error('child_group_id is required.');
  }
  const candidateGroupIdsSet = resolveCandidateGroupIdsSet(ownedContext);
  if (candidateGroupIdsSet.size === 0) {
    throw new Error(
      `403 Forbidden: Adding existing child groups is not supported under user_id_limitation mode "${ownedContext.limitation.mode}".`
    );
  }
  if (!candidateGroupIdsSet.has(childGroupId)) {
    throw new Error(
      `403 Forbidden: Child group "${childGroupId}" is outside the allowed scope groups.`
    );
  }
  if (ownedContext.includeSubgroups) {
    assertGroupIsManageable(childGroupId, ownedContext);
  }

  if (parentGroupId === childGroupId) {
    throw new Error('400 Bad Request: A group cannot be added as a child of itself.');
  }

  const ancestors = await resolveAncestorGroupIds(context.sdk, parentGroupId);
  if (ancestors.has(childGroupId)) {
    throw new Error('400 Bad Request: Cannot add an ancestor group as a child subgroup (cycle detected).');
  }

  await context.sdk.ok(context.sdk.add_group_group(parentGroupId, { group_id: childGroupId }));
  return {
    success: true,
    parent_group_id: parentGroupId,
    child_group_id: childGroupId,
    message: `Added child group ${childGroupId} to parent group ${parentGroupId}.`
  };
}

export async function removeChildGroupAction(
  context: WorkflowContext,
  params: NormalizedGroupOwnersParameters,
  ownedContext: ResolvedGroupOwnersContext,
  payload: any
): Promise<any> {
  if (!params.memberships.allow_remove_child_groups) {
    throw new Error('403 Forbidden: Removing child groups is not permitted for this workflow.');
  }

  const parentGroupId = String(payload?.parent_group_id || payload?.group_id || '').trim();
  const childGroupId = String(payload?.child_group_id || '').trim();
  assertGroupIsManageable(parentGroupId, ownedContext);

  if (!childGroupId) {
    throw new Error('child_group_id is required.');
  }
  assertGroupIsManageable(childGroupId, ownedContext);

  await context.sdk.ok(context.sdk.delete_group_from_group(parentGroupId, childGroupId));
  return {
    success: true,
    parent_group_id: parentGroupId,
    child_group_id: childGroupId,
    message: `Removed child group ${childGroupId} from parent group ${parentGroupId}.`
  };
}

export async function createChildGroupAction(
  context: WorkflowContext,
  params: NormalizedGroupOwnersParameters,
  ownedContext: ResolvedGroupOwnersContext,
  payload: any
): Promise<any> {
  if (!params.memberships.allow_create_subgroups) {
    throw new Error('403 Forbidden: Creating new child subgroups is not permitted for this workflow.');
  }

  const parentGroupId = String(payload?.parent_group_id || payload?.group_id || '').trim();
  const groupName = String(payload?.group_name || '').trim();
  assertGroupIsManageable(parentGroupId, ownedContext);

  if (!groupName) {
    throw new Error('group_name is required.');
  }

  const created = await context.sdk.ok(context.sdk.create_group({ name: groupName }));
  const childGroupId = String(created.id);
  await context.sdk.ok(context.sdk.add_group_group(parentGroupId, { group_id: childGroupId }));

  return {
    success: true,
    parent_group_id: parentGroupId,
    group: {
      id: childGroupId,
      name: created.name || groupName
    },
    message: `Created subgroup "${groupName}" (ID: ${childGroupId}) under group ${parentGroupId}.`
  };
}

// --- Hoisted Pure Helpers ---

async function resolveLimitationForGroupOwners(
  context: WorkflowContext,
  params: NormalizedGroupOwnersParameters,
  singleUserTargetIds?: string[]
) {
  const limitationConfig = params.user_id_limitation;
  if (Array.isArray(singleUserTargetIds)) {
    return await resolveSingleUsersLimitation(
      context.sdk,
      context.userId,
      singleUserTargetIds,
      limitationConfig,
      'scope_groups_minus_privileged'
    );
  }
  if (context.helpers?.resolveUserIdLimitation) {
    return await context.helpers.resolveUserIdLimitation(
      limitationConfig,
      'scope_groups_minus_privileged'
    );
  }
  return await resolveUserIdLimitation(
    context.sdk,
    context.userId,
    limitationConfig,
    'scope_groups_minus_privileged'
  );
}

function resolveCandidateGroupIdsSet(ownedContext: ResolvedGroupOwnersContext): Set<string> {
  const mode = ownedContext.limitation.mode;
  if (mode === 'scope_groups') {
    return new Set<string>(
      (ownedContext.limitation.scopeGroupIds || []).map((id) => String(id))
    );
  }
  // 'self', 'exclude_privileged', 'scope_groups_minus_privileged', and 'none' do not support adding/enumerating candidate groups
  return new Set<string>();
}

function assertGroupIsManageable(
  groupId: string,
  ownedContext: ResolvedGroupOwnersContext
): void {
  const cleanId = String(groupId || '').trim();
  if (!cleanId) {
    throw new Error('group_id is required.');
  }
  if (!ownedContext.allManageableGroupIdsSet.has(cleanId)) {
    throw new Error(
      `403 Forbidden: Group "${cleanId}" is not in the invoking user's owned group hierarchy.`
    );
  }
}

function assertUserAllowedByLimitation(
  targetUserId: string,
  ownedContext: ResolvedGroupOwnersContext
): void {
  const cleanId = String(targetUserId || '').trim();
  if (!cleanId) {
    const err = new Error('user_id is required.') as Error & { status: number };
    err.status = 400;
    throw err;
  }
  if (!isValidLookerId(cleanId)) {
    const err = new Error(
      `Invalid user_id "${cleanId}": must be a positive numeric Looker user ID.`
    ) as Error & { status: number };
    err.status = 400;
    throw err;
  }
  if (ownedContext.limitation.active && !ownedContext.limitation.userIds.includes(cleanId)) {
    throw new Error(
      `403 Forbidden: User "${cleanId}" is outside the allowed user_id_limitation (${ownedContext.limitation.mode}).`
    );
  }
}

function filterUsersByLimitation(allUsers: any[], limitation: any): any[] {
  if (!limitation.active) {
    return allUsers;
  }
  const allowedSet = new Set<string>((limitation.userIds || []).map((id: any) => String(id)));
  return (allUsers || []).filter((u: any) => allowedSet.has(String(u.id)));
}

async function fetchBoundedCandidateUsers(
  context: WorkflowContext,
  params: NormalizedGroupOwnersParameters,
  search: string,
  limit: number,
  excludeUserIds?: Set<string>
): Promise<{ users: any[]; hasMore: boolean }> {
  const sdk = context.sdk;
  const trimmed = search.trim();
  const mode = params.user_id_limitation?.mode || 'scope_groups_minus_privileged';
  const excludesPrivileged =
    mode === 'scope_groups_minus_privileged' || mode === 'exclude_privileged';
  // Request extra headroom when client-side scope/member filtering is active
  const fetchLimit = Math.max(limit + 1, excludeUserIds ? limit + excludeUserIds.size + 1 : limit + 1, 50);

  let rawCandidates: any[] = [];
  const isNumericId = /^\d+$/.test(trimmed);

  if (isNumericId && typeof sdk.user === 'function') {
    try {
      const exactUser = await sdk.ok(sdk.user(trimmed, CANDIDATE_USER_FIELDS));
      if (exactUser && !exactUser.is_disabled) {
        rawCandidates = [exactUser];
      }
    } catch {
      rawCandidates = [];
    }
  } else if (trimmed && typeof sdk.search_users_names === 'function') {
    const cleanPattern = trimmed.replace(/[%_]/g, '').trim();
    if (cleanPattern) {
      rawCandidates = await sdk.ok(
        sdk.search_users_names({
          pattern: `%${cleanPattern}%`,
          is_disabled: false,
          limit: fetchLimit,
          fields: CANDIDATE_USER_FIELDS
        })
      );
    }
  } else if (!trimmed && typeof sdk.search_users === 'function') {
    rawCandidates = await sdk.ok(
      sdk.search_users({
        is_disabled: false,
        ...(excludesPrivileged ? { is_service_account: false } : {}),
        limit: fetchLimit,
        fields: CANDIDATE_USER_FIELDS
      })
    );
  } else if (typeof sdk.all_users === 'function') {
    const all = await sdk.ok(sdk.all_users({ fields: CANDIDATE_USER_FIELDS }));
    const lower = trimmed.toLowerCase();
    rawCandidates = (all || []).filter((u: any) => {
      if (u?.is_disabled) return false;
      if (!lower) return true;
      const name = String(
        u.display_name || `${u.first_name || ''} ${u.last_name || ''}`.trim() || ''
      ).toLowerCase();
      const email = String(u.email || '').toLowerCase();
      const id = String(u.id || '').toLowerCase();
      return name.includes(lower) || email.includes(lower) || id.includes(lower);
    });
  }

  const scopedCandidates = await filterCandidateUsersByLimitation(
    sdk,
    context.userId,
    rawCandidates || [],
    params.user_id_limitation,
    'scope_groups_minus_privileged'
  );

  const formatted = scopedCandidates
    .map(formatBasicUser)
    .filter((u: any) => !excludeUserIds || !excludeUserIds.has(u.id));

  const hasMore = formatted.length > limit || (rawCandidates || []).length >= fetchLimit;
  return {
    users: formatted.slice(0, limit),
    hasMore
  };
}

function formatBasicUser(u: any): any {
  const uid = String(u.id);
  return {
    id: uid,
    name:
      u.display_name ||
      `${u.first_name || ''} ${u.last_name || ''}`.trim() ||
      u.email ||
      `User ${uid}`,
    email: u.email || '',
    is_disabled: Boolean(u.is_disabled)
  };
}

async function resolveAncestorGroupIds(sdk: any, groupId: string): Promise<Set<string>> {
  const ancestors = new Set<string>();
  if (typeof sdk.search_groups_with_hierarchy !== 'function') {
    return ancestors;
  }
  try {
    const hierarchy = await sdk.ok(sdk.search_groups_with_hierarchy({ fields: 'id,parent_group_ids' }));
    const parentsByChildId = new Map<string, string[]>();
    for (const item of hierarchy || []) {
      const cid = String(item.id);
      const pids: string[] = Array.isArray(item.parent_group_ids)
        ? item.parent_group_ids.map((p: any) => String(p))
        : [];
      parentsByChildId.set(cid, pids);
    }

    const queue = [groupId];
    while (queue.length > 0) {
      const curr = queue.shift()!;
      const parents = parentsByChildId.get(curr) || [];
      for (const pid of parents) {
        if (!ancestors.has(pid)) {
          ancestors.add(pid);
          queue.push(pid);
        }
      }
    }
  } catch (err) {
    // Ignore
  }
  return ancestors;
}

async function fetchRolesNameMap(sdk: any): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  if (typeof sdk.all_roles !== 'function') return map;
  try {
    const roles = await sdk.ok(sdk.all_roles({ fields: 'id,name' }));
    for (const r of roles || []) {
      map.set(String(r.id), r.name || `Role ${r.id}`);
    }
  } catch (err) {
    // Ignore
  }
  return map;
}

async function countPendingInvitesForUser(
  sdk: any,
  userId: string,
  params: NormalizedGroupOwnersParameters
): Promise<number> {
  if (params.invitee_approval !== 'direct') {
    return 0;
  }
  const cleanUserId = String(userId || '').trim();
  if (!cleanUserId) {
    return 0;
  }
  try {
    const inviteAttr = await findInviteAttribute(sdk, params.invite_attribute_name);
    if (!inviteAttr) {
      return 0;
    }
    const nowMs = Date.now();
    const expirationMs = params.invite_expiration_hours * 60 * 60 * 1000;
    const groupValues = await sdk.ok(sdk.all_user_attribute_group_values(inviteAttr.id, 'group_id,value'));
    let count = 0;
    for (const gv of groupValues || []) {
      const { active } = parseGroupInvites(gv?.value || '', nowMs, expirationMs);
      if (active.some((inv) => inv.userId === cleanUserId)) {
        count++;
      }
    }
    return count;
  } catch (err) {
    return 0;
  }
}

async function fetchPendingInvitesForGroup(
  sdk: any,
  groupId: string,
  params: NormalizedGroupOwnersParameters,
  userById: Map<string, any>
): Promise<any[]> {
  if (params.invitee_approval !== 'direct') {
    return [];
  }
  try {
    const inviteAttr = await findInviteAttribute(sdk, params.invite_attribute_name);
    if (!inviteAttr) {
      return [];
    }
    const nowMs = Date.now();
    const expirationMs = params.invite_expiration_hours * 60 * 60 * 1000;
    const groupValues = await sdk.ok(sdk.all_user_attribute_group_values(inviteAttr.id, 'group_id,value'));
    const entry = (groupValues || []).find((gv: any) => String(gv?.group_id || '').trim() === groupId);
    const { active } = parseGroupInvites(entry?.value || '', nowMs, expirationMs);
    const missingUserIds = active
      .map((inv) => inv.userId)
      .filter((uid) => !userById.has(uid));
    if (missingUserIds.length > 0 && typeof sdk.user === 'function') {
      await Promise.all(
        missingUserIds.map(async (uid) => {
          try {
            const u = await sdk.ok(
              sdk.user(uid, 'id,first_name,last_name,display_name,email,is_disabled')
            );
            if (u) userById.set(uid, formatBasicUser(u));
          } catch {
            // Ignore missing user lookup
          }
        })
      );
    }
    return active.map((inv) => {
      const user = userById.get(inv.userId);
      return {
        user_id: inv.userId,
        name: user?.name || `User ${inv.userId}`,
        email: user?.email || '',
        invited_at: new Date(inv.invitedAtMs).toISOString(),
        expires_at: new Date(inv.expiresAtMs).toISOString()
      };
    });
  } catch (err) {
    return [];
  }
}
