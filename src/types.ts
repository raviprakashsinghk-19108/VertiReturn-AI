export type UserRole = 'customer' | 'seller' | 'delivery' | 'admin';
export type VerificationStatus = 'pending' | 'verified' | 'rejected' | 'suspended';
export type Permission =
  | 'orders:create'
  | 'media:upload'
  | 'live_cam:use'
  | 'returns:submit'
  | 'bills:manage'
  | 'returns:resolve'
  | 'delivery:upload'
  | 'proofs:view'
  | 'broker:view'
  | 'users:verify'
  | 'users:authorize'
  | 'users:suspend';

export type DamageType = 'internal' | 'external';
export type RoleView = 'dashboard' | 'broker';

export interface AuthUser {
  id: string;
  role: UserRole;
  name: string;
  email: string;
  phoneNumber: string;
  verificationStatus: VerificationStatus;
  authorized: boolean;
  permissions: Permission[];
  verifiedAt?: string;
  verifiedBy?: string;
  verificationNote?: string;
  customerId?: string;
  sellerId?: string;
  storeName?: string;
  category?: string;
  city?: string;
  createdAt: string;
}

export interface AuthAuditLog {
  id: string;
  targetUserId: string;
  targetEmail: string;
  actorUserId: string;
  actorEmail: string;
  action:
    | 'admin_claimed'
    | 'user_registered'
    | 'verified'
    | 'rejected'
    | 'suspended'
    | 'authorization_updated'
    | 'ai_agent_verified'
    | 'ai_agent_flagged';
  details: string;
  createdAt: string;
}

export interface AdminAgentSettings {
  autoApproveEnabled: boolean;
  updatedBy: string;
  updatedAt: string;
}

export interface Seller {
  id: string;
  ownerUserId: string;
  name: string;
  category: string;
  city: string;
  agentName: string;
  contactEmail: string;
  phoneNumber: string;
  createdAt: string;
}

export interface CustomerOrder {
  id: string;
  billId: string;
  orderId: string;
  customerId: string;
  customerUserId?: string;
  customerName: string;
  phoneNumber: string;
  email: string;
  productName: string;
  productCategory: string;
  productDetails: string;
  sellerId: string | null;
  orderValueInr: number;
  listedBy: 'customer' | 'delivery' | 'seller';
  deliveredAt: string;
}

export interface DeliveryAiVerification {
  status: 'DELIVERED_SUCCESSFULLY' | 'NEEDS_ATTENTION';
  verified: boolean;
  detectedObject: string;
  conditionSummary: string;
  markedBy: 'AI Delivery Agent';
  confidence: number;
  modelUsed: string;
  verifiedAt: string;
}

export interface DeliveryProof {
  id: string;
  orderId: string;
  billId?: string;
  customerId: string;
  customerUserId?: string;
  customerName: string;
  phoneNumber: string;
  email: string;
  sellerId: string;
  sellerName?: string;
  deliveryUserId: string;
  productName: string;
  photoDataUrl: string;
  photo2DataUrl?: string;
  deliveryVideoId?: string;
  deliveryVideoUrl?: string;
  deliveryAgentName: string;
  notes: string;
  aiDeliveryStatus?: DeliveryAiVerification;
  deliveredAt: string;
  expiresAt: string; // Exactly deliveredAt + 7 days
}

export interface LiveDetectionBox {
  label: string;
  kind: 'product' | 'damage' | 'other';
  condition: string;
  confidence: number;
  box_2d: [number, number, number, number]; // [ymin, xmin, ymax, xmax] normalized 0..1000
}

export interface LiveScanResult {
  hasPhysicalDamage: boolean;
  damageSummary: string;
  detectedObject: string;
  damageLocation: string;
  severity: 'none' | 'minor' | 'moderate' | 'severe';
  matchesClaimedProduct: boolean;
  detections: LiveDetectionBox[];
  latencyMs: number;
  modelUsed: string;
  scannedAt: string;
}

export interface VisionDetectionResult {
  detectedObject: string;
  itemCategory: string;
  hasPhysicalDamage: boolean;
  damageSummary: string;
  damageLocation: string;
  severity: 'none' | 'minor' | 'moderate' | 'severe';
  visibleConditionDetails: string[];
  matchesClaimedProduct: boolean;
  confidence: number;
  detections?: LiveDetectionBox[];
  modelUsed: string;
  analyzedAt: string;
}

export interface CustomerTriageResult {
  issueType: 'physical_damage' | 'internal_or_software_damage';
  routeAction: 'PROCEED_RETURN_REQUEST' | 'HUMAN_MANUAL_ATTENTION_NEEDED';
  humanAttentionNeeded: boolean;
  summary: string;
  generatedIssueTitle: string;
  recommendedNextStep: string;
  processedAt: string;
}

export interface AgentCheckReport {
  agentName: 'Agent CHECK';
  matched: boolean;
  matchedSellerId: string | null;
  matchedSellerName: string | null;
  matchedBillId: string | null;
  matchedOrderId: string | null;
  indexStrategy: 'O(1) composite hash index';
  lookupDurationMs: number;
  totalSellersIndexed: number;
  totalBillsIndexed: number;
  fieldChecks: {
    phoneMatched: boolean;
    emailMatched: boolean;
    orderIdMatched: boolean;
    productNameMatched: boolean;
  };
  verdictSummary: string;
  checkedAt: string;
}

export interface BrokerSellerQuery {
  sellerId: string;
  sellerName: string;
  agentName: string;
  matched: boolean;
  matchedBillId?: string | null;
  matchedOrderId: string | null;
  reason: string;
  queriedAt: string;
}

export type SellerDecision =
  | 'PHYSICAL_DAMAGE_VERIFIED'
  | 'HUMAN_REVIEW_INTERNAL_OR_SOFTWARE'
  | 'PRODUCT_MISMATCH'
  | 'NO_DAMAGE_FOUND';

export interface SellerReviewResult {
  decision: SellerDecision;
  headline: string;
  detailedReportForSeller: string;
  comparisonWithDeliveryProof: string;
  hadDeliveryProof: boolean;
  deliveryProofId: string | null;
  physicalDamageDetails: string;
  recommendedResolution: string;
  confidence: number;
  reviewedAt: string;
}

export type ReturnStatus =
  | 'routed_to_seller'
  | 'human_review_required'
  | 'approved_return'
  | 'rejected_mismatch'
  | 'rejected_no_damage'
  | 'unmatched_seller'
  | 'resolved_by_seller';

export interface ReturnRequest {
  id: string;
  orderId: string;
  customerId: string;
  customerUserId: string;
  customerName: string;
  phoneNumber: string;
  email: string;
  productName: string;
  productCategory: string;
  claimedDamageType: DamageType;
  customerNote: string;
  uploadedImageDataUrl: string;
  uploadedVideoId: string;
  uploadedVideoUrl: string;
  liveCamVerified: boolean;
  liveCamScanCount: number;
  returnPhotoDataUrl: string; // Locked live camera snapshot
  visionDetection: VisionDetectionResult;
  customerTriage: CustomerTriageResult;
  brokerValidationPassed: boolean;
  brokerMissingFields: string[];
  agentCheck?: AgentCheckReport;
  brokerQueries: BrokerSellerQuery[];
  matchedSellerId: string | null;
  matchedSellerName: string | null;
  matchedBillId?: string | null;
  deliveryProofSnapshot: {
    id: string;
    photoDataUrl: string;
    deliveredAt: string;
    expiresAt: string;
    deliveryAgentName: string;
  } | null;
  sellerReview: SellerReviewResult | null;
  status: ReturnStatus;
  sellerOverrideNote?: string;
  sellerOverrideAction?: string;
  createdAt: string;
  updatedAt: string;
}

export interface VaultExpiryLog {
  id: string;
  proofId: string;
  orderId: string;
  sellerId: string;
  customerId: string;
  productName: string;
  reason: string;
  deletedAt: string;
}

export interface AppBootstrapState {
  user: AuthUser;
  sellers: Array<{
    id: string;
    name: string;
    category: string;
    city: string;
    agentName: string;
    indexedOrdersCount?: number;
    routedReturnsCount?: number;
  }>;
  orders: CustomerOrder[];
  deliveryProofs: DeliveryProof[];
  returnRequests: ReturnRequest[];
  expiryLogs: VaultExpiryLog[];
  adminUsers?: AuthUser[];
  auditLogs?: AuthAuditLog[];
  adminAgentSettings?: AdminAgentSettings;
  serverTime: string;
  geminiConfigured: boolean;
  liveModel: string;
  visionModel: string;
}
