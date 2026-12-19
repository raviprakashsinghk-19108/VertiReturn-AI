import React, { useEffect, useState } from 'react';
import { Bot, CheckCircle2, ShieldAlert, ShieldCheck, XCircle, Clock } from 'lucide-react';
import type {
  AdminAgentSettings,
  AuthAuditLog,
  AuthUser,
  Permission,
  UserRole,
} from '../types.ts';
import { formatDateTime } from '../utils/format.ts';

interface AdminPanelProps {
  authToken: string;
  users: AuthUser[];
  auditLogs: AuthAuditLog[];
  agentSettings?: AdminAgentSettings;
  onRefreshState: () => Promise<void>;
}

const PERMISSION_META: Array<{ key: Permission; label: string; group: string }> = [
  { key: 'orders:create', label: 'List orders', group: 'Customer' },
  { key: 'media:upload', label: 'Upload image & video', group: 'Customer' },
  { key: 'live_cam:use', label: 'Run live camera test', group: 'Customer' },
  { key: 'returns:submit', label: 'Submit return requests', group: 'Customer' },
  { key: 'bills:manage', label: 'Add customer bills', group: 'Seller' },
  { key: 'returns:resolve', label: 'Resolve routed returns', group: 'Seller' },
  { key: 'delivery:upload', label: 'Upload delivery proofs', group: 'Delivery' },
  { key: 'proofs:view', label: 'View 7-day proof vault', group: 'Shared' },
  { key: 'broker:view', label: 'View Agent CHECK log', group: 'Shared' },
];

const DEFAULT_ROLE_PERMS: Record<Exclude<UserRole, 'admin'>, Permission[]> = {
  customer: ['orders:create', 'media:upload', 'live_cam:use', 'returns:submit', 'broker:view'],
  seller: ['bills:manage', 'returns:resolve', 'proofs:view', 'broker:view'],
  delivery: ['delivery:upload', 'proofs:view'],
};

type UserFilter = 'all' | 'pending' | 'verified' | 'blocked';

export function AdminPanel({
  authToken,
  users,
  auditLogs,
  agentSettings,
  onRefreshState,
}: AdminPanelProps) {
  const manageableUsers = users.filter((u) => u.role !== 'admin');
  const [filter, setFilter] = useState<UserFilter>('all');
  const [selectedUserId, setSelectedUserId] = useState<string>('');
  const [editRole, setEditRole] = useState<Exclude<UserRole, 'admin'>>('customer');
  const [editPerms, setEditPerms] = useState<Permission[]>([]);
  const [editAuthorized, setEditAuthorized] = useState<boolean>(true);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [agentBusy, setAgentBusy] = useState(false);
  const [agentFeedback, setAgentFeedback] = useState('');
  const [agentError, setAgentError] = useState('');
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');

  const filteredUsers = manageableUsers.filter((u) => {
    if (filter === 'pending') return u.verificationStatus === 'pending';
    if (filter === 'verified') return u.verificationStatus === 'verified';
    if (filter === 'blocked')
      return u.verificationStatus === 'rejected' || u.verificationStatus === 'suspended';
    return true;
  });

  const selectedUser =
    filteredUsers.find((u) => u.id === selectedUserId) || filteredUsers[0] || null;

  useEffect(() => {
    if (!selectedUser) return;
    const roleSafe: Exclude<UserRole, 'admin'> =
      selectedUser.role === 'seller' || selectedUser.role === 'delivery'
        ? selectedUser.role
        : 'customer';
    setEditRole(roleSafe);
    setEditPerms(
      selectedUser.verificationStatus === 'pending'
        ? DEFAULT_ROLE_PERMS[roleSafe]
        : selectedUser.permissions || [],
    );
    setEditAuthorized(selectedUser.authorized);
    setNote('');
    setError('');
    setFeedback('');
  }, [selectedUser?.id, selectedUser?.verificationStatus]);

  const togglePerm = (perm: Permission) => {
    setEditPerms((prev) =>
      prev.includes(perm) ? prev.filter((p) => p !== perm) : [...prev, perm],
    );
  };

  const handleVerifyAction = async (action: 'verify' | 'reject' | 'suspend') => {
    if (!selectedUser) return;
    setSaving(true);
    setError('');
    setFeedback('');
    try {
      const resp = await fetch(`/api/admin/users/${selectedUser.id}/verify`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${authToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          action,
          note,
          permissions: action === 'verify' ? editPerms : [],
        }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data.error || 'Could not update verification status.');
      }
      await onRefreshState();
      setNote('');
      setFeedback(
        action === 'verify'
          ? `${selectedUser.name} is now verified and authorized with ${editPerms.length} permission(s).`
          : action === 'reject'
            ? `${selectedUser.name}'s verification was rejected.`
            : `${selectedUser.name} has been suspended and authorization revoked.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Action failed.');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveAuthorization = async () => {
    if (!selectedUser) return;
    setSaving(true);
    setError('');
    setFeedback('');
    try {
      const resp = await fetch(`/api/admin/users/${selectedUser.id}/authorization`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${authToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          role: editRole,
          permissions: editPerms,
          authorized: editAuthorized,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data.error || 'Could not save authorization changes.');
      }
      await onRefreshState();
      setFeedback(`Authorization updated for ${selectedUser.name}. Changes take effect immediately.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Update failed.');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleAgent = async () => {
    const nextValue = !(agentSettings?.autoApproveEnabled ?? true);
    setAgentBusy(true);
    setAgentError('');
    setAgentFeedback('');
    try {
      const resp = await fetch('/api/admin/agent/settings', {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${authToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ autoApproveEnabled: nextValue }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Could not update AI Agent settings.');
      await onRefreshState();
      setAgentFeedback(
        nextValue
          ? 'AI Access Agent auto-approval enabled for new Customer, Seller, and Delivery sign-ups.'
          : 'AI Access Agent paused. New registrations will wait for manual Admin verification.',
      );
    } catch (err) {
      setAgentError(err instanceof Error ? err.message : 'Update failed.');
    } finally {
      setAgentBusy(false);
    }
  };

  const handleRunAgentAllPending = async () => {
    setAgentBusy(true);
    setAgentError('');
    setAgentFeedback('');
    try {
      const resp = await fetch('/api/admin/agent/run-pending', {
        method: 'POST',
        headers: { Authorization: `Bearer ${authToken}` },
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'AI Agent run failed.');
      await onRefreshState();
      setAgentFeedback(
        data.processed === 0
          ? 'No pending accounts to review right now.'
          : `Processed ${data.processed} pending account(s): ${data.approvedCount} approved, ${data.flaggedCount} flagged for manual review.`,
      );
    } catch (err) {
      setAgentError(err instanceof Error ? err.message : 'AI Agent run failed.');
    } finally {
      setAgentBusy(false);
    }
  };

  const handleRunAgentSingle = async () => {
    if (!selectedUser) return;
    setSaving(true);
    setError('');
    setFeedback('');
    try {
      const resp = await fetch(`/api/admin/users/${selectedUser.id}/ai-review`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${authToken}` },
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'AI Agent review failed.');
      await onRefreshState();
      if (data.decision?.approved) {
        setFeedback(
          `AI Agent verified ${selectedUser.name} as ${selectedUser.role}: ${data.decision.reason}`,
        );
      } else {
        setError(
          `AI Agent flagged ${selectedUser.name} for manual review: ${data.decision?.reason || 'Incomplete or suspicious details.'}`,
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'AI Agent review failed.');
    } finally {
      setSaving(false);
    }
  };

  const autoApproveEnabled = agentSettings?.autoApproveEnabled ?? true;

  const pendingCount = manageableUsers.filter((u) => u.verificationStatus === 'pending').length;
  const verifiedCount = manageableUsers.filter(
    (u) => u.verificationStatus === 'verified' && u.authorized,
  ).length;
  const blockedCount = manageableUsers.filter(
    (u) => u.verificationStatus === 'rejected' || u.verificationStatus === 'suspended',
  ).length;

  const statusTone = (u: AuthUser) => {
    if (u.verificationStatus === 'verified' && u.authorized) return 'text-[#15803D]';
    if (u.verificationStatus === 'pending') return 'text-[#B45309]';
    return 'text-[#B91C1C]';
  };

  const statusLabel = (u: AuthUser) => {
    if (u.verificationStatus === 'verified') {
      return u.authorized ? 'Verified & Authorized' : 'Verified (Paused)';
    }
    return u.verificationStatus;
  };

  return (
    <div className="panel-enter space-y-8">
      <div className="border-b border-[#E2E8F0] pb-6">
        <h1 className="text-2xl font-semibold tracking-tight text-[#0F172A]">
          Verification &amp; Authorization Console
        </h1>
        <p className="mt-1 text-sm text-[#475569] max-w-2xl">
          The Admin AI Access Agent automatically reviews new Customer, Seller, and Delivery Partner sign-ups and assigns role-scoped access. You can override or review any flagged account manually.
        </p>
      </div>

      {/* AI Access Agent Control Bar */}
      <div className="rounded-xl border border-[#E2E8F0] bg-white p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <Bot className="h-5 w-5 text-[#0F172A] mt-0.5 shrink-0" />
            <div>
              <h2 className="text-sm font-semibold text-[#0F172A]">
                AI Access Agent ({autoApproveEnabled ? 'Auto-Approve Active' : 'Manual Mode'})
              </h2>
              <p className="text-xs text-[#64748B] mt-0.5 max-w-2xl">
                Grants Customer accounts customer access, Seller accounts seller access (+ store profile), and Delivery Partners delivery access. Incomplete or suspicious sign-ups stay pending for manual review. Never grants Admin access.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={agentBusy}
              onClick={handleToggleAgent}
              className={`rounded-lg border px-3.5 py-2 text-xs font-medium transition-colors disabled:opacity-50 cursor-pointer ${
                autoApproveEnabled
                  ? 'border-[#0F172A] bg-[#0F172A] text-white hover:bg-[#1E293B]'
                  : 'border-[#CBD5E1] bg-white text-[#0F172A] hover:bg-[#F8FAFC]'
              }`}
            >
              {autoApproveEnabled ? 'Disable Auto-Approve' : 'Enable Auto-Approve'}
            </button>
            <button
              type="button"
              disabled={agentBusy || pendingCount === 0}
              onClick={handleRunAgentAllPending}
              className="rounded-lg border border-[#CBD5E1] bg-white px-3.5 py-2 text-xs font-medium text-[#0F172A] hover:bg-[#F8FAFC] disabled:opacity-50 cursor-pointer"
            >
              {agentBusy ? 'Running Agent...' : `Process All Pending (${pendingCount})`}
            </button>
          </div>
        </div>

        {agentError && (
          <p className="text-xs text-[#B91C1C] bg-[#FEF2F2] rounded-lg px-3 py-2">{agentError}</p>
        )}
        {agentFeedback && (
          <p className="text-xs text-[#15803D] bg-[#F0FDF4] rounded-lg px-3 py-2">{agentFeedback}</p>
        )}
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 gap-6 md:grid-cols-4 border-b border-[#E2E8F0] pb-6">
        <div>
          <p className="text-xs text-[#64748B]">Pending Verification</p>
          <p className="text-2xl font-semibold text-[#B45309] mt-1 tabular-nums">{pendingCount}</p>
        </div>
        <div>
          <p className="text-xs text-[#64748B]">Verified &amp; Authorized</p>
          <p className="text-2xl font-semibold text-[#15803D] mt-1 tabular-nums">{verifiedCount}</p>
        </div>
        <div>
          <p className="text-xs text-[#64748B]">Rejected / Suspended</p>
          <p className="text-2xl font-semibold text-[#B91C1C] mt-1 tabular-nums">{blockedCount}</p>
        </div>
        <div>
          <p className="text-xs text-[#64748B]">Total Accounts</p>
          <p className="text-2xl font-semibold text-[#0F172A] mt-1 tabular-nums">{manageableUsers.length}</p>
        </div>
      </div>

      {/* Users Management */}
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-semibold text-[#0F172A]">User Accounts</h2>
          <div className="flex items-center gap-1 p-1 bg-[#E2E8F0]/60 rounded-lg">
            {(
              [
                ['all', 'All'],
                ['pending', 'Pending'],
                ['verified', 'Verified'],
                ['blocked', 'Rejected / Suspended'],
              ] as Array<[UserFilter, string]>
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setFilter(key)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer ${
                  filter === key
                    ? 'bg-white text-[#0F172A] shadow-sm'
                    : 'text-[#475569] hover:text-[#0F172A]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {filteredUsers.length === 0 ? (
          <div className="rounded-xl border border-[#E2E8F0] bg-white p-10 text-center">
            <p className="text-sm font-medium text-[#0F172A]">No accounts in this view</p>
            <p className="text-xs text-[#64748B] mt-1">
              When a Customer, Seller, or Delivery Partner registers, they will appear here for verification and authorization.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-start">
            {/* Left Account List */}
            <div className="lg:col-span-5 rounded-xl border border-[#E2E8F0] bg-white divide-y divide-[#F1F5F9] overflow-hidden">
              {filteredUsers.map((u) => (
                <button
                  key={u.id}
                  type="button"
                  onClick={() => setSelectedUserId(u.id)}
                  className={`w-full text-left p-4 transition-colors cursor-pointer ${
                    selectedUser?.id === u.id ? 'bg-[#F1F5F9]' : 'hover:bg-[#F8FAFC]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-medium text-[#475569] capitalize">{u.role}</span>
                    <span className={`font-medium capitalize ${statusTone(u)}`}>{statusLabel(u)}</span>
                  </div>
                  <p className="text-sm font-semibold text-[#0F172A] mt-1 truncate">
                    {u.name}
                    {u.storeName ? ` · ${u.storeName}` : ''}
                  </p>
                  <p className="text-xs font-mono text-[#64748B] mt-0.5 truncate">
                    {u.email} · {u.phoneNumber}
                  </p>
                </button>
              ))}
            </div>

            {/* Right Inspection & Authorization Controls */}
            {selectedUser && (
              <div className="lg:col-span-7 rounded-xl border border-[#E2E8F0] bg-white p-6 space-y-6">
                <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#F1F5F9] pb-4">
                  <div>
                    <div className="flex items-center gap-2 text-xs text-[#64748B]">
                      <span className="font-medium text-[#0F172A] capitalize">{selectedUser.role}</span>
                      <span>·</span>
                      <span className="font-mono">{selectedUser.id}</span>
                    </div>
                    <h3 className="text-lg font-semibold text-[#0F172A] mt-1">{selectedUser.name}</h3>
                    <p className="text-xs font-mono text-[#475569] mt-0.5">
                      {selectedUser.phoneNumber} / {selectedUser.email}
                    </p>
                    {selectedUser.storeName && (
                      <p className="text-xs text-[#64748B] mt-1">
                        Store: <span className="text-[#0F172A] font-medium">{selectedUser.storeName}</span> · {selectedUser.category} · {selectedUser.city}
                      </p>
                    )}
                  </div>
                  <div className={`inline-flex items-center gap-1.5 text-xs font-semibold capitalize ${statusTone(selectedUser)}`}>
                    {selectedUser.verificationStatus === 'verified' && selectedUser.authorized ? (
                      <ShieldCheck className="h-4 w-4" />
                    ) : selectedUser.verificationStatus === 'pending' ? (
                      <Clock className="h-4 w-4" />
                    ) : (
                      <ShieldAlert className="h-4 w-4" />
                    )}
                    {statusLabel(selectedUser)}
                  </div>
                </div>

                {/* Role & Permission Matrix */}
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h4 className="text-sm font-semibold text-[#0F172A]">Authorization Permissions</h4>
                      <p className="text-xs text-[#64748B] mt-0.5">
                        Choose which actions this user is authorized to perform once verified.
                      </p>
                    </div>
                    {selectedUser.verificationStatus === 'verified' && (
                      <div className="flex items-center gap-3">
                        <select
                          value={editRole}
                          onChange={(e) => {
                            const nextRole = e.target.value as Exclude<UserRole, 'admin'>;
                            setEditRole(nextRole);
                            setEditPerms(DEFAULT_ROLE_PERMS[nextRole]);
                          }}
                          className="rounded-lg border border-[#CBD5E1] bg-white px-2.5 py-1.5 text-xs font-medium text-[#0F172A] focus:border-[#0F172A] focus:outline-none"
                        >
                          <option value="customer">Customer</option>
                          <option value="seller">Seller</option>
                          <option value="delivery">Delivery Partner</option>
                        </select>
                        <label className="inline-flex items-center gap-1.5 text-xs font-medium text-[#0F172A] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={editAuthorized}
                            onChange={(e) => setEditAuthorized(e.target.checked)}
                            className="rounded border-[#CBD5E1]"
                          />
                          Active
                        </label>
                      </div>
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {PERMISSION_META.map((perm) => {
                      const checked = editPerms.includes(perm.key);
                      return (
                        <label
                          key={perm.key}
                          className={`flex items-start gap-2.5 rounded-lg border p-3 text-xs cursor-pointer transition-colors ${
                            checked ? 'border-[#0F172A] bg-[#F8FAFC]' : 'border-[#E2E8F0] hover:bg-[#F8FAFC]'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => togglePerm(perm.key)}
                            className="mt-0.5 rounded border-[#CBD5E1]"
                          />
                          <div>
                            <p className="font-medium text-[#0F172A]">{perm.label}</p>
                            <p className="text-[11px] font-mono text-[#64748B]">
                              {perm.key} · {perm.group}
                            </p>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                </div>

                <div className="space-y-3 border-t border-[#F1F5F9] pt-4">
                  {selectedUser.verificationNote && (
                    <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-xs text-[#334155]">
                      <span className="font-medium text-[#0F172A]">Note: </span>
                      {selectedUser.verificationNote}
                    </div>
                  )}

                  <input
                    type="text"
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    placeholder="Optional verification / review note"
                    className="w-full rounded-lg border border-[#CBD5E1] px-3 py-2 text-xs focus:border-[#0F172A] focus:outline-none"
                  />

                  {error && <p className="text-xs text-[#B91C1C]">{error}</p>}
                  {feedback && (
                    <p className="text-xs text-[#15803D] bg-[#F0FDF4] rounded-lg px-3 py-2">
                      {feedback}
                    </p>
                  )}

                  <div className="flex flex-wrap gap-2">
                    {selectedUser.verificationStatus !== 'verified' ? (
                      <>
                        {selectedUser.verificationStatus === 'pending' && (
                          <button
                            type="button"
                            disabled={saving}
                            onClick={handleRunAgentSingle}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-[#0F172A] bg-white px-3.5 py-2 text-xs font-medium text-[#0F172A] hover:bg-[#F8FAFC] disabled:opacity-50 cursor-pointer"
                          >
                            <Bot className="h-3.5 w-3.5" />
                            Run AI Agent
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => handleVerifyAction('verify')}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-[#0F172A] px-4 py-2 text-xs font-medium text-white hover:bg-[#1E293B] disabled:opacity-50 cursor-pointer"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          Verify &amp; Authorize User
                        </button>
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => handleVerifyAction('reject')}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-[#CBD5E1] bg-white px-3.5 py-2 text-xs font-medium text-[#B91C1C] hover:bg-[#FEF2F2] disabled:opacity-50 cursor-pointer"
                        >
                          <XCircle className="h-3.5 w-3.5" />
                          Reject
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          disabled={saving}
                          onClick={handleSaveAuthorization}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-[#0F172A] px-4 py-2 text-xs font-medium text-white hover:bg-[#1E293B] disabled:opacity-50 cursor-pointer"
                        >
                          <ShieldCheck className="h-3.5 w-3.5" />
                          Save Authorization
                        </button>
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => handleVerifyAction('suspend')}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-[#CBD5E1] bg-white px-3.5 py-2 text-xs font-medium text-[#B91C1C] hover:bg-[#FEF2F2] disabled:opacity-50 cursor-pointer"
                        >
                          <ShieldAlert className="h-3.5 w-3.5" />
                          Suspend &amp; Revoke Access
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Audit Log */}
      <div className="rounded-xl border border-[#E2E8F0] bg-white overflow-hidden">
        <div className="px-5 py-4 border-b border-[#E2E8F0] flex items-center justify-between">
          <h2 className="text-sm font-semibold text-[#0F172A]">Authentication &amp; Authorization Audit Log</h2>
          <span className="text-xs text-[#64748B] tabular-nums">{auditLogs.length} events</span>
        </div>
        {auditLogs.length === 0 ? (
          <div className="px-5 py-8 text-center text-xs text-[#64748B]">No events logged yet.</div>
        ) : (
          <div className="divide-y divide-[#F1F5F9]">
            {auditLogs.map((log) => (
              <div key={log.id} className="px-5 py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div>
                  <span className="font-mono font-medium text-[#0F172A]">{log.action}</span>
                  <span className="text-[#64748B]"> · {log.targetEmail}</span>
                  <p className="text-[#475569] mt-0.5">{log.details}</p>
                </div>
                <span className="text-[#64748B] font-mono tabular-nums whitespace-nowrap">
                  {formatDateTime(log.createdAt)}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
