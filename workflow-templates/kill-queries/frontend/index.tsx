import React, { useEffect, useState } from 'react';

export interface KillQueriesParameters {
  min_runtime_seconds?: number;
  max_runtime_seconds?: number | null;
  default_min_runtime_seconds?: number;
  default_max_runtime_seconds?: number | null;
  allowed_models?: string[];
  allowed_connections?: string[];
  filter_options_mode?: 'in_scope_queries' | 'all_allowed';
  exclude_sources?: string[];
  default_model?: string;
  default_connection?: string;
  default_source?: string;
  user_id_limitation?: {
    mode?: string;
    attribute_name?: string;
    include_subgroups?: boolean;
  };
}

export interface WorkflowComponentProps {
  workflowId: string;
  label: string;
  parameters: KillQueriesParameters;
  coreSDK: any;
  extensionSDK: any;
  addLog: (msg: string) => void;
  callBackend: (action: string, payload?: any) => Promise<any>;
}

interface PreviewQueryRow {
  query_task_id: string;
  id: string;
  runtime: number;
  created_at: string | null;
  status: string;
  source: string;
  connection_name: string;
  dialect: string;
  model: string;
  view: string;
  user_id: string;
  user_name: string;
  look_title: string | null;
}

const KillQueriesWorkflow: React.FC<WorkflowComponentProps> = ({
  label,
  parameters,
  addLog,
  callBackend
}) => {
  // 1. Hook Declarations
  const rawPolicyMin = Number(parameters?.min_runtime_seconds);
  const policyMin =
    parameters?.min_runtime_seconds !== undefined &&
    parameters?.min_runtime_seconds !== null &&
    Number.isFinite(rawPolicyMin) &&
    rawPolicyMin >= 0
      ? rawPolicyMin
      : 600;
  const policyMax =
    parameters?.max_runtime_seconds !== undefined && parameters?.max_runtime_seconds !== null
      ? Number(parameters.max_runtime_seconds)
      : null;
  const rawDefaultMin = Number(parameters?.default_min_runtime_seconds);
  const initialMin =
    parameters?.default_min_runtime_seconds !== undefined &&
    parameters?.default_min_runtime_seconds !== null &&
    Number.isFinite(rawDefaultMin)
      ? Math.max(policyMin, rawDefaultMin)
      : policyMin;
  const initialMax =
    parameters?.default_max_runtime_seconds !== undefined &&
    parameters?.default_max_runtime_seconds !== null
      ? String(parameters.default_max_runtime_seconds)
      : policyMax !== null
        ? String(policyMax)
        : '';

  const [loading, setLoading] = useState<boolean>(true);
  const [killing, setKilling] = useState<boolean>(false);
  const [previewData, setPreviewData] = useState<any | null>(null);
  const [selectedTaskIds, setSelectedTaskIds] = useState<string[]>([]);
  const [minRuntimeInput, setMinRuntimeInput] = useState<string>(String(initialMin));
  const [maxRuntimeInput, setMaxRuntimeInput] = useState<string>(initialMax);
  const [selectedModel, setSelectedModel] = useState<string>(parameters?.default_model || '');
  const [selectedConnection, setSelectedConnection] = useState<string>(
    parameters?.default_connection || ''
  );
  const [selectedSource, setSelectedSource] = useState<string>(parameters?.default_source || '');
  const [statusMsg, setStatusMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );
  const [lastRefreshedAt, setLastRefreshedAt] = useState<number | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const useAllAllowedOptions = parameters?.filter_options_mode === 'all_allowed';
  const queries: PreviewQueryRow[] = previewData?.queries || [];
  const modelOptions: string[] =
    useAllAllowedOptions && Array.isArray(parameters?.allowed_models) && parameters.allowed_models.length > 0
      ? [...parameters.allowed_models].sort()
      : previewData?.filter_options?.models || [];
  const connectionOptions: string[] =
    useAllAllowedOptions && Array.isArray(parameters?.allowed_connections) && parameters.allowed_connections.length > 0
      ? [...parameters.allowed_connections].sort()
      : previewData?.filter_options?.connections || [];
  const sourceOptions: string[] = previewData?.filter_options?.sources || [];
  const allSelected = queries.length > 0 && selectedTaskIds.length === queries.length;

  useEffect(handleInitialLoad, []);
  useEffect(handleClockTick, [lastRefreshedAt]);

  // 2. Returned Component JSX
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      {/* Header & Primary Action */}
      <div style={cardStyle}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'flex-start',
            flexWrap: 'wrap',
            gap: '12px'
          }}
        >
          <div>
            <h2 style={{ margin: '0 0 4px 0', fontSize: '18px', fontWeight: 700, color: '#0f172a' }}>
              {label || 'Kill Long-Running Queries'}
            </h2>
            <p style={{ margin: 0, fontSize: '13px', color: '#64748b' }}>
              Policy minimum runtime: <strong>{formatDuration(policyMin)}</strong>
              {policyMax !== null ? (
                <>
                  {' '}• Max bound: <strong>{formatDuration(policyMax)}</strong>
                </>
              ) : null}
              {previewData ? (
                <>
                  {' '}• Matching: <strong>{queries.length}</strong> of {previewData.total_running}{' '}
                  running
                </>
              ) : null}
            </p>
          </div>

          <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
            <button
              type="button"
              onClick={handleRefreshClick}
              disabled={loading || killing}
              style={secondaryBtnStyle}
            >
              {loading ? 'Refreshing...' : 'Refresh'}
            </button>
            <button
              type="button"
              onClick={handleKillSelected}
              disabled={loading || killing || selectedTaskIds.length === 0}
              style={{
                ...dangerBtnStyle,
                opacity: loading || killing || selectedTaskIds.length === 0 ? 0.55 : 1,
                cursor:
                  loading || killing || selectedTaskIds.length === 0 ? 'not-allowed' : 'pointer'
              }}
            >
              {killing
                ? 'Terminating...'
                : `Kill Selected Queries (${selectedTaskIds.length})`}
            </button>
          </div>
        </div>

        {/* Filter Bar */}
        <form
          onSubmit={handleApplyFilters}
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: '10px',
            alignItems: 'flex-end',
            marginTop: '16px',
            paddingTop: '14px',
            borderTop: '1px solid #e2e8f0'
          }}
        >
          <label style={filterLabelStyle}>
            <span>Min Age (s)</span>
            <input
              type="number"
              min={policyMin}
              max={policyMax !== null ? policyMax : undefined}
              value={minRuntimeInput}
              onChange={(e) => setMinRuntimeInput(e.target.value)}
              style={{ ...inputStyle, width: '110px' }}
            />
          </label>

          <label style={filterLabelStyle}>
            <span>Max Age (s)</span>
            <input
              type="number"
              min={policyMin}
              max={policyMax !== null ? policyMax : undefined}
              placeholder="No limit"
              value={maxRuntimeInput}
              onChange={(e) => setMaxRuntimeInput(e.target.value)}
              style={{ ...inputStyle, width: '110px' }}
            />
          </label>

          <label style={filterLabelStyle}>
            <span>Connection</span>
            <select
              value={selectedConnection}
              onChange={(e) => setSelectedConnection(e.target.value)}
              style={{ ...inputStyle, minWidth: '160px' }}
            >
              <option value="">All Connections</option>
              {connectionOptions.map((conn) => (
                <option key={conn} value={conn}>
                  {conn}
                </option>
              ))}
            </select>
          </label>

          <label style={filterLabelStyle}>
            <span>Model</span>
            <select
              value={selectedModel}
              onChange={(e) => setSelectedModel(e.target.value)}
              style={{ ...inputStyle, minWidth: '150px' }}
            >
              <option value="">All Models</option>
              {modelOptions.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </label>

          <label style={filterLabelStyle}>
            <span>Source</span>
            <select
              value={selectedSource}
              onChange={(e) => setSelectedSource(e.target.value)}
              style={{ ...inputStyle, minWidth: '140px' }}
            >
              <option value="">All Sources</option>
              {sourceOptions.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </label>

          <button type="submit" disabled={loading || killing} style={primaryBtnStyle}>
            Apply Filters
          </button>
          <button
            type="button"
            onClick={handleResetFilters}
            disabled={loading || killing}
            style={secondaryBtnStyle}
          >
            Reset Defaults
          </button>
        </form>
      </div>

      {/* Status / Error Banner */}
      {statusMsg && (
        <div
          style={{
            padding: '10px 14px',
            borderRadius: '6px',
            fontSize: '13px',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '12px',
            background: statusMsg.type === 'error' ? '#fef2f2' : '#f0fdf4',
            border: `1px solid ${statusMsg.type === 'error' ? '#fecaca' : '#bbf7d0'}`,
            color: statusMsg.type === 'error' ? '#991b1b' : '#166534'
          }}
        >
          <span>{statusMsg.text}</span>
          {!previewData && (
            <button type="button" onClick={handleRefreshClick} style={secondaryBtnStyle}>
              Retry
            </button>
          )}
        </div>
      )}

      {/* Preview Table */}
      {loading && !previewData ? (
        <div style={cardStyle}>Scanning running Looker queries...</div>
      ) : !previewData ? null : (
        <div style={cardStyle}>
          {lastRefreshedAt !== null && (
            <div style={refreshBannerStyle}>
              <span>
                Refreshed <strong>{formatTimeAgo(nowMs - lastRefreshedAt)}</strong> ago
              </span>
              <button
                type="button"
                onClick={handleRefreshClick}
                disabled={loading || killing}
                title="Refresh query preview"
                aria-label="Refresh query preview"
                style={{
                  ...iconBtnStyle,
                  opacity: loading || killing ? 0.5 : 1,
                  cursor: loading || killing ? 'not-allowed' : 'pointer'
                }}
              >
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                  <polyline points="21 3 21 9 15 9" />
                </svg>
              </button>
            </div>
          )}

          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              marginBottom: '12px'
            }}
          >
            <h3 style={{ margin: 0, fontSize: '15px', fontWeight: 700, color: '#0f172a' }}>
              Preview of Queries to Terminate ({queries.length})
            </h3>
            {queries.length > 0 && (
              <span style={{ fontSize: '12px', color: '#64748b' }}>
                {selectedTaskIds.length} of {queries.length} selected
              </span>
            )}
          </div>

          {queries.length === 0 ? (
            <div style={{ fontSize: '13px', color: '#64748b', padding: '12px 0' }}>
              No running queries match the current filters and policy bounds.
            </div>
          ) : (
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
                <thead>
                  <tr
                    style={{
                      background: '#f8fafc',
                      borderBottom: '1px solid #e2e8f0',
                      textAlign: 'left',
                      color: '#475569'
                    }}
                  >
                    <th style={{ padding: '8px 10px', width: '36px' }}>
                      <input
                        type="checkbox"
                        checked={allSelected}
                        onChange={handleToggleSelectAll}
                        aria-label="Select all queries"
                      />
                    </th>
                    <th style={{ padding: '8px 10px' }}>Runtime</th>
                    <th style={{ padding: '8px 10px' }}>User</th>
                    <th style={{ padding: '8px 10px' }}>Model / Explore</th>
                    <th style={{ padding: '8px 10px' }}>Connection</th>
                    <th style={{ padding: '8px 10px' }}>Source</th>
                    <th style={{ padding: '8px 10px' }}>Status</th>
                    <th style={{ padding: '8px 10px' }}>Task ID</th>
                  </tr>
                </thead>
                <tbody>
                  {queries.map((q) => {
                    const checked = selectedTaskIds.includes(q.query_task_id);
                    return (
                      <tr
                        key={q.query_task_id}
                        style={{
                          borderBottom: '1px solid #f1f5f9',
                          background: checked ? '#fef2f2' : 'transparent'
                        }}
                      >
                        <td style={{ padding: '8px 10px' }}>
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => handleToggleRow(q.query_task_id)}
                            aria-label={`Select query ${q.query_task_id}`}
                          />
                        </td>
                        <td style={{ padding: '8px 10px', fontWeight: 700, color: '#b91c1c' }}>
                          {formatDuration(q.runtime)}
                        </td>
                        <td style={{ padding: '8px 10px' }}>
                          {q.user_name || (q.user_id ? `User ${q.user_id}` : 'System')}
                        </td>
                        <td style={{ padding: '8px 10px' }}>
                          {q.model ? (
                            <span>
                              <strong>{q.model}</strong>
                              {q.view ? ` / ${q.view}` : ''}
                            </span>
                          ) : (
                            <span style={{ color: '#94a3b8' }}>—</span>
                          )}
                        </td>
                        <td style={{ padding: '8px 10px' }}>
                          {q.connection_name || <span style={{ color: '#94a3b8' }}>—</span>}
                        </td>
                        <td style={{ padding: '8px 10px' }}>
                          <span style={pillStyle}>{q.source || 'unknown'}</span>
                        </td>
                        <td style={{ padding: '8px 10px', color: '#475569' }}>{q.status}</td>
                        <td
                          style={{
                            padding: '8px 10px',
                            fontFamily: 'monospace',
                            fontSize: '11px',
                            color: '#64748b'
                          }}
                        >
                          {q.query_task_id}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );

  // 3. Hoisted Function Implementations
  function buildFilterPayload(overrides?: {
    min?: string;
    max?: string;
    model?: string;
    connection?: string;
    source?: string;
  }) {
    const minStr = overrides?.min !== undefined ? overrides.min : minRuntimeInput;
    const maxStr = overrides?.max !== undefined ? overrides.max : maxRuntimeInput;
    const parsedMin = Number(minStr);
    const effectiveMin =
      Number.isFinite(parsedMin) && parsedMin >= policyMin ? parsedMin : policyMin;
    const parsedMax = maxStr.trim() !== '' ? Number(maxStr) : null;

    return {
      min_runtime_seconds: effectiveMin,
      max_runtime_seconds:
        parsedMax !== null && Number.isFinite(parsedMax) ? parsedMax : null,
      model: overrides?.model !== undefined ? overrides.model : selectedModel,
      connection:
        overrides?.connection !== undefined ? overrides.connection : selectedConnection,
      source: overrides?.source !== undefined ? overrides.source : selectedSource
    };
  }

  function handleInitialLoad() {
    fetchPreview(buildFilterPayload());
  }

  function handleClockTick() {
    if (lastRefreshedAt === null) return;
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }

  async function fetchPreview(filterPayload: Record<string, any>, preserveStatus = false) {
    setLoading(true);
    if (!preserveStatus) {
      setStatusMsg(null);
    }
    try {
      const res = await callBackend('preview_queries', filterPayload);
      const refreshedAt = Date.now();
      setPreviewData(res);
      setLastRefreshedAt(refreshedAt);
      setNowMs(refreshedAt);
      const allIds = (res?.queries || []).map((q: PreviewQueryRow) => q.query_task_id);
      setSelectedTaskIds(allIds);
      addLog(`Previewed ${allIds.length} running query(s) matching filters.`);
    } catch (err: any) {
      setStatusMsg({ type: 'error', text: err?.message || String(err) });
      addLog(`Failed to preview running queries: ${err?.message || String(err)}`);
    } finally {
      setLoading(false);
    }
  }

  function handleApplyFilters(e: React.FormEvent) {
    e.preventDefault();
    fetchPreview(buildFilterPayload());
  }

  function handleRefreshClick() {
    fetchPreview(buildFilterPayload());
  }

  function handleResetFilters() {
    const resetMin = String(initialMin);
    const resetMax = initialMax;
    const resetModel = parameters?.default_model || '';
    const resetConn = parameters?.default_connection || '';
    const resetSource = parameters?.default_source || '';
    setMinRuntimeInput(resetMin);
    setMaxRuntimeInput(resetMax);
    setSelectedModel(resetModel);
    setSelectedConnection(resetConn);
    setSelectedSource(resetSource);
    fetchPreview(
      buildFilterPayload({
        min: resetMin,
        max: resetMax,
        model: resetModel,
        connection: resetConn,
        source: resetSource
      })
    );
  }

  function handleToggleSelectAll() {
    if (allSelected) {
      setSelectedTaskIds([]);
    } else {
      setSelectedTaskIds(queries.map((q) => q.query_task_id));
    }
  }

  function handleToggleRow(taskId: string) {
    setSelectedTaskIds((prev) =>
      prev.includes(taskId) ? prev.filter((id) => id !== taskId) : [...prev, taskId]
    );
  }

  async function handleKillSelected() {
    if (selectedTaskIds.length === 0) return;
    setKilling(true);
    setStatusMsg(null);
    const filterPayload = buildFilterPayload();
    addLog(`Terminating ${selectedTaskIds.length} selected query(s)...`);
    try {
      const res = await callBackend('kill_queries', {
        ...filterPayload,
        query_task_ids: selectedTaskIds
      });
      const detailParts = [res?.message || `Terminated ${res?.killed_count || 0} query(s).`];
      if (res?.skipped_count > 0) {
        detailParts.push(`${res.skipped_count} skipped (already completed or out of scope).`);
      }
      if (res?.errors_count > 0) {
        detailParts.push(`${res.errors_count} failed.`);
      }
      const summary = detailParts.join(' ');
      setStatusMsg({ type: 'success', text: summary });
      addLog(summary);
      await fetchPreview(filterPayload, true);
    } catch (err: any) {
      const msg = err?.message || String(err);
      setStatusMsg({ type: 'error', text: msg });
      addLog(`Failed to terminate queries: ${msg}`);
    } finally {
      setKilling(false);
    }
  }
};

function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds || 0));
  if (s < 60) return `${s}s`;
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  if (mins < 60) return `${mins}m ${rem}s`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return `${hrs}h ${remMins}m`;
}

function formatTimeAgo(elapsedMs: number): string {
  const secs = Math.max(0, Math.floor((elapsedMs || 0) / 1000));
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  const remSecs = secs % 60;
  if (mins < 60) return remSecs > 0 ? `${mins}m ${remSecs}s` : `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hrs}h ${remMins}m` : `${hrs}h`;
}

const refreshBannerStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
  padding: '6px 10px',
  marginBottom: '12px',
  borderRadius: '6px',
  background: '#f8fafc',
  border: '1px solid #e2e8f0',
  fontSize: '12px',
  color: '#475569'
};

const iconBtnStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: '26px',
  height: '26px',
  padding: 0,
  borderRadius: '6px',
  border: '1px solid #cbd5e1',
  background: '#ffffff',
  color: '#334155',
  cursor: 'pointer'
};

const cardStyle: React.CSSProperties = {
  background: '#ffffff',
  border: '1px solid #e2e8f0',
  borderRadius: '8px',
  padding: '16px 20px'
};

const filterLabelStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: '4px',
  fontSize: '11px',
  fontWeight: 600,
  color: '#475569'
};

const inputStyle: React.CSSProperties = {
  padding: '6px 10px',
  borderRadius: '6px',
  border: '1px solid #cbd5e1',
  fontSize: '12px',
  color: '#0f172a',
  background: '#ffffff'
};

const primaryBtnStyle: React.CSSProperties = {
  padding: '6px 12px',
  borderRadius: '6px',
  border: 'none',
  background: '#2563eb',
  color: '#ffffff',
  fontSize: '12px',
  fontWeight: 600,
  cursor: 'pointer'
};

const secondaryBtnStyle: React.CSSProperties = {
  padding: '6px 12px',
  borderRadius: '6px',
  border: '1px solid #cbd5e1',
  background: '#ffffff',
  color: '#334155',
  fontSize: '12px',
  fontWeight: 600,
  cursor: 'pointer'
};

const dangerBtnStyle: React.CSSProperties = {
  padding: '6px 14px',
  borderRadius: '6px',
  border: 'none',
  background: '#dc2626',
  color: '#ffffff',
  fontSize: '12px',
  fontWeight: 600,
  cursor: 'pointer'
};

const pillStyle: React.CSSProperties = {
  display: 'inline-block',
  padding: '2px 8px',
  borderRadius: '999px',
  background: '#f1f5f9',
  color: '#334155',
  fontSize: '11px',
  fontWeight: 600
};

export default KillQueriesWorkflow;
