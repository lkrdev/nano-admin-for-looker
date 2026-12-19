import { getWorkflows } from '../../../auth_utils';

export interface ParsedGroupInvite {
  userId: string;
  invitedAtMs: number;
  expiresAtMs: number;
}

export interface GroupScopeUsage {
  workflow_id: string;
  workflow_label: string;
  template: string;
  attribute_name: string;
}

const VALID_LOOKER_ID_REGEX = /^[1-9]\d{0,9}$/;
const MAX_GROUPS_TO_PRUNE_PER_WRITE = 10;

function createBadRequestError(message: string): Error & { status: number } {
  const err = new Error(message) as Error & { status: number };
  err.status = 400;
  return err;
}

export function isValidLookerId(value: unknown): value is string {
  return typeof value === 'string' && VALID_LOOKER_ID_REGEX.test(value);
}

/**
 * Parses a group invites attribute value in strict JSON array format:
 * `[{"u":"<user_id>","ts":<epoch_ms>}, ...]`.
 * Rejects legacy formats, malformed entries, future timestamps (`ts > nowMs`),
 * and expired invites (`nowMs > ts + expirationMs`).
 */
export function parseGroupInvites(
  rawValue: unknown,
  nowMs: number,
  expirationMs: number
): { active: ParsedGroupInvite[]; expiredCount: number } {
  const str = String(rawValue || '').trim();
  if (!str) {
    return { active: [], expiredCount: 0 };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(str);
  } catch {
    return { active: [], expiredCount: 1 };
  }

  if (!Array.isArray(parsed)) {
    return { active: [], expiredCount: 1 };
  }

  const byUserId = new Map<string, ParsedGroupInvite>();
  let expiredCount = 0;

  for (const entry of parsed) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      expiredCount++;
      continue;
    }
    const record = entry as Record<string, unknown>;
    const userId = record.u;
    const invitedAtMs = record.ts;

    if (
      !isValidLookerId(userId) ||
      typeof invitedAtMs !== 'number' ||
      !Number.isSafeInteger(invitedAtMs) ||
      invitedAtMs <= 0
    ) {
      expiredCount++;
      continue;
    }

    // Reject future timestamps (prevents forged non-expiring invites) and expired invites
    const expiresAtMs = invitedAtMs + expirationMs;
    if (invitedAtMs > nowMs || !Number.isFinite(expiresAtMs) || nowMs > expiresAtMs) {
      expiredCount++;
      continue;
    }

    const existing = byUserId.get(userId);
    if (!existing || invitedAtMs > existing.invitedAtMs) {
      byUserId.set(userId, { userId, invitedAtMs, expiresAtMs });
    }
  }

  return { active: Array.from(byUserId.values()), expiredCount };
}

/**
 * Serializes group invites into strict JSON array format:
 * `[{"u":"<user_id>","ts":<epoch_ms>}, ...]` (or `""` when empty).
 */
export function serializeGroupInvites(invites: ParsedGroupInvite[]): string {
  const byUserId = new Map<string, number>();

  for (const inv of invites || []) {
    const userId = typeof inv?.userId === 'string' ? inv.userId.trim() : '';
    const invitedAtMs = inv?.invitedAtMs;
    if (!isValidLookerId(userId)) {
      throw createBadRequestError(
        `Invalid invite user ID "${String(inv?.userId ?? '')}": must be a positive numeric Looker user ID.`
      );
    }
    if (
      typeof invitedAtMs !== 'number' ||
      !Number.isSafeInteger(invitedAtMs) ||
      invitedAtMs <= 0
    ) {
      throw createBadRequestError(
        `Invalid invite timestamp "${String(invitedAtMs)}": must be a positive integer epoch in milliseconds.`
      );
    }
    const existing = byUserId.get(userId);
    if (existing === undefined || invitedAtMs > existing) {
      byUserId.set(userId, invitedAtMs);
    }
  }

  if (byUserId.size === 0) {
    return '';
  }

  const payload = Array.from(byUserId.entries()).map(([u, ts]) => ({ u, ts }));
  return JSON.stringify(payload);
}

export async function findInviteAttribute(sdk: any, attrName: string): Promise<any | null> {
  if (typeof sdk?.all_user_attributes !== 'function') {
    return null;
  }
  const allAttrs = await sdk.ok(sdk.all_user_attributes({ fields: 'id,name' }));
  return (allAttrs || []).find((a: any) => String(a?.name || '').trim() === attrName) || null;
}

export async function ensureInviteAttribute(sdk: any, attrName: string): Promise<any> {
  const existing = await findInviteAttribute(sdk, attrName);
  if (existing) {
    return existing;
  }
  if (typeof sdk?.create_user_attribute !== 'function') {
    throw new Error(`User attribute "${attrName}" does not exist and cannot be auto-created.`);
  }
  return await sdk.ok(
    sdk.create_user_attribute({
      name: attrName,
      label: 'Nano Admin Group Invites',
      type: 'string',
      user_can_view: false,
      user_can_edit: false,
      value_is_hidden: false
    })
  );
}

export async function writeGroupInvitesValue(
  sdk: any,
  groupId: string,
  attrId: string,
  invites: ParsedGroupInvite[]
): Promise<void> {
  const serialized = serializeGroupInvites(invites);
  if (!serialized && typeof sdk.delete_user_attribute_group_value === 'function') {
    await sdk.ok(sdk.delete_user_attribute_group_value(groupId, attrId));
    return;
  }
  if (typeof sdk.update_user_attribute_group_value === 'function') {
    await sdk.ok(sdk.update_user_attribute_group_value(groupId, attrId, { value: serialized }));
    return;
  }
  if (typeof sdk.set_user_attribute_group_values === 'function') {
    await sdk.ok(sdk.set_user_attribute_group_values(attrId, [{ group_id: groupId, value: serialized }]));
    return;
  }
  throw new Error('Looker SDK does not support updating group user attribute values.');
}

/**
 * Prunes up to MAX_GROUPS_TO_PRUNE_PER_WRITE (10) groups that contain expired invites.
 * Returns the updated groupValues map (groupId -> rawValue) for downstream reads.
 */
export async function pruneExpiredInvitesBounded(
  sdk: any,
  attrId: string,
  groupValues: any[],
  nowMs: number,
  expirationMs: number,
  maxGroupsToPrune: number = MAX_GROUPS_TO_PRUNE_PER_WRITE
): Promise<Map<string, string>> {
  const valueByGroupId = new Map<string, string>();
  let prunedGroups = 0;

  for (const gv of groupValues || []) {
    const gid = String(gv?.group_id || '').trim();
    if (!gid) continue;
    const rawVal = String(gv?.value || '').trim();
    if (!rawVal) continue;

    const { active, expiredCount } = parseGroupInvites(rawVal, nowMs, expirationMs);
    if (expiredCount > 0 && prunedGroups < maxGroupsToPrune) {
      const nextSerialized = serializeGroupInvites(active);
      try {
        await writeGroupInvitesValue(sdk, gid, attrId, active);
        prunedGroups++;
        if (nextSerialized) {
          valueByGroupId.set(gid, nextSerialized);
        }
      } catch (err) {
        valueByGroupId.set(gid, rawVal);
      }
    } else {
      valueByGroupId.set(gid, rawVal);
    }
  }

  return valueByGroupId;
}

/**
 * Resolves whether each group ID is used as an active Scope Group by any `crud`
 * or `user-management` workflow in `index.md`, so invitees can see what access
 * or scope membership in the group grants.
 */
export async function resolveScopeGroupUsageByGroupId(
  sdk: any,
  instanceHost?: string
): Promise<Map<string, GroupScopeUsage[]>> {
  const usageByGroupId = new Map<string, GroupScopeUsage[]>();
  try {
    const configData = await getWorkflows(sdk, instanceHost);
    const workflows = Array.isArray(configData?.workflows) ? configData.workflows : [];
    const targetWorkflows = workflows.filter(
      (wf: any) =>
        (wf?.template === 'crud' || wf?.template === 'user-management') &&
        (!wf?.parameters?.user_id_limitation?.mode ||
          String(wf.parameters.user_id_limitation.mode).startsWith('scope_groups'))
    );
    if (targetWorkflows.length === 0) {
      return usageByGroupId;
    }

    const attrNames = new Set<string>(
      targetWorkflows.map((wf: any) =>
        String(wf?.parameters?.user_id_limitation?.attribute_name || 'nano_admin_is_workflow_scope_group').trim()
      )
    );
    const allAttrs = await sdk.ok(sdk.all_user_attributes({ fields: 'id,name' }));

    for (const attrName of attrNames) {
      const attrObj = (allAttrs || []).find((a: any) => String(a?.name || '').trim() === attrName);
      if (!attrObj) continue;
      const gvs = await sdk.ok(sdk.all_user_attribute_group_values(attrObj.id, 'group_id,value'));
      const taggedGroupIds = new Set<string>(
        (gvs || [])
          .filter((gv: any) => String(gv?.value || '').trim().toLowerCase() === 'yes')
          .map((gv: any) => String(gv.group_id))
      );

      for (const wf of targetWorkflows) {
        const wfAttr = String(
          wf?.parameters?.user_id_limitation?.attribute_name || 'nano_admin_is_workflow_scope_group'
        ).trim();
        if (wfAttr !== attrName) continue;
        for (const gid of taggedGroupIds) {
          if (!usageByGroupId.has(gid)) {
            usageByGroupId.set(gid, []);
          }
          usageByGroupId.get(gid)!.push({
            workflow_id: String(wf.id || ''),
            workflow_label: String(wf.label || wf.id || ''),
            template: String(wf.template || ''),
            attribute_name: attrName
          });
        }
      }
    }
  } catch (err) {
    // Non-fatal: return whatever scope usage could be resolved
  }
  return usageByGroupId;
}
