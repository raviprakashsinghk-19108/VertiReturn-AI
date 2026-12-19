import React, { useEffect, useState } from 'react';
import { Clock, AlertTriangle, CheckCircle2, ShieldAlert, Plus, X } from 'lucide-react';
import type {
  AuthUser,
  CustomerOrder,
  DeliveryProof,
  ReturnRequest,
  VaultExpiryLog,
} from '../types.ts';
import {
  formatDateTime,
  formatTimeRemaining,
  getDecisionLabel,
  getStatusLabel,
} from '../utils/format.ts';

interface SellerPanelProps {
  user: AuthUser;
  authToken: string;
  orders: CustomerOrder[];
  deliveryProofs: DeliveryProof[];
  returnRequests: ReturnRequest[];
  expiryLogs: VaultExpiryLog[];
  onBillCreated: (bill: CustomerOrder) => void;
  onReturnUpdated: (updated: ReturnRequest) => void;
}

type ReturnFilter = 'all' | 'human_review' | 'physical_damage' | 'mismatch' | 'no_damage';

export function SellerPanel({
  user,
  authToken,
  orders,
  deliveryProofs,
  returnRequests,
  expiryLogs,
  onBillCreated,
  onReturnUpdated,
}: SellerPanelProps) {
  const [returnFilter, setReturnFilter] = useState<ReturnFilter>('all');
  const [selectedReturnId, setSelectedReturnId] = useState<string>('');
  const [overrideNote, setOverrideNote] = useState('');
  const [resolving, setResolving] = useState(false);
  const [error, setError] = useState('');
  const [nowMs, setNowMs] = useState(Date.now());

  // Seller Bill Registration state (enters Agent CHECK O(1) index immediately)
  const [showBillForm, setShowBillForm] = useState(false);
  const [billId, setBillId] = useState('');
  const [billOrderId, setBillOrderId] = useState('');
  const [billCustomerName, setBillCustomerName] = useState('');
  const [billPhone, setBillPhone] = useState('');
  const [billEmail, setBillEmail] = useState('');
  const [billProductName, setBillProductName] = useState('');
  const [billSaving, setBillSaving] = useState(false);

  const handleCreateBill = async (e: React.FormEvent) => {
    e.preventDefault();
    setBillSaving(true);
    setError('');
    try {
      const resp = await fetch('/api/seller/bills', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${authToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          billId,
          orderId: billOrderId,
          customerName: billCustomerName,
          phoneNumber: billPhone,
          email: billEmail,
          productName: billProductName,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data.error || 'Could not save bill.');
      }
      onBillCreated(data);
      setBillId('');
      setBillOrderId('');
      setBillCustomerName('');
      setBillPhone('');
      setBillEmail('');
      setBillProductName('');
      setShowBillForm(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save bill.');
    } finally {
      setBillSaving(false);
    }
  };

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const scopedReturns = returnRequests.filter((r) => {
    if (returnFilter === 'human_review') return r.status === 'human_review_required';
    if (returnFilter === 'physical_damage') return r.sellerReview?.decision === 'PHYSICAL_DAMAGE_VERIFIED';
    if (returnFilter === 'mismatch') return r.sellerReview?.decision === 'PRODUCT_MISMATCH';
    if (returnFilter === 'no_damage') return r.sellerReview?.decision === 'NO_DAMAGE_FOUND';
    return true;
  });

  const selectedReturn =
    scopedReturns.find((r) => r.id === selectedReturnId) || scopedReturns[0] || null;

  const handleSellerResolve = async (action: string) => {
    if (!selectedReturn) return;
    setResolving(true);
    setError('');
    try {
      const resp = await fetch(`/api/returns/${selectedReturn.id}/resolve`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${authToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action, note: overrideNote }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data.error || 'Failed to update return resolution.');
      }
      onReturnUpdated(data);
      setOverrideNote('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to resolve return.');
    } finally {
      setResolving(false);
    }
  };

  const humanReviewCount = returnRequests.filter((r) => r.status === 'human_review_required').length;

  return (
    <div className="panel-enter space-y-8">
      <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between border-b border-[#E2E8F0] pb-6">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[#0F172A]">
            {user.storeName || user.name} — Seller Dashboard
          </h1>
          <p className="mt-1 text-sm text-[#475569] max-w-2xl">
            Agent CHECK routes return requests ONLY to your store when Phone Number + Email ID + Order ID + Product Name match one of your indexed bills.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowBillForm((v) => !v)}
          className="inline-flex items-center gap-2 self-start rounded-lg bg-[#0F172A] px-4 py-2 text-sm font-medium text-white hover:bg-[#1E293B] cursor-pointer whitespace-nowrap"
        >
          {showBillForm ? <X className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
          {showBillForm ? 'Close Bill Form' : 'Add Customer Bill'}
        </button>
      </div>

      {showBillForm && (
        <form onSubmit={handleCreateBill} className="rounded-xl border border-[#E2E8F0] bg-white p-6 space-y-4">
          <div>
            <h2 className="text-sm font-semibold text-[#0F172A]">Register Customer Bill in Agent CHECK Index</h2>
            <p className="text-xs text-[#64748B] mt-0.5">
              Indexed instantly by Phone + Email + Order ID + Product Name so returns route strictly to you.
            </p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-[#334155] mb-1">Bill / Invoice ID (optional)</label>
              <input
                type="text"
                value={billId}
                onChange={(e) => setBillId(e.target.value)}
                placeholder="Auto-generated if blank"
                className="w-full rounded-lg border border-[#CBD5E1] px-3 py-2 text-sm font-mono focus:border-[#0F172A] focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#334155] mb-1">Order ID</label>
              <input
                type="text"
                required
                value={billOrderId}
                onChange={(e) => setBillOrderId(e.target.value)}
                placeholder="ORD-1001"
                className="w-full rounded-lg border border-[#CBD5E1] px-3 py-2 text-sm font-mono focus:border-[#0F172A] focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#334155] mb-1">Product Name</label>
              <input
                type="text"
                required
                value={billProductName}
                onChange={(e) => setBillProductName(e.target.value)}
                placeholder="Exact billed product name"
                className="w-full rounded-lg border border-[#CBD5E1] px-3 py-2 text-sm focus:border-[#0F172A] focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#334155] mb-1">Customer Phone</label>
              <input
                type="tel"
                required
                value={billPhone}
                onChange={(e) => setBillPhone(e.target.value)}
                placeholder="+91 9876543210"
                className="w-full rounded-lg border border-[#CBD5E1] px-3 py-2 text-sm font-mono focus:border-[#0F172A] focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#334155] mb-1">Customer Email</label>
              <input
                type="email"
                required
                value={billEmail}
                onChange={(e) => setBillEmail(e.target.value)}
                placeholder="customer@example.com"
                className="w-full rounded-lg border border-[#CBD5E1] px-3 py-2 text-sm focus:border-[#0F172A] focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#334155] mb-1">Customer Name</label>
              <input
                type="text"
                value={billCustomerName}
                onChange={(e) => setBillCustomerName(e.target.value)}
                placeholder="Recipient name"
                className="w-full rounded-lg border border-[#CBD5E1] px-3 py-2 text-sm focus:border-[#0F172A] focus:outline-none"
              />
            </div>
          </div>
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={billSaving}
              className="rounded-lg bg-[#0F172A] px-4 py-2 text-xs font-medium text-white hover:bg-[#1E293B] disabled:opacity-50 cursor-pointer"
            >
              {billSaving ? 'Indexing Bill...' : 'Save & Index Bill'}
            </button>
          </div>
        </form>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-2 gap-6 md:grid-cols-4 border-b border-[#E2E8F0] pb-6">
        <div>
          <p className="text-xs text-[#64748B]">Indexed Bills</p>
          <p className="text-2xl font-semibold text-[#0F172A] mt-1 tabular-nums">{orders.length}</p>
        </div>
        <div>
          <p className="text-xs text-[#64748B]">Routed Returns</p>
          <p className="text-2xl font-semibold text-[#0F172A] mt-1 tabular-nums">{returnRequests.length}</p>
        </div>
        <div>
          <p className="text-xs text-[#64748B]">Human Review Queue</p>
          <p className="text-2xl font-semibold text-[#B45309] mt-1 tabular-nums">{humanReviewCount}</p>
        </div>
        <div>
          <p className="text-xs text-[#64748B]">Active 7-Day Proofs</p>
          <p className="text-2xl font-semibold text-[#15803D] mt-1 tabular-nums">{deliveryProofs.length}</p>
        </div>
      </div>

      {error && <p className="text-sm text-[#B91C1C]">{error}</p>}

      {/* Return Reviews */}
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-semibold text-[#0F172A]">Incoming Return Reviews</h2>
          <div className="flex items-center gap-1 p-1 bg-[#E2E8F0]/60 rounded-lg overflow-x-auto">
            {(
              [
                ['all', 'All'],
                ['human_review', 'Human Review'],
                ['physical_damage', 'Physical Damage'],
                ['mismatch', 'Mismatch'],
                ['no_damage', 'No Damage'],
              ] as Array<[ReturnFilter, string]>
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setReturnFilter(key)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer ${
                  returnFilter === key
                    ? 'bg-white text-[#0F172A] shadow-sm'
                    : 'text-[#475569] hover:text-[#0F172A]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {scopedReturns.length === 0 ? (
          <div className="rounded-xl border border-[#E2E8F0] bg-white p-10 text-center">
            <p className="text-sm font-medium text-[#0F172A]">No return requests yet</p>
            <p className="text-xs text-[#64748B] mt-1">
              When a customer submits a verified return matching your store&apos;s customer record, it will arrive here automatically.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-start">
            <div className="lg:col-span-4 rounded-xl border border-[#E2E8F0] bg-white divide-y divide-[#F1F5F9] overflow-hidden">
              {scopedReturns.map((req) => {
                const st = getStatusLabel(req.status);
                return (
                  <button
                    key={req.id}
                    type="button"
                    onClick={() => setSelectedReturnId(req.id)}
                    className={`w-full text-left p-4 transition-colors cursor-pointer ${
                      selectedReturn?.id === req.id ? 'bg-[#F1F5F9]' : 'hover:bg-[#F8FAFC]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-xs text-[#64748B]">
                      <span className="font-mono tabular-nums">{req.id} · {req.orderId}</span>
                      <span className={`font-medium ${st.tone}`}>{st.text}</span>
                    </div>
                    <p className="text-sm font-semibold text-[#0F172A] mt-1 truncate">{req.productName}</p>
                    <p className="text-xs text-[#475569] mt-0.5 capitalize">
                      {req.customerName} · {req.claimedDamageType} damage claimed
                    </p>
                  </button>
                );
              })}
            </div>

            {selectedReturn && (
              <div className="lg:col-span-8 rounded-xl border border-[#E2E8F0] bg-white p-6 space-y-6">
                <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#F1F5F9] pb-4">
                  <div>
                    <div className="flex items-center gap-2 text-xs text-[#64748B]">
                      <span className="font-mono text-[#0F172A] font-medium">{selectedReturn.id}</span>
                      <span>·</span>
                      <span className="font-mono">{selectedReturn.orderId}</span>
                      {selectedReturn.matchedBillId && (
                        <>
                          <span>·</span>
                          <span className="font-mono text-[#15803D] font-medium">
                            Bill {selectedReturn.matchedBillId}
                          </span>
                        </>
                      )}
                      <span>·</span>
                      <span className="capitalize">{selectedReturn.claimedDamageType} damage claimed</span>
                    </div>
                    <h3 className="text-lg font-semibold text-[#0F172A] mt-1">{selectedReturn.productName}</h3>
                    <p className="text-xs text-[#475569] mt-0.5 font-mono">
                      {selectedReturn.phoneNumber} / {selectedReturn.email}
                    </p>
                  </div>
                  <p className={`text-sm font-semibold ${getStatusLabel(selectedReturn.status).tone}`}>
                    {getStatusLabel(selectedReturn.status).text}
                  </p>
                </div>

                {/* Full Evidence Grid: Delivery Proof + Live Cam Snapshot + Uploaded Image + Uploaded Video */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <p className="text-xs font-semibold text-[#0F172A]">Delivery Proof (7-Day Vault)</p>
                    <div className="aspect-[4/3] rounded-lg overflow-hidden bg-[#F1F5F9] border border-[#E2E8F0] flex items-center justify-center">
                      {selectedReturn.deliveryProofSnapshot ? (
                        <img
                          src={selectedReturn.deliveryProofSnapshot.photoDataUrl}
                          alt="Delivery baseline proof"
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <div className="text-center px-4 text-xs text-[#64748B]">
                          <Clock className="h-5 w-5 mx-auto mb-1 text-[#94A3B8]" />
                          No active delivery proof (expired or not submitted).
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <p className="text-xs font-semibold text-[#0F172A]">Live Camera Test Snapshot</p>
                    <div className="aspect-[4/3] rounded-lg overflow-hidden bg-[#F1F5F9] border border-[#E2E8F0]">
                      <img
                        src={selectedReturn.returnPhotoDataUrl}
                        alt="Live camera verified snapshot"
                        className="h-full w-full object-cover"
                      />
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <p className="text-xs font-semibold text-[#0F172A]">Customer Uploaded Image</p>
                    <div className="aspect-[4/3] rounded-lg overflow-hidden bg-[#F1F5F9] border border-[#E2E8F0]">
                      <img
                        src={selectedReturn.uploadedImageDataUrl}
                        alt="Customer uploaded product photo"
                        className="h-full w-full object-cover"
                      />
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <p className="text-xs font-semibold text-[#0F172A]">Customer Uploaded Video</p>
                    <div className="aspect-[4/3] rounded-lg overflow-hidden bg-[#0F172A] border border-[#E2E8F0]">
                      <video
                        src={selectedReturn.uploadedVideoUrl}
                        controls
                        className="h-full w-full object-contain"
                      />
                    </div>
                  </div>
                </div>

                {/* Seller AI Findings */}
                {selectedReturn.sellerReview && (
                  <div className="rounded-lg bg-[#F8FAFC] p-4 space-y-3">
                    <div className="flex items-start gap-2.5">
                      {selectedReturn.sellerReview.decision === 'PHYSICAL_DAMAGE_VERIFIED' && (
                        <CheckCircle2 className="h-5 w-5 text-[#15803D] shrink-0 mt-0.5" />
                      )}
                      {selectedReturn.sellerReview.decision === 'HUMAN_REVIEW_INTERNAL_OR_SOFTWARE' && (
                        <AlertTriangle className="h-5 w-5 text-[#B45309] shrink-0 mt-0.5" />
                      )}
                      {selectedReturn.sellerReview.decision === 'PRODUCT_MISMATCH' && (
                        <ShieldAlert className="h-5 w-5 text-[#B91C1C] shrink-0 mt-0.5" />
                      )}
                      <div>
                        <p className={`text-sm font-semibold ${getDecisionLabel(selectedReturn.sellerReview.decision).tone}`}>
                          {selectedReturn.sellerReview.headline}
                        </p>
                        <p className="text-xs text-[#334155] mt-1 leading-relaxed">
                          {selectedReturn.sellerReview.detailedReportForSeller}
                        </p>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-3 border-t border-[#E2E8F0] text-xs">
                      <div>
                        <p className="font-medium text-[#64748B]">Comparison vs Delivery Proof</p>
                        <p className="text-[#0F172A] mt-0.5">{selectedReturn.sellerReview.comparisonWithDeliveryProof}</p>
                      </div>
                      <div>
                        <p className="font-medium text-[#64748B]">Physical Details</p>
                        <p className="text-[#0F172A] mt-0.5">{selectedReturn.sellerReview.physicalDamageDetails}</p>
                      </div>
                    </div>
                  </div>
                )}

                {/* Seller Resolution Controls */}
                <div className="border-t border-[#F1F5F9] pt-4 space-y-3">
                  <p className="text-xs font-semibold text-[#0F172A]">Seller Decision</p>
                  {selectedReturn.sellerOverrideAction && (
                    <p className="text-xs text-[#15803D]">
                      Updated: <span className="font-medium">{selectedReturn.sellerOverrideAction.replace(/_/g, ' ')}</span>
                      {selectedReturn.sellerOverrideNote ? ` — "${selectedReturn.sellerOverrideNote}"` : ''}
                    </p>
                  )}
                  <input
                    type="text"
                    value={overrideNote}
                    onChange={(e) => setOverrideNote(e.target.value)}
                    placeholder="Add seller verification note (optional)"
                    className="w-full rounded-lg border border-[#CBD5E1] px-3 py-2 text-xs focus:border-[#0F172A] focus:outline-none"
                  />
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={resolving}
                      onClick={() => handleSellerResolve('approve_refund')}
                      className="rounded-lg bg-[#0F172A] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#1E293B] disabled:opacity-50 cursor-pointer"
                    >
                      Approve Refund
                    </button>
                    <button
                      type="button"
                      disabled={resolving}
                      onClick={() => handleSellerResolve('approve_replacement')}
                      className="rounded-lg border border-[#CBD5E1] bg-white px-3.5 py-2 text-xs font-medium text-[#0F172A] hover:bg-[#F8FAFC] disabled:opacity-50 cursor-pointer"
                    >
                      Approve Replacement
                    </button>
                    <button
                      type="button"
                      disabled={resolving}
                      onClick={() => handleSellerResolve('request_inspection')}
                      className="rounded-lg border border-[#CBD5E1] bg-white px-3.5 py-2 text-xs font-medium text-[#B45309] disabled:opacity-50 cursor-pointer"
                    >
                      Keep in Human Review
                    </button>
                    <button
                      type="button"
                      disabled={resolving}
                      onClick={() => handleSellerResolve('reject_return')}
                      className="rounded-lg border border-[#CBD5E1] bg-white px-3.5 py-2 text-xs font-medium text-[#B91C1C] disabled:opacity-50 cursor-pointer"
                    >
                      Reject Return
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* 7-Day Delivery Proof Vault (no demo buttons) */}
      <div className="space-y-4">
        <div>
          <h2 className="text-base font-semibold text-[#0F172A]">7-Day Delivery Proof Vault</h2>
          <p className="text-xs text-[#64748B] mt-0.5">
            Photos sent by delivery partners arrive here directly with Order ID, Customer Name, Phone, Email, and Product Name, and auto-delete after 7 days.
          </p>
        </div>

        {deliveryProofs.length === 0 ? (
          <div className="rounded-xl border border-[#E2E8F0] bg-white p-8 text-center text-xs text-[#64748B]">
            No active delivery proofs yet.
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-4">
            {deliveryProofs.map((proof) => {
              const rem = formatTimeRemaining(proof.expiresAt, nowMs);
              return (
                <div
                  key={proof.id}
                  className="rounded-xl border border-[#E2E8F0] bg-white overflow-hidden flex flex-col"
                >
                  <div className={`grid gap-0.5 bg-[#E2E8F0] ${proof.photo2DataUrl ? 'grid-cols-2' : 'grid-cols-1'}`}>
                    <div className="aspect-[4/3] bg-[#F1F5F9]">
                      <img src={proof.photoDataUrl} alt={`${proof.productName} photo 1`} className="h-full w-full object-cover" />
                    </div>
                    {proof.photo2DataUrl && (
                      <div className="aspect-[4/3] bg-[#F1F5F9]">
                        <img src={proof.photo2DataUrl} alt={`${proof.productName} photo 2`} className="h-full w-full object-cover" />
                      </div>
                    )}
                  </div>
                  {proof.deliveryVideoUrl && (
                    <a
                      href={proof.deliveryVideoUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="block border-b border-[#E2E8F0] bg-[#F8FAFC] px-4 py-1.5 text-[11px] font-medium text-[#0F172A] hover:bg-[#F1F5F9] text-center"
                    >
                      Watch Delivery Video ↗
                    </a>
                  )}
                  <div className="p-4 flex-1 flex flex-col justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-[11px] font-mono tabular-nums">
                        <span className="text-[#0F172A] font-medium">{proof.orderId}</span>
                        <span className="text-[#64748B]">{proof.customerId}</span>
                      </div>
                      <p className="text-sm font-semibold text-[#0F172A] line-clamp-1">{proof.productName}</p>
                      <p className="text-xs font-medium text-[#334155] truncate">{proof.customerName}</p>
                      <p className="text-[11px] font-mono text-[#64748B] truncate">{proof.phoneNumber}</p>
                      <p className="text-[11px] text-[#64748B] truncate">{proof.email}</p>
                      <div className="pt-1.5 flex items-start gap-1.5 text-[11px]">
                        {proof.aiDeliveryStatus?.status === 'NEEDS_ATTENTION' ? (
                          <>
                            <AlertTriangle className="h-3.5 w-3.5 text-[#B45309] shrink-0 mt-0.5" />
                            <span className="text-[#B45309] font-medium">
                              AI: Needs Attention
                            </span>
                          </>
                        ) : (
                          <>
                            <CheckCircle2 className="h-3.5 w-3.5 text-[#15803D] shrink-0 mt-0.5" />
                            <span className="text-[#15803D] font-medium">
                              Delivered Successfully
                            </span>
                          </>
                        )}
                      </div>
                      {proof.aiDeliveryStatus?.conditionSummary && (
                        <p className="text-[11px] text-[#64748B] leading-snug line-clamp-2">
                          {proof.aiDeliveryStatus.conditionSummary}
                        </p>
                      )}
                    </div>
                    <div className="space-y-1.5 pt-2 border-t border-[#F1F5F9]">
                      <div className="flex items-center justify-between text-xs font-mono tabular-nums">
                        <span className="text-[#64748B]">Deletes in</span>
                        <span className={rem.urgent ? 'text-[#B45309] font-medium' : 'text-[#15803D] font-medium'}>
                          {rem.label}
                        </span>
                      </div>
                      <div className="h-1.5 w-full bg-[#F1F5F9] rounded-full overflow-hidden">
                        <div
                          className={`h-full rounded-full ${rem.urgent ? 'bg-[#D97706]' : 'bg-[#16A34A]'}`}
                          style={{ width: `${rem.percentLeft}%` }}
                        />
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Seller's Indexed Orders & Bills Ledger (includes delivery-logged orders + seller bills) */}
        <div className="rounded-xl border border-[#E2E8F0] bg-white overflow-hidden">
          <div className="px-5 py-4 border-b border-[#E2E8F0] flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-[#0F172A]">Indexed Orders &amp; Bills</h3>
              <p className="text-xs text-[#64748B] mt-0.5">
                Every bill added by your store or uploaded by a delivery partner is indexed here for Agent CHECK.
              </p>
            </div>
            <span className="text-xs text-[#64748B] tabular-nums">{orders.length} indexed</span>
          </div>
          {orders.length === 0 ? (
            <div className="px-5 py-8 text-center text-xs text-[#64748B]">
              No indexed orders or bills yet. Click Add Customer Bill above or wait for a delivery partner upload.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-xs font-medium text-[#64748B]">
                    <th className="px-5 py-3">Bill / Order ID</th>
                    <th className="px-5 py-3">Customer</th>
                    <th className="px-5 py-3">Phone / Email</th>
                    <th className="px-5 py-3">Product Name</th>
                    <th className="px-5 py-3">Delivery Status (AI)</th>
                    <th className="px-5 py-3">Return Request ID</th>
                    <th className="px-5 py-3">Proof</th>
                    <th className="px-5 py-3 text-right">Date</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F1F5F9]">
                  {orders.map((order) => {
                    const proof = deliveryProofs.find(
                      (p) =>
                        (p.billId && p.billId === order.billId) ||
                        (p.orderId.toLowerCase() === order.orderId.toLowerCase() &&
                          p.email.toLowerCase() === order.email.toLowerCase()),
                    );
                    const matchedReturn = returnRequests.find(
                      (r) =>
                        (r.matchedBillId && r.matchedBillId === order.billId) ||
                        (r.orderId.toLowerCase() === order.orderId.toLowerCase() &&
                          r.email.toLowerCase() === order.email.toLowerCase()),
                    );
                    const aiNeedsAttention = proof?.aiDeliveryStatus?.status === 'NEEDS_ATTENTION';
                    return (
                      <tr key={order.id} className="hover:bg-[#F8FAFC]">
                        <td className="px-5 py-3 font-mono text-xs tabular-nums">
                          <div className="text-[#0F172A] font-medium">{order.orderId}</div>
                          <div className="text-[#64748B]">{order.billId}</div>
                        </td>
                        <td className="px-5 py-3 text-xs font-medium text-[#0F172A]">
                          <div>{order.customerName}</div>
                          <div className="text-[11px] font-normal capitalize text-[#64748B]">
                            via {order.listedBy}
                          </div>
                        </td>
                        <td className="px-5 py-3 text-xs font-mono">
                          <div className="text-[#0F172A]">{order.phoneNumber}</div>
                          <div className="text-[#64748B] font-sans">{order.email}</div>
                        </td>
                        <td className="px-5 py-3 text-xs font-medium text-[#0F172A]">{order.productName}</td>
                        <td className="px-5 py-3 text-xs">
                          {proof ? (
                            <div className="space-y-0.5">
                              {aiNeedsAttention ? (
                                <span className="inline-flex items-center gap-1 font-medium text-[#B45309]">
                                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                                  Needs Attention
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 font-medium text-[#15803D]">
                                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                                  Delivered Successfully
                                </span>
                              )}
                              {proof.aiDeliveryStatus?.conditionSummary && (
                                <p className="text-[11px] text-[#64748B] max-w-[200px] truncate" title={proof.aiDeliveryStatus.conditionSummary}>
                                  {proof.aiDeliveryStatus.conditionSummary}
                                </p>
                              )}
                            </div>
                          ) : (
                            <span className="text-[#94A3B8]">Awaiting Delivery</span>
                          )}
                        </td>
                        <td className="px-5 py-3 text-xs">
                          {matchedReturn ? (
                            <button
                              type="button"
                              onClick={() => {
                                setReturnFilter('all');
                                setSelectedReturnId(matchedReturn.id);
                                window.scrollTo({ top: 0, behavior: 'smooth' });
                              }}
                              className="text-left cursor-pointer group"
                            >
                              <div className="font-mono font-medium text-[#0F172A] group-hover:underline">
                                {matchedReturn.id}
                              </div>
                              <div className={`text-[11px] font-medium ${getStatusLabel(matchedReturn.status).tone}`}>
                                {getStatusLabel(matchedReturn.status).text}
                              </div>
                            </button>
                          ) : (
                            <span className="text-[#94A3B8]">—</span>
                          )}
                        </td>
                        <td className="px-5 py-3">
                          {proof ? (
                            <img
                              src={proof.photoDataUrl}
                              alt={proof.productName}
                              className="h-9 w-12 rounded object-cover border border-[#E2E8F0]"
                            />
                          ) : (
                            <span className="text-xs text-[#94A3B8]">Pending</span>
                          )}
                        </td>
                        <td className="px-5 py-3 text-right text-xs text-[#64748B] font-mono tabular-nums whitespace-nowrap">
                          {formatDateTime(order.deliveredAt)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {expiryLogs.length > 0 && (
          <div className="rounded-xl border border-[#E2E8F0] bg-white overflow-hidden">
            <div className="px-5 py-3 border-b border-[#E2E8F0] bg-[#F8FAFC] flex items-center justify-between">
              <h3 className="text-xs font-semibold text-[#0F172A]">Auto-Deleted Delivery Proofs</h3>
              <span className="text-xs text-[#64748B] tabular-nums">{expiryLogs.length} purged</span>
            </div>
            <div className="divide-y divide-[#F1F5F9]">
              {expiryLogs.map((log) => (
                <div key={log.id} className="px-5 py-2.5 flex items-center justify-between text-xs">
                  <span>
                    <span className="font-mono font-medium text-[#0F172A]">{log.orderId}</span> · {log.productName}
                  </span>
                  <span className="text-[#64748B] font-mono tabular-nums">{formatDateTime(log.deletedAt)}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
