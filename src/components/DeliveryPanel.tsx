import React, { useEffect, useRef, useState } from 'react';
import { Camera, Upload, CheckCircle2, Clock } from 'lucide-react';
import type { AuthUser, DeliveryProof } from '../types.ts';
import { formatDateTime, formatTimeRemaining, compressImageFileToDataUrl } from '../utils/format.ts';

interface DeliveryPanelProps {
  user: AuthUser;
  authToken: string;
  sellers: Array<{ id: string; name: string; category: string; city: string; agentName: string }>;
  deliveryProofs: DeliveryProof[];
  onProofCreated: (proof: DeliveryProof) => void;
}

export function DeliveryPanel({
  user,
  authToken,
  sellers,
  deliveryProofs,
  onProofCreated,
}: DeliveryPanelProps) {
  const [sellerId, setSellerId] = useState(sellers[0]?.id || '');
  const [orderId, setOrderId] = useState('');
  const [customerId, setCustomerId] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [email, setEmail] = useState('');
  const [productName, setProductName] = useState('');
  const [notes, setNotes] = useState('');
  const [photoDataUrl, setPhotoDataUrl] = useState('');

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const [nowMs, setNowMs] = useState(Date.now());

  useEffect(() => {
    if (!sellerId && sellers.length > 0) {
      setSellerId(sellers[0].id);
    }
  }, [sellers, sellerId]);

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => {
      window.clearInterval(timer);
      stopCamera();
    };
  }, []);

  const stopCamera = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraActive(false);
  };

  const startCamera = async () => {
    setCameraError('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      setCameraActive(true);
    } catch (err) {
      setCameraError(
        err instanceof Error
          ? `Camera unavailable: ${err.message}. Upload a photo instead.`
          : 'Camera permission denied. Upload a photo instead.',
      );
    }
  };

  const capturePhoto = () => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas || !video.videoWidth) return;
    const scale = Math.min(1, 640 / video.videoWidth);
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    setPhotoDataUrl(canvas.toDataURL('image/jpeg', 0.72));
    stopCamera();
  };

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setError('Please upload a JPG, PNG, or WebP image.');
      return;
    }
    try {
      const compressed = await compressImageFileToDataUrl(file, 640, 0.72);
      setPhotoDataUrl(compressed);
      stopCamera();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not read image.');
    }
    e.target.value = '';
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccessMsg('');
    if (!photoDataUrl) {
      setError('Please capture or upload a delivery handover photo.');
      return;
    }
    if (!sellerId) {
      setError('No registered seller selected.');
      return;
    }

    setSubmitting(true);
    try {
      const resp = await fetch('/api/delivery-proofs', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${authToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sellerId,
          orderId,
          customerId,
          customerName,
          phoneNumber,
          email,
          productName,
          photoDataUrl,
          notes,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data.error || 'Failed to upload delivery proof.');
      }
      onProofCreated(data);
      const sellerName = sellers.find((s) => s.id === sellerId)?.name || 'seller';
      setSuccessMsg(
        `Proof sent directly to both ${sellerName} (Seller) and ${data.customerName} (Customer) dashboards for Order ${data.orderId}. Auto-deletes after 7 days.`,
      );
      setOrderId('');
      setCustomerId('');
      setCustomerName('');
      setPhoneNumber('');
      setEmail('');
      setProductName('');
      setNotes('');
      setPhotoDataUrl('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to send delivery proof.');
    } finally {
      setSubmitting(false);
    }
  };

  const getSellerName = (id: string) => sellers.find((s) => s.id === id)?.name || id;

  return (
    <div className="panel-enter space-y-8">
      <div className="border-b border-[#E2E8F0] pb-6">
        <h1 className="text-2xl font-semibold tracking-tight text-[#0F172A]">
          Delivery Partner Handover Portal
        </h1>
        <p className="mt-1 text-sm text-[#475569] max-w-2xl">
          Signed in as <span className="font-medium text-[#0F172A]">{user.name}</span>. Every delivery photo with Order ID, Customer Name, Phone, Email, and Product Name goes directly to both the Seller&apos;s and Customer&apos;s dashboards and auto-deletes after 7 days.
        </p>
      </div>

      {sellers.length === 0 ? (
        <div className="rounded-xl border border-[#E2E8F0] bg-white p-10 text-center">
          <p className="text-sm font-semibold text-[#0F172A]">No registered sellers yet</p>
          <p className="text-xs text-[#64748B] mt-1">
            Ask a Seller to register an account first so you can send delivery handover proofs to their dashboard.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-8 lg:grid-cols-12 items-start">
          <form
            onSubmit={handleSubmit}
            className="lg:col-span-7 rounded-xl border border-[#E2E8F0] bg-white p-6 space-y-5"
          >
            <h2 className="text-sm font-semibold text-[#0F172A]">Send Delivery Proof to Customer &amp; Seller</h2>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div>
                <label className="block text-xs font-medium text-[#334155] mb-1.5">Seller Dashboard</label>
                <select
                  value={sellerId}
                  onChange={(e) => setSellerId(e.target.value)}
                  required
                  className="w-full rounded-lg border border-[#CBD5E1] bg-white px-3 py-2 text-sm focus:border-[#0F172A] focus:outline-none"
                >
                  {sellers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.city})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-[#334155] mb-1.5">Order ID</label>
                <input
                  type="text"
                  required
                  placeholder="ORD-1001"
                  value={orderId}
                  onChange={(e) => setOrderId(e.target.value)}
                  className="w-full rounded-lg border border-[#CBD5E1] px-3 py-2 text-sm font-mono focus:border-[#0F172A] focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#334155] mb-1.5">Customer ID</label>
                <input
                  type="text"
                  required
                  placeholder="CUST-1001"
                  value={customerId}
                  onChange={(e) => setCustomerId(e.target.value)}
                  className="w-full rounded-lg border border-[#CBD5E1] px-3 py-2 text-sm font-mono focus:border-[#0F172A] focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#334155] mb-1.5">Customer Name</label>
                <input
                  type="text"
                  required
                  placeholder="Recipient name"
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  className="w-full rounded-lg border border-[#CBD5E1] px-3 py-2 text-sm focus:border-[#0F172A] focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#334155] mb-1.5">Customer Phone (PK)</label>
                <input
                  type="tel"
                  required
                  placeholder="+91 9876543210"
                  value={phoneNumber}
                  onChange={(e) => setPhoneNumber(e.target.value)}
                  className="w-full rounded-lg border border-[#CBD5E1] px-3 py-2 text-sm font-mono focus:border-[#0F172A] focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#334155] mb-1.5">Customer Email (PK)</label>
                <input
                  type="email"
                  required
                  placeholder="customer@example.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="w-full rounded-lg border border-[#CBD5E1] px-3 py-2 text-sm focus:border-[#0F172A] focus:outline-none"
                />
              </div>
              <div className="md:col-span-2">
                <label className="block text-xs font-medium text-[#334155] mb-1.5">Delivered Product Name</label>
                <input
                  type="text"
                  required
                  placeholder="Exact product name"
                  value={productName}
                  onChange={(e) => setProductName(e.target.value)}
                  className="w-full rounded-lg border border-[#CBD5E1] px-3 py-2 text-sm focus:border-[#0F172A] focus:outline-none"
                />
              </div>
              <div className="md:col-span-2">
                <label className="block text-xs font-medium text-[#334155] mb-1.5">Handover Notes</label>
                <input
                  type="text"
                  placeholder="Condition at delivery handover"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  className="w-full rounded-lg border border-[#CBD5E1] px-3 py-2 text-sm focus:border-[#0F172A] focus:outline-none"
                />
              </div>
            </div>

            {error && <p className="text-xs text-[#B91C1C]">{error}</p>}
            {successMsg && (
              <div className="flex items-start gap-2 text-xs text-[#15803D] bg-[#F0FDF4] rounded-lg px-3 py-2.5">
                <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
                <span>{successMsg}</span>
              </div>
            )}

            <div className="flex items-center justify-between pt-2">
              <span className="inline-flex items-center gap-1.5 text-xs text-[#64748B]">
                <Clock className="h-3.5 w-3.5" />
                Auto-deletes after 7 days
              </span>
              <button
                type="submit"
                disabled={submitting}
                className="rounded-lg bg-[#0F172A] px-5 py-2.5 text-sm font-medium text-white hover:bg-[#1E293B] disabled:opacity-50 cursor-pointer"
              >
                {submitting ? 'Sending Proof...' : 'Send to Customer & Seller'}
              </button>
            </div>
          </form>

          <div className="lg:col-span-5 rounded-xl border border-[#E2E8F0] bg-white overflow-hidden">
            <div className="px-5 py-4 border-b border-[#E2E8F0]">
              <h2 className="text-sm font-semibold text-[#0F172A]">Delivery Proof Photo</h2>
              <p className="text-xs text-[#64748B] mt-0.5">
                Captured at doorstep and stored on the seller&apos;s dashboard for 7 days.
              </p>
            </div>

            <div className="relative aspect-[4/3] bg-[#0F172A] flex items-center justify-center overflow-hidden">
              <video
                ref={videoRef}
                playsInline
                muted
                className={`h-full w-full object-cover ${cameraActive && !photoDataUrl ? 'block' : 'hidden'}`}
              />
              {photoDataUrl && (
                <img
                  src={photoDataUrl}
                  alt="Delivery handover proof"
                  className="h-full w-full object-cover"
                />
              )}
              {!cameraActive && !photoDataUrl && (
                <div className="text-center px-6">
                  <Camera className="h-9 w-9 text-[#64748B] mx-auto mb-2 stroke-[1.5]" />
                  <p className="text-xs text-[#94A3B8]">Open camera or upload delivery photo</p>
                </div>
              )}
            </div>
            <canvas ref={canvasRef} className="hidden" />

            <div className="p-4 flex flex-wrap gap-2 bg-[#F8FAFC] border-t border-[#E2E8F0]">
              {!cameraActive ? (
                <button
                  type="button"
                  onClick={startCamera}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#0F172A] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#1E293B] cursor-pointer"
                >
                  <Camera className="h-3.5 w-3.5" />
                  Open Camera
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={capturePhoto}
                    className="rounded-lg bg-[#0F172A] px-3.5 py-2 text-xs font-medium text-white cursor-pointer"
                  >
                    Capture Photo
                  </button>
                  <button
                    type="button"
                    onClick={stopCamera}
                    className="rounded-lg border border-[#CBD5E1] bg-white px-3 py-2 text-xs text-[#334155] cursor-pointer"
                  >
                    Cancel
                  </button>
                </>
              )}
              <label className="inline-flex items-center gap-1.5 rounded-lg border border-[#CBD5E1] bg-white px-3.5 py-2 text-xs font-medium text-[#334155] hover:bg-[#F1F5F9] cursor-pointer">
                <Upload className="h-3.5 w-3.5" />
                Upload Photo
                <input type="file" accept="image/*" onChange={handleUpload} className="hidden" />
              </label>
              {photoDataUrl && (
                <button
                  type="button"
                  onClick={() => setPhotoDataUrl('')}
                  className="text-xs text-[#64748B] hover:text-[#0F172A] px-2 cursor-pointer"
                >
                  Clear
                </button>
              )}
              {cameraError && <p className="w-full text-xs text-[#B91C1C] mt-1">{cameraError}</p>}
            </div>
          </div>
        </div>
      )}

      {/* Delivery Partner's Dispatched Proofs */}
      <div className="rounded-xl border border-[#E2E8F0] bg-white overflow-hidden">
        <div className="px-5 py-4 border-b border-[#E2E8F0] flex items-center justify-between">
          <h2 className="text-sm font-semibold text-[#0F172A]">My Active Delivery Proofs</h2>
          <span className="text-xs text-[#64748B] tabular-nums">{deliveryProofs.length} active</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-xs font-medium text-[#64748B]">
                <th className="px-5 py-3">Photo</th>
                <th className="px-5 py-3">Order / Customer ID</th>
                <th className="px-5 py-3">Customer</th>
                <th className="px-5 py-3">Phone / Email</th>
                <th className="px-5 py-3">Product</th>
                <th className="px-5 py-3">Seller</th>
                <th className="px-5 py-3">Delivered</th>
                <th className="px-5 py-3 text-right">Auto-Delete In</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F1F5F9]">
              {deliveryProofs.map((proof) => {
                const rem = formatTimeRemaining(proof.expiresAt, nowMs);
                return (
                  <tr key={proof.id} className="hover:bg-[#F8FAFC]">
                    <td className="px-5 py-3">
                      <img
                        src={proof.photoDataUrl}
                        alt={proof.productName}
                        className="h-10 w-14 rounded-md object-cover border border-[#E2E8F0]"
                      />
                    </td>
                    <td className="px-5 py-3 font-mono text-xs tabular-nums">
                      <div className="text-[#0F172A] font-medium">{proof.orderId}</div>
                      <div className="text-[#64748B]">{proof.customerId}</div>
                    </td>
                    <td className="px-5 py-3 text-xs font-medium text-[#0F172A]">{proof.customerName}</td>
                    <td className="px-5 py-3 text-xs font-mono">
                      <div className="text-[#0F172A]">{proof.phoneNumber}</div>
                      <div className="text-[#64748B] font-sans">{proof.email}</div>
                    </td>
                    <td className="px-5 py-3 text-xs font-medium text-[#0F172A]">{proof.productName}</td>
                    <td className="px-5 py-3 text-xs text-[#475569]">{proof.sellerName || getSellerName(proof.sellerId)}</td>
                    <td className="px-5 py-3 text-xs text-[#64748B] font-mono tabular-nums whitespace-nowrap">
                      {formatDateTime(proof.deliveredAt)}
                    </td>
                    <td className={`px-5 py-3 text-right text-xs font-mono font-medium tabular-nums whitespace-nowrap ${rem.urgent ? 'text-[#B45309]' : 'text-[#15803D]'}`}>
                      {rem.label}
                    </td>
                  </tr>
                );
              })}
              {deliveryProofs.length === 0 && (
                <tr>
                  <td colSpan={8} className="px-5 py-8 text-center text-xs text-[#64748B]">
                    No delivery proofs submitted yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
