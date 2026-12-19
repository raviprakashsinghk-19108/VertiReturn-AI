import React, { useEffect, useRef, useState } from 'react';
import {
  Camera,
  Upload,
  Video,
  CheckCircle2,
  AlertTriangle,
  ArrowRight,
  ScanEye,
  Pause,
  Play,
  Lock,
  Mic,
  MicOff,
  Volume2,
  VolumeX,
  Send,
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
import { getFreshFirebaseIdToken } from '../lib/firebase.ts';

type LiveVoiceStatus = 'idle' | 'connecting' | 'connected' | 'fallback_tts' | 'error';

interface LiveTranscriptEntry {
  id: string;
  role: 'agent' | 'user';
  text: string;
  streaming?: boolean;
}

function pcm24kBase64ToFloat32(base64: string): Float32Array {
  const binary = window.atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const int16 = new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 2));
  const float32 = new Float32Array(int16.length);
  for (let i = 0; i < int16.length; i++) {
    float32[i] = int16[i] / 32768;
  }
  return float32;
}

function downsampleTo16k(input: Float32Array, inputSampleRate: number): Float32Array {
  if (inputSampleRate === 16000) return input;
  const ratio = inputSampleRate / 16000;
  const outputLength = Math.max(1, Math.round(input.length / ratio));
  const result = new Float32Array(outputLength);
  for (let i = 0; i < outputLength; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(input.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    let count = 0;
    for (let j = start; j < end; j++) {
      sum += input[j];
      count++;
    }
    result[i] = count > 0 ? sum / count : input[start] || 0;
  }
  return result;
}

function float32ToPcm16Base64(float32: Float32Array): string {
  const buffer = new ArrayBuffer(float32.length * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < float32.length; i++) {
    const sample = Math.max(-1, Math.min(1, float32[i]));
    view.setInt16(i * 2, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
  }
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return window.btoa(binary);
}

interface CustomerPanelProps {
  user: AuthUser;
  authToken: string;
  orders: CustomerOrder[];
  deliveryProofs: DeliveryProof[];
  returnRequests: ReturnRequest[];
  geminiConfigured: boolean;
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
  onReturnSubmitted,
  onJumpToBroker,
}: CustomerPanelProps) {
  // Customer MUST explicitly choose a product delivered by the delivery partner
  const [selectedProofId, setSelectedProofId] = useState<string>('');
  const [nowMs, setNowMs] = useState(Date.now());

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
  const selectedProofRef = useRef<DeliveryProof | null>(null);

  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const [liveScanEnabled, setLiveScanEnabled] = useState(false);
  const [liveScanningNow, setLiveScanningNow] = useState(false);
  const [liveScanResult, setLiveScanResult] = useState<LiveScanResult | null>(null);
  const [liveDetections, setLiveDetections] = useState<LiveDetectionBox[]>([]);
  const [scanCount, setScanCount] = useState(0);

  // Live AI Voice / TTS / Responding (/api/live-cam WebSocket + browser TTS fallback)
  const liveWsRef = useRef<WebSocket | null>(null);
  const liveVideoIntervalRef = useRef<number | null>(null);
  const liveVoiceActiveRef = useRef<boolean>(false);
  const outputAudioCtxRef = useRef<AudioContext | null>(null);
  const outputGainRef = useRef<GainNode | null>(null);
  const nextPlayTimeRef = useRef<number>(0);
  const activeAudioSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const micStreamRef = useRef<MediaStream | null>(null);
  const inputAudioCtxRef = useRef<AudioContext | null>(null);
  const micProcessorRef = useRef<ScriptProcessorNode | null>(null);
  const voiceMutedRef = useRef<boolean>(false);
  const lastTtsSignatureRef = useRef<string>('');
  const lastTtsAtRef = useRef<number>(0);
  const voiceStatusRef = useRef<LiveVoiceStatus>('idle');
  const transcriptEndRef = useRef<HTMLDivElement | null>(null);

  const [voiceStatus, setVoiceStatus] = useState<LiveVoiceStatus>('idle');
  const [voiceMuted, setVoiceMuted] = useState(false);
  const [micActive, setMicActive] = useState(false);
  const [voiceError, setVoiceError] = useState('');
  const [transcript, setTranscript] = useState<LiveTranscriptEntry[]>([]);
  const [askInput, setAskInput] = useState('');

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

  const selectedProof = deliveryProofs.find((p) => p.id === selectedProofId) || null;
  const selectedOrder = selectedProof
    ? orders.find(
        (o) =>
          (selectedProof.billId && o.billId === selectedProof.billId) ||
          o.orderId.toLowerCase() === selectedProof.orderId.toLowerCase(),
      ) || null
    : null;
  selectedProofRef.current = selectedProof;

  // Clear selection if that proof expired or was purged
  useEffect(() => {
    if (selectedProofId && !deliveryProofs.some((p) => p.id === selectedProofId)) {
      setSelectedProofId('');
    }
  }, [deliveryProofs, selectedProofId]);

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

  voiceMutedRef.current = voiceMuted;
  voiceStatusRef.current = voiceStatus;

  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [transcript]);

  const stopAllQueuedAudio = () => {
    activeAudioSourcesRef.current.forEach((src) => {
      try {
        src.stop();
      } catch {
        // Already ended
      }
    });
    activeAudioSourcesRef.current.clear();
    if (outputAudioCtxRef.current) {
      nextPlayTimeRef.current = outputAudioCtxRef.current.currentTime;
    } else {
      nextPlayTimeRef.current = 0;
    }
  };

  const ensureOutputAudioContext = () => {
    if (!outputAudioCtxRef.current || outputAudioCtxRef.current.state === 'closed') {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      let ctx: AudioContext;
      try {
        ctx = new AudioCtx({ sampleRate: 24000 });
      } catch {
        ctx = new AudioCtx();
      }
      const gain = ctx.createGain();
      gain.gain.value = voiceMutedRef.current ? 0 : 1;
      gain.connect(ctx.destination);
      outputAudioCtxRef.current = ctx;
      outputGainRef.current = gain;
      nextPlayTimeRef.current = ctx.currentTime;
    }
    if (outputAudioCtxRef.current.state === 'suspended') {
      outputAudioCtxRef.current.resume().catch(() => undefined);
    }
    return outputAudioCtxRef.current;
  };

  const enqueuePcm24kAudio = (base64Pcm: string) => {
    if (voiceMutedRef.current) return;
    try {
      const ctx = ensureOutputAudioContext();
      const gain = outputGainRef.current;
      if (!gain) return;
      const float32 = pcm24kBase64ToFloat32(base64Pcm);
      if (float32.length === 0) return;

      const buffer = ctx.createBuffer(1, float32.length, 24000);
      buffer.copyToChannel(float32 as Float32Array<ArrayBuffer>, 0);

      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(gain);

      const startAt = Math.max(ctx.currentTime + 0.02, nextPlayTimeRef.current);
      source.start(startAt);
      nextPlayTimeRef.current = startAt + buffer.duration;
      activeAudioSourcesRef.current.add(source);
      source.onended = () => {
        activeAudioSourcesRef.current.delete(source);
      };
    } catch {
      // Ignore individual corrupt chunk
    }
  };

  const speakWithBrowserTts = (text: string, force = false) => {
    if (voiceMutedRef.current || typeof window === 'undefined' || !('speechSynthesis' in window)) {
      return;
    }
    const clean = text.trim();
    if (!clean) return;
    const now = Date.now();
    if (!force && now - lastTtsAtRef.current < 4500) return;
    lastTtsAtRef.current = now;
    try {
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(clean);
      utterance.rate = 1.03;
      utterance.pitch = 1.0;
      const voices = window.speechSynthesis.getVoices();
      const preferred =
        voices.find((v) => v.lang.toLowerCase().startsWith('en-in')) ||
        voices.find((v) => v.lang.toLowerCase().startsWith('hi-in')) ||
        voices.find((v) => v.lang.toLowerCase().startsWith('en-'));
      if (preferred) utterance.voice = preferred;
      window.speechSynthesis.speak(utterance);
    } catch {
      // SpeechSynthesis unavailable
    }
  };

  const appendTranscriptDelta = (role: 'agent' | 'user', text: string) => {
    const clean = text;
    if (!clean) return;
    setTranscript((prev) => {
      const last = prev[prev.length - 1];
      if (last && last.role === role && last.streaming) {
        return [
          ...prev.slice(0, -1),
          { ...last, text: `${last.text}${clean}`.replace(/\s{2,}/g, ' ') },
        ];
      }
      return [
        ...prev.slice(-24),
        {
          id: `${role}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          role,
          text: clean.trimStart(),
          streaming: true,
        },
      ];
    });
  };

  const finalizeStreamingTranscript = () => {
    setTranscript((prev) =>
      prev.map((item) => (item.streaming ? { ...item, streaming: false, text: item.text.trim() } : item)),
    );
  };

  const stopMicCapture = () => {
    if (micProcessorRef.current) {
      try {
        micProcessorRef.current.disconnect();
      } catch {
        // Ignore
      }
      micProcessorRef.current.onaudioprocess = null;
      micProcessorRef.current = null;
    }
    if (inputAudioCtxRef.current) {
      inputAudioCtxRef.current.close().catch(() => undefined);
      inputAudioCtxRef.current = null;
    }
    if (micStreamRef.current) {
      micStreamRef.current.getTracks().forEach((t) => t.stop());
      micStreamRef.current = null;
    }
    setMicActive(false);
  };

  const toggleMicCapture = async () => {
    if (micActive) {
      stopMicCapture();
      return;
    }
    if (voiceStatusRef.current !== 'connected' || !liveWsRef.current) {
      setVoiceError('Live Voice AI is not connected yet. You can still type a question below.');
      return;
    }
    setVoiceError('');
    try {
      const micStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: false,
      });
      micStreamRef.current = micStream;
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      let ctx: AudioContext;
      try {
        ctx = new AudioCtx({ sampleRate: 16000 });
      } catch {
        ctx = new AudioCtx();
      }
      inputAudioCtxRef.current = ctx;
      const source = ctx.createMediaStreamSource(micStream);
      const processor = ctx.createScriptProcessor(4096, 1, 1);
      micProcessorRef.current = processor;

      processor.onaudioprocess = (event) => {
        const ws = liveWsRef.current;
        if (!ws || ws.readyState !== WebSocket.OPEN || !liveVoiceActiveRef.current) return;
        const inputData = event.inputBuffer.getChannelData(0);
        const pcm16k = downsampleTo16k(inputData, ctx.sampleRate);
        const base64 = float32ToPcm16Base64(pcm16k);
        ws.send(JSON.stringify({ type: 'audio', data: base64 }));
      };

      // Route through a silent gain node so mic doesn't echo back through speakers
      const silentGain = ctx.createGain();
      silentGain.gain.value = 0;
      source.connect(processor);
      processor.connect(silentGain);
      silentGain.connect(ctx.destination);
      setMicActive(true);
    } catch (err) {
      stopMicCapture();
      setVoiceError(
        err instanceof Error
          ? `Microphone permission denied: ${err.message}`
          : 'Microphone access is required to speak to Live AI.',
      );
    }
  };

  const toggleVoiceMute = () => {
    const nextMuted = !voiceMuted;
    setVoiceMuted(nextMuted);
    voiceMutedRef.current = nextMuted;
    if (outputGainRef.current) {
      outputGainRef.current.gain.value = nextMuted ? 0 : 1;
    }
    if (nextMuted) {
      stopAllQueuedAudio();
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
    }
  };

  const stopLiveVoiceSession = () => {
    liveVoiceActiveRef.current = false;
    if (liveVideoIntervalRef.current !== null) {
      window.clearInterval(liveVideoIntervalRef.current);
      liveVideoIntervalRef.current = null;
    }
    stopMicCapture();
    stopAllQueuedAudio();
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    if (liveWsRef.current) {
      const ws = liveWsRef.current;
      liveWsRef.current = null;
      try {
        ws.onopen = null;
        ws.onmessage = null;
        ws.onerror = null;
        ws.onclose = null;
        ws.close();
      } catch {
        // Ignore
      }
    }
    if (outputAudioCtxRef.current && outputAudioCtxRef.current.state !== 'closed') {
      outputAudioCtxRef.current.close().catch(() => undefined);
      outputAudioCtxRef.current = null;
      outputGainRef.current = null;
    }
    setVoiceStatus('idle');
  };

  const startLiveVoiceVideoStreamLoop = (ws: WebSocket) => {
    if (liveVideoIntervalRef.current !== null) {
      window.clearInterval(liveVideoIntervalRef.current);
    }
    const pushFrame = () => {
      if (ws.readyState !== WebSocket.OPEN || !liveVoiceActiveRef.current) return;
      const frameUrl = captureCurrentVideoFrame(0.55, 480);
      if (!frameUrl) return;
      const commaIdx = frameUrl.indexOf(',');
      const base64Data = commaIdx >= 0 ? frameUrl.slice(commaIdx + 1) : frameUrl;
      if (base64Data.length > 0 && base64Data.length < 380_000) {
        ws.send(JSON.stringify({ type: 'video', data: base64Data }));
      }
    };
    pushFrame();
    // Gemini Live API recommends max 1 JPEG frame per second
    liveVideoIntervalRef.current = window.setInterval(pushFrame, 1100);
  };

  const openLiveVoiceSession = async (proof: DeliveryProof | null, chosenDamageType: string) => {
    stopLiveVoiceSession();
    setVoiceError('');
    if (!geminiConfigured) {
      setVoiceStatus('fallback_tts');
      return;
    }
    setVoiceStatus('connecting');
    ensureOutputAudioContext();

    try {
      const freshToken = (await getFreshFirebaseIdToken()) || authToken;
      const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const params = new URLSearchParams({ token: freshToken });
      if (proof?.productName) params.set('claimedProduct', proof.productName);
      if (chosenDamageType) params.set('damageType', chosenDamageType);
      const ws = new WebSocket(`${wsProto}//${window.location.host}/api/live-cam?${params.toString()}`);
      liveWsRef.current = ws;

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);
          if (msg.type === 'ready') {
            liveVoiceActiveRef.current = true;
            setVoiceStatus('connected');
            setVoiceError('');
            if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
              window.speechSynthesis.cancel();
            }
            startLiveVoiceVideoStreamLoop(ws);
            // Push initial inspection prompt after video starts so AI speaks immediately
            window.setTimeout(() => {
              if (ws.readyState === WebSocket.OPEN && liveVoiceActiveRef.current) {
                ws.send(
                  JSON.stringify({
                    type: 'prompt',
                    text: 'Inspect this live camera frame now. In 2 short sentences, tell me what object(s) you see, whether it matches my ordered product, and how much visible damage there is.',
                  }),
                );
              }
            }, 900);
          } else if (msg.type === 'audio' && typeof msg.data === 'string') {
            enqueuePcm24kAudio(msg.data);
          } else if (msg.type === 'transcript' && typeof msg.text === 'string') {
            appendTranscriptDelta(msg.role === 'user' ? 'user' : 'agent', msg.text);
          } else if (msg.type === 'interrupted') {
            stopAllQueuedAudio();
            finalizeStreamingTranscript();
          } else if (msg.type === 'turnComplete') {
            finalizeStreamingTranscript();
          } else if (msg.type === 'error') {
            liveVoiceActiveRef.current = false;
            setVoiceError(msg.message || 'Live voice session unavailable — switched to TTS voice alerts.');
            setVoiceStatus('fallback_tts');
          } else if (msg.type === 'closed') {
            liveVoiceActiveRef.current = false;
            finalizeStreamingTranscript();
            if (streamRef.current) {
              setVoiceStatus('fallback_tts');
            } else {
              setVoiceStatus('idle');
            }
          }
        } catch {
          // Ignore malformed WS messages
        }
      };

      ws.onerror = () => {
        liveVoiceActiveRef.current = false;
        setVoiceError('Live Voice connection interrupted — switched to spoken TTS alerts.');
        setVoiceStatus('fallback_tts');
      };

      ws.onclose = () => {
        liveVoiceActiveRef.current = false;
        if (liveVideoIntervalRef.current !== null) {
          window.clearInterval(liveVideoIntervalRef.current);
          liveVideoIntervalRef.current = null;
        }
        if (streamRef.current && voiceStatusRef.current === 'connecting') {
          setVoiceStatus('fallback_tts');
        }
      };
    } catch (err) {
      setVoiceError(err instanceof Error ? err.message : 'Could not open Live Voice AI.');
      setVoiceStatus('fallback_tts');
    }
  };

  const handleSendLivePrompt = (rawText?: string) => {
    const text = (rawText ?? askInput).trim();
    if (!text) return;
    if (!rawText) setAskInput('');
    setTranscript((prev) => [
      ...prev.slice(-24),
      {
        id: `user-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        role: 'user',
        text,
        streaming: false,
      },
    ]);

    const ws = liveWsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN && liveVoiceActiveRef.current) {
      // Send a fresh frame right before asking so response reflects current view
      const frameUrl = captureCurrentVideoFrame(0.6, 480);
      if (frameUrl) {
        const commaIdx = frameUrl.indexOf(',');
        const base64Data = commaIdx >= 0 ? frameUrl.slice(commaIdx + 1) : frameUrl;
        if (base64Data.length > 0 && base64Data.length < 380_000) {
          ws.send(JSON.stringify({ type: 'video', data: base64Data }));
        }
      }
      ws.send(JSON.stringify({ type: 'prompt', text }));
      return;
    }

    // Fallback TTS spoken reply from the latest live vision scan result
    if (liveScanResult) {
      const reply = liveScanResult.hasPhysicalDamage
        ? `Abhi camera mein ${liveScanResult.detectedObject} dikh raha hai. ${liveScanResult.severity} damage dikh raha hai (${liveScanResult.damageLocation}): ${liveScanResult.damageSummary}`
        : `Abhi camera mein ${liveScanResult.detectedObject} dikh raha hai, koi bahari physical damage visible nahi hai. Ye internal ya software issue ho sakta hai.`;
      setTranscript((prev) => [
        ...prev.slice(-24),
        {
          id: `agent-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          role: 'agent',
          text: reply,
          streaming: false,
        },
      ]);
      speakWithBrowserTts(reply, true);
    } else {
      setVoiceError('Waiting for first live frame scan to finish.');
    }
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
          claimedProductName: selectedProofRef.current?.productName || '',
        }),
      });
      const data = (await resp.json()) as LiveScanResult & { error?: string };
      if (!resp.ok) {
        throw new Error(data.error || 'Live scan failed.');
      }
      if (liveScanEnabledRef.current) {
        setLiveScanResult(data);
        setLiveDetections(Array.isArray(data.detections) ? data.detections : []);
        setScanCount((c) => c + 1);
        setDetectError('');

        // Browser TTS fallback speaks concise prediction ONLY when Gemini Live audio isn't connected
        if (!liveVoiceActiveRef.current && !voiceMutedRef.current) {
          const sig = `${data.detectedObject}|${data.hasPhysicalDamage}|${data.severity}|${data.damageLocation}`;
          if (sig !== lastTtsSignatureRef.current) {
            lastTtsSignatureRef.current = sig;
            const spoken = data.hasPhysicalDamage
              ? `Detected ${data.detectedObject}. Visible ${data.severity} damage on ${data.damageLocation}. ${data.damageSummary}`
              : `Detected ${data.detectedObject}. No external physical damage visible.`;
            speakWithBrowserTts(spoken);
          }
        }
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
    stopLiveVoiceSession();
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
    setVoiceError('');
    setLiveCamPhotoDataUrl('');
    setLiveCamVerified(false);
    setVisionResult(null);
    setTriageResult(null);
    setLiveDetections([]);
    setLiveScanResult(null);
    setScanCount(0);
    setTranscript([]);
    lastTtsSignatureRef.current = '';

    // Initialize AudioContext inside the user click gesture so autoplay policy allows audio
    ensureOutputAudioContext();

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
      void openLiveVoiceSession(selectedProofRef.current, damageType || '');
    } catch (err) {
      stopLiveVoiceSession();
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
  const hasOrder = Boolean(selectedProof);
  const hasDamageType = damageType === 'internal' || damageType === 'external';
  const hasImage = Boolean(uploadedImageDataUrl);
  const hasVideo = Boolean(uploadedVideoId);
  const hasLiveTest = liveCamVerified && Boolean(liveCamPhotoDataUrl) && scanCount >= 1 && Boolean(visionResult);
  const canSubmitReturn = hasOrder && hasDamageType && hasImage && hasVideo && hasLiveTest && !submitting;

  const canOpenLiveTest = hasOrder && hasDamageType && hasImage && hasVideo;

  const handleSubmitReturn = async () => {
    if (!canSubmitReturn || !selectedProof || !visionResult || !triageResult) return;

    setSubmitting(true);
    setSubmitError('');
    setSubmitStepLabel('Validating delivered product & proof...');
    try {
      const stepTimer = window.setTimeout(
        () => setSubmitStepLabel('Agent CHECK matching seller bill & reviewing...'),
        700,
      );
      const resp = await fetch('/api/agents/submit-return', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          deliveryProofId: selectedProof.id,
          productCategory: selectedOrder?.productCategory || 'General',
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
      // Reset return form & require selecting a delivered product again
      setSelectedProofId('');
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
      setTranscript([]);
      setVoiceError('');
      setAskInput('');
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Return submission failed.');
    } finally {
      setSubmitting(false);
      setSubmitStepLabel('');
    }
  };

  return (
    <div className="panel-enter space-y-8">
      <div className="border-b border-[#E2E8F0] pb-6">
        <h1 className="text-2xl font-semibold tracking-tight text-[#0F172A]">
          Customer Return Portal
        </h1>
        <p className="mt-1 text-sm text-[#475569] max-w-2xl">
          Signed in as <span className="font-medium text-[#0F172A]">{user.name}</span> · Primary key{' '}
          <span className="font-mono text-xs">{user.phoneNumber} / {user.email}</span>. You can only request a return after selecting a delivered product uploaded by your delivery partner.
        </p>
      </div>

      {/* Main 4-Step Mandatory Return Workflow */}
      <div className="grid grid-cols-1 gap-8 lg:grid-cols-12 items-start">
        <div className="lg:col-span-7 space-y-6">
          {/* Step 1: Select Delivered Product (strictly from delivery partner uploads) */}
          <div className="rounded-xl border border-[#E2E8F0] bg-white p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#0F172A]">01. Select Delivered Product</h2>
              <span className={`text-xs font-medium ${hasOrder ? 'text-[#15803D]' : 'text-[#B45309]'}`}>
                {hasOrder ? 'Selected' : 'Required'}
              </span>
            </div>
            {deliveryProofs.length === 0 ? (
              <div className="rounded-lg border border-dashed border-[#CBD5E1] bg-[#F8FAFC] p-5 text-center space-y-1">
                <p className="text-xs font-semibold text-[#0F172A]">No delivered products available yet</p>
                <p className="text-xs text-[#64748B]">
                  Return requests cannot be entered manually. Once your delivery partner delivers your order and uploads the handover photo, it will appear here to select.
                </p>
              </div>
            ) : (
              <div className="space-y-2">
                {deliveryProofs.map((proof) => {
                  const active = selectedProofId === proof.id;
                  const rem = formatTimeRemaining(proof.expiresAt, nowMs);
                  return (
                    <button
                      key={proof.id}
                      type="button"
                      onClick={() => {
                        setSelectedProofId(proof.id);
                        setSubmitError('');
                      }}
                      className={`w-full text-left p-3 rounded-lg border flex items-center gap-3 cursor-pointer transition-colors ${
                        active
                          ? 'border-[#0F172A] bg-[#F8FAFC]'
                          : 'border-[#E2E8F0] hover:bg-[#F8FAFC]'
                      }`}
                    >
                      <img
                        src={proof.photoDataUrl}
                        alt={proof.productName}
                        className="h-12 w-16 rounded-md object-cover border border-[#E2E8F0] shrink-0"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="text-sm font-medium text-[#0F172A] truncate">{proof.productName}</p>
                          <span className={`text-[11px] font-mono tabular-nums ${rem.urgent ? 'text-[#B45309]' : 'text-[#15803D]'}`}>
                            {rem.label} left
                          </span>
                        </div>
                        <p className="text-xs font-mono text-[#64748B] mt-0.5 truncate">
                          {proof.orderId}
                          {proof.billId ? ` · ${proof.billId}` : ''} · {proof.sellerName || proof.sellerId}
                        </p>
                        <p className="text-[11px] text-[#64748B] truncate">
                          {proof.customerName} · {proof.phoneNumber} · {proof.email}
                        </p>
                      </div>
                      <span className={`text-xs font-medium shrink-0 ${active ? 'text-[#0F172A]' : 'text-[#64748B]'}`}>
                        {active ? 'Selected' : 'Choose'}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Step 2: Internal vs External Damage Choice */}
          <div className={`rounded-xl border border-[#E2E8F0] bg-white p-5 space-y-4 transition-opacity ${!hasOrder ? 'opacity-60' : ''}`}>
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#0F172A]">02. Choose Damage Type</h2>
              <span className={`text-xs font-medium ${!hasOrder ? 'text-[#64748B]' : hasDamageType ? 'text-[#15803D]' : 'text-[#64748B]'}`}>
                {!hasOrder
                  ? 'Select delivered product first'
                  : hasDamageType
                    ? `${damageType === 'internal' ? 'Internal' : 'External'} selected`
                    : 'Required'}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <button
                type="button"
                disabled={!hasOrder}
                onClick={() => setDamageType('external')}
                className={`text-left rounded-lg border p-4 transition-colors ${
                  !hasOrder ? 'cursor-not-allowed' : 'cursor-pointer'
                } ${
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
                disabled={!hasOrder}
                onClick={() => setDamageType('internal')}
                className={`text-left rounded-lg border p-4 transition-colors ${
                  !hasOrder ? 'cursor-not-allowed' : 'cursor-pointer'
                } ${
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
              disabled={!hasOrder}
              value={customerNote}
              onChange={(e) => setCustomerNote(e.target.value)}
              placeholder="Describe the issue clearly (optional)"
              className="w-full rounded-lg border border-[#CBD5E1] px-3 py-2 text-xs focus:border-[#0F172A] focus:outline-none disabled:cursor-not-allowed"
            />
          </div>

          {/* Step 3: Mandatory Image Upload + Mandatory Video Upload */}
          <div className={`rounded-xl border border-[#E2E8F0] bg-white p-5 space-y-4 transition-opacity ${!hasOrder ? 'opacity-60' : ''}`}>
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#0F172A]">
                03. Upload Image & Video (Both Required)
              </h2>
              <span className={`text-xs font-medium ${!hasOrder ? 'text-[#64748B]' : hasImage && hasVideo ? 'text-[#15803D]' : 'text-[#64748B]'}`}>
                {!hasOrder
                  ? 'Select delivered product first'
                  : hasImage && hasVideo
                    ? 'Both uploaded'
                    : 'Required'}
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
                  <input
                    type="file"
                    accept="image/*"
                    onChange={handleImageUpload}
                    disabled={!hasOrder}
                    className="hidden"
                  />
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
                <label className={`block rounded-lg border border-dashed border-[#CBD5E1] bg-[#F8FAFC] p-4 text-center transition-colors ${hasOrder ? 'hover:border-[#0F172A] cursor-pointer' : 'cursor-not-allowed'}`}>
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
                    disabled={!hasOrder || videoUploading}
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
                    <span className={voiceStatus === 'connected' ? 'text-[#86EFAC]' : 'text-[#FDE68A]'}>
                      {voiceMuted
                        ? 'VOICE MUTED'
                        : voiceStatus === 'connected'
                          ? 'LIVE VOICE ON'
                          : voiceStatus === 'connecting'
                            ? 'VOICE CONNECTING'
                            : voiceStatus === 'fallback_tts'
                              ? 'TTS VOICE ON'
                              : 'VOICE STANDBY'}
                    </span>
                  </div>
                  <span className={liveScanResult?.hasPhysicalDamage ? 'text-[#FCA5A5]' : 'text-[#86EFAC]'}>
                    {liveScanResult
                      ? liveScanResult.hasPhysicalDamage
                        ? `DAMAGE · ${liveScanResult.severity.toUpperCase()}`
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
                      onClick={toggleVoiceMute}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#CBD5E1] bg-white px-3 py-2 text-xs font-medium text-[#334155] cursor-pointer"
                    >
                      {voiceMuted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
                      {voiceMuted ? 'Unmute AI' : 'Mute AI'}
                    </button>
                    <button
                      type="button"
                      onClick={toggleMicCapture}
                      disabled={voiceStatus !== 'connected'}
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                        micActive
                          ? 'border-[#DC2626] bg-[#FEF2F2] text-[#B91C1C]'
                          : 'border-[#CBD5E1] bg-white text-[#334155]'
                      }`}
                    >
                      {micActive ? <MicOff className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5" />}
                      {micActive ? 'Stop Mic' : 'Speak to AI'}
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

              {cameraActive && !liveCamPhotoDataUrl && (
                <div className="space-y-2 pt-2 border-t border-[#E2E8F0]">
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      handleSendLivePrompt();
                    }}
                    className="flex items-center gap-2"
                  >
                    <input
                      type="text"
                      value={askInput}
                      onChange={(e) => setAskInput(e.target.value)}
                      placeholder="Ask Live AI about the item or damage (English / Hinglish)..."
                      className="flex-1 rounded-lg border border-[#CBD5E1] bg-white px-3 py-2 text-xs text-[#0F172A] focus:border-[#0F172A] focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={!askInput.trim()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#0F172A] px-3 py-2 text-xs font-medium text-white hover:bg-[#1E293B] disabled:opacity-40 cursor-pointer"
                    >
                      <Send className="h-3.5 w-3.5" />
                      Ask
                    </button>
                  </form>
                  <div className="flex flex-wrap items-center gap-2">
                    {[
                      'Explain what you see and damage severity.',
                      'Does this match my ordered product?',
                      'Hindi me batao kitna damage hai.',
                    ].map((prompt) => (
                      <button
                        key={prompt}
                        type="button"
                        onClick={() => handleSendLivePrompt(prompt)}
                        className="rounded-md border border-[#CBD5E1] bg-white px-2.5 py-1 text-[11px] font-medium text-[#334155] hover:bg-[#F1F5F9] cursor-pointer"
                      >
                        {prompt}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {cameraError && <p className="text-xs text-[#B91C1C]">{cameraError}</p>}
              {detectError && <p className="text-xs text-[#B91C1C]">{detectError}</p>}
              {voiceError && <p className="text-xs text-[#B45309]">{voiceError}</p>}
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
                { ok: hasOrder, label: 'Delivered product selected (from delivery partner)' },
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

          {/* Agent 1 Live Report + Object Breakdown + Live Voice Transcript */}
          {(visionResult || liveScanResult || transcript.length > 0) && (
            <div className="rounded-xl border border-[#E2E8F0] bg-white p-5 space-y-4">
              <div className="flex items-center justify-between border-b border-[#F1F5F9] pb-2.5">
                <h2 className="text-sm font-semibold text-[#0F172A]">Agent 1 · Live AI Vision &amp; Voice</h2>
                <span
                  className={`text-[11px] font-medium ${
                    voiceStatus === 'connected'
                      ? 'text-[#15803D]'
                      : voiceStatus === 'fallback_tts'
                        ? 'text-[#B45309]'
                        : 'text-[#64748B]'
                  }`}
                >
                  {visionResult
                    ? 'Verified Snapshot'
                    : voiceStatus === 'connected'
                      ? 'Live Voice Connected'
                      : voiceStatus === 'connecting'
                        ? 'Connecting Voice...'
                        : voiceStatus === 'fallback_tts'
                          ? 'TTS Voice Fallback'
                          : `${((liveScanResult?.latencyMs || 0) / 1000).toFixed(1)}s scan`}
                </span>
              </div>
              {(visionResult || liveScanResult) &&
                (() => {
                  const info = visionResult || liveScanResult!;
                  const boxes = visionResult?.detections || liveDetections;
                  return (
                    <div className="space-y-3 text-xs">
                      <div className="grid grid-cols-2 gap-2.5">
                        <div>
                          <span className="text-[#64748B] block">Primary Object</span>
                          <span className="font-medium text-[#0F172A]">{info.detectedObject}</span>
                        </div>
                        <div>
                          <span className="text-[#64748B] block">Order Match</span>
                          <span className={info.matchesClaimedProduct ? 'text-[#15803D] font-medium' : 'text-[#B45309] font-medium'}>
                            {info.matchesClaimedProduct ? 'Matches Order' : 'Possible Mismatch'}
                          </span>
                        </div>
                        <div>
                          <span className="text-[#64748B] block">Damage Severity</span>
                          <span className={info.hasPhysicalDamage ? 'text-[#B91C1C] font-medium capitalize' : 'text-[#15803D] font-medium'}>
                            {info.hasPhysicalDamage ? `Yes · ${info.severity}` : 'None visible'}
                          </span>
                        </div>
                        <div>
                          <span className="text-[#64748B] block">Location</span>
                          <span className="font-medium text-[#0F172A]">{info.damageLocation || 'None visible'}</span>
                        </div>
                      </div>
                      <p className="text-[#334155] leading-relaxed">{info.damageSummary}</p>

                      {boxes.length > 0 && (
                        <div className="border-t border-[#F1F5F9] pt-2.5 space-y-1.5">
                          <p className="text-[11px] font-semibold uppercase tracking-wide text-[#64748B]">
                            Detected Items ({boxes.length})
                          </p>
                          <div className="space-y-1.5">
                            {boxes.map((det, idx) => (
                              <div
                                key={`${det.label}-${idx}`}
                                className="flex items-start justify-between gap-2 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] px-2.5 py-1.5"
                              >
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5">
                                    <span
                                      className={`text-[10px] font-semibold uppercase ${
                                        det.kind === 'damage'
                                          ? 'text-[#B91C1C]'
                                          : det.kind === 'product'
                                            ? 'text-[#15803D]'
                                            : 'text-[#B45309]'
                                      }`}
                                    >
                                      {det.kind}
                                    </span>
                                    <span className="font-medium text-[#0F172A] truncate">{det.label}</span>
                                  </div>
                                  <p className="text-[11px] text-[#64748B]">{det.condition}</p>
                                </div>
                                <span className="font-mono text-[11px] text-[#475569] tabular-nums shrink-0">
                                  {Math.round(det.confidence * 100)}%
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })()}

              {transcript.length > 0 && (
                <div className="border-t border-[#F1F5F9] pt-3 space-y-2">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-[#64748B]">
                    Live Voice Transcript
                  </p>
                  <div className="max-h-44 overflow-y-auto space-y-2 pr-1">
                    {transcript.map((entry) => (
                      <div
                        key={entry.id}
                        className={`rounded-lg px-3 py-2 text-xs leading-relaxed ${
                          entry.role === 'user'
                            ? 'bg-[#0F172A] text-white ml-6'
                            : 'bg-[#F8FAFC] border border-[#E2E8F0] text-[#0F172A] mr-4'
                        }`}
                      >
                        <span className={`block text-[10px] font-medium mb-0.5 ${entry.role === 'user' ? 'text-[#CBD5E1]' : 'text-[#64748B]'}`}>
                          {entry.role === 'user' ? 'You' : 'Agent 1'}
                        </span>
                        {entry.text}
                      </div>
                    ))}
                    <div ref={transcriptEndRef} />
                  </div>
                </div>
              )}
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
                  const isSelected = selectedProofId === proof.id;
                  return (
                    <tr key={proof.id} className="hover:bg-[#F8FAFC]">
                      <td className="px-5 py-3">
                        <div className="flex items-center gap-1.5">
                          <img
                            src={proof.photoDataUrl}
                            alt={`${proof.productName} photo 1`}
                            className="h-12 w-14 rounded-md object-cover border border-[#E2E8F0]"
                          />
                          {proof.photo2DataUrl && (
                            <img
                              src={proof.photo2DataUrl}
                              alt={`${proof.productName} photo 2`}
                              className="h-12 w-14 rounded-md object-cover border border-[#E2E8F0]"
                            />
                          )}
                          {proof.deliveryVideoUrl && (
                            <a
                              href={proof.deliveryVideoUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex h-12 px-2 items-center justify-center rounded-md border border-[#CBD5E1] bg-[#F8FAFC] text-[11px] font-medium text-[#0F172A] hover:bg-[#E2E8F0]"
                              title="Watch delivery product video"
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
                      <td className="px-5 py-3 text-xs text-[#475569]">{proof.sellerName || proof.sellerId}</td>
                      <td className={`px-5 py-3 text-xs font-mono font-medium tabular-nums whitespace-nowrap ${rem.urgent ? 'text-[#B45309]' : 'text-[#15803D]'}`}>
                        {rem.label}
                      </td>
                      <td className="px-5 py-3 text-right">
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedProofId(proof.id);
                            setSubmitError('');
                            window.scrollTo({ top: 0, behavior: 'smooth' });
                          }}
                          className={`rounded-lg px-2.5 py-1.5 text-xs font-medium cursor-pointer whitespace-nowrap ${
                            isSelected
                              ? 'bg-[#0F172A] text-white'
                              : 'border border-[#CBD5E1] bg-white text-[#0F172A] hover:bg-[#F1F5F9]'
                          }`}
                        >
                          {isSelected ? 'Selected' : 'Select for Return'}
                        </button>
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
