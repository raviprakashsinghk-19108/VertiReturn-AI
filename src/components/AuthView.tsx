import React, { useEffect, useState } from 'react';
import { ShieldCheck, Store, Truck, User, KeyRound } from 'lucide-react';
import type { AppBootstrapState, UserRole } from '../types.ts';

interface AuthViewProps {
  onAuthenticated: (token: string, state: AppBootstrapState) => void;
}

const ROLE_OPTIONS: Array<{
  id: UserRole;
  label: string;
  desc: string;
  icon: React.FC<{ className?: string }>;
}> = [
  {
    id: 'customer',
    label: 'Customer',
    desc: 'List delivered orders, upload photo & video, pass live camera test, submit returns.',
    icon: User,
  },
  {
    id: 'seller',
    label: 'Seller',
    desc: 'Review routed returns, compare against 7-day delivery proofs, handle manual reviews.',
    icon: Store,
  },
  {
    id: 'delivery',
    label: 'Delivery Partner',
    desc: 'Capture doorstep delivery photo and send directly to both customer and seller.',
    icon: Truck,
  },
  {
    id: 'admin',
    label: 'Admin',
    desc: 'Verify registered users and manage role authorization permissions.',
    icon: KeyRound,
  },
];

export function AuthView({ onAuthenticated }: AuthViewProps) {
  const [role, setRole] = useState<UserRole>('customer');
  const [mode, setMode] = useState<'login' | 'register'>('login');

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [password, setPassword] = useState('');

  // Seller-specific registration fields
  const [storeName, setStoreName] = useState('');
  const [category, setCategory] = useState('Electronics');
  const [city, setCity] = useState('');

  // Admin bootstrap status
  const [adminStatus, setAdminStatus] = useState<{
    adminClaimed: boolean;
    envPasscodeConfigured: boolean;
  } | null>(null);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    fetch('/api/auth/admin-status')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d) setAdminStatus(d);
      })
      .catch(() => {});
  }, []);

  const isAdmin = role === 'admin';
  const showAdminSetup =
    isAdmin &&
    adminStatus !== null &&
    !adminStatus.adminClaimed &&
    !adminStatus.envPasscodeConfigured;
  const adminUsesEnvPasscode = isAdmin && Boolean(adminStatus?.envPasscodeConfigured);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      let endpoint = '';
      let payload: Record<string, unknown> = {};

      if (isAdmin) {
        if (showAdminSetup) {
          endpoint = '/api/auth/admin-setup';
          payload = { name, email, password };
        } else {
          endpoint = '/api/auth/admin-login';
          payload = adminUsesEnvPasscode ? { password } : { email, password };
        }
      } else {
        endpoint = mode === 'login' ? '/api/auth/login' : '/api/auth/register';
        payload =
          mode === 'login'
            ? { role, email, password }
            : { role, name, email, phoneNumber, password, storeName, category, city };
      }

      const resp = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data.error || 'Authentication failed.');
      }
      onAuthenticated(data.token, data.state);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F8FAFC] flex flex-col">
      <header className="border-b border-[#E2E8F0] bg-white">
        <div className="mx-auto max-w-[1160px] px-6 py-4 flex items-center justify-between">
          <span className="text-lg font-bold tracking-tight text-[#0F172A]">VeriReturn</span>
          <span className="text-xs text-[#64748B]">Authenticate · Verify · Authorize</span>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center px-6 py-12">
        <div className="w-full max-w-[980px] grid grid-cols-1 lg:grid-cols-12 gap-10 items-stretch">
          {/* Left Intro & Role Selection */}
          <div className="lg:col-span-5 flex flex-col justify-between space-y-8 py-2">
            <div>
              <h1 className="text-3xl font-semibold tracking-tight text-[#0F172A] leading-tight text-balance">
                Verified accounts, role-based authorization on every action.
              </h1>
              <p className="mt-3 text-sm text-[#475569] leading-relaxed">
                New Customer, Seller, and Delivery Partner accounts authenticate first, wait for Admin verification, and receive dashboard access and permissions only after approval.
              </p>
            </div>

            <div className="space-y-2.5">
              {ROLE_OPTIONS.map((opt) => {
                const Icon = opt.icon;
                const active = role === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => {
                      setRole(opt.id);
                      setError('');
                    }}
                    className={`w-full text-left rounded-xl border p-3.5 transition-colors flex items-start gap-3 cursor-pointer ${
                      active
                        ? 'border-[#0F172A] bg-white'
                        : 'border-[#E2E8F0] bg-white/60 hover:bg-white'
                    }`}
                  >
                    <Icon
                      className={`h-4 w-4 mt-0.5 shrink-0 ${
                        active ? 'text-[#0F172A]' : 'text-[#64748B]'
                      }`}
                    />
                    <div>
                      <p className="text-sm font-semibold text-[#0F172A]">{opt.label}</p>
                      <p className="text-xs text-[#64748B] mt-0.5 leading-relaxed">{opt.desc}</p>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Right Auth Form */}
          <div className="lg:col-span-7 rounded-2xl border border-[#E2E8F0] bg-white p-8 flex flex-col justify-center">
            <div className="flex items-center justify-between gap-4 border-b border-[#F1F5F9] pb-4 mb-6">
              <div>
                <h2 className="text-lg font-semibold text-[#0F172A] capitalize">
                  {isAdmin
                    ? showAdminSetup
                      ? 'First-Run Admin Setup'
                      : 'Admin Sign In'
                    : mode === 'login'
                      ? `${role} Sign In`
                      : `Create ${role} Account`}
                </h2>
                <p className="text-xs text-[#64748B] mt-0.5">
                  {isAdmin
                    ? showAdminSetup
                      ? 'Claim the initial Admin account once to verify users and manage permissions.'
                      : adminUsesEnvPasscode
                        ? 'Enter the server-configured Admin passcode to continue.'
                        : 'Sign in with your administrator email and password.'
                    : mode === 'register'
                      ? 'Accounts start pending verification — authorization is granted after Admin approval.'
                      : role === 'customer'
                        ? 'Your phone number and email act as your primary key for seller matching.'
                        : role === 'seller'
                          ? 'Review verified returns matched to your indexed bills.'
                          : 'Upload doorstep photos directly to both customer and seller dashboards.'}
                </p>
              </div>
              {!isAdmin && (
                <div className="flex items-center gap-1 p-1 bg-[#F1F5F9] rounded-lg shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      setMode('login');
                      setError('');
                    }}
                    className={`px-3 py-1.5 text-xs font-medium rounded-md cursor-pointer ${
                      mode === 'login' ? 'bg-white text-[#0F172A] shadow-sm' : 'text-[#64748B]'
                    }`}
                  >
                    Sign In
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMode('register');
                      setError('');
                    }}
                    className={`px-3 py-1.5 text-xs font-medium rounded-md cursor-pointer ${
                      mode === 'register' ? 'bg-white text-[#0F172A] shadow-sm' : 'text-[#64748B]'
                    }`}
                  >
                    Register
                  </button>
                </div>
              )}
            </div>

            <form onSubmit={handleSubmit} className="space-y-4">
              {((!isAdmin && mode === 'register') || showAdminSetup) && (
                <div className={`grid grid-cols-1 ${!isAdmin ? 'sm:grid-cols-2' : ''} gap-4`}>
                  <div>
                    <label className="block text-xs font-medium text-[#334155] mb-1.5">Full Name</label>
                    <input
                      type="text"
                      required
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="Enter your name"
                      className="w-full rounded-lg border border-[#CBD5E1] px-3 py-2.5 text-sm focus:border-[#0F172A] focus:outline-none"
                    />
                  </div>
                  {!isAdmin && (
                    <div>
                      <label className="block text-xs font-medium text-[#334155] mb-1.5">Phone Number</label>
                      <input
                        type="tel"
                        required
                        value={phoneNumber}
                        onChange={(e) => setPhoneNumber(e.target.value)}
                        placeholder="+91 9876543210"
                        className="w-full rounded-lg border border-[#CBD5E1] px-3 py-2.5 text-sm font-mono focus:border-[#0F172A] focus:outline-none"
                      />
                    </div>
                  )}
                </div>
              )}

              {!isAdmin && mode === 'register' && role === 'seller' && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div className="sm:col-span-1">
                    <label className="block text-xs font-medium text-[#334155] mb-1.5">Store Name</label>
                    <input
                      type="text"
                      required
                      value={storeName}
                      onChange={(e) => setStoreName(e.target.value)}
                      placeholder="Your store name"
                      className="w-full rounded-lg border border-[#CBD5E1] px-3 py-2.5 text-sm focus:border-[#0F172A] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-[#334155] mb-1.5">Category</label>
                    <select
                      value={category}
                      onChange={(e) => setCategory(e.target.value)}
                      className="w-full rounded-lg border border-[#CBD5E1] bg-white px-3 py-2.5 text-sm focus:border-[#0F172A] focus:outline-none"
                    >
                      <option value="Electronics">Electronics</option>
                      <option value="Smartphones">Smartphones</option>
                      <option value="Audio">Audio</option>
                      <option value="Fashion">Fashion</option>
                      <option value="Home">Home & Appliances</option>
                      <option value="General Retail">General Retail</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-[#334155] mb-1.5">City</label>
                    <input
                      type="text"
                      required
                      value={city}
                      onChange={(e) => setCity(e.target.value)}
                      placeholder="City"
                      className="w-full rounded-lg border border-[#CBD5E1] px-3 py-2.5 text-sm focus:border-[#0F172A] focus:outline-none"
                    />
                  </div>
                </div>
              )}

              {!adminUsesEnvPasscode && (
                <div>
                  <label className="block text-xs font-medium text-[#334155] mb-1.5">Email Address</label>
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@example.com"
                    className="w-full rounded-lg border border-[#CBD5E1] px-3 py-2.5 text-sm focus:border-[#0F172A] focus:outline-none"
                  />
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-[#334155] mb-1.5">
                  {adminUsesEnvPasscode ? 'Admin Passcode' : 'Password'}
                </label>
                <input
                  type="password"
                  required
                  minLength={showAdminSetup ? 8 : 6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={
                    showAdminSetup
                      ? 'Minimum 8 characters'
                      : adminUsesEnvPasscode
                        ? 'Enter Admin passcode'
                        : mode === 'register'
                          ? 'Minimum 6 characters'
                          : 'Enter your password'
                  }
                  className="w-full rounded-lg border border-[#CBD5E1] px-3 py-2.5 text-sm focus:border-[#0F172A] focus:outline-none"
                />
              </div>

              {error && (
                <p className="text-xs text-[#B91C1C] bg-[#FEF2F2] rounded-lg px-3 py-2">{error}</p>
              )}

              <button
                type="submit"
                disabled={loading}
                className="w-full rounded-lg bg-[#0F172A] px-4 py-2.5 text-sm font-medium text-white hover:bg-[#1E293B] transition-colors disabled:opacity-50 cursor-pointer mt-2"
              >
                {loading
                  ? 'Please wait...'
                  : isAdmin
                    ? showAdminSetup
                      ? 'Claim Admin Account'
                      : 'Sign in as Admin'
                    : mode === 'login'
                      ? `Sign in as ${role}`
                      : `Register as ${role}`}
              </button>

              <div className="pt-3 flex items-center gap-2 text-xs text-[#64748B]">
                <ShieldCheck className="h-4 w-4 shrink-0" />
                <span>
                  Every protected route verifies sign-in, account verification status, and assigned role permissions on the server.
                </span>
              </div>
            </form>
          </div>
        </div>
      </main>
    </div>
  );
}
