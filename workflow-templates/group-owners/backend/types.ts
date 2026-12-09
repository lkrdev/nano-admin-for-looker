import {
  UserIdLimitation,
  UserIdLimitationMode,
  UserIdLimitationResult
} from '../../../auth_utils';
import {
  DEFAULT_GROUP_OWNERS_ATTRIBUTE,
  OwnedGroupNode
} from '../../../group_ownership';
import { LookerBackendSDK } from '../../../looker_logging_sdk';

export const DEFAULT_GROUP_INVITES_ATTRIBUTE = 'nano_admin_group_invites';
export const DEFAULT_INVITE_EXPIRATION_HOURS = 168;

export type InviteeApprovalMode = 'auto' | 'direct';

export { UserIdLimitation, UserIdLimitationMode, UserIdLimitationResult, OwnedGroupNode };

export interface MembershipsParameters {
  allow_add_users: boolean;
  allow_remove_users: boolean;
  allow_edit_owners: boolean;
  allow_add_existing_groups: boolean;
  allow_remove_child_groups: boolean;
  allow_create_subgroups: boolean;
}

export interface NormalizedGroupOwnersParameters {
  ownership_attribute_name: string;
  include_subgroups: boolean;
  invitee_approval: InviteeApprovalMode;
  invite_attribute_name: string;
  invite_expiration_hours: number;
  user_id_limitation: {
    mode: UserIdLimitationMode;
    attribute_name: string;
    include_subgroups: boolean;
  };
  memberships: MembershipsParameters;
}

export interface WorkflowContext {
  sdk: LookerBackendSDK | any;
  userId: string;
  workflowId: string;
  instanceHost?: string;
  parameters: Record<string, any>;
  helpers?: {
    getScopeGroupUserIds: (attributeName?: string, includeSubgroups?: boolean) => Promise<string[]>;
    resolveUserIdLimitation: (
      limitationConfig?: UserIdLimitation,
      defaultMode?: UserIdLimitationMode
    ) => Promise<UserIdLimitationResult>;
  };
}

export interface ResolvedGroupOwnersContext {
  limitation: UserIdLimitationResult;
  ownershipAttributeName: string;
  attributeExists: boolean;
  includeSubgroups: boolean;
  directOwnedGroupIds: string[];
  allManageableGroupIdsSet: Set<string>;
  ownedGroupsById: Map<string, OwnedGroupNode>;
  rootOwnedGroups: OwnedGroupNode[];
}

export function normalizeGroupOwnersParameters(
  rawParams: Record<string, any> = {}
): NormalizedGroupOwnersParameters {
  const ownershipAttributeName = String(
    rawParams.ownership_attribute_name || DEFAULT_GROUP_OWNERS_ATTRIBUTE
  ).trim();
  const includeSubgroups =
    rawParams.include_subgroups !== undefined ? Boolean(rawParams.include_subgroups) : true;
  const inviteeApproval: InviteeApprovalMode =
    String(rawParams.invitee_approval || '').trim().toLowerCase() === 'auto' ? 'auto' : 'direct';
  const inviteAttributeName = String(
    rawParams.invite_attribute_name || DEFAULT_GROUP_INVITES_ATTRIBUTE
  ).trim();
  const rawExpHours = Number(rawParams.invite_expiration_hours);
  const inviteExpirationHours =
    Number.isFinite(rawExpHours) && rawExpHours > 0
      ? rawExpHours
      : DEFAULT_INVITE_EXPIRATION_HOURS;

  const rawLimitation = rawParams.user_id_limitation || {};
  const rawMode = rawLimitation.mode || 'scope_groups_minus_privileged';
  const normalizedMode: UserIdLimitationMode =
    rawMode === 'none' ||
    rawMode === 'self' ||
    rawMode === 'scope_groups' ||
    rawMode === 'scope_groups_minus_privileged' ||
    rawMode === 'exclude_privileged'
      ? rawMode
      : 'scope_groups_minus_privileged';
  const attributeName = String(
    rawLimitation.attribute_name || 'nano_admin_is_workflow_scope_group'
  ).trim();

  const rawMemberships = rawParams.memberships || {};
  const memberships: MembershipsParameters = {
    allow_add_users:
      rawMemberships.allow_add_users !== undefined
        ? Boolean(rawMemberships.allow_add_users)
        : true,
    allow_remove_users:
      rawMemberships.allow_remove_users !== undefined
        ? Boolean(rawMemberships.allow_remove_users)
        : true,
    allow_edit_owners:
      rawMemberships.allow_edit_owners !== undefined
        ? Boolean(rawMemberships.allow_edit_owners)
        : true,
    allow_add_existing_groups: Boolean(rawMemberships.allow_add_existing_groups),
    allow_remove_child_groups: Boolean(rawMemberships.allow_remove_child_groups),
    allow_create_subgroups: Boolean(rawMemberships.allow_create_subgroups)
  };

  return {
    ownership_attribute_name: ownershipAttributeName,
    include_subgroups: includeSubgroups,
    invitee_approval: inviteeApproval,
    invite_attribute_name: inviteAttributeName,
    invite_expiration_hours: inviteExpirationHours,
    user_id_limitation: {
      mode: normalizedMode,
      attribute_name: attributeName,
      include_subgroups:
        rawLimitation.include_subgroups !== undefined
          ? Boolean(rawLimitation.include_subgroups)
          : true
    },
    memberships
  };
}
