import fs from 'fs';
import path from 'path';
import { GoogleGenAI } from '@google/genai';
import type {
  VisionDetectionResult,
  SellerReviewResult,
  LiveDetectionBox,
  LiveScanResult,
} from '../src/types.ts';

// gemini-3.5-flash-lite with thinking_level: 'minimal' delivers ~1-2s real-time
// multi-object bounding-box vision detection and fast seller photo comparisons.
export const VISION_MODEL = 'gemini-3.5-flash-lite';
export const LIVE_MODEL = 'gemini-4-live';

// Standard Interactions API client (module-scope singleton)
export const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: { 'User-Agent': 'aistudio-build' },
  },
});

// Dedicated Live API client (v1beta required for BidiGenerateContent)
export const liveAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: {
    headers: { 'User-Agent': 'aistudio-build' },
  },
});

export function isGeminiConfigured(): boolean {
  const key = process.env.GEMINI_API_KEY;
  return Boolean(key && key.trim().length > 0 && key !== 'MY_GEMINI_API_KEY');
}

interface ParsedImage {
  mimeType: string;
  base64: string;
}

const ALLOWED_ASSET_DIR = path.resolve(process.cwd(), 'src', 'assets', 'images');

export function resolveImageToBase64(imageRef: string): ParsedImage {
  if (!imageRef || typeof imageRef !== 'string') {
    throw new Error('Missing image data.');
  }

  const dataUrlMatch = imageRef.match(/^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/i);
  if (dataUrlMatch) {
    const rawMime = dataUrlMatch[1].toLowerCase();
    const mimeType = rawMime === 'image/jpg' ? 'image/jpeg' : rawMime;
    const base64 = dataUrlMatch[2].replace(/\s+/g, '');
    return { mimeType, base64 };
  }

  if (imageRef.startsWith('/src/assets/images/')) {
    const fileName = path.basename(imageRef);
    const resolved = path.resolve(ALLOWED_ASSET_DIR, fileName);
    if (!resolved.startsWith(ALLOWED_ASSET_DIR + path.sep)) {
      throw new Error('Invalid image asset path.');
    }
    if (!fs.existsSync(resolved)) {
      throw new Error('Referenced delivery proof image file was not found.');
    }
    const ext = path.extname(resolved).toLowerCase();
    const mimeType = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
    const base64 = fs.readFileSync(resolved).toString('base64');
    return { mimeType, base64 };
  }

  throw new Error('Unsupported image format. Please capture a camera photo or upload a JPG/PNG/WebP image.');
}

function formatGeminiError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  if (message.includes('API_KEY_INVALID') || (message.includes('400') && message.toLowerCase().includes('api key'))) {
    return 'Gemini API key appears invalid. Please check GEMINI_API_KEY in Settings > Secrets.';
  }
  if (message.includes('PERMISSION_DENIED') || message.includes('403')) {
    return 'Gemini API permission denied. Please verify your API key in Settings > Secrets.';
  }
  if (message.includes('RESOURCE_EXHAUSTED') || message.includes('429')) {
    return 'Gemini API quota limit reached. Please check your quota or API key tier in Settings > Secrets.';
  }
  if (message.toLowerCase().includes('timeout') || message.toLowerCase().includes('aborted')) {
    return 'Vision scan timed out. Retrying next frame...';
  }
  return message || 'Gemini API request failed.';
}

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${Math.round(ms / 1000)}s.`)), ms);
  });
  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function sanitizeDetections(raw: unknown): LiveDetectionBox[] {
  if (!Array.isArray(raw)) return [];
  const results: LiveDetectionBox[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const box = obj.box_2d;
    if (!Array.isArray(box) || box.length !== 4) continue;
    const nums = box.map((n) => Math.max(0, Math.min(1000, Math.round(Number(n)))));
    if (nums.some((n) => !Number.isFinite(n))) continue;
    const [ymin, xmin, ymax, xmax] = nums;
    if (ymax <= ymin || xmax <= xmin) continue;

    const kind =
      obj.kind === 'damage' || obj.kind === 'product' || obj.kind === 'other'
        ? obj.kind
        : 'other';

    results.push({
      label: String(obj.label || 'Object').slice(0, 40),
      kind,
      condition: String(obj.condition || (kind === 'damage' ? 'Damage' : 'Intact')).slice(0, 40),
      confidence: Math.max(0, Math.min(1, Number(obj.confidence) || 0.7)),
      box_2d: [ymin, xmin, ymax, xmax],
    });
    if (results.length >= 12) break;
  }
  return results;
}

/**
 * Real-Time Traffic-Signal-Style Live Frame Scanner (Agent 1 Live HUD)
 * Continuously detects ALL visible objects and ANY visible physical damage zones
 * with normalized [ymin, xmin, ymax, xmax] (0-1000) bounding boxes in ~1-2 seconds.
 */
export async function scanLiveFrame(params: {
  imageDataUrl: string;
  claimedProductName?: string;
}): Promise<LiveScanResult> {
  if (!isGeminiConfigured()) {
    throw new Error('GEMINI_API_KEY is not configured on the server. Please add it in Settings > Secrets.');
  }

  const startedAt = Date.now();
  const { mimeType, base64 } = resolveImageToBase64(params.imageDataUrl);

  const systemInstruction = `You are Agent 1, a high-speed real-time live camera AI detector (like a traffic signal AI scanning all objects in frame).
Detect ALL prominent visible objects AND ANY visible physical damage areas (cracked screen, dent, broken hinge, scratch, torn part, chipped edge, liquid mark).
Return normalized 0-1000 box_2d [ymin, xmin, ymax, xmax] for every detected object/damage zone.
Keep text fields very short for ultra-low latency. Mark kind="damage" ONLY for actual visible physical damage; mark kind="product" for main items/electronics/products; mark kind="other" for secondary objects (person, hand, cable, box, table, mug, etc.).`;

  const promptText = `Scan this live camera frame fast. Claimed order item: "${params.claimedProductName || 'Product'}".
List every visible object and any visible damage box.`;

  try {
    const interaction = await withTimeout(
      ai.interactions.create({
        model: VISION_MODEL,
        system_instruction: systemInstruction,
        input: [
          { type: 'image', mime_type: mimeType, data: base64 },
          { type: 'text', text: promptText },
        ],
        generation_config: {
          thinking_level: 'minimal',
        },
        store: false,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              detectedObject: { type: 'string' },
              hasPhysicalDamage: { type: 'boolean' },
              damageSummary: { type: 'string' },
              damageLocation: { type: 'string' },
              severity: { type: 'string', enum: ['none', 'minor', 'moderate', 'severe'] },
              matchesClaimedProduct: { type: 'boolean' },
              detections: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    label: { type: 'string' },
                    kind: { type: 'string', enum: ['product', 'damage', 'other'] },
                    condition: { type: 'string' },
                    confidence: { type: 'number' },
                    box_2d: { type: 'array', items: { type: 'integer' } },
                  },
                  required: ['label', 'kind', 'condition', 'confidence', 'box_2d'],
                },
              },
            },
            required: [
              'detectedObject',
              'hasPhysicalDamage',
              'damageSummary',
              'damageLocation',
              'severity',
              'matchesClaimedProduct',
              'detections',
            ],
          },
        },
      }),
      15_000,
      'Live frame scan',
    );

    const rawJson = interaction.output_text?.trim();
    if (!rawJson) {
      throw new Error('Live scan returned an empty response.');
    }
    const parsed = JSON.parse(rawJson);
    const detections = sanitizeDetections(parsed.detections);

    return {
      detectedObject: String(parsed.detectedObject || detections[0]?.label || 'Scanning...'),
      hasPhysicalDamage: Boolean(parsed.hasPhysicalDamage || detections.some((d) => d.kind === 'damage')),
      damageSummary: String(parsed.damageSummary || ''),
      damageLocation: String(parsed.damageLocation || 'None visible'),
      severity: ['none', 'minor', 'moderate', 'severe'].includes(parsed.severity)
        ? parsed.severity
        : 'none',
      matchesClaimedProduct: Boolean(parsed.matchesClaimedProduct),
      detections,
      latencyMs: Date.now() - startedAt,
      modelUsed: VISION_MODEL,
      scannedAt: new Date().toISOString(),
    };
  } catch (err) {
    throw new Error(formatGeminiError(err));
  }
}

/**
 * Customer Agent 1: Fast Vision Detection + Bounding Boxes for Locked Photo
 */
export async function analyzeCustomerFrame(params: {
  imageDataUrl: string;
  claimedProductName: string;
  claimedCategory?: string;
  customerNote?: string;
}): Promise<VisionDetectionResult> {
  if (!isGeminiConfigured()) {
    throw new Error('GEMINI_API_KEY is not configured on the server. Please add it in Settings > Secrets.');
  }

  const { mimeType, base64 } = resolveImageToBase64(params.imageDataUrl);

  const systemInstruction = `You are Agent 1 (Live Camera Vision Detection Agent) for a returns platform.
Identify every object visible and return normalized 0-1000 box_2d [ymin, xmin, ymax, xmax] bounding boxes.
Check strictly for visible PHYSICAL damage (cracked screen, broken hinge, dented body, snapped keys, torn strap, scratches, chips, crushed box).
If physically intact (even for power/software/battery complaints), set hasPhysicalDamage=false and severity="none".
Keep answers crisp and accurate in JSON.`;

  const promptText = `Inspect this return frame. Claimed product: ${params.claimedProductName || 'Unspecified'}. Category: ${params.claimedCategory || 'General'}. Note: ${params.customerNote || 'None'}.`;

  try {
    const interaction = await withTimeout(
      ai.interactions.create({
        model: VISION_MODEL,
        system_instruction: systemInstruction,
        input: [
          { type: 'image', mime_type: mimeType, data: base64 },
          { type: 'text', text: promptText },
        ],
        generation_config: {
          thinking_level: 'minimal',
        },
        store: false,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              detectedObject: { type: 'string' },
              itemCategory: { type: 'string' },
              hasPhysicalDamage: { type: 'boolean' },
              damageSummary: { type: 'string' },
              damageLocation: { type: 'string' },
              severity: { type: 'string', enum: ['none', 'minor', 'moderate', 'severe'] },
              visibleConditionDetails: { type: 'array', items: { type: 'string' } },
              matchesClaimedProduct: { type: 'boolean' },
              confidence: { type: 'number' },
              detections: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    label: { type: 'string' },
                    kind: { type: 'string', enum: ['product', 'damage', 'other'] },
                    condition: { type: 'string' },
                    confidence: { type: 'number' },
                    box_2d: { type: 'array', items: { type: 'integer' } },
                  },
                  required: ['label', 'kind', 'condition', 'confidence', 'box_2d'],
                },
              },
            },
            required: [
              'detectedObject',
              'itemCategory',
              'hasPhysicalDamage',
              'damageSummary',
              'damageLocation',
              'severity',
              'visibleConditionDetails',
              'matchesClaimedProduct',
              'confidence',
              'detections',
            ],
          },
        },
      }),
      18_000,
      'Vision detection',
    );

    const rawJson = interaction.output_text?.trim();
    if (!rawJson) {
      throw new Error('Model returned an empty vision analysis response.');
    }

    const parsed = JSON.parse(rawJson);
    const detections = sanitizeDetections(parsed.detections);

    return {
      detectedObject: String(parsed.detectedObject || detections[0]?.label || 'Unknown object'),
      itemCategory: String(parsed.itemCategory || 'General'),
      hasPhysicalDamage: Boolean(parsed.hasPhysicalDamage),
      damageSummary: String(parsed.damageSummary || ''),
      damageLocation: String(parsed.damageLocation || 'None visible'),
      severity: ['none', 'minor', 'moderate', 'severe'].includes(parsed.severity)
        ? parsed.severity
        : 'none',
      visibleConditionDetails: Array.isArray(parsed.visibleConditionDetails)
        ? parsed.visibleConditionDetails.map((d: unknown) => String(d)).slice(0, 5)
        : [],
      matchesClaimedProduct: Boolean(parsed.matchesClaimedProduct),
      confidence: Math.max(0, Math.min(1, Number(parsed.confidence) || 0.7)),
      detections,
      modelUsed: VISION_MODEL,
      analyzedAt: new Date().toISOString(),
    };
  } catch (err) {
    throw new Error(formatGeminiError(err));
  }
}

/**
 * Seller Review Agent (fast gemini-3.5-flash-lite multimodal comparison)
 */
export async function runSellerComparisonReview(params: {
  sellerName: string;
  orderProductName: string;
  orderDetails: string;
  claimedDamageType?: 'internal' | 'external';
  returnPhotoDataUrl: string;
  deliveryPhotoDataUrl: string | null;
  deliveryProofId: string | null;
  customerNote: string;
  visionDetection: VisionDetectionResult;
}): Promise<SellerReviewResult> {
  if (!isGeminiConfigured()) {
    throw new Error('GEMINI_API_KEY is not configured on the server. Please add it in Settings > Secrets.');
  }

  const returnImg = resolveImageToBase64(params.returnPhotoDataUrl);
  const inputBlocks: Array<
    | { type: 'image'; mime_type: string; data: string }
    | { type: 'text'; text: string }
  > = [];

  if (params.deliveryPhotoDataUrl) {
    const deliveryImg = resolveImageToBase64(params.deliveryPhotoDataUrl);
    inputBlocks.push({
      type: 'text',
      text: 'IMAGE 1 — DELIVERY PROOF PHOTO (at original delivery, inside 7-day vault):',
    });
    inputBlocks.push({
      type: 'image',
      mime_type: deliveryImg.mimeType,
      data: deliveryImg.base64,
    });
  }

  inputBlocks.push({
    type: 'text',
    text: params.deliveryPhotoDataUrl
      ? 'IMAGE 2 — CUSTOMER RETURN LIVE CAMERA PHOTO:'
      : 'CUSTOMER RETURN LIVE CAMERA PHOTO (No active delivery proof in 7-day vault):',
  });
  inputBlocks.push({
    type: 'image',
    mime_type: returnImg.mimeType,
    data: returnImg.base64,
  });

  inputBlocks.push({
    type: 'text',
    text: `Seller: ${params.sellerName}
Ordered Product: ${params.orderProductName} (${params.orderDetails})
Customer Selected Damage Type: ${params.claimedDamageType ? params.claimedDamageType.toUpperCase() : 'UNSPECIFIED'}
Customer Note: ${params.customerNote || 'None'}
Agent 1 Live Cam Detection: ${params.visionDetection.detectedObject}, Physical Damage: ${params.visionDetection.hasPhysicalDamage}, Location: ${params.visionDetection.damageLocation}.

Choose EXACTLY ONE decision:
- "PRODUCT_MISMATCH" if return photo is a different product from ordered/delivery item.
- "PHYSICAL_DAMAGE_VERIFIED" if same product and visible external physical damage is confirmed.
- "NO_DAMAGE_FOUND" if same product, intact, zero damage, and customer claimed external damage.
- "HUMAN_REVIEW_INTERNAL_OR_SOFTWARE" if same product with NO visible external physical damage (especially when customer claimed INTERNAL damage, requiring human review).

Keep report crisp and factual.`,
  });

  const systemInstruction = `You are the Seller AI Review Agent for ${params.sellerName}. Compare original delivery photo and customer return photo accurately. Never fabricate physical damage.`;

  try {
    const interaction = await withTimeout(
      ai.interactions.create({
        model: VISION_MODEL,
        system_instruction: systemInstruction,
        input: inputBlocks,
        generation_config: {
          thinking_level: 'minimal',
        },
        store: false,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              decision: {
                type: 'string',
                enum: [
                  'PHYSICAL_DAMAGE_VERIFIED',
                  'HUMAN_REVIEW_INTERNAL_OR_SOFTWARE',
                  'PRODUCT_MISMATCH',
                  'NO_DAMAGE_FOUND',
                ],
              },
              headline: { type: 'string' },
              detailedReportForSeller: { type: 'string' },
              comparisonWithDeliveryProof: { type: 'string' },
              physicalDamageDetails: { type: 'string' },
              recommendedResolution: { type: 'string' },
              confidence: { type: 'number' },
            },
            required: [
              'decision',
              'headline',
              'detailedReportForSeller',
              'comparisonWithDeliveryProof',
              'physicalDamageDetails',
              'recommendedResolution',
              'confidence',
            ],
          },
        },
      }),
      20_000,
      'Seller comparison review',
    );

    const rawJson = interaction.output_text?.trim();
    if (!rawJson) {
      throw new Error('Seller review model returned an empty response.');
    }
    const parsed = JSON.parse(rawJson);

    const allowedDecisions = [
      'PHYSICAL_DAMAGE_VERIFIED',
      'HUMAN_REVIEW_INTERNAL_OR_SOFTWARE',
      'PRODUCT_MISMATCH',
      'NO_DAMAGE_FOUND',
    ];
    const decision = allowedDecisions.includes(parsed.decision)
      ? parsed.decision
      : 'HUMAN_REVIEW_INTERNAL_OR_SOFTWARE';

    return {
      decision,
      headline: String(parsed.headline || 'Seller review completed'),
      detailedReportForSeller: String(parsed.detailedReportForSeller || ''),
      comparisonWithDeliveryProof: String(parsed.comparisonWithDeliveryProof || ''),
      hadDeliveryProof: Boolean(params.deliveryPhotoDataUrl),
      deliveryProofId: params.deliveryProofId,
      physicalDamageDetails: String(parsed.physicalDamageDetails || ''),
      recommendedResolution: String(parsed.recommendedResolution || ''),
      confidence: Math.max(0, Math.min(1, Number(parsed.confidence) || 0.7)),
      reviewedAt: new Date().toISOString(),
    };
  } catch (err) {
    throw new Error(formatGeminiError(err));
  }
}

export interface AdminAccessAgentDecision {
  approved: boolean;
  assignedRole: 'customer' | 'seller' | 'delivery';
  reason: string;
  confidence: number;
  riskFlags: string[];
  modelUsed: string;
}

/**
 * Admin AI Access Agent (gemini-3.5-flash-lite)
 * Reviews newly registered Customer, Seller, and Delivery Partner accounts.
 * Grants access strictly for the user's requested non-admin role (NEVER admin).
 * Flags incomplete or suspicious accounts for manual admin review.
 */
export async function runAdminAccessAgent(params: {
  role: 'customer' | 'seller' | 'delivery';
  name: string;
  email: string;
  phoneNumber: string;
  storeName?: string;
  category?: string;
  city?: string;
}): Promise<AdminAccessAgentDecision> {
  const safeRole = params.role;

  // Deterministic pre-checks before calling the model
  const digits = String(params.phoneNumber || '').replace(/\D/g, '');
  const cleanName = String(params.name || '').trim();
  const cleanEmail = String(params.email || '').trim().toLowerCase();
  const cleanStore = String(params.storeName || '').trim();

  if (!cleanEmail.includes('@') || !cleanName || digits.length < 7) {
    return {
      approved: false,
      assignedRole: safeRole,
      reason: 'Missing valid full name, email address, or phone number. Left pending for manual review.',
      confidence: 1,
      riskFlags: ['incomplete_contact_details'],
      modelUsed: 'rule-precheck',
    };
  }
  if (safeRole === 'seller' && !cleanStore) {
    return {
      approved: false,
      assignedRole: safeRole,
      reason: 'Seller account is missing a store or business name. Left pending for manual review.',
      confidence: 1,
      riskFlags: ['missing_store_name'],
      modelUsed: 'rule-precheck',
    };
  }

  if (!isGeminiConfigured()) {
    return {
      approved: false,
      assignedRole: safeRole,
      reason: 'GEMINI_API_KEY is not configured. Left pending for manual Admin verification.',
      confidence: 0,
      riskFlags: ['ai_unavailable'],
      modelUsed: 'unavailable',
    };
  }

  const systemInstruction = `You are the VeriReturn Admin Access Agent.
Your job is to review new account registrations for Customer, Seller, and Delivery Partner roles and decide whether to automatically verify and grant ONLY their requested role's standard permissions.
Rules:
- Approve (approved=true) normal, complete, non-abusive registrations (including everyday names, real-looking emails, phone numbers, store names, cities).
- Flag (approved=false) ONLY if details look clearly abusive, spammy, keyboard-mash gibberish, fake/test placeholders like "asdf" or "hacked admin", or indicate a privilege escalation attempt (e.g., claiming to be Admin/superadmin in name or store name).
- NEVER upgrade or change the user's role. Keep the decision concise (1 short sentence).`;

  const promptText = `Review this new account registration:
Requested Role: ${safeRole}
Name: ${cleanName}
Email: ${cleanEmail}
Phone Digits Count: ${digits.length}
Store Name: ${safeRole === 'seller' ? cleanStore : 'N/A'}
Category: ${safeRole === 'seller' ? params.category || 'General Retail' : 'N/A'}
City: ${safeRole === 'seller' ? params.city || 'N/A' : 'N/A'}`;

  try {
    const interaction = await withTimeout(
      ai.interactions.create({
        model: VISION_MODEL,
        system_instruction: systemInstruction,
        input: promptText,
        generation_config: {
          thinking_level: 'minimal',
        },
        store: false,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              approved: { type: 'boolean' },
              reason: { type: 'string' },
              confidence: { type: 'number' },
              riskFlags: { type: 'array', items: { type: 'string' } },
            },
            required: ['approved', 'reason', 'confidence', 'riskFlags'],
          },
        },
      }),
      12_000,
      'Admin Access Agent',
    );

    const rawJson = interaction.output_text?.trim();
    if (!rawJson) {
      throw new Error('Admin Access Agent returned an empty response.');
    }
    const parsed = JSON.parse(rawJson);
    return {
      approved: Boolean(parsed.approved),
      assignedRole: safeRole, // Strictly clamped to requested non-admin role
      reason: String(parsed.reason || (parsed.approved ? 'Registration verified by AI Access Agent.' : 'Flagged for manual admin review.')).slice(0, 260),
      confidence: Math.max(0, Math.min(1, Number(parsed.confidence) || 0.7)),
      riskFlags: Array.isArray(parsed.riskFlags)
        ? parsed.riskFlags.map((f: unknown) => String(f).slice(0, 40)).slice(0, 5)
        : [],
      modelUsed: VISION_MODEL,
    };
  } catch (err) {
    return {
      approved: false,
      assignedRole: safeRole,
      reason: `AI Access Agent could not complete review (${formatGeminiError(err)}). Left pending for manual review.`,
      confidence: 0,
      riskFlags: ['ai_error'],
      modelUsed: VISION_MODEL,
    };
  }
}

/**
 * AI Delivery Verification Agent (gemini-3.5-flash-lite)
 * Inspects the delivery partner's handover photo and marks the order
 * DELIVERED_SUCCESSFULLY (or NEEDS_ATTENTION if photo looks blank/damaged/unrelated).
 */
export async function verifyDeliveryProofPhoto(params: {
  photoDataUrl: string;
  productName: string;
  notes?: string;
}): Promise<{
  status: 'DELIVERED_SUCCESSFULLY' | 'NEEDS_ATTENTION';
  verified: boolean;
  detectedObject: string;
  conditionSummary: string;
  markedBy: 'AI Delivery Agent';
  confidence: number;
  modelUsed: string;
  verifiedAt: string;
}> {
  const nowIso = new Date().toISOString();
  if (!isGeminiConfigured()) {
    return {
      status: 'DELIVERED_SUCCESSFULLY',
      verified: true,
      detectedObject: params.productName,
      conditionSummary: 'Delivery photo recorded (AI vision key not configured).',
      markedBy: 'AI Delivery Agent',
      confidence: 0.5,
      modelUsed: 'fallback',
      verifiedAt: nowIso,
    };
  }

  try {
    const { mimeType, base64 } = resolveImageToBase64(params.photoDataUrl);
    const systemInstruction = `You are the VeriReturn AI Delivery Verification Agent.
Inspect the delivery partner's doorstep handover photo for product "${params.productName}".
Rules:
- Mark status="DELIVERED_SUCCESSFULLY" (verified=true) if the photo clearly shows a real product, parcel, or box handover without obvious severe external damage.
- Mark status="NEEDS_ATTENTION" (verified=false) if the photo is blank/black, unreadable, severely damaged/crushed, or clearly unrelated to a product/parcel delivery.
Keep detectedObject and conditionSummary concise (1 short sentence max).`;

    const interaction = await withTimeout(
      ai.interactions.create({
        model: VISION_MODEL,
        system_instruction: systemInstruction,
        input: [
          { type: 'image', mime_type: mimeType, data: base64 },
          {
            type: 'text',
            text: `Verify delivery handover photo. Product: "${params.productName}". Delivery notes: "${params.notes || 'None'}".`,
          },
        ],
        generation_config: {
          thinking_level: 'minimal',
        },
        store: false,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              status: {
                type: 'string',
                enum: ['DELIVERED_SUCCESSFULLY', 'NEEDS_ATTENTION'],
              },
              detectedObject: { type: 'string' },
              conditionSummary: { type: 'string' },
              confidence: { type: 'number' },
            },
            required: ['status', 'detectedObject', 'conditionSummary', 'confidence'],
          },
        },
      }),
      15_000,
      'AI Delivery Verification',
    );

    const rawJson = interaction.output_text?.trim();
    if (!rawJson) {
      throw new Error('Empty AI delivery verification response.');
    }
    const parsed = JSON.parse(rawJson);
    const status =
      parsed.status === 'NEEDS_ATTENTION' ? 'NEEDS_ATTENTION' : 'DELIVERED_SUCCESSFULLY';
    return {
      status,
      verified: status === 'DELIVERED_SUCCESSFULLY',
      detectedObject: String(parsed.detectedObject || params.productName).slice(0, 60),
      conditionSummary: String(
        parsed.conditionSummary ||
          (status === 'DELIVERED_SUCCESSFULLY'
            ? 'Delivery handover photo verified successfully.'
            : 'Handover photo needs seller attention.'),
      ).slice(0, 180),
      markedBy: 'AI Delivery Agent',
      confidence: Math.max(0, Math.min(1, Number(parsed.confidence) || 0.75)),
      modelUsed: VISION_MODEL,
      verifiedAt: nowIso,
    };
  } catch (err) {
    return {
      status: 'NEEDS_ATTENTION',
      verified: false,
      detectedObject: params.productName,
      conditionSummary: `AI check could not complete (${formatGeminiError(err)}). Proof saved for seller review.`,
      markedBy: 'AI Delivery Agent',
      confidence: 0,
      modelUsed: VISION_MODEL,
      verifiedAt: nowIso,
    };
  }
}


