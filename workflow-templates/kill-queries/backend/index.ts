import {
  resolveUserIdLimitation,
  UserIdLimitation,
  UserIdLimitationMode,
  UserIdLimitationResult
} from '../../../auth_utils';
import { LookerBackendSDK } from '../../../looker_logging_sdk';

export type FilterOptionsMode = 'in_scope_queries' | 'all_allowed';

export interface KillQueriesParameters {
  min_runtime_seconds?: number;
  max_runtime_seconds?: number | null;
  default_min_runtime_seconds?: number;
  default_max_runtime_seconds?: number | null;
  allowed_models?: string[];
  allowed_connections?: string[];
  filter_options_mode?: FilterOptionsMode;
  exclude_sources?: string[];
  default_model?: string;
  default_connection?: string;
  default_source?: string;
  user_id_limitation?: UserIdLimitation;
}

export interface WorkflowContext {
  sdk: LookerBackendSDK | any;
  userId: string;
  workflowId: string;
  parameters: KillQueriesParameters;
  helpers?: {
    resolveUserIdLimitation?: (
      limitationConfig?: UserIdLimitation,
      defaultMode?: UserIdLimitationMode
    ) => Promise<UserIdLimitationResult>;
  };
}

interface NormalizedPolicy {
  minRuntimeSeconds: number;
  maxRuntimeSeconds: number | null;
  defaultMinRuntimeSeconds: number;
  defaultMaxRuntimeSeconds: number | null;
  allowedModels: string[];
  allowedConnections: string[];
  filterOptionsMode: FilterOptionsMode;
  excludeSources: string[];
  defaultModel: string;
  defaultConnection: string;
  defaultSource: string;
  userIdLimitation?: UserIdLimitation;
}

export const handler = async (
  context: WorkflowContext,
  action: string,
  payload: any = {}
): Promise<any> => {
  const policy = normalizePolicy(context.parameters || {});

  if (action === 'preview_queries') {
    return await previewQueriesAction(context, policy, payload);
  }

  if (action === 'kill_queries' || action === 'kill_long_running') {
    return await killQueriesAction(context, policy, payload);
  }

  throw new Error(`Unknown or unsupported action "${action}" for kill-queries workflow.`);
};

// --- Hoisted Pure Helpers ---

function normalizeStringList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return Array.from(new Set(raw.map((v) => String(v || '').trim()).filter(Boolean)));
}

function normalizeOptionalNumber(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === '') return null;
  const num = Number(raw);
  return Number.isFinite(num) && num >= 0 ? num : null;
}

function normalizePolicy(raw: KillQueriesParameters): NormalizedPolicy {
  const rawMin = normalizeOptionalNumber(raw.min_runtime_seconds);
  const minRuntimeSeconds = rawMin !== null ? rawMin : 600;

  const rawMax = normalizeOptionalNumber(raw.max_runtime_seconds);
  const maxRuntimeSeconds =
    rawMax !== null && rawMax >= minRuntimeSeconds ? rawMax : null;

  const rawDefaultMin = normalizeOptionalNumber(raw.default_min_runtime_seconds);
  const defaultMinRuntimeSeconds =
    rawDefaultMin !== null ? Math.max(minRuntimeSeconds, rawDefaultMin) : minRuntimeSeconds;

  const rawDefaultMax = normalizeOptionalNumber(raw.default_max_runtime_seconds);
  let defaultMaxRuntimeSeconds = rawDefaultMax;
  if (maxRuntimeSeconds !== null) {
    defaultMaxRuntimeSeconds =
      defaultMaxRuntimeSeconds !== null
        ? Math.min(maxRuntimeSeconds, defaultMaxRuntimeSeconds)
        : maxRuntimeSeconds;
  }
  if (defaultMaxRuntimeSeconds !== null && defaultMaxRuntimeSeconds < defaultMinRuntimeSeconds) {
    defaultMaxRuntimeSeconds = null;
  }

  const allowedModels = normalizeStringList(raw.allowed_models);
  const allowedConnections = normalizeStringList(raw.allowed_connections);
  const filterOptionsMode: FilterOptionsMode =
    raw.filter_options_mode === 'all_allowed' ? 'all_allowed' : 'in_scope_queries';
  const excludeSources = normalizeStringList(raw.exclude_sources);

  const rawDefaultModel = String(raw.default_model || '').trim();
  const defaultModel =
    rawDefaultModel && (allowedModels.length === 0 || allowedModels.includes(rawDefaultModel))
      ? rawDefaultModel
      : '';

  const rawDefaultConnection = String(raw.default_connection || '').trim();
  const defaultConnection =
    rawDefaultConnection &&
    (allowedConnections.length === 0 || allowedConnections.includes(rawDefaultConnection))
      ? rawDefaultConnection
      : '';

  const rawDefaultSource = String(raw.default_source || '').trim();
  const defaultSource =
    rawDefaultSource && !excludeSources.includes(rawDefaultSource) ? rawDefaultSource : '';

  return {
    minRuntimeSeconds,
    maxRuntimeSeconds,
    defaultMinRuntimeSeconds,
    defaultMaxRuntimeSeconds,
    allowedModels,
    allowedConnections,
    filterOptionsMode,
    excludeSources,
    defaultModel,
    defaultConnection,
    defaultSource,
    userIdLimitation: raw.user_id_limitation
  };
}

async function resolveQueryLimitation(
  context: WorkflowContext,
  policy: NormalizedPolicy
): Promise<UserIdLimitationResult> {
  const cfg = policy.userIdLimitation;
  if (!cfg || !cfg.mode || cfg.mode === 'none') {
    return { active: false, userIds: [], mode: 'none' };
  }
  if (context.helpers?.resolveUserIdLimitation) {
    return await context.helpers.resolveUserIdLimitation(cfg, 'none');
  }
  return await resolveUserIdLimitation(context.sdk, context.userId, cfg, 'none');
}

function resolveEffectiveFilters(policy: NormalizedPolicy, payload: any) {
  const reqMin = normalizeOptionalNumber(payload?.min_runtime_seconds);
  const minRuntimeSeconds =
    reqMin !== null ? Math.max(policy.minRuntimeSeconds, reqMin) : policy.defaultMinRuntimeSeconds;

  const reqMax = normalizeOptionalNumber(payload?.max_runtime_seconds);
  let maxRuntimeSeconds: number | null =
    payload?.max_runtime_seconds === '' || payload?.max_runtime_seconds === null
      ? policy.maxRuntimeSeconds
      : reqMax !== null
        ? reqMax
        : policy.defaultMaxRuntimeSeconds;

  if (policy.maxRuntimeSeconds !== null) {
    maxRuntimeSeconds =
      maxRuntimeSeconds !== null
        ? Math.min(policy.maxRuntimeSeconds, maxRuntimeSeconds)
        : policy.maxRuntimeSeconds;
  }

  const model =
    payload?.model !== undefined ? String(payload.model || '').trim() : policy.defaultModel;
  const connection =
    payload?.connection !== undefined
      ? String(payload.connection || '').trim()
      : policy.defaultConnection;
  const source =
    payload?.source !== undefined ? String(payload.source || '').trim() : policy.defaultSource;

  return {
    minRuntimeSeconds,
    maxRuntimeSeconds,
    model,
    connection,
    source
  };
}

function getQueryModel(q: any): string {
  return String(q?.query?.model || '').trim();
}

function getQueryView(q: any): string {
  return String(q?.query?.view || '').trim();
}

function getQueryConnection(q: any): string {
  return String(q?.connection_name || q?.connection_id || '').trim();
}

function getQuerySource(q: any): string {
  return String(q?.source || '').trim();
}

function getQueryUserId(q: any): string {
  const uid = q?.user?.id ?? q?.user_id;
  return uid !== undefined && uid !== null ? String(uid).trim() : '';
}

function getQueryUserDisplayName(q: any): string {
  const u = q?.user;
  if (!u) return '';
  return (
    String(u.display_name || '').trim() ||
    `${u.first_name || ''} ${u.last_name || ''}`.trim() ||
    (u.id ? `User ${u.id}` : '')
  );
}

function filterPolicyEligibleQueries(
  runningQueries: any[],
  policy: NormalizedPolicy,
  limitation: UserIdLimitationResult
): any[] {
  const allowedUserIds = limitation.active ? new Set(limitation.userIds.map((id) => String(id))) : null;
  const allowedModelsSet = policy.allowedModels.length > 0 ? new Set(policy.allowedModels) : null;
  const allowedConnectionsSet =
    policy.allowedConnections.length > 0 ? new Set(policy.allowedConnections) : null;
  const excludeSourcesSet =
    policy.excludeSources.length > 0
      ? new Set(policy.excludeSources.map((s) => s.toLowerCase()))
      : null;

  return (runningQueries || []).filter((q: any) => {
    const runtime = Number(q?.runtime || 0);
    if (runtime < policy.minRuntimeSeconds) return false;
    if (policy.maxRuntimeSeconds !== null && runtime > policy.maxRuntimeSeconds) return false;

    if (allowedUserIds) {
      const uid = getQueryUserId(q);
      if (!uid || !allowedUserIds.has(uid)) return false;
    }

    if (allowedModelsSet) {
      const model = getQueryModel(q);
      if (!model || !allowedModelsSet.has(model)) return false;
    }

    if (allowedConnectionsSet) {
      const conn = getQueryConnection(q);
      if (!conn || !allowedConnectionsSet.has(conn)) return false;
    }

    if (excludeSourcesSet) {
      const src = getQuerySource(q).toLowerCase();
      if (src && excludeSourcesSet.has(src)) return false;
    }

    return true;
  });
}

function applyUserFilters(
  eligibleQueries: any[],
  filters: {
    minRuntimeSeconds: number;
    maxRuntimeSeconds: number | null;
    model: string;
    connection: string;
    source: string;
  }
): any[] {
  return eligibleQueries.filter((q: any) => {
    const runtime = Number(q?.runtime || 0);
    if (runtime < filters.minRuntimeSeconds) return false;
    if (filters.maxRuntimeSeconds !== null && runtime > filters.maxRuntimeSeconds) return false;
    if (filters.model && getQueryModel(q) !== filters.model) return false;
    if (filters.connection && getQueryConnection(q) !== filters.connection) return false;
    if (filters.source && getQuerySource(q).toLowerCase() !== filters.source.toLowerCase()) {
      return false;
    }
    return true;
  });
}

function sanitizeRunningQuery(q: any) {
  const taskId = String(q?.query_task_id || q?.id || '').trim();
  return {
    query_task_id: taskId,
    id: String(q?.id || taskId),
    runtime: Number(q?.runtime || 0),
    created_at: q?.created_at || null,
    status: String(q?.status || 'running'),
    source: getQuerySource(q),
    connection_name: getQueryConnection(q),
    dialect: String(q?.dialect || ''),
    model: getQueryModel(q),
    view: getQueryView(q),
    user_id: getQueryUserId(q),
    user_name: getQueryUserDisplayName(q),
    look_title: q?.look?.title ? String(q.look.title) : null
  };
}

function buildFilterOptions(eligibleQueries: any[], policy: NormalizedPolicy) {
  const useStaticModels =
    policy.filterOptionsMode === 'all_allowed' && policy.allowedModels.length > 0;
  const useStaticConnections =
    policy.filterOptionsMode === 'all_allowed' && policy.allowedConnections.length > 0;

  const models = useStaticModels
    ? [...policy.allowedModels].sort()
    : Array.from(new Set(eligibleQueries.map(getQueryModel).filter(Boolean))).sort();

  const connections = useStaticConnections
    ? [...policy.allowedConnections].sort()
    : Array.from(new Set(eligibleQueries.map(getQueryConnection).filter(Boolean))).sort();

  const sources = Array.from(new Set(eligibleQueries.map(getQuerySource).filter(Boolean))).sort();

  return { models, connections, sources };
}

async function previewQueriesAction(
  context: WorkflowContext,
  policy: NormalizedPolicy,
  payload: any
): Promise<any> {
  const [runningQueries, limitation] = await Promise.all([
    context.sdk.ok(context.sdk.all_running_queries()),
    resolveQueryLimitation(context, policy)
  ]);

  const eligibleQueries = filterPolicyEligibleQueries(runningQueries || [], policy, limitation);
  const filters = resolveEffectiveFilters(policy, payload);
  const matchingQueries = applyUserFilters(eligibleQueries, filters)
    .map(sanitizeRunningQuery)
    .filter((q) => Boolean(q.query_task_id))
    .sort((a, b) => b.runtime - a.runtime);

  return {
    queries: matchingQueries,
    total_running: (runningQueries || []).length,
    eligible_count: eligibleQueries.length,
    filter_options: buildFilterOptions(eligibleQueries, policy),
    policy: {
      min_runtime_seconds: policy.minRuntimeSeconds,
      max_runtime_seconds: policy.maxRuntimeSeconds,
      allowed_models: policy.allowedModels,
      allowed_connections: policy.allowedConnections,
      filter_options_mode: policy.filterOptionsMode,
      exclude_sources: policy.excludeSources,
      user_id_limitation_mode: limitation.mode
    },
    applied_filters: {
      min_runtime_seconds: filters.minRuntimeSeconds,
      max_runtime_seconds: filters.maxRuntimeSeconds,
      model: filters.model,
      connection: filters.connection,
      source: filters.source
    }
  };
}

async function killQueriesAction(
  context: WorkflowContext,
  policy: NormalizedPolicy,
  payload: any
): Promise<any> {
  const [runningQueries, limitation] = await Promise.all([
    context.sdk.ok(context.sdk.all_running_queries()),
    resolveQueryLimitation(context, policy)
  ]);

  const eligibleQueries = filterPolicyEligibleQueries(runningQueries || [], policy, limitation);
  const filters = resolveEffectiveFilters(policy, payload);
  const matchingQueries = applyUserFilters(eligibleQueries, filters);

  const eligibleTaskIds = new Set<string>(
    matchingQueries
      .map((q: any) => String(q?.query_task_id || q?.id || '').trim())
      .filter(Boolean)
  );

  let taskIdsToKill: string[];
  let skippedTasks: string[] = [];

  if (Array.isArray(payload?.query_task_ids)) {
    const requestedIds: string[] = Array.from(
      new Set<string>(
        payload.query_task_ids.map((id: any) => String(id || '').trim()).filter(Boolean)
      )
    );
    taskIdsToKill = requestedIds.filter((id) => eligibleTaskIds.has(id));
    skippedTasks = requestedIds.filter((id) => !eligibleTaskIds.has(id));
  } else {
    taskIdsToKill = Array.from(eligibleTaskIds);
  }

  const killed: string[] = [];
  const errors: string[] = [];

  await runWithConcurrency(taskIdsToKill, 10, async (taskId: string) => {
    try {
      await context.sdk.ok(context.sdk.kill_query(taskId));
      killed.push(taskId);
    } catch (err: any) {
      console.error(`Failed to kill query task ${taskId}:`, err);
      errors.push(taskId);
    }
  });

  return {
    message:
      killed.length > 0
        ? `Successfully terminated ${killed.length} query(s) running longer than ${filters.minRuntimeSeconds}s.`
        : `No eligible running queries were terminated.`,
    min_runtime_seconds: filters.minRuntimeSeconds,
    total_running: (runningQueries || []).length,
    killed_count: killed.length,
    killed_tasks: killed,
    skipped_count: skippedTasks.length,
    skipped_tasks: skippedTasks,
    errors_count: errors.length
  };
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
