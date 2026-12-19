import React, { useEffect, useRef, useState } from 'react';
import {
  Camera,
  Upload,
  Video,
  CheckCircle2,
  AlertTriangle,
  ArrowRight,
  Plus,
  ScanEye,
  Pause,
  Play,
  X,
  Lock,
} from 'lucide-react';
import type {
  AuthUser,
  CustomerOrder,
  DeliveryProof,
  DamageType,
  VisionDetectionResult,
  CustomerTriageResult,
  ReturnRequest,
  LiveDetectionBox,
  LiveScanResult,
} from '../types.ts';
import {
  formatDateTime,
  formatTimeRemaining,
  getStatusLabel,
  compressImageFileToDataUrl,
} from '../utils/format.ts';

interface CustomerPanelProps {
  user: AuthUser;
  authToken: string;
  orders: CustomerOrder[];
  deliveryProofs: DeliveryProof[];
  returnRequests: ReturnRequest[];
  geminiConfigured: boolean;
  onOrderCreated: (order: CustomerOrder) => void;
  onReturnSubmitted: (req: ReturnRequest) => void;
  onJumpToBroker: () => void;
}

function getBoxStroke(kind: LiveDetectionBox['kind']): {
  stroke: string;
  bg: string;
  text: string;
} {
  if (kind === 'damage') return { stroke: '#EF4444', bg: '#DC2626', text: '#FFFFFF' };
  if (kind === 'product') return { stroke: '#22C55E', bg: '#16A34A', text: '#FFFFFF' };
  return { stroke: '#F59E0B', bg: '#D97706', text: '#FFFFFF' };
}

function BoundingBoxOverlay({
  detections,
  active,
}: {
  detections: LiveDetectionBox[];
  active: boolean;
}) {
  if (!active && detections.length === 0) return null;

  return (
    <svg
      viewBox="0 0 1000 1000"
      preserveAspectRatio="none"
      className="pointer-events-none absolute inset-0 h-full w-full"
      aria-label="Live object detection bounding boxes"
    >
      {detections.map((det, idx) => {
        const [ymin, xmin, ymax, xmax] = det.box_2d;
        const w = Math.max(20, xmax - xmin);
        const h = Math.max(20, ymax - ymin);
        const colors = getBoxStroke(det.kind);
        const corner = Math.min(28, w * 0.22, h * 0.22);
        const tagText = `${det.label} ${Math.round(det.confidence * 100)}%`;
        const tagWidth = Math.min(360, Math.max(115, tagText.length * 10.5 + 22));
        const tagY = ymin > 42 ? ymin - 34 : ymin + 6;

        return (
          <g key={`${det.label}-${idx}`}>
            <rect
              x={xmin}
              y={ymin}
              width={w}
              height={h}
              fill={colors.stroke}
              fillOpacity={det.kind === 'damage' ? 0.14 : 0.06}
              stroke={colors.stroke}
              strokeWidth={3}
              strokeDasharray={det.kind === 'other' ? '12 8' : undefined}
            />
            <path
              d={`M ${xmin} ${ymin + corner} L ${xmin} ${ymin} L ${xmin + corner} ${ymin}
                  M ${xmax - corner} ${ymin} L ${xmax} ${ymin} L ${xmax} ${ymin + corner}
                  M ${xmin} ${ymax - corner} L ${xmin} ${ymax} L ${xmin + corner} ${ymax}
                  M ${xmax - corner} ${ymax} L ${xmax} ${ymax} L ${xmax} ${ymax - corner}`}
              fill="none"
              stroke={colors.stroke}
              strokeWidth={6}
              strokeLinecap="square"
            />
            <rect
              x={Math.min(xmin, 1000 - tagWidth - 4)}
              y={tagY}
              width={tagWidth}
              height={28}
              rx={4}
              fill={colors.bg}
            />
            <text
              x={Math.min(xmin, 1000 - tagWidth - 4) + 10}
              y={tagY + 19}
              fill={colors.text}
              fontSize="18"
              fontWeight="600"
              fontFamily="JetBrains Mono, ui-monospace, monospace"
            >
              {tagText}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

export function CustomerPanel({
  user,
  authToken,
  orders,
  deliveryProofs,
  returnRequests,
  geminiConfigured,
  onOrderCreated,
  onReturnSubmitted,
  onJumpToBroker,
}: CustomerPanelProps) {
  const [selectedOrderId, setSelectedOrderId] = useState<string>(orders[0]?.id || '');
  const [showListOrderForm, setShowListOrderForm] = useState(false);
  const [nowMs, setNowMs] = useState(Date.now());

  // List Order Form state (auto-filled with customer's PK phone/email)
  const [newOrderId, setNewOrderId] = useState('');
  const [newProductName, setNewProductName] = useState('');
  const [newCategory, setNewCategory] = useState('Electronics');
  const [newDetails, setNewDetails] = useState('');
  const [orderFormError, setOrderFormError] = useState('');
  const [orderFormLoading, setOrderFormLoading] = useState(false);

  // Step 2: Mandatory Damage Type (internal vs external)
  const [damageType, setDamageType] = useState<DamageType | ''>('');
  const [customerNote, setCustomerNote] = useState('');

  // Step 3: Mandatory Uploaded Image + Uploaded Video
  const [uploadedImageDataUrl, setUploadedImageDataUrl] = useState<string>('');
  const [uploadedImageName, setUploadedImageName] = useState<string>('');
  const [uploadedVideoId, setUploadedVideoId] = useState<string>('');
  const [uploadedVideoUrl, setUploadedVideoUrl] = useState<string>('');
  const [uploadedVideoName, setUploadedVideoName] = useState<string>('');
  const [videoUploading, setVideoUploading] = useState(false);
  const [uploadError, setUploadError] = useState('');

  // Step 4: Mandatory Real-Time Live Camera Detection Test (Agent 1)
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const liveLoopTimerRef = useRef<number | null>(null);
  const scanInFlightRef = useRef<boolean>(false);
  const liveScanEnabledRef = useRef<boolean>(false);
  const selectedOrderRef = useRef<CustomerOrder | null>(null);

  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const [liveScanEnabled, setLiveScanEnabled] = useState(false);
  const [liveScanningNow, setLiveScanningNow] = useState(false);
  const [liveScanResult, setLiveScanResult] = useState<LiveScanResult | null>(null);
  const [liveDetections, setLiveDetections] = useState<LiveDetectionBox[]>([]);
  const [scanCount, setScanCount] = useState(0);

  // Locked Live Camera Verification Snapshot + Agent 1/2 Results
  const [liveCamPhotoDataUrl, setLiveCamPhotoDataUrl] = useState<string>('');
  const [liveCamVerified, setLiveCamVerified] = useState(false);
  const [detectError, setDetectError] = useState('');
  const [visionResult, setVisionResult] = useState<VisionDetectionResult | null>(null);
  const [triageResult, setTriageResult] = useState<CustomerTriageResult | null>(null);

  // Submit state
  const [submitting, setSubmitting] = useState(false);
  const [submitStepLabel, setSubmitStepLabel] = useState('');
  const [submitError, setSubmitError] = useState('');
  const [lastSubmittedReturn, setLastSubmittedReturn] = useState<ReturnRequest | null>(null);

  const selectedOrder = orders.find((o) => o.id === selectedOrderId) || orders[0] || null;
  selectedOrderRef.current = selectedOrder;

  useEffect(() => {
    if (!selectedOrderId && orders.length > 0) {
      setSelectedOrderId(orders[0].id);
    }
  }, [orders, selectedOrderId]);

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => {
      window.clearInterval(timer);
      stopContinuousScan();
      stopCamera();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const authHeaders = {
    Authorization: `Bearer ${authToken}`,
    'Content-Type': 'application/json',
  };

  const captureCurrentVideoFrame = (quality = 0.62, maxWidth = 480): string | null => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas || !video.videoWidth || !video.videoHeight) return null;
    const scale = Math.min(1, maxWidth / video.videoWidth);
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', quality);
  };

  const runSingleLiveScan = async () => {
    if (!liveScanEnabledRef.current || scanInFlightRef.current) return;
    const frame = captureCurrentVideoFrame(0.6, 480);
    if (!frame) {
      if (liveScanEnabledRef.current) {
        liveLoopTimerRef.current = window.setTimeout(runSingleLiveScan, 300);
      }
      return;
    }

    scanInFlightRef.current = true;
    setLiveScanningNow(true);
    try {
      const resp = await fetch('/api/agents/live-scan', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          imageDataUrl: frame,
          claimedProductName: selectedOrderRef.current?.productName || '',
        }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data.error || 'Live scan failed.');
      }
      if (liveScanEnabledRef.current) {
        setLiveScanResult(data);
        setLiveDetections(Array.isArray(data.detections) ? data.detections : []);
        setScanCount((c) => c + 1);
        setDetectError('');
      }
    } catch (err) {
      if (liveScanEnabledRef.current) {
        setDetectError(err instanceof Error ? err.message : 'Live scan error.');
      }
    } finally {
      scanInFlightRef.current = false;
      setLiveScanningNow(false);
      if (liveScanEnabledRef.current) {
        liveLoopTimerRef.current = window.setTimeout(runSingleLiveScan, 350);
      }
    }
  };

  const startContinuousScan = () => {
    if (!geminiConfigured) {
      setCameraError('GEMINI_API_KEY is not configured on the server.');
      return;
    }
    liveScanEnabledRef.current = true;
    setLiveScanEnabled(true);
    setDetectError('');
    if (liveLoopTimerRef.current !== null) {
      window.clearTimeout(liveLoopTimerRef.current);
      liveLoopTimerRef.current = null;
    }
    runSingleLiveScan();
  };

  const stopContinuousScan = () => {
    liveScanEnabledRef.current = false;
    setLiveScanEnabled(false);
    setLiveScanningNow(false);
    if (liveLoopTimerRef.current !== null) {
      window.clearTimeout(liveLoopTimerRef.current);
      liveLoopTimerRef.current = null;
    }
  };

  const stopCamera = () => {
    stopContinuousScan();
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraActive(false);
  };

  const startLiveCameraTest = async () => {
    setCameraError('');
    setDetectError('');
    setLiveCamPhotoDataUrl('');
    setLiveCamVerified(false);
    setVisionResult(null);
    setTriageResult(null);
    setLiveDetections([]);
    setLiveScanResult(null);
    setScanCount(0);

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
      startContinuousScan();
    } catch (err) {
      setCameraError(
        err instanceof Error
          ? `Camera access is mandatory for live detection test: ${err.message}`
          : 'Camera permission is required to complete the mandatory live detection test.',
      );
    }
  };

  const buildTriageFromVision = (vision: VisionDetectionResult, chosenType: DamageType): CustomerTriageResult => {
    if (vision.hasPhysicalDamage) {
      return {
        issueType: 'physical_damage',
        routeAction: 'PROCEED_RETURN_REQUEST',
        humanAttentionNeeded: false,
        generatedIssueTitle: `Physical damage detected: ${vision.damageLocation !== 'None visible' ? vision.damageLocation : vision.detectedObject}`,
        summary: `Customer reported ${chosenType} damage. Agent 1 confirmed visible physical damage (${vision.severity}): ${vision.damageSummary}. Agent 2 cleared this request to proceed.`,
        recommendedNextStep: 'Submit to Broker Agent to match seller via phone + email primary key.',
        processedAt: new Date().toISOString(),
      };
    }

    return {
      issueType: 'internal_or_software_damage',
      routeAction: 'HUMAN_MANUAL_ATTENTION_NEEDED',
      humanAttentionNeeded: true,
      generatedIssueTitle: 'Internal damage / software damage — Human attention needed',
      summary: `Customer reported ${chosenType} damage, and no external physical damage was visible on live camera. Agent 2 logged Internal Damage / Software Damage and flagged Human Manual Attention Needed.`,
      recommendedNextStep: 'Submit to Broker Agent with Human Manual Attention Needed attached.',
      processedAt: new Date().toISOString(),
    };
  };

  const handleCompleteLiveCamTest = async () => {
    const frame = captureCurrentVideoFrame(0.75, 640);
    if (!frame) {
      setDetectError('Camera feed is not ready yet.');
      return;
    }

    if (!liveScanResult || scanCount < 1) {
      setDetectError('Please wait for at least 1 live camera detection scan to complete first.');
      return;
    }

    stopContinuousScan();
    stopCamera();

    const verifiedVision: VisionDetectionResult = {
      detectedObject: liveScanResult.detectedObject,
      itemCategory: selectedOrder?.productCategory || 'Product',
      hasPhysicalDamage: liveScanResult.hasPhysicalDamage,
      damageSummary: liveScanResult.damageSummary,
      damageLocation: liveScanResult.damageLocation,
      severity: liveScanResult.severity,
      visibleConditionDetails: liveDetections.map(
        (d) => `${d.label} (${Math.round(d.confidence * 100)}%) — ${d.condition}`,
      ),
      matchesClaimedProduct: liveScanResult.matchesClaimedProduct,
      confidence:
        liveDetections.reduce((acc, d) => acc + d.confidence, 0) / Math.max(1, liveDetections.length),
      detections: liveDetections,
      modelUsed: liveScanResult.modelUsed,
      analyzedAt: new Date().toISOString(),
    };

    setLiveCamPhotoDataUrl(frame);
    setLiveCamVerified(true);
    setVisionResult(verifiedVision);
    setTriageResult(buildTriageFromVision(verifiedVision, damageType || 'external'));
  };

  const handleListNewOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    setOrderFormError('');
    setOrderFormLoading(true);
    try {
      const resp = await fetch('/api/orders', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          orderId: newOrderId,
          productName: newProductName,
          productCategory: newCategory,
          productDetails: newDetails,
          phoneNumber: user.phoneNumber,
          email: user.email,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data.error || 'Could not list order.');
      }
      onOrderCreated(data);
      setSelectedOrderId(data.id);
      setNewOrderId('');
      setNewProductName('');
      setNewDetails('');
      setShowListOrderForm(false);
    } catch (err) {
      setOrderFormError(err instanceof Error ? err.message : 'Failed to list order.');
    } finally {
      setOrderFormLoading(false);
    }
  };

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadError('');
    if (!file.type.startsWith('image/')) {
      setUploadError('Please upload a valid JPG, PNG, or WebP image.');
      return;
    }
    try {
      const compressed = await compressImageFileToDataUrl(file, 640, 0.75);
      setUploadedImageDataUrl(compressed);
      setUploadedImageName(file.name);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Could not process image.');
    }
    e.target.value = '';
  };

  const handleVideoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadError('');
    const validTypes = ['video/mp4', 'video/webm', 'video/quicktime'];
    if (!validTypes.includes(file.type)) {
      setUploadError('Please upload an MP4, WebM, or MOV video.');
      return;
    }
    if (file.size > 15 * 1024 * 1024) {
      setUploadError('Video file must be 15 MB or smaller.');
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
      setUploadedVideoId(data.videoId);
      setUploadedVideoUrl(data.videoUrl);
      setUploadedVideoName(file.name);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Video upload failed.');
    } finally {
      setVideoUploading(false);
    }
    e.target.value = '';
  };

  // Re-sync triage message if customer switches damage type after live test
  useEffect(() => {
    if (visionResult && damageType) {
      setTriageResult(buildTriageFromVision(visionResult, damageType));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [damageType]);

  // Strict mandatory checklist gating submission
  const hasOrder = Boolean(selectedOrder);
  const hasDamageType = damageType === 'internal' || damageType === 'external';
  const hasImage = Boolean(uploadedImageDataUrl);
  const hasVideo = Boolean(uploadedVideoId);
  const hasLiveTest = liveCamVerified && Boolean(liveCamPhotoDataUrl) && scanCount >= 1 && Boolean(visionResult);
  const canSubmitReturn = hasOrder && hasDamageType && hasImage && hasVideo && hasLiveTest && !submitting;

  const canOpenLiveTest = hasOrder && hasDamageType && hasImage && hasVideo;

  const handleSubmitReturn = async () => {
    if (!canSubmitReturn || !selectedOrder || !visionResult || !triageResult) return;

    setSubmitting(true);
    setSubmitError('');
    setSubmitStepLabel('Broker validating mandatory proof...');
    try {
      const stepTimer = window.setTimeout(
        () => setSubmitStepLabel('Querying sellers & running comparison...'),
        700,
      );
      const resp = await fetch('/api/agents/submit-return', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          orderId: selectedOrder.orderId,
          phoneNumber: selectedOrder.phoneNumber,
          email: selectedOrder.email,
          productName: selectedOrder.productName,
          productCategory: selectedOrder.productCategory,
          claimedDamageType: damageType,
          customerNote,
          uploadedImageDataUrl,
          uploadedVideoId,
          liveCamVerified: true,
          liveCamScanCount: scanCount,
          returnPhotoDataUrl: liveCamPhotoDataUrl,
          visionDetection: visionResult,
          customerTriage: triageResult,
        }),
      });
      window.clearTimeout(stepTimer);
      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data.error || 'Could not submit return request.');
      }
      setLastSubmittedReturn(data);
      onReturnSubmitted(data);
      // Reset return form for next claim
      setDamageType('');
      setCustomerNote('');
      setUploadedImageDataUrl('');
      setUploadedImageName('');
      setUploadedVideoId('');
      setUploadedVideoUrl('');
      setUploadedVideoName('');
      setLiveCamPhotoDataUrl('');
      setLiveCamVerified(false);
      setVisionResult(null);
      setTriageResult(null);
      setLiveDetections([]);
      setLiveScanResult(null);
      setScanCount(0);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Return submission failed.');
    } finally {
      setSubmitting(false);
      setSubmitStepLabel('');
    }
  };

  return (
    <div className="panel-enter space-y-8">
      <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between border-b border-[#E2E8F0] pb-6">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[#0F172A]">
            Customer Return Portal
          </h1>
          <p className="mt-1 text-sm text-[#475569] max-w-2xl">
            Signed in as <span className="font-medium text-[#0F172A]">{user.name}</span> · Primary key{' '}
            <span className="font-mono text-xs">{user.phoneNumber} / {user.email}</span>
          </p>
        </div>
        <button
          onClick={() => setShowListOrderForm((v) => !v)}
          className="inline-flex items-center gap-2 self-start rounded-lg bg-[#0F172A] px-4 py-2 text-sm font-medium text-white hover:bg-[#1E293B] cursor-pointer whitespace-nowrap"
        >
          {showListOrderForm ? <X className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
          {showListOrderForm ? 'Close Order Form' : 'List Received Order'}
        </button>
      </div>

      {/* List Received Order Form */}
      {showListOrderForm && (
        <form
          onSubmit={handleListNewOrder}
          className="rounded-xl border border-[#E2E8F0] bg-white p-6 space-y-4"
        >
          <div>
            <h2 className="text-base font-semibold text-[#0F172A]">List Your Received Order</h2>
            <p className="text-xs text-[#64748B] mt-0.5">
              Automatically linked to your phone number ({user.phoneNumber}) and email ({user.email}).
            </p>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-[#334155] mb-1.5">Order ID</label>
              <input
                type="text"
                required
                placeholder="ORD-1001"
                value={newOrderId}
                onChange={(e) => setNewOrderId(e.target.value)}
                className="w-full rounded-lg border border-[#CBD5E1] px-3 py-2 text-sm font-mono focus:border-[#0F172A] focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#334155] mb-1.5">Product Name</label>
              <input
                type="text"
                required
                placeholder="Enter exact product name"
                value={newProductName}
                onChange={(e) => setNewProductName(e.target.value)}
                className="w-full rounded-lg border border-[#CBD5E1] px-3 py-2 text-sm focus:border-[#0F172A] focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#334155] mb-1.5">Category</label>
              <select
                value={newCategory}
                onChange={(e) => setNewCategory(e.target.value)}
                className="w-full rounded-lg border border-[#CBD5E1] bg-white px-3 py-2 text-sm focus:border-[#0F172A] focus:outline-none"
              >
                <option value="Electronics">Electronics</option>
                <option value="Smartphone">Smartphone</option>
                <option value="Audio">Audio / Headphones</option>
                <option value="Smartwatch">Smartwatch</option>
                <option value="Keyboard">Keyboard / PC</option>
                <option value="Fashion">Fashion / Apparel</option>
                <option value="Home">Home & Appliances</option>
              </select>
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium text-[#334155] mb-1.5">Product Details</label>
            <input
              type="text"
              placeholder="Color, variant, condition notes"
              value={newDetails}
              onChange={(e) => setNewDetails(e.target.value)}
              className="w-full rounded-lg border border-[#CBD5E1] px-3 py-2 text-sm focus:border-[#0F172A] focus:outline-none"
            />
          </div>
          {orderFormError && <p className="text-xs text-[#B91C1C]">{orderFormError}</p>}
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={orderFormLoading}
              className="rounded-lg bg-[#0F172A] px-4 py-2 text-sm font-medium text-white hover:bg-[#1E293B] disabled:opacity-50 cursor-pointer"
            >
              {orderFormLoading ? 'Saving...' : 'Save Order'}
            </button>
          </div>
        </form>
      )}

      {/* Main 4-Step Mandatory Return Workflow */}
      <div className="grid grid-cols-1 gap-8 lg:grid-cols-12 items-start">
        <div className="lg:col-span-7 space-y-6">
          {/* Step 1: Order */}
          <div className="rounded-xl border border-[#E2E8F0] bg-white p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#0F172A]">01. Select Order</h2>
              <span className={`text-xs font-medium ${hasOrder ? 'text-[#15803D]' : 'text-[#64748B]'}`}>
                {hasOrder ? 'Ready' : 'Required'}
              </span>
            </div>
            {orders.length === 0 ? (
              <p className="text-xs text-[#64748B]">
                No orders listed yet. Click <span className="font-medium text-[#0F172A]">List Received Order</span> above (or wait for your delivery partner to log your order).
              </p>
            ) : (
              <div className="divide-y divide-[#F1F5F9]">
                {orders.map((order) => {
                  const hasProof = deliveryProofs.some(
                    (p) => p.orderId.toLowerCase() === order.orderId.toLowerCase(),
                  );
                  return (
                    <button
                      key={order.id}
                      type="button"
                      onClick={() => setSelectedOrderId(order.id)}
                      className={`w-full text-left px-3 py-2.5 rounded-lg flex items-center justify-between gap-3 cursor-pointer ${
                        selectedOrder?.id === order.id ? 'bg-[#F1F5F9]' : 'hover:bg-[#F8FAFC]'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="text-sm font-medium text-[#0F172A] truncate">{order.productName}</p>
                          {hasProof && (
                            <span className="text-[11px] font-medium text-[#15803D]">
                              Delivery photo attached
                            </span>
                          )}
                          {!hasProof && order.listedBy === 'delivery' && (
                            <span className="text-[11px] font-medium text-[#475569]">
                              Added by delivery
                            </span>
                          )}
                        </div>
                        <p className="text-xs font-mono text-[#64748B] mt-0.5 truncate">
                          {order.orderId} · {order.customerName} · {order.phoneNumber} · {order.email}
                        </p>
                      </div>
                      <span className="text-xs text-[#475569] shrink-0">
                        {selectedOrder?.id === order.id ? 'Selected' : 'Select'}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Step 2: Internal vs External Damage Choice */}
          <div className="rounded-xl border border-[#E2E8F0] bg-white p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#0F172A]">02. Choose Damage Type</h2>
              <span className={`text-xs font-medium ${hasDamageType ? 'text-[#15803D]' : 'text-[#64748B]'}`}>
                {hasDamageType ? `${damageType === 'internal' ? 'Internal' : 'External'} selected` : 'Required'}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => setDamageType('external')}
                className={`text-left rounded-lg border p-4 transition-colors cursor-pointer ${
                  damageType === 'external'
                    ? 'border-[#0F172A] bg-[#F8FAFC]'
                    : 'border-[#E2E8F0] hover:bg-[#F8FAFC]'
                }`}
              >
                <p className="text-sm font-semibold text-[#0F172A]">External Damage</p>
                <p className="text-xs text-[#64748B] mt-1">
                  Visible physical defect: crack, dent, broken hinge, scratch, torn part, missing piece.
                </p>
              </button>
              <button
                type="button"
                onClick={() => setDamageType('internal')}
                className={`text-left rounded-lg border p-4 transition-colors cursor-pointer ${
                  damageType === 'internal'
                    ? 'border-[#0F172A] bg-[#F8FAFC]'
                    : 'border-[#E2E8F0] hover:bg-[#F8FAFC]'
                }`}
              >
                <p className="text-sm font-semibold text-[#0F172A]">Internal Damage</p>
                <p className="text-xs text-[#64748B] mt-1">
                  Hidden/software issue: won&apos;t power on, audio glitch, battery drain, sensor fault.
                </p>
              </button>
            </div>

            <input
              type="text"
              value={customerNote}
              onChange={(e) => setCustomerNote(e.target.value)}
              placeholder="Describe the issue clearly (optional)"
              className="w-full rounded-lg border border-[#CBD5E1] px-3 py-2 text-xs focus:border-[#0F172A] focus:outline-none"
            />
          </div>

          {/* Step 3: Mandatory Image Upload + Mandatory Video Upload */}
          <div className="rounded-xl border border-[#E2E8F0] bg-white p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#0F172A]">
                03. Upload Image & Video (Both Required)
              </h2>
              <span className={`text-xs font-medium ${hasImage && hasVideo ? 'text-[#15803D]' : 'text-[#64748B]'}`}>
                {hasImage && hasVideo ? 'Both uploaded' : 'Required'}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {/* Image Upload */}
              <div className="space-y-2">
                <label className="block rounded-lg border border-dashed border-[#CBD5E1] bg-[#F8FAFC] p-4 text-center hover:border-[#0F172A] cursor-pointer transition-colors">
                  <Upload className="h-5 w-5 text-[#475569] mx-auto mb-1.5" />
                  <span className="block text-xs font-medium text-[#0F172A]">
                    {uploadedImageName ? 'Replace Product Image' : 'Upload Product Image'}
                  </span>
                  <span className="block text-[11px] text-[#64748B] mt-0.5 truncate">
                    {uploadedImageName || 'JPG, PNG, or WebP'}
                  </span>
                  <input type="file" accept="image/*" onChange={handleImageUpload} className="hidden" />
                </label>
                {uploadedImageDataUrl && (
                  <img
                    src={uploadedImageDataUrl}
                    alt="Uploaded return product image"
                    className="w-full aspect-video object-cover rounded-lg border border-[#E2E8F0]"
                  />
                )}
              </div>

              {/* Video Upload */}
              <div className="space-y-2">
                <label className="block rounded-lg border border-dashed border-[#CBD5E1] bg-[#F8FAFC] p-4 text-center hover:border-[#0F172A] cursor-pointer transition-colors">
                  <Video className="h-5 w-5 text-[#475569] mx-auto mb-1.5" />
                  <span className="block text-xs font-medium text-[#0F172A]">
                    {videoUploading
                      ? 'Uploading video...'
                      : uploadedVideoName
                        ? 'Replace Product Video'
                        : 'Upload Product Video'}
                  </span>
                  <span className="block text-[11px] text-[#64748B] mt-0.5 truncate">
                    {uploadedVideoName || 'MP4, WebM, or MOV (max 15 MB)'}
                  </span>
                  <input
                    type="file"
                    accept="video/mp4,video/webm,video/quicktime"
                    onChange={handleVideoUpload}
                    disabled={videoUploading}
                    className="hidden"
                  />
                </label>
                {uploadedVideoUrl && (
                  <video
                    src={uploadedVideoUrl}
                    controls
                    className="w-full aspect-video rounded-lg bg-[#0F172A] border border-[#E2E8F0]"
                  />
                )}
              </div>
            </div>

            {uploadError && <p className="text-xs text-[#B91C1C]">{uploadError}</p>}
          </div>

          {/* Step 4: MANDATORY Live Camera Detection Test */}
          <div className="rounded-xl border border-[#E2E8F0] bg-white overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-4 border-b border-[#E2E8F0]">
              <div>
                <h2 className="text-sm font-semibold text-[#0F172A]">
                  04. Mandatory Live Camera Detection Test (Agent 1)
                </h2>
                <p className="text-xs text-[#64748B] mt-0.5">
                  You cannot submit a return request without completing this live bounding-box scan.
                </p>
              </div>
              <span
                className={`text-xs font-semibold ${
                  liveCamVerified ? 'text-[#15803D]' : 'text-[#B45309]'
                }`}
              >
                {liveCamVerified ? 'Live test passed' : 'Mandatory'}
              </span>
            </div>

            <div className="relative aspect-[16/10] bg-[#0F172A] flex items-center justify-center overflow-hidden">
              <video
                ref={videoRef}
                playsInline
                muted
                className={`h-full w-full object-fill ${cameraActive && !liveCamPhotoDataUrl ? 'block' : 'hidden'}`}
              />
              {liveCamPhotoDataUrl && (
                <img
                  src={liveCamPhotoDataUrl}
                  alt="Verified live camera snapshot"
                  className="h-full w-full object-fill"
                />
              )}
              {(cameraActive || liveCamPhotoDataUrl) && (
                <BoundingBoxOverlay
                  detections={liveCamPhotoDataUrl ? visionResult?.detections || liveDetections : liveDetections}
                  active={liveScanEnabled && cameraActive && !liveCamPhotoDataUrl}
                />
              )}

              {cameraActive && !liveCamPhotoDataUrl && (
                <div className="pointer-events-none absolute inset-x-0 top-0 bg-gradient-to-b from-black/75 via-black/35 to-transparent px-4 py-2.5 flex items-center justify-between text-[11px] font-mono text-white">
                  <div className="flex items-center gap-3 tabular-nums">
                    <span>{liveScanEnabled ? (liveScanningNow ? 'SCANNING' : 'TRACKING') : 'PAUSED'}</span>
                    <span>Objects: {liveDetections.length}</span>
                    <span>Scans: {scanCount}</span>
                  </div>
                  <span className={liveScanResult?.hasPhysicalDamage ? 'text-[#FCA5A5]' : 'text-[#86EFAC]'}>
                    {liveScanResult
                      ? liveScanResult.hasPhysicalDamage
                        ? 'PHYSICAL DAMAGE'
                        : 'NO PHYSICAL DAMAGE'
                      : 'DETECTING...'}
                  </span>
                </div>
              )}

              {!cameraActive && !liveCamPhotoDataUrl && (
                <div className="text-center px-6 max-w-sm">
                  {canOpenLiveTest ? (
                    <>
                      <ScanEye className="h-9 w-9 text-[#94A3B8] mx-auto mb-2 stroke-[1.5]" />
                      <p className="text-sm font-medium text-white">Ready for live camera test</p>
                      <p className="text-xs text-[#94A3B8] mt-1">
                        Show your product live to Agent 1. It scans every object and damage area in real time.
                      </p>
                    </>
                  ) : (
                    <>
                      <Lock className="h-8 w-8 text-[#94A3B8] mx-auto mb-2 stroke-[1.5]" />
                      <p className="text-sm font-medium text-white">Complete steps 1–3 first</p>
                      <p className="text-xs text-[#94A3B8] mt-1">
                        Select your order, choose internal or external damage, and upload both image &amp; video to unlock the live camera test.
                      </p>
                    </>
                  )}
                </div>
              )}
            </div>
            <canvas ref={canvasRef} className="hidden" />

            <div className="p-4 border-t border-[#E2E8F0] bg-[#F8FAFC] space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                {!cameraActive && !liveCamPhotoDataUrl && (
                  <button
                    type="button"
                    disabled={!canOpenLiveTest}
                    onClick={startLiveCameraTest}
                    className="inline-flex items-center gap-2 rounded-lg bg-[#0F172A] px-4 py-2 text-xs font-medium text-white hover:bg-[#1E293B] disabled:opacity-40 cursor-pointer"
                  >
                    <Camera className="h-4 w-4" />
                    Start Mandatory Live Cam Test
                  </button>
                )}

                {cameraActive && !liveCamPhotoDataUrl && (
                  <>
                    <button
                      type="button"
                      disabled={scanCount < 1}
                      onClick={handleCompleteLiveCamTest}
                      className="inline-flex items-center gap-2 rounded-lg bg-[#0F172A] px-4 py-2 text-xs font-medium text-white hover:bg-[#1E293B] disabled:opacity-40 cursor-pointer"
                    >
                      <CheckCircle2 className="h-4 w-4" />
                      {scanCount < 1 ? 'Waiting for live scan...' : 'Complete Live Test & Lock Frame'}
                    </button>
                    <button
                      type="button"
                      onClick={() => (liveScanEnabled ? stopContinuousScan() : startContinuousScan())}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#CBD5E1] bg-white px-3 py-2 text-xs font-medium text-[#334155] cursor-pointer"
                    >
                      {liveScanEnabled ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                      {liveScanEnabled ? 'Pause' : 'Resume'}
                    </button>
                    <button
                      type="button"
                      onClick={stopCamera}
                      className="ml-auto text-xs text-[#64748B] hover:text-[#0F172A] cursor-pointer"
                    >
                      Close Camera
                    </button>
                  </>
                )}

                {liveCamPhotoDataUrl && (
                  <button
                    type="button"
                    onClick={startLiveCameraTest}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#CBD5E1] bg-white px-3 py-2 text-xs font-medium text-[#334155] cursor-pointer"
                  >
                    Re-run Live Camera Test
                  </button>
                )}
              </div>

              {cameraError && <p className="text-xs text-[#B91C1C]">{cameraError}</p>}
              {detectError && <p className="text-xs text-[#B91C1C]">{detectError}</p>}
            </div>
          </div>
        </div>

        {/* Right Column (5 cols): Checklist + Agent 1/2 + Locked Submit */}
        <div className="lg:col-span-5 space-y-6">
          {/* Mandatory Submission Checklist */}
          <div className="rounded-xl border border-[#E2E8F0] bg-white p-5 space-y-4">
            <h2 className="text-sm font-semibold text-[#0F172A]">Return Requirements</h2>
            <ul className="space-y-2.5 text-xs">
              {[
                { ok: hasOrder, label: 'Order selected (with phone + email PK)' },
                { ok: hasDamageType, label: `Damage type chosen (${damageType || 'internal / external'})` },
                { ok: hasImage, label: 'Product image uploaded' },
                { ok: hasVideo, label: 'Product video uploaded' },
                { ok: hasLiveTest, label: 'Live camera detection test passed' },
              ].map((item) => (
                <li key={item.label} className="flex items-center gap-2.5">
                  <CheckCircle2
                    className={`h-4 w-4 shrink-0 ${item.ok ? 'text-[#15803D]' : 'text-[#CBD5E1]'}`}
                  />
                  <span className={item.ok ? 'text-[#0F172A] font-medium' : 'text-[#64748B]'}>
                    {item.label}
                  </span>
                </li>
              ))}
            </ul>

            {submitError && <p className="text-xs text-[#B91C1C]">{submitError}</p>}

            <button
              type="button"
              disabled={!canSubmitReturn}
              onClick={handleSubmitReturn}
              className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-[#0F172A] px-4 py-2.5 text-sm font-medium text-white hover:bg-[#1E293B] disabled:opacity-40 cursor-pointer transition-colors"
            >
              {submitting
                ? submitStepLabel || 'Submitting...'
                : canSubmitReturn
                  ? 'Submit Return Request'
                  : 'Complete All Mandatory Steps'}
              {canSubmitReturn && !submitting && <ArrowRight className="h-4 w-4" />}
            </button>
          </div>

          {/* Agent 1 Live Report */}
          {(visionResult || liveScanResult) && (
            <div className="rounded-xl border border-[#E2E8F0] bg-white p-5 space-y-3">
              <div className="flex items-center justify-between border-b border-[#F1F5F9] pb-2.5">
                <h2 className="text-sm font-semibold text-[#0F172A]">Agent 1 · Live Vision Report</h2>
                <span className="text-xs font-mono text-[#64748B]">
                  {visionResult ? 'Verified' : `${((liveScanResult?.latencyMs || 0) / 1000).toFixed(1)}s`}
                </span>
              </div>
              {(() => {
                const info = visionResult || liveScanResult!;
                return (
                  <div className="space-y-2 text-xs">
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <span className="text-[#64748B]">Detected:</span>{' '}
                        <span className="font-medium text-[#0F172A]">{info.detectedObject}</span>
                      </div>
                      <div>
                        <span className="text-[#64748B]">Damage:</span>{' '}
                        <span className={info.hasPhysicalDamage ? 'text-[#B91C1C] font-medium' : 'text-[#15803D] font-medium'}>
                          {info.hasPhysicalDamage ? `Yes (${info.severity})` : 'None visible'}
                        </span>
                      </div>
                    </div>
                    <p className="text-[#334155] leading-relaxed">{info.damageSummary}</p>
                  </div>
                );
              })()}
            </div>
          )}

          {/* Agent 2 Triage */}
          {triageResult && (
            <div className="rounded-xl border border-[#E2E8F0] bg-white p-5 space-y-2">
              <div className="flex items-start gap-2.5">
                {triageResult.humanAttentionNeeded ? (
                  <AlertTriangle className="h-5 w-5 text-[#B45309] shrink-0 mt-0.5" />
                ) : (
                  <CheckCircle2 className="h-5 w-5 text-[#15803D] shrink-0 mt-0.5" />
                )}
                <div>
                  <p className={`text-sm font-semibold ${triageResult.humanAttentionNeeded ? 'text-[#B45309]' : 'text-[#15803D]'}`}>
                    Agent 2: {triageResult.humanAttentionNeeded ? 'Human Manual Attention Needed' : 'Proceed Return Request'}
                  </p>
                  <p className="text-xs text-[#475569] mt-1 leading-relaxed">{triageResult.summary}</p>
                </div>
              </div>
            </div>
          )}

          {/* Confirmation after dispatch */}
          {lastSubmittedReturn && (
            <div className="rounded-xl border border-[#CBD5E1] bg-white p-5 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-mono text-[#64748B]">{lastSubmittedReturn.id}</span>
                <span className={`font-semibold ${getStatusLabel(lastSubmittedReturn.status).tone}`}>
                  {getStatusLabel(lastSubmittedReturn.status).text}
                </span>
              </div>
              <p className="text-sm font-medium text-[#0F172A]">
                {lastSubmittedReturn.matchedSellerName
                  ? `Agent CHECK confirmed Bill ${lastSubmittedReturn.matchedBillId || ''} → routed ONLY to ${lastSubmittedReturn.matchedSellerName}`
                  : lastSubmittedReturn.agentCheck?.verdictSummary || 'No registered seller bill matched all 4 fields'}
              </p>
              <button
                type="button"
                onClick={onJumpToBroker}
                className="text-xs font-medium text-[#0F172A] hover:underline cursor-pointer pt-1"
              >
                View Agent CHECK Log →
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Delivery Proofs sent directly by Delivery Partner */}
      <div className="rounded-xl border border-[#E2E8F0] bg-white overflow-hidden">
        <div className="px-5 py-4 border-b border-[#E2E8F0] flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-[#0F172A]">Delivered Orders &amp; Handover Photos</h2>
            <p className="text-xs text-[#64748B] mt-0.5">
              Uploaded by your delivery partner directly to your dashboard. Retained for 7 days.
            </p>
          </div>
          <span className="text-xs text-[#64748B] tabular-nums">{deliveryProofs.length} active</span>
        </div>

        {deliveryProofs.length === 0 ? (
          <div className="px-5 py-8 text-center text-xs text-[#64748B]">
            No delivery handover photos received yet. When a delivery partner uploads a photo using your phone number and email, it appears here automatically.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-xs font-medium text-[#64748B]">
                  <th className="px-5 py-3">Photo</th>
                  <th className="px-5 py-3">Order ID</th>
                  <th className="px-5 py-3">Customer Name</th>
                  <th className="px-5 py-3">Phone / Email</th>
                  <th className="px-5 py-3">Product Name</th>
                  <th className="px-5 py-3">Seller</th>
                  <th className="px-5 py-3">Auto-Delete In</th>
                  <th className="px-5 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F1F5F9]">
                {deliveryProofs.map((proof) => {
                  const rem = formatTimeRemaining(proof.expiresAt, nowMs);
                  const matchedOrder = orders.find(
                    (o) => o.orderId.toLowerCase() === proof.orderId.toLowerCase(),
                  );
                  return (
                    <tr key={proof.id} className="hover:bg-[#F8FAFC]">
                      <td className="px-5 py-3">
                        <img
                          src={proof.photoDataUrl}
                          alt={proof.productName}
                          className="h-12 w-16 rounded-md object-cover border border-[#E2E8F0]"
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
                      <td className="px-5 py-3 text-xs text-[#475569]">{proof.sellerName || proof.sellerId}</td>
                      <td className={`px-5 py-3 text-xs font-mono font-medium tabular-nums whitespace-nowrap ${rem.urgent ? 'text-[#B45309]' : 'text-[#15803D]'}`}>
                        {rem.label}
                      </td>
                      <td className="px-5 py-3 text-right">
                        {matchedOrder ? (
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedOrderId(matchedOrder.id);
                              window.scrollTo({ top: 0, behavior: 'smooth' });
                            }}
                            className="rounded-lg border border-[#CBD5E1] bg-white px-2.5 py-1.5 text-xs font-medium text-[#0F172A] hover:bg-[#F1F5F9] cursor-pointer whitespace-nowrap"
                          >
                            Select for Return
                          </button>
                        ) : (
                          <span className="text-xs text-[#64748B]">Recorded</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Customer's Return Request History */}
      {returnRequests.length > 0 && (
        <div className="rounded-xl border border-[#E2E8F0] bg-white overflow-hidden">
          <div className="px-5 py-4 border-b border-[#E2E8F0] flex items-center justify-between">
            <h2 className="text-sm font-semibold text-[#0F172A]">My Return Requests</h2>
            <span className="text-xs text-[#64748B] tabular-nums">{returnRequests.length} total</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-xs font-medium text-[#64748B]">
                  <th className="px-5 py-3">Return / Order</th>
                  <th className="px-5 py-3">Product</th>
                  <th className="px-5 py-3">Damage Type</th>
                  <th className="px-5 py-3">Matched Seller</th>
                  <th className="px-5 py-3">Outcome</th>
                  <th className="px-5 py-3 text-right">Submitted</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F1F5F9]">
                {returnRequests.map((req) => {
                  const st = getStatusLabel(req.status);
                  return (
                    <tr key={req.id} className="hover:bg-[#F8FAFC]">
                      <td className="px-5 py-3 font-mono text-xs tabular-nums">
                        <div className="text-[#0F172A]">{req.id}</div>
                        <div className="text-[#64748B]">{req.orderId}</div>
                      </td>
                      <td className="px-5 py-3 font-medium text-[#0F172A]">{req.productName}</td>
                      <td className="px-5 py-3 text-xs capitalize text-[#475569]">{req.claimedDamageType}</td>
                      <td className="px-5 py-3 text-xs text-[#334155]">
                        {req.matchedSellerName || 'Unmatched'}
                      </td>
                      <td className={`px-5 py-3 text-xs font-medium ${st.tone}`}>{st.text}</td>
                      <td className="px-5 py-3 text-right text-xs text-[#64748B] font-mono tabular-nums">
                        {formatDateTime(req.createdAt)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
