import fs from 'fs';
import { getWorkflows, getUserGroups, resolveAuthorizedGroups } from '../auth_utils';
import { resolveTemplateSubpath } from './execute_workflow';
import { ActionContext } from './registry';
import { LookerBackendSDK } from '../looker_logging_sdk';

export async function getWorkflowsHandler(sdk: LookerBackendSDK, userId: string, payload: any, context?: ActionContext): Promise<any> {
  const instanceHost = context?.instanceHost;
  const configData = await getWorkflows(sdk, instanceHost);
  const userGroups = await getUserGroups(sdk, userId);

  const listUnauthorized = Boolean(configData.list_unauthorized_workflows);

  const authorizedWorkflows = (configData.workflows || []).reduce((acc: any[], wf: any) => {
    const allowedGroupIds = resolveAuthorizedGroups(wf.authorized_groups, instanceHost);
    let authorized = false;
    if (allowedGroupIds.length > 0) {
      authorized = allowedGroupIds.some((groupId: string) => userGroups.includes(groupId));
    }
    const manifest = getTemplateManifest(wf.template);
    const mountType = manifest.mount_type || wf.mount_type || 'page';

    if (!authorized) {
      if (listUnauthorized) {
        acc.push({
          id: wf.id,
          label: wf.label || wf.id,
          description: wf.description || '',
          mount_type: mountType,
          authorized: false
        });
      }
      return acc;
    }

    acc.push({
      id: wf.id,
      label: wf.label || wf.id,
      description: wf.description || '',
      template: wf.template,
      mount_type: mountType,
      parameters: wf.parameters || {},
      authorized: true
    });
    return acc;
  }, []);

  return {
    message: 'Workflows retrieved successfully',
    timestamp: new Date().toISOString(),
    workflows: authorizedWorkflows,
    index_file_loaded: configData.indexFileLoaded !== false,
    parse_error: configData.parseError || null,
    build_hash: process.env.BUILD_HASH || '',
    build_timestamp: process.env.BUILD_TIMESTAMP || ''
  };
}

/**
 * Loads `manifest.json` for a validated template ID within `workflow-templates`.
 */
export function getTemplateManifest(templateId: unknown): any {
  try {
    const manifestPath = resolveTemplateSubpath(templateId, 'manifest.json');
    if (fs.existsSync(manifestPath)) {
      const content = fs.readFileSync(manifestPath, 'utf8');
      return JSON.parse(content);
    }
  } catch (e: any) {
    console.warn(`Failed to read manifest for template "${String(templateId ?? '')}":`, e?.message || e);
  }
  return {};
}

