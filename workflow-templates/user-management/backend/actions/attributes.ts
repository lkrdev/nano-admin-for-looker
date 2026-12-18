import { getWorkflows } from '../../../../auth_utils';
import {
  AttributeValueRuleType,
  NormalizedUserManagementParameters,
  ResolvedScopeContext,
  UserAttributeOverride,
  UserAttributePolicy,
  WorkflowContext
} from '../types';
import { assertTargetUserInScope } from '../scope';

const HARD_BLOCKED_ATTRIBUTE_NAMES = new Set<string>([
  'nano_admin_challenge',
  'nano_admin_admin_extension_nano_admin_challenge',
  'nano_admin_is_workflow_scope_group',
  'nano_admin_group_owners',
  'nano_admin_object_scope_prefix'
]);

const IMPLICIT_DENY_POLICY: UserAttributePolicy = {
  allow_view_values: false,
  allow_set_values: false,
  allow_clear_values: false,
  value_rule: 'any'
};

export interface EvaluatedAttributeMetadata {
  id: string;
  name: string;
  label: string;
  type: string;
  value_is_hidden: boolean;
  can_view_value: boolean;
  is_system: boolean;
  editable: boolean;
  deletable: boolean;
  rule: AttributeValueRuleType;
  allowed_values: string[] | null;
  current_value: string | null;
  source: string;
  has_user_override: boolean;
}

export async function getUserAttributesAction(
  context: WorkflowContext,
  params: NormalizedUserManagementParameters,
  scope: ResolvedScopeContext,
  payload: any
): Promise<any> {
  if (!params.user_attributes.has_any_view_or_set) {
    throw new Error('Viewing or setting user attribute values is not permitted for this workflow.');
  }

  const targetUserId = String(payload?.user_id || '').trim();
  assertTargetUserInScope(targetUserId, scope);

  const evaluated = await buildEvaluatedUserAttributesWithMeta(context, params, scope, targetUserId);
  return {
    user_id: targetUserId,
    allow_edit: params.user_attributes.has_any_set,
    use_scope_prefix: params.user_attributes.use_scope_prefix,
    scope_prefixes: evaluated.scopePrefixes,
    attributes: evaluated.attributes
  };
}

export async function setUserAttributeAction(
  context: WorkflowContext,
  params: NormalizedUserManagementParameters,
  scope: ResolvedScopeContext,
  payload: any
): Promise<any> {
  if (!params.user_attributes.has_any_set) {
    throw new Error('403 Forbidden: Setting user attribute values is not permitted for this workflow.');
  }

  const targetUserId = String(payload?.user_id || '').trim();
  assertTargetUserInScope(targetUserId, scope);

  const attributeIdOrName = String(payload?.attribute_id || payload?.attribute_name || '').trim();
  const value = payload?.value !== undefined && payload?.value !== null ? String(payload.value) : '';
  if (!attributeIdOrName) {
    throw new Error('attribute_id or attribute_name is required.');
  }

  const attributes = await buildEvaluatedUserAttributes(context, params, scope, targetUserId);
  const targetMeta = attributes.find(
    (a) => a.id === attributeIdOrName || a.name.toLowerCase() === attributeIdOrName.toLowerCase()
  );

  if (!targetMeta) {
    throw new Error(`User attribute "${attributeIdOrName}" not found or is blocked.`);
  }

  if (!targetMeta.editable) {
    throw new Error(`403 Forbidden: Setting values for user attribute "${targetMeta.name}" is not permitted in this workflow.`);
  }

  validateAttributeValueAgainstRule(targetMeta, value);

  await context.sdk.ok(
    context.sdk.set_user_attribute_user_value(targetUserId, targetMeta.id, { value })
  );

  return {
    success: true,
    user_id: targetUserId,
    attribute_id: targetMeta.id,
    attribute_name: targetMeta.name,
    message: `Updated user attribute "${targetMeta.name}" for user ${targetUserId}.`
  };
}

export async function deleteUserAttributeAction(
  context: WorkflowContext,
  params: NormalizedUserManagementParameters,
  scope: ResolvedScopeContext,
  payload: any
): Promise<any> {
  if (!params.user_attributes.has_any_clear) {
    throw new Error('403 Forbidden: Clearing user attribute overrides is not permitted for this workflow.');
  }

  const targetUserId = String(payload?.user_id || '').trim();
  assertTargetUserInScope(targetUserId, scope);

  const attributeIdOrName = String(payload?.attribute_id || payload?.attribute_name || '').trim();
  if (!attributeIdOrName) {
    throw new Error('attribute_id or attribute_name is required.');
  }

  const attributes = await buildEvaluatedUserAttributes(context, params, scope, targetUserId);
  const targetMeta = attributes.find(
    (a) => a.id === attributeIdOrName || a.name.toLowerCase() === attributeIdOrName.toLowerCase()
  );

  if (!targetMeta) {
    throw new Error(`User attribute "${attributeIdOrName}" not found or is blocked.`);
  }

  if (!targetMeta.editable) {
    throw new Error(`403 Forbidden: Setting values for user attribute "${targetMeta.name}" is not permitted in this workflow.`);
  }

  if (!targetMeta.deletable) {
    throw new Error(`403 Forbidden: Clearing user attribute "${targetMeta.name}" is not permitted in this workflow.`);
  }

  await context.sdk.ok(
    context.sdk.delete_user_attribute_user_value(targetUserId, targetMeta.id)
  );

  return {
    success: true,
    user_id: targetUserId,
    attribute_id: targetMeta.id,
    attribute_name: targetMeta.name,
    message: `Removed user-level override for "${targetMeta.name}" on user ${targetUserId}.`
  };
}

// --- Hoisted Pure Helpers ---

export async function resolveCreationRequiredAttributes(
  context: WorkflowContext,
  params: NormalizedUserManagementParameters,
  scope: ResolvedScopeContext,
  providedAttributes: Record<string, string> = {}
): Promise<Array<{ attribute_id: string; attribute_name: string; value: string }>> {
  if (!params.user_attributes.has_any_set) {
    return [];
  }

  const allAttrs = await buildEvaluatedUserAttributes(context, params, scope, context.userId);
  const toApply: Array<{ attribute_id: string; attribute_name: string; value: string }> = [];

  for (const attr of allAttrs) {
    if (!attr.editable) continue;

    const providedVal =
      providedAttributes[attr.name] !== undefined
        ? providedAttributes[attr.name]
        : providedAttributes[attr.id];

    if (attr.rule === 'must_match_admin') {
      const adminVal = attr.allowed_values && attr.allowed_values.length > 0 ? attr.allowed_values[0] : '';
      const effectiveVal =
        providedVal !== undefined && String(providedVal) !== '' ? String(providedVal) : adminVal;
      validateAttributeValueAgainstRule(attr, effectiveVal);
      if (effectiveVal !== '') {
        toApply.push({
          attribute_id: attr.id,
          attribute_name: attr.name,
          value: effectiveVal
        });
      }
    } else if (attr.rule === 'allowed_values' || attr.rule === 'must_match_scope_group') {
      if (providedVal === undefined) {
        throw new Error(
          `400 Bad Request: User attribute "${attr.name}" is restricted (${attr.rule}) and requires a valid value upon user creation.`
        );
      }
      const strVal = String(providedVal);
      validateAttributeValueAgainstRule(attr, strVal);
      toApply.push({
        attribute_id: attr.id,
        attribute_name: attr.name,
        value: strVal
      });
    } else if (providedVal !== undefined && String(providedVal) !== '') {
      const strVal = String(providedVal);
      validateAttributeValueAgainstRule(attr, strVal);
      toApply.push({
        attribute_id: attr.id,
        attribute_name: attr.name,
        value: strVal
      });
    }
  }

  return toApply;
}

export async function buildEvaluatedUserAttributes(
  context: WorkflowContext,
  params: NormalizedUserManagementParameters,
  scope: ResolvedScopeContext,
  targetUserId: string
): Promise<EvaluatedAttributeMetadata[]> {
  const evaluated = await buildEvaluatedUserAttributesWithMeta(context, params, scope, targetUserId);
  return evaluated.attributes;
}

async function buildEvaluatedUserAttributesWithMeta(
  context: WorkflowContext,
  params: NormalizedUserManagementParameters,
  scope: ResolvedScopeContext,
  targetUserId: string
): Promise<{ attributes: EvaluatedAttributeMetadata[]; scopePrefixes: string[] }> {
  const sdk = context.sdk;
  const hardBlockedNames = await collectHardBlockedAttributeNames(sdk, params, context.instanceHost);

  const overridesByNameLower = new Map<string, UserAttributeOverride[]>();
  for (const ov of params.user_attributes.attributes) {
    const key = ov.name.toLowerCase();
    const list = overridesByNameLower.get(key) || [];
    list.push(ov);
    overridesByNameLower.set(key, list);
  }

  const allAttributes = await sdk.ok(
    sdk.all_user_attributes({
      fields: 'id,name,label,type,default_value,user_can_view,user_can_edit,value_is_hidden,is_system'
    })
  );

  const prefixScope = await resolveActiveScopePrefixes(sdk, allAttributes || [], params, scope);

  let targetUserValues: any[] = [];
  if (typeof sdk.user_attribute_user_values === 'function') {
    try {
      targetUserValues = await sdk.ok(
        sdk.user_attribute_user_values({
          user_id: targetUserId,
          fields: 'user_attribute_id,value,source'
        })
      );
    } catch (err) {
      targetUserValues = [];
    }
  }

  const needsAdminValues =
    params.user_attributes.default_global.value_rule === 'must_match_admin' ||
    (params.user_attributes.use_scope_prefix &&
      params.user_attributes.default_in_scope?.value_rule === 'must_match_admin') ||
    params.user_attributes.attributes.some((ov) => ov.value_rule === 'must_match_admin');

  let adminUserValues: any[] = [];
  if (needsAdminValues && typeof sdk.user_attribute_user_values === 'function') {
    try {
      adminUserValues = await sdk.ok(
        sdk.user_attribute_user_values({
          user_id: context.userId,
          fields: 'user_attribute_id,value'
        })
      );
    } catch (err) {
      adminUserValues = [];
    }
  }

  const targetValByAttrId = new Map<string, any>();
  for (const uv of targetUserValues || []) {
    if (uv.user_attribute_id !== undefined && uv.user_attribute_id !== null) {
      targetValByAttrId.set(String(uv.user_attribute_id), uv);
    }
  }

  const adminValByAttrId = new Map<string, string>();
  for (const uv of adminUserValues || []) {
    if (
      uv.user_attribute_id !== undefined &&
      uv.user_attribute_id !== null &&
      uv.value !== undefined &&
      uv.value !== null
    ) {
      adminValByAttrId.set(String(uv.user_attribute_id), String(uv.value));
    }
  }

  const results: EvaluatedAttributeMetadata[] = [];

  for (const attr of allAttributes || []) {
    const attrId = String(attr.id);
    const attrName = String(attr.name || '').trim();
    const attrNameLower = attrName.toLowerCase();
    const isSystem = Boolean(attr.is_system);

    // Always exclude hard-blocked Nano-Admin internal/control attributes
    if (hardBlockedNames.has(attrNameLower)) {
      continue;
    }

    const effectivePolicy = resolvePolicyForAttribute(
      attrNameLower,
      isSystem,
      overridesByNameLower,
      prefixScope,
      params.user_attributes.default_in_scope,
      params.user_attributes.default_global
    );

    // If neither viewing nor setting values is permitted, hide attribute existence completely
    if (!effectivePolicy.allow_view_values && !effectivePolicy.allow_set_values) {
      continue;
    }

    const isAllowedForSet = effectivePolicy.allow_set_values;
    const isAllowedForClear = isAllowedForSet && effectivePolicy.allow_clear_values;
    const ruleType: AttributeValueRuleType = effectivePolicy.value_rule;
    let allowedValues: string[] | null = null;

    if (isAllowedForSet) {
      if (ruleType === 'allowed_values') {
        allowedValues = effectivePolicy.allowed_values || [];
      } else if (ruleType === 'must_match_admin') {
        const adminVal = adminValByAttrId.get(attrId);
        allowedValues = adminVal !== undefined ? [adminVal] : [];
      } else if (ruleType === 'must_match_scope_group') {
        allowedValues = await resolveScopeGroupValuesForAttribute(
          sdk,
          attrId,
          scope.adminActiveScopeGroupIds
        );
      }
    }

    const userValObj = targetValByAttrId.get(attrId);
    const isHidden = Boolean(attr.value_is_hidden);
    const canViewValue = effectivePolicy.allow_view_values && !isHidden;
    const source = String(userValObj?.source || 'Default').trim();
    const sourceLower = source.toLowerCase();
    const hasUserOverride = sourceLower === 'user' || sourceLower === 'user setting';

    results.push({
      id: attrId,
      name: attrName,
      label: attr.label || attrName,
      type: attr.type || 'string',
      value_is_hidden: isHidden,
      can_view_value: canViewValue,
      is_system: isSystem,
      editable: isAllowedForSet,
      deletable: isAllowedForClear,
      rule: ruleType,
      allowed_values: allowedValues,
      current_value: canViewValue ? (userValObj?.value ?? attr.default_value ?? null) : null,
      source,
      has_user_override: hasUserOverride
    });
  }

  return { attributes: results, scopePrefixes: prefixScope.prefixes };
}

function resolvePolicyForAttribute(
  attrNameLower: string,
  isSystem: boolean,
  overridesByNameLower: Map<string, UserAttributeOverride[]>,
  prefixScope: { active: boolean; prefixes: string[]; prefixesLower: string[] },
  defaultInScope: UserAttributePolicy | null,
  defaultGlobal: UserAttributePolicy
): UserAttributePolicy {
  const nameMatchesActivePrefix =
    prefixScope.active &&
    prefixScope.prefixesLower.some((prefix) => attrNameLower.startsWith(prefix));

  // 1. Exact-name overrides in attributes[] (highest precedence)
  //    When use_scope_prefix is true:
  //      - in_scope: [<prefix>, ...] matches if the admin's active Scope Group holds one of those prefixes
  //      - in_scope omitted matches only if the attribute's own name starts with an active prefix (safe intersection)
  //      - in_scope: "all" matches unconditionally for all authorized admins
  const overrides = overridesByNameLower.get(attrNameLower);
  if (overrides && overrides.length > 0) {
    if (!prefixScope.active) {
      return overrides[0];
    }

    const explicitPrefixMatch = overrides.find(
      (ov) =>
        Array.isArray(ov.in_scope) &&
        ov.in_scope.some((p) => prefixScope.prefixesLower.includes(p.toLowerCase()))
    );
    if (explicitPrefixMatch) {
      return explicitPrefixMatch;
    }

    if (nameMatchesActivePrefix) {
      const implicitPrefixMatch = overrides.find((ov) => ov.in_scope === undefined);
      if (implicitPrefixMatch) {
        return implicitPrefixMatch;
      }
    }

    const allScopeMatch = overrides.find((ov) => ov.in_scope === 'all');
    if (allScopeMatch) {
      return allScopeMatch;
    }
  }

  // 2. Implicit default_system: Looker system attributes are denied unless explicitly matched in attributes[]
  if (isSystem) {
    return IMPLICIT_DENY_POLICY;
  }

  // 3. Scope prefix match -> default_in_scope (if explicitly configured; otherwise falls through to default_global)
  if (nameMatchesActivePrefix && defaultInScope !== null) {
    return defaultInScope;
  }

  // 4. Fallback -> default_global
  return defaultGlobal;
}

export function validateAttributeValueAgainstRule(
  attrMeta: EvaluatedAttributeMetadata,
  value: string
): void {
  if (attrMeta.rule === 'any') {
    return;
  }

  const allowed = attrMeta.allowed_values || [];
  if (!allowed.includes(value)) {
    if (attrMeta.rule === 'must_match_admin') {
      throw new Error(
        `403 Forbidden: Value for user attribute "${attrMeta.name}" must match the invoking admin's value.`
      );
    }
    if (attrMeta.rule === 'must_match_scope_group') {
      throw new Error(
        `403 Forbidden: Value "${value}" for user attribute "${attrMeta.name}" must match one of the active Scope Group values (${allowed.join(', ') || 'none'}).`
      );
    }
    throw new Error(
      `403 Forbidden: Value "${value}" is not in the allowed values list for user attribute "${attrMeta.name}" (${allowed.join(', ')}).`
    );
  }
}

async function resolveActiveScopePrefixes(
  sdk: any,
  allAttributes: any[],
  params: NormalizedUserManagementParameters,
  scope: ResolvedScopeContext
): Promise<{ active: boolean; prefixes: string[]; prefixesLower: string[] }> {
  if (!params.user_attributes.use_scope_prefix) {
    return { active: false, prefixes: [], prefixesLower: [] };
  }

  const prefixAttrName = String(params.user_attributes.scope_prefix_attribute || '').trim();
  if (!prefixAttrName) {
    return { active: true, prefixes: [], prefixesLower: [] };
  }

  if (!scope.adminActiveScopeGroupIds || scope.adminActiveScopeGroupIds.length === 0) {
    return { active: true, prefixes: [], prefixesLower: [] };
  }

  const prefixAttr = (allAttributes || []).find(
    (a: any) => String(a?.name || '').trim().toLowerCase() === prefixAttrName.toLowerCase()
  );
  if (!prefixAttr || prefixAttr.id === undefined || prefixAttr.id === null) {
    return { active: true, prefixes: [], prefixesLower: [] };
  }

  const rawValues = await resolveScopeGroupValuesForAttribute(
    sdk,
    String(prefixAttr.id),
    scope.adminActiveScopeGroupIds
  );

  const prefixes: string[] = [];
  const seenLower = new Set<string>();
  for (const val of rawValues) {
    const trimmed = String(val || '').trim();
    if (!trimmed || trimmed === '*') continue;
    const lower = trimmed.toLowerCase();
    if (!seenLower.has(lower)) {
      seenLower.add(lower);
      prefixes.push(trimmed);
    }
  }

  return {
    active: true,
    prefixes,
    prefixesLower: Array.from(seenLower)
  };
}

async function resolveScopeGroupValuesForAttribute(
  sdk: any,
  attributeId: string,
  adminActiveScopeGroupIds: string[]
): Promise<string[]> {
  if (!adminActiveScopeGroupIds || adminActiveScopeGroupIds.length === 0) {
    return [];
  }
  try {
    const groupValues = await sdk.ok(sdk.all_user_attribute_group_values(attributeId, 'group_id,value'));
    const valuesSet = new Set<string>();
    for (const gv of groupValues || []) {
      const gid = String(gv.group_id);
      if (adminActiveScopeGroupIds.includes(gid) && gv.value !== undefined && gv.value !== null) {
        valuesSet.add(String(gv.value));
      }
    }
    return Array.from(valuesSet);
  } catch (err) {
    return [];
  }
}

async function collectHardBlockedAttributeNames(
  sdk: any,
  params: NormalizedUserManagementParameters,
  instanceHost?: string
): Promise<Set<string>> {
  const blocked = new Set<string>();
  HARD_BLOCKED_ATTRIBUTE_NAMES.forEach((n) => blocked.add(n.toLowerCase()));
  if (params.user_id_limitation.attribute_name) {
    blocked.add(params.user_id_limitation.attribute_name.toLowerCase());
  }
  if (params.user_attributes.scope_prefix_attribute) {
    blocked.add(params.user_attributes.scope_prefix_attribute.toLowerCase());
  }

  try {
    const workflowsData = await getWorkflows(sdk, instanceHost);
    for (const wf of workflowsData?.workflows || []) {
      const wfAttr = wf.parameters?.user_id_limitation?.attribute_name;
      if (wfAttr && typeof wfAttr === 'string') {
        blocked.add(wfAttr.trim().toLowerCase());
      }
      const ownerAttr = wf.parameters?.ownership_attribute_name;
      if (ownerAttr && typeof ownerAttr === 'string') {
        blocked.add(ownerAttr.trim().toLowerCase());
      }
      const prefixAttr = wf.parameters?.user_attributes?.scope_prefix_attribute;
      if (prefixAttr && typeof prefixAttr === 'string') {
        blocked.add(prefixAttr.trim().toLowerCase());
      }
    }
  } catch (err) {
    // Ignore workflow fetch error during attribute blocklist resolution
  }

  return blocked;
}
