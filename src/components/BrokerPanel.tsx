import React from 'react';
import { CheckCircle2, XCircle } from 'lucide-react';
import type { ReturnRequest } from '../types.ts';
import { formatDateTime, getStatusLabel } from '../utils/format.ts';

interface BrokerPanelProps {
  sellers: Array<{
    id: string;
    name: string;
    category: string;
    city: string;
    agentName: string;
    indexedOrdersCount?: number;
    routedReturnsCount?: number;
  }>;
  returnRequests: ReturnRequest[];
}

export function BrokerPanel({ sellers, returnRequests }: BrokerPanelProps) {
  const totalIndexedBills = sellers.reduce((acc, s) => acc + (s.indexedOrdersCount ?? 0), 0);

  return (
    <div className="panel-enter space-y-8">
      <div className="border-b border-[#E2E8F0] pb-6">
        <h1 className="text-2xl font-semibold tracking-tight text-[#0F172A]">
          Agent CHECK — Seller & Bill Index Router
        </h1>
        <p className="mt-1 text-sm text-[#475569] max-w-2xl">
          Uses an O(1) composite index keyed on <span className="font-medium text-[#0F172A]">Phone Number + Email ID + Order ID + Product Name</span> so even across 10,000+ sellers and 1,000+ bills per seller, Agent CHECK pinpoints the exact seller and exact bill instantly and routes the return exclusively to that seller.
        </p>
      </div>

      {/* Index Summary Strip */}
      <div className="grid grid-cols-2 gap-6 md:grid-cols-4 border-b border-[#E2E8F0] pb-6">
        <div>
          <p className="text-xs text-[#64748B]">Registered Sellers</p>
          <p className="text-2xl font-semibold text-[#0F172A] mt-1 tabular-nums">{sellers.length}</p>
        </div>
        <div>
          <p className="text-xs text-[#64748B]">Indexed Seller Bills</p>
          <p className="text-2xl font-semibold text-[#0F172A] mt-1 tabular-nums">{totalIndexedBills}</p>
        </div>
        <div>
          <p className="text-xs text-[#64748B]">Lookup Strategy</p>
          <p className="text-lg font-semibold font-mono text-[#15803D] mt-1.5">O(1) Hash Key</p>
        </div>
        <div>
          <p className="text-xs text-[#64748B]">Checks Executed</p>
          <p className="text-2xl font-semibold text-[#0F172A] mt-1 tabular-nums">{returnRequests.length}</p>
        </div>
      </div>

      {/* Registered Sellers */}
      <div className="rounded-xl border border-[#E2E8F0] bg-white overflow-hidden">
        <div className="px-5 py-4 border-b border-[#E2E8F0] flex items-center justify-between">
          <h2 className="text-sm font-semibold text-[#0F172A]">Connected Seller Bill Ledgers</h2>
          <span className="text-xs text-[#64748B] tabular-nums">{sellers.length} sellers</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-xs font-medium text-[#64748B]">
                <th className="px-5 py-3">Seller</th>
                <th className="px-5 py-3">Agent</th>
                <th className="px-5 py-3">Category</th>
                <th className="px-5 py-3 text-right">Bills Indexed</th>
                <th className="px-5 py-3 text-right">Returns Routed</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F1F5F9]">
              {sellers.map((s) => (
                <tr key={s.id}>
                  <td className="px-5 py-3 font-medium text-[#0F172A]">
                    <div>{s.name}</div>
                    <div className="text-xs font-normal text-[#64748B]">{s.city}</div>
                  </td>
                  <td className="px-5 py-3 text-xs text-[#334155]">{s.agentName}</td>
                  <td className="px-5 py-3 text-xs text-[#475569]">{s.category}</td>
                  <td className="px-5 py-3 text-right font-mono text-xs tabular-nums">{s.indexedOrdersCount ?? 0}</td>
                  <td className="px-5 py-3 text-right font-mono text-xs tabular-nums">{s.routedReturnsCount ?? 0}</td>
                </tr>
              ))}
              {sellers.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-5 py-8 text-center text-xs text-[#64748B]">
                    No sellers registered yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Agent CHECK Routing Audit Log */}
      <div className="space-y-4">
        <h2 className="text-base font-semibold text-[#0F172A]">Agent CHECK Verification Log</h2>
        {returnRequests.length === 0 ? (
          <div className="rounded-xl border border-[#E2E8F0] bg-white p-8 text-center text-xs text-[#64748B]">
            No Agent CHECK lookups recorded yet.
          </div>
        ) : (
          returnRequests.map((req) => {
            const st = getStatusLabel(req.status);
            const ac = req.agentCheck;
            return (
              <div key={req.id} className="rounded-xl border border-[#E2E8F0] bg-white p-5 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#F1F5F9] pb-3">
                  <div>
                    <p className="text-xs font-mono text-[#64748B] tabular-nums">
                      {req.id} · Order {req.orderId}
                      {req.matchedBillId ? ` · Bill ${req.matchedBillId}` : ''} · {formatDateTime(req.createdAt)}
                    </p>
                    <h3 className="text-sm font-semibold text-[#0F172A] mt-0.5">{req.productName}</h3>
                    <p className="text-xs font-mono text-[#475569] mt-0.5">
                      {req.phoneNumber} · {req.email}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className={`text-xs font-semibold ${st.tone}`}>{st.text}</p>
                    <p className="text-xs text-[#64748B] mt-0.5 font-mono tabular-nums">
                      {ac ? `${ac.lookupDurationMs}ms · ` : ''}
                      {req.matchedSellerName ? `Routed ONLY to ${req.matchedSellerName}` : 'Held (no exact bill match)'}
                    </p>
                  </div>
                </div>

                {/* 4-Field Verification Matrix */}
                {ac && (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs bg-[#F8FAFC] rounded-lg p-3">
                    {[
                      ['Phone Number', ac.fieldChecks.phoneMatched],
                      ['Email ID', ac.fieldChecks.emailMatched],
                      ['Order ID', ac.fieldChecks.orderIdMatched],
                      ['Product Name', ac.fieldChecks.productNameMatched],
                    ].map(([label, matched]) => (
                      <div key={String(label)} className="flex items-center gap-1.5">
                        {matched ? (
                          <CheckCircle2 className="h-3.5 w-3.5 text-[#15803D] shrink-0" />
                        ) : (
                          <XCircle className="h-3.5 w-3.5 text-[#B91C1C] shrink-0" />
                        )}
                        <span className={matched ? 'text-[#0F172A] font-medium' : 'text-[#B91C1C]'}>
                          {label}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                <div className="text-xs text-[#475569] leading-relaxed">
                  {ac ? ac.verdictSummary : req.brokerQueries[0]?.reason}
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
