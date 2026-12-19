import React, { useEffect, useState } from 'react';
import { AuthView } from './components/AuthView.tsx';
import { VerificationGateView } from './components/VerificationGateView.tsx';
import { AdminPanel } from './components/AdminPanel.tsx';
import { CustomerPanel } from './components/CustomerPanel.tsx';
import { BrokerPanel } from './components/BrokerPanel.tsx';
import { SellerPanel } from './components/SellerPanel.tsx';
import { DeliveryPanel } from './components/DeliveryPanel.tsx';
import { getFreshFirebaseIdToken, logOutFirebase } from './lib/firebase.ts';
import type {
  AppBootstrapState,
  CustomerOrder,
  DeliveryProof,
  ReturnRequest,
  RoleView,
} from './types.ts';

export default function App() {
  const [token, setToken] = useState<string | null>(null);
  const [authProvider, setAuthProvider] = useState<'firebase' | 'session' | null>(null);
  const [state, setState] = useState<AppBootstrapState | null>(null);
  const [view, setView] = useState<RoleView>('dashboard');

  const handleAuthenticated = (
    newToken: string,
    initialState: AppBootstrapState,
    provider: 'firebase' | 'session',
  ) => {
    setToken(newToken);
    setAuthProvider(provider);
    setState(initialState);
    setView('dashboard');
  };

  const handleSignOut = async () => {
    if (token) {
      fetch('/api/auth/logout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      }).catch(() => {});
    }
    if (authProvider === 'firebase') {
      await logOutFirebase().catch(() => {});
    }
    setToken(null);
    setAuthProvider(null);
    setState(null);
    setView('dashboard');
  };

  const refreshState = async (activeToken = token) => {
    let bearer = activeToken;
    if (authProvider === 'firebase') {
      const fresh = await getFreshFirebaseIdToken();
      if (!fresh) {
        await handleSignOut();
        return;
      }
      bearer = fresh;
      if (fresh !== token) {
        setToken(fresh);
      }
    }
    if (!bearer) return;
    const resp = await fetch('/api/state', {
      headers: { Authorization: `Bearer ${bearer}` },
    });
    if (resp.status === 401) {
      await handleSignOut();
      return;
    }
    if (resp.ok) {
      const data = (await resp.json()) as AppBootstrapState;
      setState(data);
    }
  };

  useEffect(() => {
    if (!token) return;
    const onFocus = () => {
      void refreshState(token);
    };
    const timer = window.setInterval(() => {
      void refreshState(token);
    }, 5000);
    window.addEventListener('focus', onFocus);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, authProvider]);

  const handleOrderCreated = (order: CustomerOrder) => {
    setState((prev) => (prev ? { ...prev, orders: [order, ...prev.orders] } : prev));
  };

  const handleProofCreated = (proof: DeliveryProof) => {
    setState((prev) =>
      prev ? { ...prev, deliveryProofs: [proof, ...prev.deliveryProofs] } : prev,
    );
    void refreshState();
  };

  const handleReturnSubmitted = (req: ReturnRequest) => {
    setState((prev) =>
      prev ? { ...prev, returnRequests: [req, ...prev.returnRequests] } : prev,
    );
  };

  const handleReturnUpdated = (updated: ReturnRequest) => {
    setState((prev) =>
      prev
        ? {
            ...prev,
            returnRequests: prev.returnRequests.map((r) => (r.id === updated.id ? updated : r)),
          }
        : prev,
    );
  };

  if (!token || !state) {
    return <AuthView onAuthenticated={handleAuthenticated} />;
  }

  // Stage 2 Gate: Authenticated, but NOT yet verified/authorized
  if (state.user.verificationStatus !== 'verified' || !state.user.authorized) {
    return (
      <VerificationGateView
        user={state.user}
        onRefresh={async () => {
          await refreshState(token);
        }}
        onSignOut={handleSignOut}
      />
    );
  }

  const roleLabel =
    state.user.role === 'admin'
      ? 'Admin'
      : state.user.role === 'customer'
        ? 'Customer'
        : state.user.role === 'seller'
          ? 'Seller'
          : 'Delivery';

  const canViewBroker =
    (state.user.role === 'customer' || state.user.role === 'seller' || state.user.role === 'admin') &&
    state.user.permissions.includes('broker:view');

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-[#0F172A] flex flex-col">
      {/* Top Bar Contract: 1-row, 3 zones */}
      <header className="sticky top-0 z-30 border-b border-[#E2E8F0] bg-white/95 backdrop-blur-sm">
        <div className="mx-auto max-w-[1320px] flex items-center justify-between gap-8 px-6 py-3.5">
          <button
            type="button"
            onClick={() => setView('dashboard')}
            className="text-lg font-bold tracking-tight text-[#0F172A] whitespace-nowrap shrink-0 cursor-pointer"
          >
            VeriReturn
          </button>

          <nav className="flex items-center gap-6 text-sm font-medium">
            <button
              type="button"
              onClick={() => setView('dashboard')}
              className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                view === 'dashboard'
                  ? 'border-[#0F172A] text-[#0F172A]'
                  : 'border-transparent text-[#64748B] hover:text-[#0F172A]'
              }`}
            >
              {roleLabel} Dashboard
            </button>
            {canViewBroker && (
              <button
                type="button"
                onClick={() => setView('broker')}
                className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  view === 'broker'
                    ? 'border-[#0F172A] text-[#0F172A]'
                    : 'border-transparent text-[#64748B] hover:text-[#0F172A]'
                }`}
              >
                Agent CHECK
              </button>
            )}
          </nav>

          <div className="flex items-center shrink-0">
            <button
              type="button"
              onClick={handleSignOut}
              className="rounded-lg border border-[#CBD5E1] bg-white px-4 py-2 text-xs font-medium text-[#0F172A] hover:bg-[#F8FAFC] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Sign Out
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-[1320px] flex-1 px-6 py-8">
        {view === 'broker' && canViewBroker ? (
          <BrokerPanel
            sellers={state.sellers}
            returnRequests={state.returnRequests}
          />
        ) : state.user.role === 'admin' ? (
          <AdminPanel
            authToken={token}
            users={state.adminUsers || []}
            auditLogs={state.auditLogs || []}
            agentSettings={state.adminAgentSettings}
            onRefreshState={async () => {
              await refreshState(token);
            }}
          />
        ) : state.user.role === 'customer' ? (
          <CustomerPanel
            user={state.user}
            authToken={token}
            orders={state.orders}
            deliveryProofs={state.deliveryProofs}
            returnRequests={state.returnRequests}
            geminiConfigured={state.geminiConfigured}
            onReturnSubmitted={handleReturnSubmitted}
            onJumpToBroker={() => {
              if (canViewBroker) setView('broker');
            }}
          />
        ) : state.user.role === 'seller' ? (
          <SellerPanel
            user={state.user}
            authToken={token}
            orders={state.orders}
            deliveryProofs={state.deliveryProofs}
            returnRequests={state.returnRequests}
            expiryLogs={state.expiryLogs}
            onBillCreated={handleOrderCreated}
            onReturnUpdated={handleReturnUpdated}
          />
        ) : (
          <DeliveryPanel
            user={state.user}
            authToken={token}
            sellers={state.sellers}
            deliveryProofs={state.deliveryProofs}
            onProofCreated={handleProofCreated}
          />
        )}
      </main>

      <footer className="border-t border-[#E2E8F0] bg-white">
        <div className="mx-auto max-w-[1320px] px-6 py-4 flex flex-wrap items-center justify-between gap-2 text-xs text-[#64748B]">
          <span>VeriReturn</span>
          <span>Authenticated · Verified · Role-authorized · 7-day proof retention</span>
        </div>
      </footer>
    </div>
  );
}
