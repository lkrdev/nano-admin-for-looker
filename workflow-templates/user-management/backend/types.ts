import {
  UserIdLimitation,
  UserIdLimitationMode,
  UserIdLimitationResult
} from '../../../auth_utils';
import { LookerBackendSDK } from '../../../looker_logging_sdk';

export { UserIdLimitation, UserIdLimitationMode, UserIdLimitationResult };

export interface ProfileParameters {
  allow_create: boolean;
  allow_update_name: boolean;
  allow_update_email: boolean;
  allow_disable: boolean;
  allow_delete: boolean;
}

export interface CredentialsParameters {
  allow_email_credentials: boolean;
  allow_password_reset: boolean;
  allow_totp_reset: boolean;
  allow_session_revoke: boolean;
}

export interface GroupsParameters {
  allow_view: boolean;
  allow_edit: boolean;
}

export interface RolesParameters {
  allow_view: boolean;
  allow_edit: boolean;
  allowed_role_ids: string[];
}

export type AttributeValueRuleType = 'any' | 'allowed_values' | 'must_match_admin' | 'must_match_scope_group';

export interface UserAttributePolicy {
  allow_view_values: boolean;
  allow_set_values: boolean;
  allow_clear_values: boolean;
  value_rule: AttributeValueRuleType;
  allowed_values?: string[];
}

export interface UserAttributeOverride extends UserAttributePolicy {
  name: string;
  in_scope?: 'all' | string[];
}

export interface UserAttributesParameters {
  use_scope_prefix: boolean;
  scope_prefix_attribute: string;
  default_global: UserAttributePolicy;
  default_in_scope: UserAttributePolicy | null;
  attributes: UserAttributeOverride[];
  has_any_view_or_set: boolean;
  has_any_set: boolean;
  has_any_clear: boolean;
}

export interface FolderAccessParameters {
  allow_view: boolean;
  allow_edit: boolean;
}

export interface TelemetryParameters {
  allow_view_metrics: boolean;
  allow_manage_schedules: boolean;
}

export interface NormalizedUserManagementParameters {
  user_id_limitation: {
    mode: UserIdLimitationMode;
    attribute_name: string;
    include_subgroups: boolean;
  };
  profile: ProfileParameters;
  credentials: CredentialsParameters;
  groups: GroupsParameters;
  roles: RolesParameters;
  user_attributes: UserAttributesParameters;
  folder_access: FolderAccessParameters;
  telemetry: TelemetryParameters;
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

export interface ManageableGroupNode {
  id: string;
  name: string;
  is_scope_group: boolean;
  depth: number;
  parent_group_ids: string[];
  role_ids: string[];
}

export interface ResolvedScopeContext {
  limitation: UserIdLimitationResult;
  attributeName: string;
  adminActiveScopeGroupIds: string[];
  manageableGroups: ManageableGroupNode[];
  manageableGroupIdsSet: Set<string>;
  blockedGroupReasons?: Map<string, string>;
  groupNameMap?: Map<string, string>;
}

export function normalizeParameters(rawParams: Record<string, any> = {}): NormalizedUserManagementParameters {
  const rawLimitation = rawParams.user_id_limitation || {};
  const rawMode = rawLimitation.mode || 'scope_groups_minus_privileged';
  const normalizedMode: UserIdLimitationMode =
    rawMode === 'none' ||
    rawMode === 'self' ||
    rawMode === 'scope_groups' ||
    rawMode === 'exclude_privileged' ||
    rawMode === 'scope_groups_minus_privileged'
      ? rawMode
      : 'scope_groups_minus_privileged';
  const attributeName = String(rawLimitation.attribute_name || 'nano_admin_is_workflow_scope_group').trim();
  const includeSubgroups =
    rawLimitation.include_subgroups !== undefined ? Boolean(rawLimitation.include_subgroups) : true;

  const rawProfile = rawParams.profile || {};
  const profile: ProfileParameters = {
    allow_create: Boolean(rawProfile.allow_create),
    allow_update_name: Boolean(rawProfile.allow_update_name),
    allow_update_email: Boolean(rawProfile.allow_update_email),
    allow_disable: Boolean(rawProfile.allow_disable),
    allow_delete: Boolean(rawProfile.allow_delete)
  };

  const rawCreds = rawParams.credentials || {};
  const credentials: CredentialsParameters = {
    allow_email_credentials: Boolean(rawCreds.allow_email_credentials),
    allow_password_reset: Boolean(rawCreds.allow_password_reset),
    allow_totp_reset: Boolean(rawCreds.allow_totp_reset),
    allow_session_revoke: Boolean(rawCreds.allow_session_revoke)
  };

  const rawGroups = rawParams.groups || {};
  const groups: GroupsParameters = {
    allow_view: rawGroups.allow_view !== undefined ? Boolean(rawGroups.allow_view) : true,
    allow_edit: Boolean(rawGroups.allow_edit)
  };

  const rawRoles = rawParams.roles || {};
  const allowedRoleIds = Array.isArray(rawRoles.allowed_role_ids)
    ? rawRoles.allowed_role_ids.map((id: any) => String(id).trim()).filter(Boolean)
    : [];
  const roles: RolesParameters = {
    allow_view: rawRoles.allow_view !== undefined ? Boolean(rawRoles.allow_view) : true,
    allow_edit: Boolean(rawRoles.allow_edit),
    allowed_role_ids: allowedRoleIds
  };

  const rawAttrs = rawParams.user_attributes || {};
  const useScopePrefix = Boolean(rawAttrs.use_scope_prefix);
  const scopePrefixAttribute =
    rawAttrs.scope_prefix_attribute !== undefined
      ? String(rawAttrs.scope_prefix_attribute || '').trim()
      : 'nano_admin_object_scope_prefix';

  const defaultGlobal = normalizeAttributePolicy(rawAttrs.default_global);
  const defaultInScope =
    rawAttrs.default_in_scope && typeof rawAttrs.default_in_scope === 'object'
      ? normalizeAttributePolicy(rawAttrs.default_in_scope)
      : null;

  const rawOverrides = Array.isArray(rawAttrs.attributes) ? rawAttrs.attributes : [];
  const parsedOverrides: UserAttributeOverride[] = [];
  for (const entry of rawOverrides) {
    if (!entry || typeof entry !== 'object' || !entry.name) continue;
    const name = String(entry.name).trim();
    if (!name) continue;
    let inScope: 'all' | string[] | undefined;
    if (typeof entry.in_scope === 'string' && entry.in_scope.trim().toLowerCase() === 'all') {
      inScope = 'all';
    } else if (Array.isArray(entry.in_scope)) {
      const normalizedPrefixes = entry.in_scope
        .map((p: any) => String(p || '').trim())
        .filter(Boolean);
      if (normalizedPrefixes.length > 0) {
        inScope = normalizedPrefixes;
      }
    }
    parsedOverrides.push({
      name,
      ...(inScope !== undefined ? { in_scope: inScope } : {}),
      ...normalizeAttributePolicy(entry)
    });
  }

  const activePolicies: UserAttributePolicy[] = [
    defaultGlobal,
    ...(useScopePrefix && defaultInScope ? [defaultInScope] : []),
    ...parsedOverrides
  ];
  const hasAnyViewOrSet = activePolicies.some((p) => p.allow_view_values || p.allow_set_values);
  const hasAnySet = activePolicies.some((p) => p.allow_set_values);
  const hasAnyClear = activePolicies.some((p) => p.allow_set_values && p.allow_clear_values);

  const user_attributes: UserAttributesParameters = {
    use_scope_prefix: useScopePrefix,
    scope_prefix_attribute: scopePrefixAttribute,
    default_global: defaultGlobal,
    default_in_scope: defaultInScope,
    attributes: parsedOverrides,
    has_any_view_or_set: hasAnyViewOrSet,
    has_any_set: hasAnySet,
    has_any_clear: hasAnyClear
  };

  const rawFolder = rawParams.folder_access || {};
  const folder_access: FolderAccessParameters = {
    allow_view: rawFolder.allow_view !== undefined ? Boolean(rawFolder.allow_view) : true,
    allow_edit: Boolean(rawFolder.allow_edit)
  };

  const rawTelemetry = rawParams.telemetry || {};
  const telemetry: TelemetryParameters = {
    allow_view_metrics: rawTelemetry.allow_view_metrics !== undefined ? Boolean(rawTelemetry.allow_view_metrics) : true,
    allow_manage_schedules: Boolean(rawTelemetry.allow_manage_schedules)
  };

  return {
    user_id_limitation: {
      mode: normalizedMode,
      attribute_name: attributeName,
      include_subgroups: includeSubgroups
    },
    profile,
    credentials,
    groups,
    roles,
    user_attributes,
    folder_access,
    telemetry
  };
}

function normalizeAttributePolicy(raw: any): UserAttributePolicy {
  const src = raw && typeof raw === 'object' ? raw : {};
  const rawRule = String(src.value_rule || 'any').trim();
  const valueRule: AttributeValueRuleType =
    rawRule === 'must_match_admin' ||
    rawRule === 'must_match_scope_group' ||
    rawRule === 'allowed_values'
      ? rawRule
      : 'any';
  const allowedValues = Array.isArray(src.allowed_values)
    ? src.allowed_values.map((v: any) => String(v))
    : undefined;

  return {
    allow_view_values: Boolean(src.allow_view_values),
    allow_set_values: Boolean(src.allow_set_values),
    allow_clear_values: Boolean(src.allow_clear_values),
    value_rule: valueRule,
    ...(allowedValues !== undefined ? { allowed_values: allowedValues } : {})
  };
}
