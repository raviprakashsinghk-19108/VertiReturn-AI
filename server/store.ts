import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import type {
  AuthUser,
  AuthAuditLog,
  Permission,
  UserRole,
  VerificationStatus,
  Seller,
  CustomerOrder,
  DeliveryProof,
  ReturnRequest,
  VaultExpiryLog,
  AgentCheckReport,
} from '../src/types.ts';

export const DEFAULT_ROLE_PERMISSIONS: Record<UserRole, Permission[]> = {
  customer: ['orders:create', 'media:upload', 'live_cam:use', 'returns:submit', 'broker:view'],
  seller: ['bills:manage', 'returns:resolve', 'proofs:view', 'broker:view'],
  delivery: ['delivery:upload', 'proofs:view'],
  admin: ['users:verify', 'users:authorize', 'users:suspend', 'broker:view'],
};

export const ASSIGNABLE_USER_PERMISSIONS: Permission[] = [
  'orders:create',
  'media:upload',
  'live_cam:use',
  'returns:submit',
  'bills:manage',
  'returns:resolve',
  'delivery:upload',
  'proofs:view',
  'broker:view',
];

export const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface StoredUser extends AuthUser {
  passwordHash: string;
}

export interface StoredSession {
  token: string;
  userId: string;
  expiresAt: string;
}

export interface StoredVideo {
  id: string;
  filename: string;
  mimeType: string;
  ownerUserId: string;
  sizeBytes: number;
  createdAt: string;
}

export interface StoreSchema {
  users: StoredUser[];
  sessions: StoredSession[];
  sellers: Seller[];
  orders: CustomerOrder[];
  deliveryProofs: DeliveryProof[];
  returnRequests: ReturnRequest[];
  expiryLogs: VaultExpiryLog[];
  videos: StoredVideo[];
  auditLogs: AuthAuditLog[];
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
export const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
const STORE_PATH = path.join(DATA_DIR, 'verireturn_store.json');
const MEDIA_SIGN_SECRET =
  process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');

export function normalizePhone(phone: string): string {
  return String(phone || '').replace(/\D/g, '').slice(-10);
}

export function normalizeEmail(email: string): string {
  return String(email || '').trim().toLowerCase();
}

export function normalizeOrderId(orderId: string): string {
  return String(orderId || '').trim().toUpperCase();
}

export function normalizeProductName(name: string): string {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function makePrimaryKey(phone: string, email: string): string {
  return `${normalizePhone(phone)}::${normalizeEmail(email)}`;
}

export function makeBillFullKey(
  phone: string,
  email: string,
  orderId: string,
  productName: string,
): string {
  return `${normalizePhone(phone)}::${normalizeEmail(email)}::${normalizeOrderId(orderId)}::${normalizeProductName(productName)}`;
}

export function makeBillOrderKey(phone: string, email: string, orderId: string): string {
  return `${normalizePhone(phone)}::${normalizeEmail(email)}::${normalizeOrderId(orderId)}`;
}

export function generateBillId(sellerId?: string | null): string {
  const prefix = sellerId ? sellerId.replace(/[^a-zA-Z0-9]/g, '').slice(-4).toUpperCase() : 'BILL';
  const rand = crypto.randomInt(100000, 999999);
  return `BILL-${prefix}-${rand}`;
}

// -----------------------------------------------------------------------------
// O(1) In-Memory Composite Bill Index for Agent "CHECK"
// Designed for 10,000+ sellers x 1,000+ bills each: avoids scanning every
// seller linearly by resolving exact (phone, email, orderId, productName) in O(1).
// -----------------------------------------------------------------------------
const billByFullKey = new Map<string, CustomerOrder>();
const billByOrderKey = new Map<string, CustomerOrder>();
const billsByCustomerKey = new Map<string, CustomerOrder[]>();
let indexedCount = 0;

export function rebuildBillIndex(store: StoreSchema) {
  billByFullKey.clear();
  billByOrderKey.clear();
  billsByCustomerKey.clear();
  indexedCount = 0;

  for (const order of store.orders) {
    if (!order.sellerId) continue; // Only seller-owned bills enter Agent CHECK's seller index
    indexSingleSellerBill(order);
  }
}

export function indexSingleSellerBill(order: CustomerOrder) {
  if (!order.sellerId) return;
  const fullKey = makeBillFullKey(order.phoneNumber, order.email, order.orderId, order.productName);
  const orderKey = makeBillOrderKey(order.phoneNumber, order.email, order.orderId);
  const pk = makePrimaryKey(order.phoneNumber, order.email);

  billByFullKey.set(fullKey, order);
  billByOrderKey.set(orderKey, order);

  const list = billsByCustomerKey.get(pk) || [];
  const filtered = list.filter((x) => x.id !== order.id);
  filtered.push(order);
  billsByCustomerKey.set(pk, filtered);
  indexedCount = billByFullKey.size;
}

export function runAgentCheckLookup(params: {
  store: StoreSchema;
  phoneNumber: string;
  email: string;
  orderId: string;
  productName: string;
}): {
  matchedSeller: Seller | null;
  matchedBill: CustomerOrder | null;
  report: AgentCheckReport;
} {
  const start = performance.now();
  const { store, phoneNumber, email, orderId, productName } = params;

  const fullKey = makeBillFullKey(phoneNumber, email, orderId, productName);
  const orderKey = makeBillOrderKey(phoneNumber, email, orderId);
  const pk = makePrimaryKey(phoneNumber, email);

  // Step 1: O(1) exact 4-field lookup (Phone + Email + Order ID + Product Name)
  const exactBill = billByFullKey.get(fullKey) || null;
  if (exactBill && exactBill.sellerId) {
    const seller = store.sellers.find((s) => s.id === exactBill.sellerId) || null;
    if (seller) {
      const durationMs = Math.max(0.01, Number((performance.now() - start).toFixed(2)));
      return {
        matchedSeller: seller,
        matchedBill: exactBill,
        report: {
          agentName: 'Agent CHECK',
          matched: true,
          matchedSellerId: seller.id,
          matchedSellerName: seller.name,
          matchedBillId: exactBill.billId,
          matchedOrderId: exactBill.orderId,
          indexStrategy: 'O(1) composite hash index',
          lookupDurationMs: durationMs,
          totalSellersIndexed: store.sellers.length,
          totalBillsIndexed: indexedCount,
          fieldChecks: {
            phoneMatched: true,
            emailMatched: true,
            orderIdMatched: true,
            productNameMatched: true,
          },
          verdictSummary: `Exact 4-field match confirmed in ${durationMs}ms! Bill ${exactBill.billId} belongs exclusively to ${seller.name}. Request routed ONLY to this seller.`,
          checkedAt: new Date().toISOString(),
        },
      };
    }
  }

  // Step 2: Check O(1) 3-field match (Phone + Email + Order ID) for clear diagnostic feedback
  const orderOnlyBill = billByOrderKey.get(orderKey) || null;
  if (orderOnlyBill && orderOnlyBill.sellerId) {
    const seller = store.sellers.find((s) => s.id === orderOnlyBill.sellerId) || null;
    const productNorm = normalizeProductName(productName);
    const billProdNorm = normalizeProductName(orderOnlyBill.productName);
    const partialProdMatch =
      productNorm.length > 2 &&
      billProdNorm.length > 2 &&
      (billProdNorm.includes(productNorm) || productNorm.includes(billProdNorm));

    if (seller && partialProdMatch) {
      const durationMs = Math.max(0.01, Number((performance.now() - start).toFixed(2)));
      return {
        matchedSeller: seller,
        matchedBill: orderOnlyBill,
        report: {
          agentName: 'Agent CHECK',
          matched: true,
          matchedSellerId: seller.id,
          matchedSellerName: seller.name,
          matchedBillId: orderOnlyBill.billId,
          matchedOrderId: orderOnlyBill.orderId,
          indexStrategy: 'O(1) composite hash index',
          lookupDurationMs: durationMs,
          totalSellersIndexed: store.sellers.length,
          totalBillsIndexed: indexedCount,
          fieldChecks: {
            phoneMatched: true,
            emailMatched: true,
            orderIdMatched: true,
            productNameMatched: true,
          },
          verdictSummary: `Confirmed in ${durationMs}ms against bill ${orderOnlyBill.billId} (${orderOnlyBill.productName}) at ${seller.name}. Routed exclusively to this seller.`,
          checkedAt: new Date().toISOString(),
        },
      };
    }

    const durationMs = Math.max(0.01, Number((performance.now() - start).toFixed(2)));
    return {
      matchedSeller: null,
      matchedBill: null,
      report: {
        agentName: 'Agent CHECK',
        matched: false,
        matchedSellerId: null,
        matchedSellerName: null,
        matchedBillId: orderOnlyBill.billId,
        matchedOrderId: orderOnlyBill.orderId,
        indexStrategy: 'O(1) composite hash index',
        lookupDurationMs: durationMs,
        totalSellersIndexed: store.sellers.length,
        totalBillsIndexed: indexedCount,
        fieldChecks: {
          phoneMatched: true,
          emailMatched: true,
          orderIdMatched: true,
          productNameMatched: false,
        },
        verdictSummary: `Order ${orderOnlyBill.orderId} (bill ${orderOnlyBill.billId}) was found, but product name "${productName}" did not match billed product "${orderOnlyBill.productName}". Return held.`,
        checkedAt: new Date().toISOString(),
      },
    };
  }

  // Step 3: Check if customer phone+email exists under any bill
  const customerBills = billsByCustomerKey.get(pk) || [];
  const durationMs = Math.max(0.01, Number((performance.now() - start).toFixed(2)));
  return {
    matchedSeller: null,
    matchedBill: null,
    report: {
      agentName: 'Agent CHECK',
      matched: false,
      matchedSellerId: null,
      matchedSellerName: null,
      matchedBillId: null,
      matchedOrderId: null,
      indexStrategy: 'O(1) composite hash index',
      lookupDurationMs: durationMs,
      totalSellersIndexed: store.sellers.length,
      totalBillsIndexed: indexedCount,
      fieldChecks: {
        phoneMatched: customerBills.length > 0,
        emailMatched: customerBills.length > 0,
        orderIdMatched: false,
        productNameMatched: false,
      },
      verdictSummary:
        customerBills.length > 0
          ? `Customer phone + email matched ${customerBills.length} bill(s), but none matched Order ID "${orderId}" and Product "${productName}". Request NOT routed to any seller.`
          : `No seller bill matched Phone + Email + Order ID + Product Name across ${store.sellers.length} sellers (${indexedCount} indexed bills).`,
      checkedAt: new Date().toISOString(),
    },
  };
}

// Secure password hashing using Node crypto.scryptSync with random salt
export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const keyBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

export function sanitizeUser(user: StoredUser): AuthUser {
  const { passwordHash: _ignored, ...safe } = user;
  return safe;
}

export function signMediaToken(videoId: string): string {
  return crypto.createHmac('sha256', MEDIA_SIGN_SECRET).update(videoId).digest('hex').slice(0, 32);
}

export function verifyMediaToken(videoId: string, sig: string): boolean {
  if (!sig || typeof sig !== 'string') return false;
  const expected = signMediaToken(videoId);
  const a = Buffer.from(expected, 'utf-8');
  const b = Buffer.from(sig, 'utf-8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function buildVideoUrl(videoId: string): string {
  return `/api/media/${encodeURIComponent(videoId)}?sig=${encodeURIComponent(signMediaToken(videoId))}`;
}

export function safeSecretEqual(provided: string, expected: string): boolean {
  const a = crypto.createHash('sha256').update(String(provided || '')).digest();
  const b = crypto.createHash('sha256').update(String(expected || '')).digest();
  return crypto.timingSafeEqual(a, b);
}

export function normalizeStoredUser(user: StoredUser): StoredUser {
  const status: VerificationStatus =
    user.verificationStatus === 'verified' ||
    user.verificationStatus === 'rejected' ||
    user.verificationStatus === 'suspended' ||
    user.verificationStatus === 'pending'
      ? user.verificationStatus
      : 'pending';
  return {
    ...user,
    verificationStatus: status,
    authorized: status === 'verified' && user.authorized === true,
    permissions: Array.isArray(user.permissions) ? user.permissions : [],
  };
}

export function addAuditLog(
  store: StoreSchema,
  entry: Omit<AuthAuditLog, 'id' | 'createdAt'>,
) {
  store.auditLogs.unshift({
    id: `aud_${crypto.randomUUID().slice(0, 8)}`,
    ...entry,
    createdAt: new Date().toISOString(),
  });
  if (store.auditLogs.length > 200) {
    store.auditLogs = store.auditLogs.slice(0, 200);
  }
}

export function ensureSellerProfileForUser(store: StoreSchema, user: StoredUser): Seller {
  if (user.sellerId) {
    const existing = store.sellers.find((s) => s.id === user.sellerId);
    if (existing) return existing;
  }
  const byOwner = store.sellers.find((s) => s.ownerUserId === user.id);
  if (byOwner) {
    user.sellerId = byOwner.id;
    return byOwner;
  }
  const cleanStoreName = String(user.storeName || user.name).trim();
  const sellerId = user.sellerId || `sel_${crypto.randomUUID().slice(0, 8)}`;
  const seller: Seller = {
    id: sellerId,
    ownerUserId: user.id,
    name: cleanStoreName,
    category: String(user.category || 'General Retail').trim(),
    city: String(user.city || 'India').trim(),
    agentName: `${cleanStoreName} Review Agent`,
    contactEmail: normalizeEmail(user.email),
    phoneNumber: String(user.phoneNumber || '').trim(),
    createdAt: new Date().toISOString(),
  };
  store.sellers.push(seller);
  user.sellerId = sellerId;
  return seller;
}

function createEmptyStore(): StoreSchema {
  return {
    users: [],
    sessions: [],
    sellers: [],
    orders: [],
    deliveryProofs: [],
    returnRequests: [],
    expiryLogs: [],
    videos: [],
    auditLogs: [],
  };
}

let cachedStore: StoreSchema | null = null;

function ensureDirs() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(UPLOADS_DIR)) {
    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  }
}

export function loadStore(): StoreSchema {
  if (cachedStore) {
    purgeExpiredDeliveryProofs(cachedStore);
    purgeExpiredSessions(cachedStore);
    return cachedStore;
  }

  ensureDirs();
  if (fs.existsSync(STORE_PATH)) {
    try {
      const raw = fs.readFileSync(STORE_PATH, 'utf-8');
      const parsed = JSON.parse(raw) as Partial<StoreSchema>;
      if (parsed && Array.isArray(parsed.users) && Array.isArray(parsed.sellers)) {
        cachedStore = {
          users: (parsed.users || []).map(normalizeStoredUser),
          sessions: parsed.sessions || [],
          sellers: parsed.sellers || [],
          orders: parsed.orders || [],
          deliveryProofs: parsed.deliveryProofs || [],
          returnRequests: parsed.returnRequests || [],
          expiryLogs: parsed.expiryLogs || [],
          videos: parsed.videos || [],
          auditLogs: parsed.auditLogs || [],
        };
        purgeExpiredDeliveryProofs(cachedStore);
        purgeExpiredSessions(cachedStore);
        rebuildBillIndex(cachedStore);
        return cachedStore;
      }
    } catch {
      // Fall through to clean store
    }
  }

  cachedStore = createEmptyStore();
  rebuildBillIndex(cachedStore);
  saveStore(cachedStore);
  return cachedStore;
}

export function saveStore(store: StoreSchema) {
  ensureDirs();
  cachedStore = store;
  const tmpPath = `${STORE_PATH}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(store, null, 2), 'utf-8');
  fs.renameSync(tmpPath, STORE_PATH);
}

export function createSession(store: StoreSchema, userId: string): string {
  const token = crypto.randomBytes(32).toString('hex');
  store.sessions.push({
    token,
    userId,
    expiresAt: new Date(Date.now() + SESSION_TTL_MS).toISOString(),
  });
  saveStore(store);
  return token;
}

export function getUserBySessionToken(token: string | null | undefined): StoredUser | null {
  if (!token || typeof token !== 'string') return null;
  const store = loadStore();
  const session = store.sessions.find((s) => s.token === token);
  if (!session) return null;
  if (new Date(session.expiresAt).getTime() <= Date.now()) {
    store.sessions = store.sessions.filter((s) => s.token !== token);
    saveStore(store);
    return null;
  }
  return store.users.find((u) => u.id === session.userId) || null;
}

export function removeSession(token: string) {
  const store = loadStore();
  const before = store.sessions.length;
  store.sessions = store.sessions.filter((s) => s.token !== token);
  if (store.sessions.length !== before) {
    saveStore(store);
  }
}

export function purgeExpiredSessions(store: StoreSchema) {
  const now = Date.now();
  const active = store.sessions.filter((s) => new Date(s.expiresAt).getTime() > now);
  if (active.length !== store.sessions.length) {
    store.sessions = active;
    saveStore(store);
  }
}

export function registerAccount(params: {
  role: Exclude<UserRole, 'admin'>;
  name: string;
  email: string;
  phoneNumber: string;
  password: string;
  storeName?: string;
  category?: string;
  city?: string;
}): { user: StoredUser; token: string } {
  const store = loadStore();
  const cleanEmail = normalizeEmail(params.email);
  const cleanPhone = String(params.phoneNumber || '').trim();
  const cleanName = String(params.name || '').trim();

  const existing = store.users.find((u) => normalizeEmail(u.email) === cleanEmail);
  if (existing) {
    throw new Error('An account with this email already exists.');
  }

  const userId = `usr_${crypto.randomUUID().slice(0, 8)}`;
  const nowIso = new Date().toISOString();
  const customerId =
    params.role === 'customer' ? `CUST-${Math.floor(1000 + Math.random() * 8999)}` : undefined;

  // All new non-admin accounts start strictly PENDING & UNAUTHORIZED.
  // Authorization and role permissions are only granted after Admin verification.
  const newUser: StoredUser = {
    id: userId,
    role: params.role,
    name: cleanName,
    email: cleanEmail,
    phoneNumber: cleanPhone,
    verificationStatus: 'pending',
    authorized: false,
    permissions: [],
    customerId,
    storeName: params.role === 'seller' ? String(params.storeName || cleanName).trim() : undefined,
    category: params.role === 'seller' ? String(params.category || 'General Retail').trim() : undefined,
    city: params.role === 'seller' ? String(params.city || 'India').trim() : undefined,
    passwordHash: hashPassword(params.password),
    createdAt: nowIso,
  };

  store.users.push(newUser);
  addAuditLog(store, {
    targetUserId: newUser.id,
    targetEmail: newUser.email,
    actorUserId: newUser.id,
    actorEmail: newUser.email,
    action: 'user_registered',
    details: `Registered as ${newUser.role}. Verification pending before authorization.`,
  });
  const token = createSession(store, userId);
  return { user: newUser, token };
}

export function claimAdminAccount(params: {
  name: string;
  email: string;
  password: string;
}): { user: StoredUser; token: string } {
  const store = loadStore();
  const existingAdmin = store.users.find((u) => u.role === 'admin');
  if (existingAdmin) {
    throw new Error('Admin account has already been claimed. Please sign in.');
  }

  const cleanEmail = normalizeEmail(params.email);
  const existingEmail = store.users.find((u) => normalizeEmail(u.email) === cleanEmail);
  if (existingEmail) {
    throw new Error('An account with this email already exists.');
  }

  const nowIso = new Date().toISOString();
  const adminUser: StoredUser = {
    id: `adm_${crypto.randomUUID().slice(0, 8)}`,
    role: 'admin',
    name: String(params.name || 'Administrator').trim(),
    email: cleanEmail,
    phoneNumber: '',
    verificationStatus: 'verified',
    authorized: true,
    permissions: [...DEFAULT_ROLE_PERMISSIONS.admin],
    verifiedAt: nowIso,
    verifiedBy: 'system-first-run-claim',
    verificationNote: 'Initial administrator claimed via first-run setup.',
    passwordHash: hashPassword(params.password),
    createdAt: nowIso,
  };

  store.users.push(adminUser);
  addAuditLog(store, {
    targetUserId: adminUser.id,
    targetEmail: adminUser.email,
    actorUserId: adminUser.id,
    actorEmail: adminUser.email,
    action: 'admin_claimed',
    details: 'Initial admin account created and authorized.',
  });
  const token = createSession(store, adminUser.id);
  return { user: adminUser, token };
}

/**
 * Deletes any delivery proof record older than 7 days (expiresAt <= now).
 */
export function purgeExpiredDeliveryProofs(store: StoreSchema): VaultExpiryLog[] {
  const now = Date.now();
  const kept: DeliveryProof[] = [];
  const purged: VaultExpiryLog[] = [];

  for (const proof of store.deliveryProofs) {
    const expiryMs = new Date(proof.expiresAt).getTime();
    if (Number.isFinite(expiryMs) && expiryMs <= now) {
      purged.push({
        id: `exp_${crypto.randomUUID().slice(0, 8)}`,
        proofId: proof.id,
        orderId: proof.orderId,
        sellerId: proof.sellerId,
        customerId: proof.customerId,
        productName: proof.productName,
        reason: 'Auto-deleted after 7-day return policy window expired.',
        deletedAt: new Date(now).toISOString(),
      });
    } else {
      kept.push(proof);
    }
  }

  if (purged.length > 0) {
    store.deliveryProofs = kept;
    store.expiryLogs = [...purged, ...store.expiryLogs].slice(0, 100);
    saveStore(store);
  }

  return purged;
}
