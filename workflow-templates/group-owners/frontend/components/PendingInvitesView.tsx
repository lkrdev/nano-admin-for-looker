import React, { useEffect, useState } from 'react';

interface PendingInvitesViewProps {
  workflowId: string;
  callBackend: (action: string, payload?: any) => Promise<any>;
  addLog: (msg: string) => void;
  onBack: () => void;
  onResponded: () => void;
}

export const PendingInvitesView: React.FC<PendingInvitesViewProps> = ({
  workflowId,
  callBackend,
  addLog,
  onBack,
  onResponded
}) => {
  // 1. Hook Declarations
  const [loading, setLoading] = useState<boolean>(true);
  const [actionLoadingId, setActionLoadingId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [invites, setInvites] = useState<any[]>([]);

  useEffect(handleFetchInvites, []);

  // 2. Returned Component JSX
  return (
    <div style={{ padding: '24px', maxWidth: '1000px', margin: '0 auto', fontFamily: 'Inter, system-ui, sans-serif', color: '#1e293b' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '20px' }}>
        <div>
          <h1 style={{ margin: 0, fontSize: '20px', fontWeight: 700, color: '#0f172a' }}>
            Pending Group Membership Invites
          </h1>
          <p style={{ margin: '4px 0 0 0', fontSize: '13px', color: '#64748b' }}>
            Review the group permissions and scope impact below before accepting or declining an invite (route: <code>#/{workflowId}/invites</code>).
          </p>
        </div>
        <div style={{ display: 'flex', gap: '8px' }}>
          <button onClick={handleFetchInvites} style={secondaryButtonStyle} disabled={loading}>
            Refresh
          </button>
          <button onClick={onBack} style={secondaryButtonStyle}>
            Back to Owned Groups
          </button>
        </div>
      </div>

      {errorMsg && (
        <div style={{ padding: '12px 16px', borderRadius: '8px', background: '#fef2f2', border: '1px solid #fecaca', color: '#991b1b', marginBottom: '16px', fontSize: '13px' }}>
          <strong>Error:</strong> {errorMsg}
        </div>
      )}

      {statusMsg && (
        <div style={{ padding: '12px 16px', borderRadius: '8px', background: '#ecfdf5', border: '1px solid #a7f3d0', color: '#065f46', marginBottom: '16px', fontSize: '13px' }}>
          {statusMsg}
        </div>
      )}

      {loading ? (
        <div style={{ padding: '40px', textAlign: 'center', color: '#64748b', fontSize: '13px' }}>
          Loading pending invites...
        </div>
      ) : invites.length === 0 ? (
        <div style={{ padding: '40px', textAlign: 'center', background: '#f8fafc', borderRadius: '8px', border: '1px solid #e2e8f0', color: '#64748b', fontSize: '13px' }}>
          You have no pending group membership invites.
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
          {invites.map((inv: any) => {
            const isScopeGroup = Array.isArray(inv.scope_usage) && inv.scope_usage.length > 0;
            const busy = actionLoadingId === inv.group_id;
            return (
              <div
                key={inv.group_id}
                style={{
                  background: '#ffffff',
                  border: isScopeGroup ? '1px solid #f59e0b' : '1px solid #e2e8f0',
                  borderRadius: '10px',
                  padding: '16px 20px',
                  boxShadow: '0 1px 2px rgba(0,0,0,0.04)'
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '16px' }}>
                  <div>
                    <div style={{ fontSize: '15px', fontWeight: 700, color: '#0f172a' }}>
                      {inv.group_name} <code style={{ fontSize: '12px', color: '#64748b', fontWeight: 400 }}>(ID: {inv.group_id})</code>
                    </div>
                    <div style={{ fontSize: '12px', color: '#64748b', marginTop: '4px' }}>
                      Invited: {new Date(inv.invited_at).toLocaleString()} • Expires: {new Date(inv.expires_at).toLocaleString()}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: '8px' }}>
                    <button
                      onClick={() => handleRespond(inv.group_id, 'accept')}
                      disabled={busy}
                      style={primaryButtonStyle}
                    >
                      {busy ? 'Processing...' : 'Accept Invite'}
                    </button>
                    <button
                      onClick={() => handleRespond(inv.group_id, 'decline')}
                      disabled={busy}
                      style={dangerButtonStyle}
                    >
                      Decline
                    </button>
                  </div>
                </div>

                {/* Roles */}
                <div style={{ marginTop: '12px', fontSize: '12px' }}>
                  <span style={{ fontWeight: 600, color: '#334155', marginRight: '6px' }}>Assigned Roles:</span>
                  {Array.isArray(inv.roles) && inv.roles.length > 0 ? (
                    inv.roles.map((r: any) => (
                      <span key={r.id} style={rolePillStyle}>
                        {r.name}
                      </span>
                    ))
                  ) : (
                    <span style={{ color: '#64748b' }}>None directly assigned</span>
                  )}
                </div>

                {/* Scope Group Usage Warning */}
                {isScopeGroup && (
                  <div style={{ marginTop: '12px', padding: '10px 12px', borderRadius: '6px', background: '#fffbeb', border: '1px solid #fde68a', fontSize: '12px', color: '#92400e' }}>
                    <strong>Scope Group Notice:</strong> This group is configured as an active Scope Group for the following Nano Admin workflow(s). Joining it may allow delegated administrators of those workflows to view or manage your account/resources:
                    <ul style={{ margin: '6px 0 0 18px', padding: 0 }}>
                      {inv.scope_usage.map((u: any, idx: number) => (
                        <li key={`${u.workflow_id}-${idx}`}>
                          <strong>{u.workflow_label}</strong> (<code>{u.template}</code>, attribute: <code>{u.attribute_name}</code>)
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );

  // 3. Hoisted Function Implementations
  function handleFetchInvites() {
    setLoading(true);
    setErrorMsg(null);
    callBackend('list_my_invites', {})
      .then((res) => {
        setInvites(res?.invites || []);
      })
      .catch((err) => {
        setErrorMsg(err.message || 'Failed to load pending invites.');
      })
      .finally(() => {
        setLoading(false);
      });
  }

  function handleRespond(groupId: string, decision: 'accept' | 'decline') {
    setActionLoadingId(groupId);
    setErrorMsg(null);
    setStatusMsg(null);
    callBackend('respond_to_invite', { group_id: groupId, decision })
      .then((res) => {
        addLog(res?.message || `${decision} invite for group ${groupId}`);
        setStatusMsg(res?.message || `Updated invite for group ${groupId}.`);
        handleFetchInvites();
        onResponded();
      })
      .catch((err) => {
        setErrorMsg(err.message || `Failed to ${decision} invite.`);
      })
      .finally(() => {
        setActionLoadingId(null);
      });
  }
};

const primaryButtonStyle: React.CSSProperties = {
  padding: '7px 14px',
  borderRadius: '6px',
  border: 'none',
  background: '#2563eb',
  color: '#ffffff',
  fontSize: '12px',
  fontWeight: 600,
  cursor: 'pointer'
};

const secondaryButtonStyle: React.CSSProperties = {
  padding: '7px 14px',
  borderRadius: '6px',
  border: '1px solid #cbd5e1',
  background: '#ffffff',
  color: '#334155',
  fontSize: '12px',
  fontWeight: 600,
  cursor: 'pointer'
};

const dangerButtonStyle: React.CSSProperties = {
  padding: '7px 14px',
  borderRadius: '6px',
  border: '1px solid #fecaca',
  background: '#fef2f2',
  color: '#b91c1c',
  fontSize: '12px',
  fontWeight: 600,
  cursor: 'pointer'
};

const rolePillStyle: React.CSSProperties = {
  display: 'inline-block',
  padding: '2px 8px',
  marginRight: '4px',
  borderRadius: '10px',
  background: '#eef2ff',
  color: '#3730a3',
  fontSize: '11px',
  fontWeight: 600
};
