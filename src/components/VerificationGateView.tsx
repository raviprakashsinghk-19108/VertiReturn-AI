import React, { useState } from 'react';
import { CheckCircle2, Clock, Lock, ShieldAlert, RefreshCw, LogOut } from 'lucide-react';
import type { AuthUser } from '../types.ts';

interface VerificationGateViewProps {
  user: AuthUser;
  onRefresh: () => Promise<void>;
  onSignOut: () => void;
}

export function VerificationGateView({
  user,
  onRefresh,
  onSignOut,
}: VerificationGateViewProps) {
  const [checking, setChecking] = useState(false);

  const isPending = user.verificationStatus === 'pending';
  const isRejected = user.verificationStatus === 'rejected';
  const isSuspended = user.verificationStatus === 'suspended';
  const isVerifiedUnauth = user.verificationStatus === 'verified' && !user.authorized;

  const handleCheck = async () => {
    setChecking(true);
    try {
      await onRefresh();
    } finally {
      setChecking(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-[#0F172A] flex flex-col">
      <header className="border-b border-[#E2E8F0] bg-white">
        <div className="mx-auto max-w-[1160px] px-6 py-4 flex items-center justify-between">
          <span className="text-lg font-bold tracking-tight text-[#0F172A]">VeriReturn</span>
          <button
            type="button"
            onClick={onSignOut}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#CBD5E1] bg-white px-3.5 py-2 text-xs font-medium text-[#0F172A] hover:bg-[#F8FAFC] cursor-pointer"
          >
            <LogOut className="h-3.5 w-3.5" />
            Sign Out
          </button>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center px-6 py-12">
        <div className="w-full max-w-[640px] rounded-2xl border border-[#E2E8F0] bg-white p-8 space-y-6">
          <div className="flex items-start gap-3">
            {isPending && <Clock className="h-6 w-6 text-[#B45309] shrink-0 mt-0.5" />}
            {(isRejected || isSuspended || isVerifiedUnauth) && (
              <ShieldAlert className="h-6 w-6 text-[#B91C1C] shrink-0 mt-0.5" />
            )}
            <div>
              <h1 className="text-xl font-semibold tracking-tight text-[#0F172A]">
                {isPending
                  ? 'Verification Required'
                  : isRejected
                    ? 'Verification Rejected'
                    : isSuspended
                      ? 'Account Suspended'
                      : 'Authorization Paused'}
              </h1>
              <p className="mt-1 text-sm text-[#475569] leading-relaxed">
                {isPending &&
                  'Your account is authenticated, but dashboard access and role permissions stay locked until an administrator verifies your account.'}
                {isRejected &&
                  'An administrator did not approve your verification request. Authorization has not been granted.'}
                {isSuspended &&
                  'Your account has been suspended and all role permissions have been revoked.'}
                {isVerifiedUnauth &&
                  'Your identity is verified, but an administrator has temporarily paused your authorization.'}
              </p>
            </div>
          </div>

          {/* 3-Step Pipeline Status */}
          <div className="divide-y divide-[#F1F5F9] rounded-xl border border-[#E2E8F0] bg-[#F8FAFC]">
            <div className="px-4 py-3.5 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <CheckCircle2 className="h-4 w-4 text-[#15803D] shrink-0" />
                <div>
                  <p className="text-xs font-semibold text-[#0F172A]">01. Authentication</p>
                  <p className="text-xs text-[#64748B] font-mono">{user.email}</p>
                </div>
              </div>
              <span className="text-xs font-medium text-[#15803D]">Verified session</span>
            </div>

            <div className="px-4 py-3.5 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                {user.verificationStatus === 'verified' ? (
                  <CheckCircle2 className="h-4 w-4 text-[#15803D] shrink-0" />
                ) : isPending ? (
                  <Clock className="h-4 w-4 text-[#B45309] shrink-0" />
                ) : (
                  <ShieldAlert className="h-4 w-4 text-[#B91C1C] shrink-0" />
                )}
                <div>
                  <p className="text-xs font-semibold text-[#0F172A]">02. Account Verification</p>
                  <p className="text-xs text-[#64748B] capitalize">
                    Requested role: {user.role}
                    {user.storeName ? ` · ${user.storeName}` : ''}
                  </p>
                </div>
              </div>
              <span
                className={`text-xs font-medium capitalize ${
                  user.verificationStatus === 'verified'
                    ? 'text-[#15803D]'
                    : isPending
                      ? 'text-[#B45309]'
                      : 'text-[#B91C1C]'
                }`}
              >
                {user.verificationStatus}
              </span>
            </div>

            <div className="px-4 py-3.5 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <Lock className="h-4 w-4 text-[#64748B] shrink-0" />
                <div>
                  <p className="text-xs font-semibold text-[#0F172A]">03. Authorization (Role Permissions)</p>
                  <p className="text-xs text-[#64748B]">
                    Dashboard routes and API permissions unlock immediately after verification.
                  </p>
                </div>
              </div>
              <span className="text-xs font-medium text-[#64748B]">Locked</span>
            </div>
          </div>

          {user.verificationNote && (
            <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-4 py-3 text-xs text-[#334155]">
              <span className="font-semibold text-[#0F172A]">Admin note: </span>
              {user.verificationNote}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
            <p className="text-xs text-[#64748B]">
              This screen checks automatically every 5 seconds.
            </p>
            <button
              type="button"
              onClick={handleCheck}
              disabled={checking}
              className="inline-flex items-center gap-2 rounded-lg bg-[#0F172A] px-4 py-2 text-xs font-medium text-white hover:bg-[#1E293B] disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${checking ? 'animate-spin' : ''}`} />
              {checking ? 'Checking...' : 'Check Status'}
            </button>
          </div>
        </div>
      </main>
    </div>
  );
}
