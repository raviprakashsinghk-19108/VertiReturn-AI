import type { ReturnStatus, SellerDecision } from '../types.ts';

export function formatTimeRemaining(expiresAtIso: string, nowMs: number): {
  label: string;
  expired: boolean;
  urgent: boolean;
  percentLeft: number;
} {
  const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
  const expiryMs = new Date(expiresAtIso).getTime();
  const diff = expiryMs - nowMs;

  if (!Number.isFinite(expiryMs) || diff <= 0) {
    return { label: 'Expired (deleting)', expired: true, urgent: true, percentLeft: 0 };
  }

  const days = Math.floor(diff / (24 * 60 * 60 * 1000));
  const hours = Math.floor((diff % (24 * 60 * 60 * 1000)) / (60 * 60 * 1000));
  const minutes = Math.floor((diff % (60 * 60 * 1000)) / (60 * 1000));

  const label = days > 0 ? `${days}d ${hours}h left` : `${hours}h ${minutes}m left`;
  const urgent = days < 3;
  const percentLeft = Math.max(0, Math.min(100, (diff / sevenDaysMs) * 100));

  return { label, expired: false, urgent, percentLeft };
}

export function formatDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatInr(amount: number): string {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(amount);
}

export function getStatusLabel(status: ReturnStatus): { text: string; tone: string } {
  switch (status) {
    case 'approved_return':
      return { text: 'Physical Damage Verified', tone: 'text-[#15803D]' };
    case 'human_review_required':
      return { text: 'Human Review Needed', tone: 'text-[#B45309]' };
    case 'rejected_mismatch':
      return { text: 'Product Mismatch', tone: 'text-[#B91C1C]' };
    case 'rejected_no_damage':
      return { text: 'No Damage / Rejected', tone: 'text-[#B91C1C]' };
    case 'unmatched_seller':
      return { text: 'No Seller Match', tone: 'text-[#B91C1C]' };
    case 'resolved_by_seller':
      return { text: 'Resolved by Seller', tone: 'text-[#15803D]' };
    default:
      return { text: 'Routed to Seller', tone: 'text-[#334155]' };
  }
}

export function getDecisionLabel(decision: SellerDecision): { text: string; tone: string } {
  switch (decision) {
    case 'PHYSICAL_DAMAGE_VERIFIED':
      return { text: 'Physical Damage Verified', tone: 'text-[#15803D]' };
    case 'HUMAN_REVIEW_INTERNAL_OR_SOFTWARE':
      return { text: 'Internal / Software Damage — Human Review', tone: 'text-[#B45309]' };
    case 'PRODUCT_MISMATCH':
      return { text: 'Product Mismatch Detected', tone: 'text-[#B91C1C]' };
    case 'NO_DAMAGE_FOUND':
      return { text: 'No Damage Found', tone: 'text-[#475569]' };
  }
}

export function maskPhone(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 4) return phone;
  return `${digits.slice(0, -4).replace(/\d/g, '•')}${digits.slice(-4)}`;
}

// PCM 16-bit audio encoding for Gemini Live API (16kHz input)
export function float32ToPcmBase64(float32: Float32Array): string {
  const pcm16 = new Int16Array(float32.length);
  for (let i = 0; i < float32.length; i++) {
    const s = Math.max(-1, Math.min(1, float32[i]));
    pcm16[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  const bytes = new Uint8Array(pcm16.buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

// PCM 16-bit audio decoding for Gemini Live API (24kHz output)
export function decodePcm24kToAudioBuffer(
  ctx: AudioContext,
  base64: string,
): AudioBuffer {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const int16 = new Int16Array(bytes.buffer);
  const buffer = ctx.createBuffer(1, int16.length, 24000);
  const channel = buffer.getChannelData(0);
  for (let i = 0; i < int16.length; i++) {
    channel[i] = int16[i] / 0x8000;
  }
  return buffer;
}

// Fast client-side image compressor for low-latency live scanning and uploads
export function compressImageFileToDataUrl(
  file: File,
  maxDim = 640,
  quality = 0.72,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read image file.'));
    reader.onload = () => {
      if (typeof reader.result !== 'string') {
        reject(new Error('Invalid image file.'));
        return;
      }
      const img = new Image();
      img.onerror = () => resolve(reader.result as string);
      img.onload = () => {
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        const width = Math.max(1, Math.round(img.width * scale));
        const height = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(reader.result as string);
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}
