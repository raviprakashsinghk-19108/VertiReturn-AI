import React, { useEffect, useRef, useState } from 'react';
import { Camera, Upload, CheckCircle2, Clock, Video } from 'lucide-react';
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

  // Mandatory delivery media: 2 photos + 1 product video
  const [photo1DataUrl, setPhoto1DataUrl] = useState('');
  const [photo2DataUrl, setPhoto2DataUrl] = useState('');
  const [deliveryVideoId, setDeliveryVideoId] = useState('');
  const [deliveryVideoUrl, setDeliveryVideoUrl] = useState('');
  const [deliveryVideoName, setDeliveryVideoName] = useState('');
  const [videoUploading, setVideoUploading] = useState(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraTarget, setCameraTarget] = useState<1 | 2>(1);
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

  const startCamera = async (target: 1 | 2) => {
    setCameraError('');
    setCameraTarget(target);
    try {
      if (!streamRef.current) {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: false,
        });
        streamRef.current = stream;
      }
      if (videoRef.current) {
        videoRef.current.srcObject = streamRef.current;
        await videoRef.current.play();
      }
      setCameraActive(true);
    } catch (err) {
      setCameraError(
        err instanceof Error
          ? `Camera unavailable: ${err.message}. Upload photos instead.`
          : 'Camera permission denied. Upload photos instead.',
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
    const captured = canvas.toDataURL('image/jpeg', 0.72);
    if (cameraTarget === 1) {
      setPhoto1DataUrl(captured);
    } else {
      setPhoto2DataUrl(captured);
    }
    stopCamera();
  };

  const handlePhotoUpload = async (slot: 1 | 2, e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError('');
    if (!file.type.startsWith('image/')) {
      setError('Please upload a JPG, PNG, or WebP image.');
      return;
    }
    try {
      const compressed = await compressImageFileToDataUrl(file, 640, 0.72);
      if (slot === 1) {
        setPhoto1DataUrl(compressed);
      } else {
        setPhoto2DataUrl(compressed);
      }
      stopCamera();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not read image.');
    }
    e.target.value = '';
  };

  const handleVideoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError('');
    const validTypes = ['video/mp4', 'video/webm', 'video/quicktime'];
    if (!validTypes.includes(file.type)) {
      setError('Please upload an MP4, WebM, or MOV product video.');
      return;
    }
    if (file.size > 15 * 1024 * 1024) {
      setError('Video file must be 15 MB or smaller.');
      return;
    }

    setVideoUploading(true);
    try {
      const resp = await fetch('/api/uploads/video', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${authToken}`,
          'Content-Type': file.type,
        },
        body: file,
      });
      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data.error || 'Video upload failed.');
      }
      setDeliveryVideoId(data.videoId);
      setDeliveryVideoUrl(data.videoUrl);
      setDeliveryVideoName(file.name);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Video upload failed.');
    } finally {
      setVideoUploading(false);
    }
    e.target.value = '';
  };

  const hasPhoto1 = Boolean(photo1DataUrl);
  const hasPhoto2 = Boolean(photo2DataUrl);
  const hasVideo = Boolean(deliveryVideoId);
  const allMediaReady = hasPhoto1 && hasPhoto2 && hasVideo;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccessMsg('');
    if (!hasPhoto1 || !hasPhoto2 || !hasVideo) {
      setError('Both delivery photos (Photo 1 & Photo 2) and 1 product video are mandatory before submitting.');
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
          photoDataUrl: photo1DataUrl,
          photo2DataUrl,
          deliveryVideoId,
          notes,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data.error || 'Failed to upload delivery proof.');
      }
      onProofCreated(data);
      const sellerName = sellers.find((s) => s.id === sellerId)?.name || 'seller';
      const aiLabel =
        data.aiDeliveryStatus?.status === 'NEEDS_ATTENTION'
          ? 'AI flagged proof as Needs Attention'
          : 'AI marked as Delivered Successfully';
      setSuccessMsg(
        `${aiLabel}. Both photos and product video sent to ${sellerName} (Seller) and ${data.customerName} (Customer) dashboards for Order ${data.orderId}. Auto-deletes after 7 days.`,
      );
      setOrderId('');
      setCustomerId('');
      setCustomerName('');
      setPhoneNumber('');
      setEmail('');
      setProductName('');
      setNotes('');
      setPhoto1DataUrl('');
      setPhoto2DataUrl('');
      setDeliveryVideoId('');
      setDeliveryVideoUrl('');
      setDeliveryVideoName('');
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
          Signed in as <span className="font-medium text-[#0F172A]">{user.name}</span>. Every delivery handover requires <span className="font-medium text-[#0F172A]">2 photos and 1 product video</span> with Order ID, Customer Name, Phone, Email, and Product Name. Proof goes directly to both Seller and Customer dashboards and auto-deletes after 7 days.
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

            {/* Mandatory Media Checklist */}
            <div className="rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] px-4 py-3 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs">
              {[
                { ok: hasPhoto1, label: 'Photo 1 (Front/Seal)' },
                { ok: hasPhoto2, label: 'Photo 2 (Back/Condition)' },
                { ok: hasVideo, label: '1 Product Video' },
              ].map((item) => (
                <span key={item.label} className="inline-flex items-center gap-1.5">
                  <CheckCircle2 className={`h-3.5 w-3.5 ${item.ok ? 'text-[#15803D]' : 'text-[#CBD5E1]'}`} />
                  <span className={item.ok ? 'text-[#0F172A] font-medium' : 'text-[#64748B]'}>
                    {item.label}
                  </span>
                </span>
              ))}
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
                disabled={submitting || videoUploading || !allMediaReady}
                className="rounded-lg bg-[#0F172A] px-5 py-2.5 text-sm font-medium text-white hover:bg-[#1E293B] disabled:opacity-45 cursor-pointer"
              >
                {submitting
                  ? 'Sending Proof...'
                  : allMediaReady
                    ? 'Send to Customer & Seller'
                    : 'Upload 2 Photos & 1 Video First'}
              </button>
            </div>
          </form>

          {/* Right Column: Mandatory 2 Photos + 1 Video */}
          <div className="lg:col-span-5 space-y-5">
            {cameraActive && (
              <div className="rounded-xl border border-[#0F172A] bg-white overflow-hidden">
                <div className="px-4 py-2.5 border-b border-[#E2E8F0] flex items-center justify-between">
                  <span className="text-xs font-semibold text-[#0F172A]">
                    Capturing Photo {cameraTarget} ({cameraTarget === 1 ? 'Front / Seal' : 'Back / Condition'})
                  </span>
                  <button
                    type="button"
                    onClick={stopCamera}
                    className="text-xs text-[#64748B] hover:text-[#0F172A] cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
                <div className="relative aspect-[4/3] bg-[#0F172A]">
                  <video ref={videoRef} playsInline muted className="h-full w-full object-cover" />
                </div>
                <div className="p-3 bg-[#F8FAFC] border-t border-[#E2E8F0]">
                  <button
                    type="button"
                    onClick={capturePhoto}
                    className="w-full rounded-lg bg-[#0F172A] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#1E293B] cursor-pointer"
                  >
                    Capture Photo {cameraTarget}
                  </button>
                </div>
              </div>
            )}
            <canvas ref={canvasRef} className="hidden" />

            {/* Photo 1 & Photo 2 */}
            <div className="rounded-xl border border-[#E2E8F0] bg-white overflow-hidden">
              <div className="px-5 py-3.5 border-b border-[#E2E8F0] flex items-center justify-between">
                <div>
                  <h2 className="text-sm font-semibold text-[#0F172A]">Mandatory Delivery Photos (2)</h2>
                  <p className="text-xs text-[#64748B] mt-0.5">
                    Capture or upload front/seal and back/condition views.
                  </p>
                </div>
                <span className={`text-xs font-semibold ${hasPhoto1 && hasPhoto2 ? 'text-[#15803D]' : 'text-[#B45309]'}`}>
                  {(hasPhoto1 ? 1 : 0) + (hasPhoto2 ? 1 : 0)}/2
                </span>
              </div>

              <div className="p-4 grid grid-cols-2 gap-3">
                {[
                  { slot: 1 as const, title: 'Photo 1 · Front / Seal', url: photo1DataUrl, clear: () => setPhoto1DataUrl('') },
                  { slot: 2 as const, title: 'Photo 2 · Back / Side', url: photo2DataUrl, clear: () => setPhoto2DataUrl('') },
                ].map((item) => (
                  <div key={item.slot} className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-semibold text-[#334155]">{item.title}</span>
                      {item.url && (
                        <button
                          type="button"
                          onClick={item.clear}
                          className="text-[11px] text-[#64748B] hover:text-[#B91C1C] cursor-pointer"
                        >
                          Clear
                        </button>
                      )}
                    </div>
                    <div className="aspect-[4/3] rounded-lg border border-[#E2E8F0] bg-[#0F172A] flex items-center justify-center overflow-hidden">
                      {item.url ? (
                        <img src={item.url} alt={item.title} className="h-full w-full object-cover" />
                      ) : (
                        <Camera className="h-6 w-6 text-[#64748B] stroke-[1.5]" />
                      )}
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        onClick={() => startCamera(item.slot)}
                        className="inline-flex items-center justify-center gap-1 rounded-md bg-[#0F172A] px-2 py-1.5 text-[11px] font-medium text-white hover:bg-[#1E293B] cursor-pointer"
                      >
                        <Camera className="h-3 w-3" />
                        Cam
                      </button>
                      <label className="inline-flex items-center justify-center gap-1 rounded-md border border-[#CBD5E1] bg-white px-2 py-1.5 text-[11px] font-medium text-[#334155] hover:bg-[#F1F5F9] cursor-pointer">
                        <Upload className="h-3 w-3" />
                        Upload
                        <input
                          type="file"
                          accept="image/*"
                          onChange={(e) => handlePhotoUpload(item.slot, e)}
                          className="hidden"
                        />
                      </label>
                    </div>
                  </div>
                ))}
              </div>
              {cameraError && <p className="px-4 pb-3 text-xs text-[#B91C1C]">{cameraError}</p>}
            </div>

            {/* Mandatory Product Video */}
            <div className="rounded-xl border border-[#E2E8F0] bg-white overflow-hidden">
              <div className="px-5 py-3.5 border-b border-[#E2E8F0] flex items-center justify-between">
                <div>
                  <h2 className="text-sm font-semibold text-[#0F172A]">Mandatory Product Video (1)</h2>
                  <p className="text-xs text-[#64748B] mt-0.5">MP4, WebM, or MOV · max 15 MB</p>
                </div>
                <span className={`text-xs font-semibold ${hasVideo ? 'text-[#15803D]' : 'text-[#B45309]'}`}>
                  {hasVideo ? '1/1' : '0/1'}
                </span>
              </div>

              <div className="p-4 space-y-3">
                <label className="block rounded-lg border border-dashed border-[#CBD5E1] bg-[#F8FAFC] p-4 text-center hover:border-[#0F172A] cursor-pointer transition-colors">
                  <Video className="h-5 w-5 text-[#475569] mx-auto mb-1.5" />
                  <span className="block text-xs font-medium text-[#0F172A]">
                    {videoUploading
                      ? 'Uploading product video...'
                      : deliveryVideoName
                        ? 'Replace Delivery Video'
                        : 'Upload Delivery Product Video'}
                  </span>
                  <span className="block text-[11px] text-[#64748B] mt-0.5 truncate">
                    {deliveryVideoName || 'Show all sides & handover condition'}
                  </span>
                  <input
                    type="file"
                    accept="video/mp4,video/webm,video/quicktime"
                    onChange={handleVideoUpload}
                    disabled={videoUploading}
                    className="hidden"
                  />
                </label>

                {deliveryVideoUrl && (
                  <div className="space-y-1.5">
                    <video
                      src={deliveryVideoUrl}
                      controls
                      className="w-full aspect-video rounded-lg bg-[#0F172A] border border-[#E2E8F0]"
                    />
                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={() => {
                          setDeliveryVideoId('');
                          setDeliveryVideoUrl('');
                          setDeliveryVideoName('');
                        }}
                        className="text-[11px] text-[#64748B] hover:text-[#B91C1C] cursor-pointer"
                      >
                        Remove video
                      </button>
                    </div>
                  </div>
                )}
              </div>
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
                <th className="px-5 py-3">Photos &amp; Video</th>
                <th className="px-5 py-3">Order / Customer ID</th>
                <th className="px-5 py-3">Customer</th>
                <th className="px-5 py-3">Phone / Email</th>
                <th className="px-5 py-3">Product</th>
                <th className="px-5 py-3">Seller</th>
                <th className="px-5 py-3">AI Status</th>
                <th className="px-5 py-3">Delivered</th>
                <th className="px-5 py-3 text-right">Auto-Delete In</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F1F5F9]">
              {deliveryProofs.map((proof) => {
                const rem = formatTimeRemaining(proof.expiresAt, nowMs);
                const needsAttention = proof.aiDeliveryStatus?.status === 'NEEDS_ATTENTION';
                return (
                  <tr key={proof.id} className="hover:bg-[#F8FAFC]">
                    <td className="px-5 py-3">
                      <div className="flex items-center gap-1.5">
                        <img
                          src={proof.photoDataUrl}
                          alt={`${proof.productName} photo 1`}
                          className="h-10 w-12 rounded-md object-cover border border-[#E2E8F0]"
                        />
                        {proof.photo2DataUrl && (
                          <img
                            src={proof.photo2DataUrl}
                            alt={`${proof.productName} photo 2`}
                            className="h-10 w-12 rounded-md object-cover border border-[#E2E8F0]"
                          />
                        )}
                        {proof.deliveryVideoUrl && (
                          <a
                            href={proof.deliveryVideoUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex h-10 w-10 items-center justify-center rounded-md border border-[#CBD5E1] bg-[#F8FAFC] text-[#0F172A] hover:bg-[#E2E8F0]"
                            title="Open delivery product video"
                          >
                            <Video className="h-4 w-4" />
                          </a>
                        )}
                      </div>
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
                    <td className={`px-5 py-3 text-xs font-medium whitespace-nowrap ${needsAttention ? 'text-[#B45309]' : 'text-[#15803D]'}`}>
                      {needsAttention ? 'Needs Attention' : 'Delivered Successfully'}
                    </td>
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
                  <td colSpan={9} className="px-5 py-8 text-center text-xs text-[#64748B]">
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
