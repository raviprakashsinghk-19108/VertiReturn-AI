import crypto from 'crypto';
import { and, count, desc, eq, isNotNull, lte, or } from 'drizzle-orm';
import { db } from './index.ts';
import {
  adminAgentSettings,
  auditLogs,
  deliveryProofs,
  expiryLogs,
  orders,
  returnRequests,
  sellers,
  sessions,
  users,
  videos,
} from './schema.ts';
import type {
  AdminAgentSettings,
  AgentCheckReport,
  AuthAuditLog,
  AuthUser,
  CustomerOrder,
  DeliveryProof,
  Permission,
  ReturnRequest,
  ReturnStatus,
  Seller,
  UserRole,
  VaultExpiryLog,
  VerificationStatus,
} from '../types.ts';
import {
  DEFAULT_ROLE_PERMISSIONS,
  generateBillId,
  hashPassword,
  makePrimaryKey,
  normalizeEmail,
  normalizeOrderId,
  normalizePhone,
  normalizeProductName,
} from '../../server/store.ts';

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface StoredUserRecord extends AuthUser {
  uid: string;
  passwordHash: string;
}

export interface StoredVideoRecord {
  id: string;
  filename: string;
  mimeType: string;
  ownerUserId: string;
  sizeBytes: number;
  createdAt: string;
}

function wrapDbError(context: string, error: unknown): never {
  console.error(`Database operation failed [${context}]:`, error);
  throw new Error('Database query failed. Please try again later.', { cause: error });
}

function mapUserRow(row: typeof users.$inferSelect): StoredUserRecord {
  const status: VerificationStatus =
    row.verificationStatus === 'verified' ||
    row.verificationStatus === 'rejected' ||
    row.verificationStatus === 'suspended' ||
    row.verificationStatus === 'pending'
      ? row.verificationStatus
      : 'pending';
  return {
    id: row.id,
    uid: row.uid,
    role: (row.role as UserRole) || 'customer',
    name: row.name,
    email: row.email,
    phoneNumber: row.phoneNumber,
    verificationStatus: status,
    authorized: status === 'verified' && row.authorized === true,
    permissions: Array.isArray(row.permissions) ? row.permissions : [],
    verifiedAt: row.verifiedAt ? row.verifiedAt.toISOString() : undefined,
    verifiedBy: row.verifiedBy || undefined,
    verificationNote: row.verificationNote || undefined,
    customerId: row.customerId || undefined,
    sellerId: row.sellerId || undefined,
    storeName: row.storeName || undefined,
    category: row.category || undefined,
    city: row.city || undefined,
    passwordHash: row.passwordHash,
    createdAt: row.createdAt.toISOString(),
  };
}

export function sanitizeStoredUser(user: StoredUserRecord): AuthUser {
  const { passwordHash: _pw, uid: _uid, ...safe } = user;
  return safe;
}

function mapSellerRow(row: typeof sellers.$inferSelect): Seller {
  return {
    id: row.id,
    ownerUserId: row.ownerUserId,
    name: row.name,
    category: row.category,
    city: row.city,
    agentName: row.agentName,
    contactEmail: row.contactEmail,
    phoneNumber: row.phoneNumber,
    createdAt: row.createdAt.toISOString(),
  };
}

function mapOrderRow(row: typeof orders.$inferSelect): CustomerOrder {
  return {
    id: row.id,
    billId: row.billId,
    orderId: row.orderId,
    customerId: row.customerId,
    customerUserId: row.customerUserId || undefined,
    customerName: row.customerName,
    phoneNumber: row.phoneNumber,
    email: row.email,
    productName: row.productName,
    productCategory: row.productCategory,
    productDetails: row.productDetails,
    sellerId: row.sellerId,
    orderValueInr: row.orderValueInr,
    listedBy: row.listedBy as CustomerOrder['listedBy'],
    deliveredAt: row.deliveredAt.toISOString(),
  };
}

function mapProofRow(row: typeof deliveryProofs.$inferSelect): DeliveryProof {
  return {
    id: row.id,
    orderId: row.orderId,
    billId: row.billId || undefined,
    customerId: row.customerId,
    customerUserId: row.customerUserId || undefined,
    customerName: row.customerName,
    phoneNumber: row.phoneNumber,
    email: row.email,
    sellerId: row.sellerId,
    sellerName: row.sellerName || undefined,
    deliveryUserId: row.deliveryUserId,
    productName: row.productName,
    photoDataUrl: row.photoDataUrl,
    photo2DataUrl: row.photo2DataUrl || undefined,
    deliveryVideoId: row.deliveryVideoId || undefined,
    deliveryVideoUrl: row.deliveryVideoUrl || undefined,
    deliveryAgentName: row.deliveryAgentName,
    notes: row.notes,
    aiDeliveryStatus: row.aiDeliveryStatus || undefined,
    deliveredAt: row.deliveredAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
  };
}

function mapReturnRow(row: typeof returnRequests.$inferSelect): ReturnRequest {
  return {
    id: row.id,
    orderId: row.orderId,
    customerId: row.customerId,
    customerUserId: row.customerUserId,
    customerName: row.customerName,
    phoneNumber: row.phoneNumber,
    email: row.email,
    productName: row.productName,
    productCategory: row.productCategory,
    claimedDamageType: row.claimedDamageType as ReturnRequest['claimedDamageType'],
    customerNote: row.customerNote,
    uploadedImageDataUrl: row.uploadedImageDataUrl,
    uploadedVideoId: row.uploadedVideoId,
    uploadedVideoUrl: row.uploadedVideoUrl,
    liveCamVerified: row.liveCamVerified,
    liveCamScanCount: row.liveCamScanCount,
    returnPhotoDataUrl: row.returnPhotoDataUrl,
    visionDetection: row.visionDetection,
    customerTriage: row.customerTriage,
    brokerValidationPassed: row.brokerValidationPassed,
    brokerMissingFields: row.brokerMissingFields,
    agentCheck: row.agentCheck || undefined,
    brokerQueries: row.brokerQueries,
    matchedSellerId: row.matchedSellerId,
    matchedSellerName: row.matchedSellerName,
    matchedBillId: row.matchedBillId || undefined,
    deliveryProofSnapshot: row.deliveryProofSnapshot || null,
    sellerReview: row.sellerReview || null,
    status: row.status as ReturnStatus,
    sellerOverrideNote: row.sellerOverrideNote || undefined,
    sellerOverrideAction: row.sellerOverrideAction || undefined,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function mapExpiryRow(row: typeof expiryLogs.$inferSelect): VaultExpiryLog {
  return {
    id: row.id,
    proofId: row.proofId,
    orderId: row.orderId,
    sellerId: row.sellerId,
    customerId: row.customerId,
    productName: row.productName,
    reason: row.reason,
    deletedAt: row.deletedAt.toISOString(),
  };
}

function mapAuditRow(row: typeof auditLogs.$inferSelect): AuthAuditLog {
  return {
    id: row.id,
    targetUserId: row.targetUserId,
    targetEmail: row.targetEmail,
    actorUserId: row.actorUserId,
    actorEmail: row.actorEmail,
    action: row.action as AuthAuditLog['action'],
    details: row.details,
    createdAt: row.createdAt.toISOString(),
  };
}

// ---------------------------------------------------------------------------
// AUDIT LOGS
// ---------------------------------------------------------------------------
export async function addAuditLog(entry: Omit<AuthAuditLog, 'id' | 'createdAt'>): Promise<void> {
  try {
    await db.insert(auditLogs).values({
      id: `aud_${crypto.randomUUID().slice(0, 8)}`,
      targetUserId: entry.targetUserId,
      targetEmail: entry.targetEmail,
      actorUserId: entry.actorUserId,
      actorEmail: entry.actorEmail,
      action: entry.action,
      details: entry.details,
    });
  } catch (error) {
    wrapDbError('addAuditLog', error);
  }
}

export async function listAuditLogs(limit = 200): Promise<AuthAuditLog[]> {
  try {
    const rows = await db
      .select()
      .from(auditLogs)
      .orderBy(desc(auditLogs.createdAt))
      .limit(limit);
    return rows.map(mapAuditRow);
  } catch (error) {
    wrapDbError('listAuditLogs', error);
  }
}

// ---------------------------------------------------------------------------
// USERS & FIREBASE SYNC (Atomic Upsert)
// ---------------------------------------------------------------------------
export async function findUserById(id: string): Promise<StoredUserRecord | null> {
  try {
    const [row] = await db.select().from(users).where(eq(users.id, id)).limit(1);
    return row ? mapUserRow(row) : null;
  } catch (error) {
    wrapDbError('findUserById', error);
  }
}

export async function findUserByEmail(email: string): Promise<StoredUserRecord | null> {
  try {
    const cleanEmail = normalizeEmail(email);
    const [row] = await db.select().from(users).where(eq(users.email, cleanEmail)).limit(1);
    return row ? mapUserRow(row) : null;
  } catch (error) {
    wrapDbError('findUserByEmail', error);
  }
}

export async function findUserByUid(uid: string): Promise<StoredUserRecord | null> {
  try {
    const [row] = await db.select().from(users).where(eq(users.uid, uid)).limit(1);
    return row ? mapUserRow(row) : null;
  } catch (error) {
    wrapDbError('findUserByUid', error);
  }
}

export async function listAllUsers(): Promise<StoredUserRecord[]> {
  try {
    const rows = await db.select().from(users).orderBy(desc(users.createdAt));
    return rows.map(mapUserRow);
  } catch (error) {
    wrapDbError('listAllUsers', error);
  }
}

export async function hasClaimedAdmin(): Promise<boolean> {
  try {
    const rows = await db.select().from(users).where(eq(users.role, 'admin'));
    return rows.some((r) => Boolean(r.passwordHash));
  } catch (error) {
    wrapDbError('hasClaimedAdmin', error);
  }
}

export async function ensureEnvAdminUser(): Promise<StoredUserRecord> {
  try {
    const existing = await db.select().from(users).where(eq(users.role, 'admin')).limit(1);
    if (existing[0]) return mapUserRow(existing[0]);

    const adminId = `adm_${crypto.randomUUID().slice(0, 8)}`;
    const now = new Date();
    const [created] = await db
      .insert(users)
      .values({
        id: adminId,
        uid: `local:${adminId}`,
        role: 'admin',
        name: 'Administrator',
        email: 'admin@verireturn.local',
        phoneNumber: '',
        verificationStatus: 'verified',
        authorized: true,
        permissions: [...DEFAULT_ROLE_PERMISSIONS.admin],
        verifiedAt: now,
        verifiedBy: 'env-admin-passcode',
        verificationNote: 'Configured via server ADMIN_PASSCODE.',
        passwordHash: '',
        createdAt: now,
      })
      .onConflictDoNothing()
      .returning();

    if (created) return mapUserRow(created);
    const [retry] = await db.select().from(users).where(eq(users.role, 'admin')).limit(1);
    return mapUserRow(retry);
  } catch (error) {
    wrapDbError('ensureEnvAdminUser', error);
  }
}

export async function upsertFirebaseUser(params: {
  uid: string;
  email: string;
  name: string;
  role?: Exclude<UserRole, 'admin'>;
  phoneNumber?: string;
  storeName?: string;
  category?: string;
  city?: string;
}): Promise<{ user: StoredUserRecord; isNew: boolean }> {
  try {
    const cleanEmail = normalizeEmail(params.email);
    const cleanName = String(params.name || cleanEmail.split('@')[0] || 'User').trim();
    const cleanPhone = String(params.phoneNumber || '').trim();

    // Check if an account already exists with this UID
    const [existingByUid] = await db.select().from(users).where(eq(users.uid, params.uid)).limit(1);
    if (existingByUid) {
      const updatePatch: Partial<typeof users.$inferInsert> = {
        email: cleanEmail,
        name: cleanName || existingByUid.name,
      };
      // Only allow completing profile fields while still pending verification
      if (existingByUid.verificationStatus === 'pending') {
        if (cleanPhone) updatePatch.phoneNumber = cleanPhone;
        if (params.role) {
          updatePatch.role = params.role;
          if (params.role === 'customer' && !existingByUid.customerId) {
            updatePatch.customerId = `CUST-${crypto.randomInt(1000, 9999)}`;
          }
          if (params.role === 'seller') {
            if (params.storeName) updatePatch.storeName = params.storeName.trim();
            if (params.category) updatePatch.category = params.category.trim();
            if (params.city) updatePatch.city = params.city.trim();
          }
        }
      }
      const [updated] = await db
        .update(users)
        .set(updatePatch)
        .where(eq(users.uid, params.uid))
        .returning();
      return { user: mapUserRow(updated), isNew: false };
    }

    // Check if a password-registered account already owns this email — link its Firebase UID
    const [existingByEmail] = await db
      .select()
      .from(users)
      .where(eq(users.email, cleanEmail))
      .limit(1);
    if (existingByEmail) {
      const [linked] = await db
        .update(users)
        .set({ uid: params.uid })
        .where(eq(users.id, existingByEmail.id))
        .returning();
      return { user: mapUserRow(linked), isNew: false };
    }

    // Atomic upsert on users.uid — starts strictly PENDING & UNAUTHORIZED
    const newId = `usr_${crypto.randomUUID().slice(0, 8)}`;
    const role: Exclude<UserRole, 'admin'> = params.role || 'customer';
    const [inserted] = await db
      .insert(users)
      .values({
        id: newId,
        uid: params.uid,
        role,
        name: cleanName,
        email: cleanEmail,
        phoneNumber: cleanPhone,
        verificationStatus: 'pending',
        authorized: false,
        permissions: [],
        customerId: role === 'customer' ? `CUST-${crypto.randomInt(1000, 9999)}` : null,
        storeName: role === 'seller' ? String(params.storeName || cleanName).trim() : null,
        category: role === 'seller' ? String(params.category || 'General Retail').trim() : null,
        city: role === 'seller' ? String(params.city || 'India').trim() : null,
        passwordHash: '',
      })
      .onConflictDoUpdate({
        target: users.uid,
        set: { email: cleanEmail },
      })
      .returning();

    await addAuditLog({
      targetUserId: inserted.id,
      targetEmail: inserted.email,
      actorUserId: inserted.id,
      actorEmail: inserted.email,
      action: 'user_registered',
      details: `Signed in via Google as ${inserted.role}. Verification pending before authorization.`,
    });

    return { user: mapUserRow(inserted), isNew: true };
  } catch (error) {
    wrapDbError('upsertFirebaseUser', error);
  }
}

export async function registerLocalAccount(params: {
  role: Exclude<UserRole, 'admin'>;
  name: string;
  email: string;
  phoneNumber: string;
  password: string;
  storeName?: string;
  category?: string;
  city?: string;
}): Promise<{ user: StoredUserRecord; token: string }> {
  const cleanEmail = normalizeEmail(params.email);
  const existing = await findUserByEmail(cleanEmail);
  if (existing) {
    throw new Error('An account with this email already exists.');
  }

  try {
    const userId = `usr_${crypto.randomUUID().slice(0, 8)}`;
    const cleanName = String(params.name || '').trim();
    const [created] = await db
      .insert(users)
      .values({
        id: userId,
        uid: `local:${userId}`,
        role: params.role,
        name: cleanName,
        email: cleanEmail,
        phoneNumber: String(params.phoneNumber || '').trim(),
        verificationStatus: 'pending',
        authorized: false,
        permissions: [],
        customerId: params.role === 'customer' ? `CUST-${crypto.randomInt(1000, 9999)}` : null,
        storeName:
          params.role === 'seller' ? String(params.storeName || cleanName).trim() : null,
        category:
          params.role === 'seller' ? String(params.category || 'General Retail').trim() : null,
        city: params.role === 'seller' ? String(params.city || 'India').trim() : null,
        passwordHash: hashPassword(params.password),
      })
      .returning();

    await addAuditLog({
      targetUserId: created.id,
      targetEmail: created.email,
      actorUserId: created.id,
      actorEmail: created.email,
      action: 'user_registered',
      details: `Registered as ${created.role}. Verification pending before authorization.`,
    });

    const token = await createDbSession(created.id);
    return { user: mapUserRow(created), token };
  } catch (error) {
    wrapDbError('registerLocalAccount', error);
  }
}

export async function claimAdminAccount(params: {
  name: string;
  email: string;
  password: string;
}): Promise<{ user: StoredUserRecord; token: string }> {
  if (await hasClaimedAdmin()) {
    throw new Error('Admin account has already been claimed. Please sign in.');
  }
  const cleanEmail = normalizeEmail(params.email);
  if (await findUserByEmail(cleanEmail)) {
    throw new Error('An account with this email already exists.');
  }

  try {
    const adminId = `adm_${crypto.randomUUID().slice(0, 8)}`;
    const now = new Date();
    const [created] = await db
      .insert(users)
      .values({
        id: adminId,
        uid: `local:${adminId}`,
        role: 'admin',
        name: String(params.name || 'Administrator').trim(),
        email: cleanEmail,
        phoneNumber: '',
        verificationStatus: 'verified',
        authorized: true,
        permissions: [...DEFAULT_ROLE_PERMISSIONS.admin],
        verifiedAt: now,
        verifiedBy: 'system-first-run-claim',
        verificationNote: 'Initial administrator claimed via first-run setup.',
        passwordHash: hashPassword(params.password),
        createdAt: now,
      })
      .returning();

    await addAuditLog({
      targetUserId: created.id,
      targetEmail: created.email,
      actorUserId: created.id,
      actorEmail: created.email,
      action: 'admin_claimed',
      details: 'Initial admin account created and authorized.',
    });

    const token = await createDbSession(created.id);
    return { user: mapUserRow(created), token };
  } catch (error) {
    wrapDbError('claimAdminAccount', error);
  }
}

export async function updateUserRecord(
  id: string,
  patch: Partial<typeof users.$inferInsert>,
): Promise<StoredUserRecord | null> {
  try {
    const [updated] = await db.update(users).set(patch).where(eq(users.id, id)).returning();
    return updated ? mapUserRow(updated) : null;
  } catch (error) {
    wrapDbError('updateUserRecord', error);
  }
}

// ---------------------------------------------------------------------------
// SESSIONS (PostgreSQL-backed)
// ---------------------------------------------------------------------------
export async function createDbSession(userId: string): Promise<string> {
  try {
    const token = crypto.randomBytes(32).toString('hex');
    await db.insert(sessions).values({
      token,
      userId,
      expiresAt: new Date(Date.now() + SESSION_TTL_MS),
    });
    return token;
  } catch (error) {
    wrapDbError('createDbSession', error);
  }
}

export async function getUserBySessionToken(token: string | null | undefined): Promise<StoredUserRecord | null> {
  if (!token || typeof token !== 'string') return null;
  try {
    const rows = await db
      .select({ session: sessions, user: users })
      .from(sessions)
      .innerJoin(users, eq(sessions.userId, users.id))
      .where(eq(sessions.token, token))
      .limit(1);

    if (!rows[0]) return null;
    if (rows[0].session.expiresAt.getTime() <= Date.now()) {
      await db.delete(sessions).where(eq(sessions.token, token));
      return null;
    }
    return mapUserRow(rows[0].user);
  } catch (error) {
    wrapDbError('getUserBySessionToken', error);
  }
}

export async function removeDbSession(token: string): Promise<void> {
  try {
    await db.delete(sessions).where(eq(sessions.token, token));
  } catch (error) {
    wrapDbError('removeDbSession', error);
  }
}

export async function purgeExpiredSessions(): Promise<void> {
  try {
    await db.delete(sessions).where(lte(sessions.expiresAt, new Date()));
  } catch (error) {
    wrapDbError('purgeExpiredSessions', error);
  }
}

// ---------------------------------------------------------------------------
// SELLERS
// ---------------------------------------------------------------------------
export async function ensureSellerProfileForUser(user: StoredUserRecord): Promise<Seller> {
  try {
    if (user.sellerId) {
      const [existing] = await db.select().from(sellers).where(eq(sellers.id, user.sellerId)).limit(1);
      if (existing) return mapSellerRow(existing);
    }
    const [byOwner] = await db
      .select()
      .from(sellers)
      .where(eq(sellers.ownerUserId, user.id))
      .limit(1);
    if (byOwner) {
      await db.update(users).set({ sellerId: byOwner.id }).where(eq(users.id, user.id));
      user.sellerId = byOwner.id;
      return mapSellerRow(byOwner);
    }

    const cleanStoreName = String(user.storeName || user.name).trim();
    const sellerId = user.sellerId || `sel_${crypto.randomUUID().slice(0, 8)}`;
    const [created] = await db
      .insert(sellers)
      .values({
        id: sellerId,
        ownerUserId: user.id,
        name: cleanStoreName,
        category: String(user.category || 'General Retail').trim(),
        city: String(user.city || 'India').trim(),
        agentName: `${cleanStoreName} Review Agent`,
        contactEmail: normalizeEmail(user.email),
        phoneNumber: String(user.phoneNumber || '').trim(),
      })
      .returning();

    await db.update(users).set({ sellerId }).where(eq(users.id, user.id));
    user.sellerId = sellerId;
    return mapSellerRow(created);
  } catch (error) {
    wrapDbError('ensureSellerProfileForUser', error);
  }
}

export async function listActiveSellersWithCounts() {
  try {
    const activeRows = await db
      .select({ seller: sellers })
      .from(sellers)
      .innerJoin(users, eq(sellers.ownerUserId, users.id))
      .where(
        and(
          eq(users.role, 'seller'),
          eq(users.verificationStatus, 'verified'),
          eq(users.authorized, true),
        ),
      );

    const orderCounts = await db
      .select({ sellerId: orders.sellerId, cnt: count() })
      .from(orders)
      .where(isNotNull(orders.sellerId))
      .groupBy(orders.sellerId);
    const returnCounts = await db
      .select({ sellerId: returnRequests.matchedSellerId, cnt: count() })
      .from(returnRequests)
      .where(isNotNull(returnRequests.matchedSellerId))
      .groupBy(returnRequests.matchedSellerId);

    const orderMap = new Map(orderCounts.map((r) => [r.sellerId, Number(r.cnt)]));
    const returnMap = new Map(returnCounts.map((r) => [r.sellerId, Number(r.cnt)]));

    return activeRows.map(({ seller }) => ({
      id: seller.id,
      name: seller.name,
      category: seller.category,
      city: seller.city,
      agentName: seller.agentName,
      indexedOrdersCount: orderMap.get(seller.id) || 0,
      routedReturnsCount: returnMap.get(seller.id) || 0,
    }));
  } catch (error) {
    wrapDbError('listActiveSellersWithCounts', error);
  }
}

export async function findVerifiedSellerById(sellerId: string): Promise<Seller | null> {
  try {
    const rows = await db
      .select({ seller: sellers, owner: users })
      .from(sellers)
      .innerJoin(users, eq(sellers.ownerUserId, users.id))
      .where(
        and(
          eq(sellers.id, sellerId),
          eq(users.verificationStatus, 'verified'),
          eq(users.authorized, true),
        ),
      )
      .limit(1);
    return rows[0] ? mapSellerRow(rows[0].seller) : null;
  } catch (error) {
    wrapDbError('findVerifiedSellerById', error);
  }
}

// ---------------------------------------------------------------------------
// ORDERS / SELLER BILLS + POSTGRESQL-INDEXED AGENT "CHECK"
// ---------------------------------------------------------------------------
export async function createSellerBill(params: {
  billId?: string;
  orderId: string;
  customerName: string;
  phoneNumber: string;
  email: string;
  productName: string;
  productCategory: string;
  productDetails: string;
  sellerId: string;
  orderValueInr: number;
}): Promise<CustomerOrder> {
  try {
    const cleanBillId = String(params.billId || '').trim() || generateBillId(params.sellerId);
    const [created] = await db
      .insert(orders)
      .values({
        id: `ord_${crypto.randomUUID().slice(0, 8)}`,
        billId: cleanBillId,
        orderId: params.orderId,
        customerId: `CUST-${crypto.randomInt(1000, 9999)}`,
        customerName: params.customerName,
        phoneNumber: params.phoneNumber,
        phoneNorm: normalizePhone(params.phoneNumber),
        email: normalizeEmail(params.email),
        emailNorm: normalizeEmail(params.email),
        orderIdNorm: normalizeOrderId(params.orderId),
        productName: params.productName,
        productNameNorm: normalizeProductName(params.productName),
        productCategory: params.productCategory,
        productDetails: params.productDetails,
        sellerId: params.sellerId,
        orderValueInr: params.orderValueInr,
        listedBy: 'seller',
        deliveredAt: new Date(),
      })
      .returning();
    return mapOrderRow(created);
  } catch (error) {
    wrapDbError('createSellerBill', error);
  }
}

export async function upsertOrderFromDelivery(params: {
  orderId: string;
  customerId: string;
  customerUserId?: string;
  customerName: string;
  phoneNumber: string;
  email: string;
  productName: string;
  productCategory: string;
  productDetails: string;
  sellerId: string;
  deliveredAt: Date;
}): Promise<string> {
  try {
    const phoneNorm = normalizePhone(params.phoneNumber);
    const emailNorm = normalizeEmail(params.email);
    const orderIdNorm = normalizeOrderId(params.orderId);
    const productNameNorm = normalizeProductName(params.productName);

    const [existing] = await db
      .select()
      .from(orders)
      .where(
        and(
          eq(orders.phoneNorm, phoneNorm),
          eq(orders.emailNorm, emailNorm),
          eq(orders.orderIdNorm, orderIdNorm),
        ),
      )
      .limit(1);

    if (existing) {
      const billId = existing.billId || generateBillId(params.sellerId);
      await db
        .update(orders)
        .set({
          sellerId: params.sellerId,
          customerId: params.customerId,
          customerUserId: existing.customerUserId || params.customerUserId || null,
          customerName: params.customerName,
          productName: params.productName,
          productNameNorm,
          deliveredAt: params.deliveredAt,
          billId,
        })
        .where(eq(orders.id, existing.id));
      return billId;
    }

    const billId = generateBillId(params.sellerId);
    await db.insert(orders).values({
      id: `ord_${crypto.randomUUID().slice(0, 8)}`,
      billId,
      orderId: params.orderId,
      customerId: params.customerId,
      customerUserId: params.customerUserId || null,
      customerName: params.customerName,
      phoneNumber: params.phoneNumber,
      phoneNorm,
      email: emailNorm,
      emailNorm,
      orderIdNorm,
      productName: params.productName,
      productNameNorm,
      productCategory: params.productCategory,
      productDetails: params.productDetails,
      sellerId: params.sellerId,
      orderValueInr: 0,
      listedBy: 'delivery',
      deliveredAt: params.deliveredAt,
    });
    return billId;
  } catch (error) {
    wrapDbError('upsertOrderFromDelivery', error);
  }
}

export async function listOrdersForCustomer(userId: string, phoneNumber: string, email: string): Promise<CustomerOrder[]> {
  try {
    const phoneNorm = normalizePhone(phoneNumber);
    const emailNorm = normalizeEmail(email);
    const rows = await db
      .select()
      .from(orders)
      .where(
        or(
          eq(orders.customerUserId, userId),
          and(eq(orders.phoneNorm, phoneNorm), eq(orders.emailNorm, emailNorm)),
        ),
      )
      .orderBy(desc(orders.deliveredAt));
    return rows.map(mapOrderRow);
  } catch (error) {
    wrapDbError('listOrdersForCustomer', error);
  }
}

export async function listOrdersForSeller(sellerId: string): Promise<CustomerOrder[]> {
  try {
    const rows = await db
      .select()
      .from(orders)
      .where(eq(orders.sellerId, sellerId))
      .orderBy(desc(orders.deliveredAt));
    return rows.map(mapOrderRow);
  } catch (error) {
    wrapDbError('listOrdersForSeller', error);
  }
}

export async function runAgentCheckLookupDb(params: {
  phoneNumber: string;
  email: string;
  orderId: string;
  productName: string;
}): Promise<{
  matchedSeller: Seller | null;
  matchedBill: CustomerOrder | null;
  report: AgentCheckReport;
}> {
  const start = performance.now();
  try {
    const phoneNorm = normalizePhone(params.phoneNumber);
    const emailNorm = normalizeEmail(params.email);
    const orderIdNorm = normalizeOrderId(params.orderId);
    const productNameNorm = normalizeProductName(params.productName);

    const [{ totalSellers }] = await db.select({ totalSellers: count() }).from(sellers);
    const [{ totalBills }] = await db
      .select({ totalBills: count() })
      .from(orders)
      .where(isNotNull(orders.sellerId));

    // Step 1: Composite B-Tree exact 4-field lookup (Phone + Email + Order ID + Product Name)
    const exactRows = await db
      .select({ order: orders, seller: sellers, owner: users })
      .from(orders)
      .innerJoin(sellers, eq(orders.sellerId, sellers.id))
      .innerJoin(users, eq(sellers.ownerUserId, users.id))
      .where(
        and(
          eq(orders.phoneNorm, phoneNorm),
          eq(orders.emailNorm, emailNorm),
          eq(orders.orderIdNorm, orderIdNorm),
          eq(orders.productNameNorm, productNameNorm),
          eq(users.verificationStatus, 'verified'),
          eq(users.authorized, true),
        ),
      )
      .limit(1);

    if (exactRows[0]) {
      const durationMs = Math.max(0.01, Number((performance.now() - start).toFixed(2)));
      const matchedOrder = mapOrderRow(exactRows[0].order);
      const matchedSeller = mapSellerRow(exactRows[0].seller);
      return {
        matchedSeller,
        matchedBill: matchedOrder,
        report: {
          agentName: 'Agent CHECK',
          matched: true,
          matchedSellerId: matchedSeller.id,
          matchedSellerName: matchedSeller.name,
          matchedBillId: matchedOrder.billId,
          matchedOrderId: matchedOrder.orderId,
          indexStrategy: 'O(1) composite hash index',
          lookupDurationMs: durationMs,
          totalSellersIndexed: Number(totalSellers),
          totalBillsIndexed: Number(totalBills),
          fieldChecks: {
            phoneMatched: true,
            emailMatched: true,
            orderIdMatched: true,
            productNameMatched: true,
          },
          verdictSummary: `Exact 4-field match confirmed in ${durationMs}ms via PostgreSQL composite index! Bill ${matchedOrder.billId} belongs exclusively to ${matchedSeller.name}. Request routed ONLY to this seller.`,
          checkedAt: new Date().toISOString(),
        },
      };
    }

    // Step 2: Composite 3-field lookup (Phone + Email + Order ID)
    const orderOnlyRows = await db
      .select({ order: orders, seller: sellers, owner: users })
      .from(orders)
      .innerJoin(sellers, eq(orders.sellerId, sellers.id))
      .innerJoin(users, eq(sellers.ownerUserId, users.id))
      .where(
        and(
          eq(orders.phoneNorm, phoneNorm),
          eq(orders.emailNorm, emailNorm),
          eq(orders.orderIdNorm, orderIdNorm),
          eq(users.verificationStatus, 'verified'),
          eq(users.authorized, true),
        ),
      )
      .limit(1);

    if (orderOnlyRows[0]) {
      const orderOnlyBill = mapOrderRow(orderOnlyRows[0].order);
      const seller = mapSellerRow(orderOnlyRows[0].seller);
      const billProdNorm = orderOnlyRows[0].order.productNameNorm;
      const partialMatch =
        productNameNorm.length > 2 &&
        billProdNorm.length > 2 &&
        (billProdNorm.includes(productNameNorm) || productNameNorm.includes(billProdNorm));

      const durationMs = Math.max(0.01, Number((performance.now() - start).toFixed(2)));
      if (partialMatch) {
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
            totalSellersIndexed: Number(totalSellers),
            totalBillsIndexed: Number(totalBills),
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
          totalSellersIndexed: Number(totalSellers),
          totalBillsIndexed: Number(totalBills),
          fieldChecks: {
            phoneMatched: true,
            emailMatched: true,
            orderIdMatched: true,
            productNameMatched: false,
          },
          verdictSummary: `Order ${orderOnlyBill.orderId} (bill ${orderOnlyBill.billId}) was found, but product name "${params.productName}" did not match billed product "${orderOnlyBill.productName}". Return held.`,
          checkedAt: new Date().toISOString(),
        },
      };
    }

    // Step 3: Check customer primary key (Phone + Email)
    const [{ custBillCount }] = await db
      .select({ custBillCount: count() })
      .from(orders)
      .where(
        and(
          eq(orders.phoneNorm, phoneNorm),
          eq(orders.emailNorm, emailNorm),
          isNotNull(orders.sellerId),
        ),
      );
    const hasCustBills = Number(custBillCount) > 0;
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
        totalSellersIndexed: Number(totalSellers),
        totalBillsIndexed: Number(totalBills),
        fieldChecks: {
          phoneMatched: hasCustBills,
          emailMatched: hasCustBills,
          orderIdMatched: false,
          productNameMatched: false,
        },
        verdictSummary: hasCustBills
          ? `Customer phone + email matched ${custBillCount} bill(s), but none matched Order ID "${params.orderId}" and Product "${params.productName}". Request NOT routed to any verified seller.`
          : `No verified seller bill matched Phone + Email + Order ID + Product Name across ${totalSellers} sellers (${totalBills} indexed bills).`,
        checkedAt: new Date().toISOString(),
      },
    };
  } catch (error) {
    wrapDbError('runAgentCheckLookupDb', error);
  }
}

// ---------------------------------------------------------------------------
// DELIVERY PROOFS & 7-DAY EXPIRY SWEEP
// ---------------------------------------------------------------------------
export async function findRegisteredCustomerByPk(phoneNumber: string, email: string): Promise<StoredUserRecord | null> {
  try {
    const pk = makePrimaryKey(phoneNumber, email);
    const rows = await db.select().from(users).where(eq(users.role, 'customer'));
    const match = rows.find((u) => makePrimaryKey(u.phoneNumber, u.email) === pk);
    return match ? mapUserRow(match) : null;
  } catch (error) {
    wrapDbError('findRegisteredCustomerByPk', error);
  }
}

export async function createDeliveryProofRecord(proof: Omit<DeliveryProof, 'deliveredAt' | 'expiresAt'> & { deliveredAt: Date; expiresAt: Date }): Promise<DeliveryProof> {
  try {
    const [created] = await db
      .insert(deliveryProofs)
      .values({
        id: proof.id,
        orderId: proof.orderId,
        billId: proof.billId || null,
        customerId: proof.customerId,
        customerUserId: proof.customerUserId || null,
        customerName: proof.customerName,
        phoneNumber: proof.phoneNumber,
        phoneNorm: normalizePhone(proof.phoneNumber),
        email: normalizeEmail(proof.email),
        emailNorm: normalizeEmail(proof.email),
        sellerId: proof.sellerId,
        sellerName: proof.sellerName || null,
        deliveryUserId: proof.deliveryUserId,
        productName: proof.productName,
        photoDataUrl: proof.photoDataUrl,
        photo2DataUrl: proof.photo2DataUrl || null,
        deliveryVideoId: proof.deliveryVideoId || null,
        deliveryVideoUrl: proof.deliveryVideoUrl || null,
        deliveryAgentName: proof.deliveryAgentName,
        notes: proof.notes,
        aiDeliveryStatus: proof.aiDeliveryStatus || null,
        deliveredAt: proof.deliveredAt,
        expiresAt: proof.expiresAt,
      })
      .returning();
    return mapProofRow(created);
  } catch (error) {
    wrapDbError('createDeliveryProofRecord', error);
  }
}

export async function findDeliveryProofById(id: string): Promise<DeliveryProof | null> {
  try {
    const [row] = await db.select().from(deliveryProofs).where(eq(deliveryProofs.id, id)).limit(1);
    return row ? mapProofRow(row) : null;
  } catch (error) {
    wrapDbError('findDeliveryProofById', error);
  }
}

export async function listDeliveryProofsForCustomer(userId: string, phoneNumber: string, email: string): Promise<DeliveryProof[]> {
  try {
    const phoneNorm = normalizePhone(phoneNumber);
    const emailNorm = normalizeEmail(email);
    const rows = await db
      .select()
      .from(deliveryProofs)
      .where(
        or(
          eq(deliveryProofs.customerUserId, userId),
          and(eq(deliveryProofs.phoneNorm, phoneNorm), eq(deliveryProofs.emailNorm, emailNorm)),
        ),
      )
      .orderBy(desc(deliveryProofs.deliveredAt));
    return rows.map(mapProofRow);
  } catch (error) {
    wrapDbError('listDeliveryProofsForCustomer', error);
  }
}

export async function listDeliveryProofsForSeller(sellerId: string): Promise<DeliveryProof[]> {
  try {
    const rows = await db
      .select()
      .from(deliveryProofs)
      .where(eq(deliveryProofs.sellerId, sellerId))
      .orderBy(desc(deliveryProofs.deliveredAt));
    return rows.map(mapProofRow);
  } catch (error) {
    wrapDbError('listDeliveryProofsForSeller', error);
  }
}

export async function listDeliveryProofsForDeliveryUser(userId: string): Promise<DeliveryProof[]> {
  try {
    const rows = await db
      .select()
      .from(deliveryProofs)
      .where(eq(deliveryProofs.deliveryUserId, userId))
      .orderBy(desc(deliveryProofs.deliveredAt));
    return rows.map(mapProofRow);
  } catch (error) {
    wrapDbError('listDeliveryProofsForDeliveryUser', error);
  }
}

export async function purgeExpiredDeliveryProofsDb(): Promise<VaultExpiryLog[]> {
  try {
    const now = new Date();
    const expired = await db
      .delete(deliveryProofs)
      .where(lte(deliveryProofs.expiresAt, now))
      .returning();

    if (expired.length === 0) return [];

    const logs = expired.map((proof) => ({
      id: `exp_${crypto.randomUUID().slice(0, 8)}`,
      proofId: proof.id,
      orderId: proof.orderId,
      sellerId: proof.sellerId,
      customerId: proof.customerId,
      productName: proof.productName,
      reason: 'Auto-deleted after 7-day return policy window expired.',
      deletedAt: now,
    }));

    await db.insert(expiryLogs).values(logs);
    return logs.map((l) => ({ ...l, deletedAt: l.deletedAt.toISOString() }));
  } catch (error) {
    wrapDbError('purgeExpiredDeliveryProofsDb', error);
  }
}

export async function listExpiryLogsForSeller(sellerId: string): Promise<VaultExpiryLog[]> {
  try {
    const rows = await db
      .select()
      .from(expiryLogs)
      .where(eq(expiryLogs.sellerId, sellerId))
      .orderBy(desc(expiryLogs.deletedAt))
      .limit(100);
    return rows.map(mapExpiryRow);
  } catch (error) {
    wrapDbError('listExpiryLogsForSeller', error);
  }
}

// ---------------------------------------------------------------------------
// VIDEOS
// ---------------------------------------------------------------------------
export async function createVideoRecord(video: Omit<StoredVideoRecord, 'createdAt'>): Promise<void> {
  try {
    await db.insert(videos).values({
      id: video.id,
      filename: video.filename,
      mimeType: video.mimeType,
      ownerUserId: video.ownerUserId,
      sizeBytes: video.sizeBytes,
    });
  } catch (error) {
    wrapDbError('createVideoRecord', error);
  }
}

export async function findVideoById(id: string): Promise<StoredVideoRecord | null> {
  try {
    const [row] = await db.select().from(videos).where(eq(videos.id, id)).limit(1);
    return row ? { ...row, createdAt: row.createdAt.toISOString() } : null;
  } catch (error) {
    wrapDbError('findVideoById', error);
  }
}

export async function findVideoOwnedByUser(id: string, ownerUserId: string): Promise<StoredVideoRecord | null> {
  try {
    const [row] = await db
      .select()
      .from(videos)
      .where(and(eq(videos.id, id), eq(videos.ownerUserId, ownerUserId)))
      .limit(1);
    return row ? { ...row, createdAt: row.createdAt.toISOString() } : null;
  } catch (error) {
    wrapDbError('findVideoOwnedByUser', error);
  }
}

// ---------------------------------------------------------------------------
// RETURN REQUESTS
// ---------------------------------------------------------------------------
export async function createReturnRequestRecord(record: ReturnRequest): Promise<ReturnRequest> {
  try {
    const [created] = await db
      .insert(returnRequests)
      .values({
        id: record.id,
        orderId: record.orderId,
        customerId: record.customerId,
        customerUserId: record.customerUserId,
        customerName: record.customerName,
        phoneNumber: record.phoneNumber,
        phoneNorm: normalizePhone(record.phoneNumber),
        email: normalizeEmail(record.email),
        emailNorm: normalizeEmail(record.email),
        productName: record.productName,
        productCategory: record.productCategory,
        claimedDamageType: record.claimedDamageType,
        customerNote: record.customerNote,
        uploadedImageDataUrl: record.uploadedImageDataUrl,
        uploadedVideoId: record.uploadedVideoId,
        uploadedVideoUrl: record.uploadedVideoUrl,
        liveCamVerified: record.liveCamVerified,
        liveCamScanCount: record.liveCamScanCount,
        returnPhotoDataUrl: record.returnPhotoDataUrl,
        visionDetection: record.visionDetection,
        customerTriage: record.customerTriage,
        brokerValidationPassed: record.brokerValidationPassed,
        brokerMissingFields: record.brokerMissingFields,
        agentCheck: record.agentCheck || null,
        brokerQueries: record.brokerQueries,
        matchedSellerId: record.matchedSellerId,
        matchedSellerName: record.matchedSellerName,
        matchedBillId: record.matchedBillId || null,
        deliveryProofSnapshot: record.deliveryProofSnapshot || null,
        sellerReview: record.sellerReview || null,
        status: record.status,
        sellerOverrideNote: record.sellerOverrideNote || null,
        sellerOverrideAction: record.sellerOverrideAction || null,
        createdAt: new Date(record.createdAt),
        updatedAt: new Date(record.updatedAt),
      })
      .returning();
    return mapReturnRow(created);
  } catch (error) {
    wrapDbError('createReturnRequestRecord', error);
  }
}

export async function findReturnRequestById(id: string): Promise<ReturnRequest | null> {
  try {
    const [row] = await db.select().from(returnRequests).where(eq(returnRequests.id, id)).limit(1);
    return row ? mapReturnRow(row) : null;
  } catch (error) {
    wrapDbError('findReturnRequestById', error);
  }
}

export async function listReturnRequestsForCustomer(userId: string, phoneNumber: string, email: string): Promise<ReturnRequest[]> {
  try {
    const phoneNorm = normalizePhone(phoneNumber);
    const emailNorm = normalizeEmail(email);
    const rows = await db
      .select()
      .from(returnRequests)
      .where(
        or(
          eq(returnRequests.customerUserId, userId),
          and(eq(returnRequests.phoneNorm, phoneNorm), eq(returnRequests.emailNorm, emailNorm)),
        ),
      )
      .orderBy(desc(returnRequests.createdAt));
    return rows.map(mapReturnRow);
  } catch (error) {
    wrapDbError('listReturnRequestsForCustomer', error);
  }
}

export async function listReturnRequestsForSeller(sellerId: string): Promise<ReturnRequest[]> {
  try {
    const rows = await db
      .select()
      .from(returnRequests)
      .where(eq(returnRequests.matchedSellerId, sellerId))
      .orderBy(desc(returnRequests.createdAt));
    return rows.map(mapReturnRow);
  } catch (error) {
    wrapDbError('listReturnRequestsForSeller', error);
  }
}

export async function listAllReturnRequests(): Promise<ReturnRequest[]> {
  try {
    const rows = await db.select().from(returnRequests).orderBy(desc(returnRequests.createdAt));
    return rows.map(mapReturnRow);
  } catch (error) {
    wrapDbError('listAllReturnRequests', error);
  }
}

export async function updateReturnResolution(
  id: string,
  action: string,
  note: string,
  status: ReturnStatus,
): Promise<ReturnRequest | null> {
  try {
    const [updated] = await db
      .update(returnRequests)
      .set({
        sellerOverrideAction: action,
        sellerOverrideNote: note,
        status,
        updatedAt: new Date(),
      })
      .where(eq(returnRequests.id, id))
      .returning();
    return updated ? mapReturnRow(updated) : null;
  } catch (error) {
    wrapDbError('updateReturnResolution', error);
  }
}

// ---------------------------------------------------------------------------
// ADMIN AI ACCESS AGENT SETTINGS
// ---------------------------------------------------------------------------
export async function getAdminAgentSettings(): Promise<AdminAgentSettings> {
  try {
    const [existing] = await db
      .select()
      .from(adminAgentSettings)
      .where(eq(adminAgentSettings.id, 'default'))
      .limit(1);
    if (existing) {
      return {
        autoApproveEnabled: existing.autoApproveEnabled,
        updatedBy: existing.updatedBy,
        updatedAt: existing.updatedAt.toISOString(),
      };
    }
    const [created] = await db
      .insert(adminAgentSettings)
      .values({
        id: 'default',
        autoApproveEnabled: true,
        updatedBy: 'system',
        updatedAt: new Date(),
      })
      .onConflictDoNothing()
      .returning();
    if (created) {
      return {
        autoApproveEnabled: created.autoApproveEnabled,
        updatedBy: created.updatedBy,
        updatedAt: created.updatedAt.toISOString(),
      };
    }
    const [retry] = await db
      .select()
      .from(adminAgentSettings)
      .where(eq(adminAgentSettings.id, 'default'))
      .limit(1);
    return {
      autoApproveEnabled: retry ? retry.autoApproveEnabled : true,
      updatedBy: retry ? retry.updatedBy : 'system',
      updatedAt: retry ? retry.updatedAt.toISOString() : new Date().toISOString(),
    };
  } catch (error) {
    wrapDbError('getAdminAgentSettings', error);
  }
}

export async function updateAdminAgentSettings(
  autoApproveEnabled: boolean,
  updatedBy: string,
): Promise<AdminAgentSettings> {
  try {
    const now = new Date();
    const [row] = await db
      .insert(adminAgentSettings)
      .values({
        id: 'default',
        autoApproveEnabled,
        updatedBy,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: adminAgentSettings.id,
        set: { autoApproveEnabled, updatedBy, updatedAt: now },
      })
      .returning();
    return {
      autoApproveEnabled: row.autoApproveEnabled,
      updatedBy: row.updatedBy,
      updatedAt: row.updatedAt.toISOString(),
    };
  } catch (error) {
    wrapDbError('updateAdminAgentSettings', error);
  }
}

export type { Permission };
