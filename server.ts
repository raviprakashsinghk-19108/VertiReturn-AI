import 'dotenv/config';
import http from 'http';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import express, { Request, Response, NextFunction } from 'express';
import { WebSocketServer, WebSocket } from 'ws';
import { LiveServerMessage, Modality } from '@google/genai';
import {
  loadStore,
  saveStore,
  registerAccount,
  claimAdminAccount,
  verifyPassword,
  safeSecretEqual,
  createSession,
  getUserBySessionToken,
  removeSession,
  sanitizeUser,
  verifyMediaToken,
  buildVideoUrl,
  purgeExpiredDeliveryProofs,
  normalizePhone,
  normalizeEmail,
  makePrimaryKey,
  generateBillId,
  indexSingleSellerBill,
  runAgentCheckLookup,
  addAuditLog,
  ensureSellerProfileForUser,
  DEFAULT_ROLE_PERMISSIONS,
  ASSIGNABLE_USER_PERMISSIONS,
  SEVEN_DAYS_MS,
  UPLOADS_DIR,
  type StoredUser,
} from './server/store.ts';
import {
  liveAi,
  isGeminiConfigured,
  scanLiveFrame,
  analyzeCustomerFrame,
  runSellerComparisonReview,
  LIVE_MODEL,
  VISION_MODEL,
} from './server/gemini.ts';
import type {
  UserRole,
  Permission,
  DamageType,
  CustomerOrder,
  DeliveryProof,
  CustomerTriageResult,
  BrokerSellerQuery,
  ReturnRequest,
  ReturnStatus,
} from './src/types.ts';

const PORT = Number(process.env.PORT) || 3000;
const isProd = process.env.NODE_ENV === 'production';

interface AuthedRequest extends Request {
  authUser?: StoredUser;
  authToken?: string;
}

function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  return token.length > 0 ? token : null;
}

// Lightweight in-memory rate limiter for auth routes
const authAttempts = new Map<string, { count: number; resetAt: number }>();
function checkAuthRateLimit(req: Request, keySuffix: string, max = 25, windowMs = 15 * 60 * 1000): boolean {
  const now = Date.now();
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  const key = `${ip}:${keySuffix}`;
  const entry = authAttempts.get(key);
  if (!entry || entry.resetAt <= now) {
    authAttempts.set(key, { count: 1, resetAt: now + windowMs });
    if (authAttempts.size > 2000) {
      for (const [k, v] of authAttempts) {
        if (v.resetAt <= now) authAttempts.delete(k);
      }
    }
    return true;
  }
  if (entry.count >= max) return false;
  entry.count += 1;
  return true;
}

function getEnvAdminPasscode(): string {
  return String(process.env.ADMIN_PASSCODE || '').trim();
}

function ensureEnvAdminUser(store: ReturnType<typeof loadStore>): StoredUser {
  let admin = store.users.find((u) => u.role === 'admin');
  const nowIso = new Date().toISOString();
  if (!admin) {
    admin = {
      id: `adm_${crypto.randomUUID().slice(0, 8)}`,
      role: 'admin',
      name: 'Administrator',
      email: 'admin@verireturn.local',
      phoneNumber: '',
      verificationStatus: 'verified',
      authorized: true,
      permissions: [...DEFAULT_ROLE_PERMISSIONS.admin],
      verifiedAt: nowIso,
      verifiedBy: 'env-admin-passcode',
      verificationNote: 'Configured via server ADMIN_PASSCODE.',
      passwordHash: '',
      createdAt: nowIso,
    };
    store.users.push(admin);
    saveStore(store);
  }
  return admin;
}

// -----------------------------------------------------------------------------
// 3-STAGE SECURITY PIPELINE:
//   1. requireAuth       -> Authentication (valid Bearer session token)
//   2. requireVerified   -> Verification (admin-verified & active account)
//   3. requireAuthorize  -> Authorization (role + granular permission check)
// -----------------------------------------------------------------------------
function requireAuth(req: AuthedRequest, res: Response, next: NextFunction) {
  const token = extractBearerToken(req);
  const user = getUserBySessionToken(token);
  if (!user || !token) {
    res.status(401).json({ code: 'AUTH_REQUIRED', error: 'Authentication required. Please sign in.' });
    return;
  }
  req.authUser = user;
  req.authToken = token;
  next();
}

function requireVerified(req: AuthedRequest, res: Response, next: NextFunction) {
  const user = req.authUser;
  if (!user) {
    res.status(401).json({ code: 'AUTH_REQUIRED', error: 'Authentication required.' });
    return;
  }
  if (user.verificationStatus !== 'verified' || !user.authorized) {
    const label =
      user.verificationStatus === 'suspended'
        ? 'Your account has been suspended by an administrator.'
        : user.verificationStatus === 'rejected'
          ? 'Your account verification was rejected by an administrator.'
          : 'Your account is pending verification. Authorization is granted after verification.';
    res.status(403).json({
      code: 'VERIFICATION_REQUIRED',
      verificationStatus: user.verificationStatus,
      error: label,
    });
    return;
  }
  next();
}

function requireAuthorize(roles: UserRole[], requiredPermission: Permission) {
  return (req: AuthedRequest, res: Response, next: NextFunction) => {
    const user = req.authUser;
    if (!user) {
      res.status(401).json({ code: 'AUTH_REQUIRED', error: 'Authentication required.' });
      return;
    }
    if (!roles.includes(user.role)) {
      res.status(403).json({
        code: 'FORBIDDEN_ROLE',
        error: `This action is restricted to ${roles.join(' / ')} accounts.`,
      });
      return;
    }
    if (!Array.isArray(user.permissions) || !user.permissions.includes(requiredPermission)) {
      res.status(403).json({
        code: 'FORBIDDEN_PERMISSION',
        error: `Missing required authorization permission: ${requiredPermission}.`,
      });
      return;
    }
    next();
  };
}

function buildRoleState(user: StoredUser) {
  const store = loadStore();

  // Strictly block all business data for unverified or unauthorized users
  if (user.verificationStatus !== 'verified' || !user.authorized) {
    return {
      user: sanitizeUser(user),
      sellers: [],
      orders: [],
      deliveryProofs: [],
      returnRequests: [],
      expiryLogs: [],
      serverTime: new Date().toISOString(),
      geminiConfigured: isGeminiConfigured(),
      liveModel: LIVE_MODEL,
      visionModel: VISION_MODEL,
    };
  }

  const verifiedSellerOwnerIds = new Set(
    store.users
      .filter((u) => u.role === 'seller' && u.verificationStatus === 'verified' && u.authorized)
      .map((u) => u.id),
  );

  const activeSellers = store.sellers.filter((s) => verifiedSellerOwnerIds.has(s.ownerUserId));
  const sellerNameById = new Map(activeSellers.map((s) => [s.id, s.name]));
  const enrichProof = (p: DeliveryProof): DeliveryProof => ({
    ...p,
    sellerName: p.sellerName || sellerNameById.get(p.sellerId) || p.sellerId,
  });

  const sellerRegistry = activeSellers.map((s) => ({
    id: s.id,
    name: s.name,
    category: s.category,
    city: s.city,
    agentName: s.agentName,
    indexedOrdersCount: store.orders.filter((o) => o.sellerId === s.id).length,
    routedReturnsCount: store.returnRequests.filter((r) => r.matchedSellerId === s.id).length,
  }));

  if (user.role === 'admin') {
    const canVerify = user.permissions.includes('users:verify');
    return {
      user: sanitizeUser(user),
      sellers: sellerRegistry,
      orders: [],
      deliveryProofs: [],
      returnRequests: user.permissions.includes('broker:view') ? store.returnRequests : [],
      expiryLogs: [],
      adminUsers: canVerify ? store.users.map(sanitizeUser) : [],
      auditLogs: canVerify ? store.auditLogs : [],
      serverTime: new Date().toISOString(),
      geminiConfigured: isGeminiConfigured(),
      liveModel: LIVE_MODEL,
      visionModel: VISION_MODEL,
    };
  }

  if (user.role === 'customer') {
    const pk = makePrimaryKey(user.phoneNumber, user.email);
    const myOrders = store.orders.filter(
      (o) =>
        o.customerUserId === user.id ||
        makePrimaryKey(o.phoneNumber, o.email) === pk,
    );
    const myProofs = store.deliveryProofs
      .filter(
        (p) =>
          p.customerUserId === user.id ||
          makePrimaryKey(p.phoneNumber, p.email) === pk,
      )
      .map(enrichProof);
    const myReturns = store.returnRequests.filter(
      (r) =>
        r.customerUserId === user.id ||
        makePrimaryKey(r.phoneNumber, r.email) === pk,
    );
    return {
      user: sanitizeUser(user),
      sellers: sellerRegistry,
      orders: myOrders,
      deliveryProofs: myProofs,
      returnRequests: myReturns,
      expiryLogs: [],
      serverTime: new Date().toISOString(),
      geminiConfigured: isGeminiConfigured(),
      liveModel: LIVE_MODEL,
      visionModel: VISION_MODEL,
    };
  }

  if (user.role === 'seller') {
    const sellerId = user.sellerId || '';
    const myProofs = user.permissions.includes('proofs:view')
      ? store.deliveryProofs.filter((p) => p.sellerId === sellerId).map(enrichProof)
      : [];
    const myReturns = store.returnRequests.filter((r) => r.matchedSellerId === sellerId);
    const myOrders = store.orders.filter((o) => o.sellerId === sellerId);
    const myExpiryLogs = store.expiryLogs.filter((l) => l.sellerId === sellerId);
    return {
      user: sanitizeUser(user),
      sellers: sellerRegistry,
      orders: myOrders,
      deliveryProofs: myProofs,
      returnRequests: myReturns,
      expiryLogs: myExpiryLogs,
      serverTime: new Date().toISOString(),
      geminiConfigured: isGeminiConfigured(),
      liveModel: LIVE_MODEL,
      visionModel: VISION_MODEL,
    };
  }

  // Delivery partner
  const myProofs = user.permissions.includes('proofs:view')
    ? store.deliveryProofs.filter((p) => p.deliveryUserId === user.id).map(enrichProof)
    : [];
  return {
    user: sanitizeUser(user),
    sellers: sellerRegistry,
    orders: [],
    deliveryProofs: myProofs,
    returnRequests: [],
    expiryLogs: [],
    serverTime: new Date().toISOString(),
    geminiConfigured: isGeminiConfigured(),
    liveModel: LIVE_MODEL,
    visionModel: VISION_MODEL,
  };
}

async function bootstrapServer() {
  const app = express();
  app.use(express.json({ limit: '25mb' }));

  // Load clean store and purge expired 7-day delivery proofs periodically
  loadStore();
  const cleanupTimer = setInterval(() => {
    const store = loadStore();
    purgeExpiredDeliveryProofs(store);
  }, 60_000);
  cleanupTimer.unref();

  // ---------------------------------------------------------------------------
  // AUTH ROUTES (Authentication -> Verification -> Authorization)
  // ---------------------------------------------------------------------------
  app.get('/api/auth/admin-status', (_req, res) => {
    const store = loadStore();
    const adminClaimed = store.users.some((u) => u.role === 'admin' && Boolean(u.passwordHash));
    const envPasscodeConfigured = Boolean(getEnvAdminPasscode());
    res.json({ adminClaimed, envPasscodeConfigured });
  });

  app.post('/api/auth/admin-setup', (req, res) => {
    if (!checkAuthRateLimit(req, 'admin-setup', 10)) {
      res.status(429).json({ error: 'Too many setup attempts. Please wait and try again.' });
      return;
    }
    if (getEnvAdminPasscode()) {
      res.status(403).json({ error: 'Admin passcode is configured on the server. Use Admin Sign In instead.' });
      return;
    }
    const { name, email, password } = req.body ?? {};
    const cleanEmail = normalizeEmail(email);
    const cleanPassword = String(password || '');
    if (!String(name || '').trim() || !cleanEmail.includes('@') || cleanPassword.length < 8) {
      res.status(400).json({ error: 'Admin name, valid email, and password (min 8 chars) are required.' });
      return;
    }

    try {
      const { user, token } = claimAdminAccount({
        name: String(name).trim(),
        email: cleanEmail,
        password: cleanPassword,
      });
      res.status(201).json({ token, state: buildRoleState(user) });
    } catch (err) {
      res.status(403).json({ error: err instanceof Error ? err.message : 'Admin setup failed.' });
    }
  });

  app.post('/api/auth/admin-login', (req, res) => {
    if (!checkAuthRateLimit(req, 'admin-login', 15)) {
      res.status(429).json({ error: 'Too many login attempts. Please wait and try again.' });
      return;
    }
    const { email, password } = req.body ?? {};
    const cleanPassword = String(password || '');
    if (!cleanPassword) {
      res.status(400).json({ error: 'Password or admin passcode is required.' });
      return;
    }

    const store = loadStore();
    const envPasscode = getEnvAdminPasscode();

    // If ADMIN_PASSCODE is set in server env, it takes strict precedence
    if (envPasscode) {
      if (!safeSecretEqual(cleanPassword, envPasscode)) {
        res.status(401).json({ error: 'Invalid administrator credentials.' });
        return;
      }
      const admin = ensureEnvAdminUser(store);
      const token = createSession(store, admin.id);
      res.json({ token, state: buildRoleState(admin) });
      return;
    }

    const cleanEmail = normalizeEmail(email);
    if (!cleanEmail) {
      res.status(400).json({ error: 'Admin email and password are required.' });
      return;
    }
    const admin = store.users.find((u) => u.role === 'admin' && normalizeEmail(u.email) === cleanEmail);
    if (!admin || !admin.passwordHash || !verifyPassword(cleanPassword, admin.passwordHash)) {
      res.status(401).json({ error: 'Invalid administrator credentials.' });
      return;
    }

    const token = createSession(store, admin.id);
    res.json({ token, state: buildRoleState(admin) });
  });

  app.post('/api/auth/register', (req, res) => {
    if (!checkAuthRateLimit(req, 'register', 20)) {
      res.status(429).json({ error: 'Too many registration attempts. Please try again later.' });
      return;
    }
    const { role, name, email, phoneNumber, password, storeName, category, city } = req.body ?? {};
    const validRoles: Array<Exclude<UserRole, 'admin'>> = ['customer', 'seller', 'delivery'];
    if (!validRoles.includes(role)) {
      res.status(400).json({ error: 'Please select Customer, Seller, or Delivery Partner.' });
      return;
    }

    const cleanName = String(name || '').trim();
    const cleanEmail = normalizeEmail(email);
    const cleanPhone = String(phoneNumber || '').trim();
    const cleanPassword = String(password || '');

    if (!cleanName || !cleanEmail.includes('@') || !normalizePhone(cleanPhone)) {
      res.status(400).json({ error: 'Valid name, email address, and phone number are required.' });
      return;
    }
    if (cleanPassword.length < 6) {
      res.status(400).json({ error: 'Password must be at least 6 characters.' });
      return;
    }
    if (role === 'seller' && !String(storeName || '').trim()) {
      res.status(400).json({ error: 'Store / business name is required for seller accounts.' });
      return;
    }

    try {
      const { user, token } = registerAccount({
        role,
        name: cleanName,
        email: cleanEmail,
        phoneNumber: cleanPhone,
        password: cleanPassword,
        storeName,
        category,
        city,
      });
      res.status(201).json({ token, state: buildRoleState(user) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Registration failed.';
      res.status(409).json({ error: msg });
    }
  });

  app.post('/api/auth/login', (req, res) => {
    const { email, password, role } = req.body ?? {};
    const cleanEmail = normalizeEmail(email);
    const cleanPassword = String(password || '');
    if (!checkAuthRateLimit(req, `login:${cleanEmail || 'empty'}`, 20)) {
      res.status(429).json({ error: 'Too many sign-in attempts. Please wait and try again.' });
      return;
    }
    if (!cleanEmail || !cleanPassword) {
      res.status(400).json({ error: 'Email and password are required.' });
      return;
    }

    const store = loadStore();
    const user = store.users.find((u) => normalizeEmail(u.email) === cleanEmail);
    if (!user || !user.passwordHash || !verifyPassword(cleanPassword, user.passwordHash)) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }
    if (user.role === 'admin') {
      res.status(403).json({ error: 'Please use the Admin tab to sign in.' });
      return;
    }
    if (role && user.role !== role) {
      res.status(403).json({
        error: `This email is registered as a ${user.role} account. Please switch to the ${user.role} tab to sign in.`,
      });
      return;
    }

    const token = createSession(store, user.id);
    res.json({ token, state: buildRoleState(user) });
  });

  app.post('/api/auth/logout', requireAuth, (req: AuthedRequest, res) => {
    if (req.authToken) {
      removeSession(req.authToken);
    }
    res.json({ ok: true });
  });

  app.get('/api/state', requireAuth, (req: AuthedRequest, res) => {
    res.json(buildRoleState(req.authUser!));
  });

  // ---------------------------------------------------------------------------
  // ADMIN VERIFICATION & AUTHORIZATION ROUTES
  // ---------------------------------------------------------------------------
  app.get(
    '/api/admin/users',
    requireAuth,
    requireVerified,
    requireAuthorize(['admin'], 'users:verify'),
    (_req: AuthedRequest, res) => {
      const store = loadStore();
      res.json({
        users: store.users.map(sanitizeUser),
        auditLogs: store.auditLogs,
      });
    },
  );

  app.patch(
    '/api/admin/users/:id/verify',
    requireAuth,
    requireVerified,
    requireAuthorize(['admin'], 'users:verify'),
    (req: AuthedRequest, res) => {
      const store = loadStore();
      const target = store.users.find((u) => u.id === req.params.id);
      if (!target) {
        res.status(404).json({ error: 'User not found.' });
        return;
      }
      if (target.role === 'admin') {
        res.status(400).json({ error: 'Administrator accounts cannot be modified here.' });
        return;
      }

      const { action, note, permissions } = req.body ?? {};
      if (!['verify', 'reject', 'suspend'].includes(action)) {
        res.status(400).json({ error: 'Action must be verify, reject, or suspend.' });
        return;
      }

      const actor = req.authUser!;
      const nowIso = new Date().toISOString();
      const cleanNote = String(note || '').trim().slice(0, 300);

      if (action === 'verify') {
        const requestedPerms = Array.isArray(permissions)
          ? permissions.filter((p): p is Permission => ASSIGNABLE_USER_PERMISSIONS.includes(p))
          : DEFAULT_ROLE_PERMISSIONS[target.role];
        target.verificationStatus = 'verified';
        target.authorized = true;
        target.permissions = [...new Set(requestedPerms)];
        target.verifiedAt = nowIso;
        target.verifiedBy = actor.email;
        target.verificationNote = cleanNote || 'Verified and authorized by administrator.';

        if (target.role === 'seller') {
          ensureSellerProfileForUser(store, target);
        }

        addAuditLog(store, {
          targetUserId: target.id,
          targetEmail: target.email,
          actorUserId: actor.id,
          actorEmail: actor.email,
          action: 'verified',
          details: `Verified as ${target.role} with ${target.permissions.length} permission(s).`,
        });
      } else if (action === 'reject') {
        target.verificationStatus = 'rejected';
        target.authorized = false;
        target.permissions = [];
        target.verifiedBy = actor.email;
        target.verificationNote = cleanNote || 'Verification rejected by administrator.';

        addAuditLog(store, {
          targetUserId: target.id,
          targetEmail: target.email,
          actorUserId: actor.id,
          actorEmail: actor.email,
          action: 'rejected',
          details: target.verificationNote,
        });
      } else {
        target.verificationStatus = 'suspended';
        target.authorized = false;
        target.permissions = [];
        target.verifiedBy = actor.email;
        target.verificationNote = cleanNote || 'Account suspended and authorization revoked.';

        addAuditLog(store, {
          targetUserId: target.id,
          targetEmail: target.email,
          actorUserId: actor.id,
          actorEmail: actor.email,
          action: 'suspended',
          details: target.verificationNote,
        });
      }

      saveStore(store);
      res.json(sanitizeUser(target));
    },
  );

  app.patch(
    '/api/admin/users/:id/authorization',
    requireAuth,
    requireVerified,
    requireAuthorize(['admin'], 'users:authorize'),
    (req: AuthedRequest, res) => {
      const store = loadStore();
      const target = store.users.find((u) => u.id === req.params.id);
      if (!target) {
        res.status(404).json({ error: 'User not found.' });
        return;
      }
      if (target.role === 'admin') {
        res.status(400).json({ error: 'Administrator accounts cannot be modified here.' });
        return;
      }
      if (target.verificationStatus !== 'verified') {
        res.status(400).json({ error: 'Verify this user before customizing their authorization.' });
        return;
      }

      const { role, permissions, authorized } = req.body ?? {};
      if (role !== undefined) {
        if (!['customer', 'seller', 'delivery'].includes(role)) {
          res.status(400).json({ error: 'Invalid role selection.' });
          return;
        }
        target.role = role;
        if (role === 'seller') {
          ensureSellerProfileForUser(store, target);
        }
      }

      if (Array.isArray(permissions)) {
        target.permissions = [
          ...new Set(
            permissions.filter((p): p is Permission => ASSIGNABLE_USER_PERMISSIONS.includes(p)),
          ),
        ];
      }

      if (typeof authorized === 'boolean') {
        target.authorized = authorized;
      }

      addAuditLog(store, {
        targetUserId: target.id,
        targetEmail: target.email,
        actorUserId: req.authUser!.id,
        actorEmail: req.authUser!.email,
        action: 'authorization_updated',
        details: `Role=${target.role}, authorized=${target.authorized}, permissions=${target.permissions.join(', ') || 'none'}.`,
      });

      saveStore(store);
      res.json(sanitizeUser(target));
    },
  );

  // ---------------------------------------------------------------------------
  // AUTHENTICATED VIDEO UPLOAD & SIGNED MEDIA STREAMING
  // ---------------------------------------------------------------------------
  app.post(
    '/api/uploads/video',
    requireAuth,
    requireVerified,
    requireAuthorize(['customer'], 'media:upload'),
    express.raw({ type: ['video/mp4', 'video/webm', 'video/quicktime', 'application/octet-stream'], limit: '15mb' }),
    (req: AuthedRequest, res) => {
      const contentType = String(req.headers['content-type'] || 'video/mp4').split(';')[0].trim().toLowerCase();
      const allowedMimes: Record<string, string> = {
        'video/mp4': '.mp4',
        'video/webm': '.webm',
        'video/quicktime': '.mov',
      };
      const ext = allowedMimes[contentType];
      if (!ext) {
        res.status(400).json({ error: 'Only MP4, WebM, or MOV videos are supported.' });
        return;
      }

      const buf = req.body;
      if (!Buffer.isBuffer(buf) || buf.length < 1024) {
        res.status(400).json({ error: 'Uploaded video file is empty or too small.' });
        return;
      }
      if (buf.length > 15 * 1024 * 1024) {
        res.status(400).json({ error: 'Video must be 15 MB or smaller.' });
        return;
      }

      const videoId = `vid_${crypto.randomUUID().slice(0, 12)}`;
      const filename = `${videoId}${ext}`;
      const targetPath = path.resolve(UPLOADS_DIR, filename);
      if (!targetPath.startsWith(UPLOADS_DIR + path.sep)) {
        res.status(400).json({ error: 'Invalid upload destination.' });
        return;
      }

      fs.writeFileSync(targetPath, buf);
      const store = loadStore();
      store.videos.push({
        id: videoId,
        filename,
        mimeType: contentType,
        ownerUserId: req.authUser!.id,
        sizeBytes: buf.length,
        createdAt: new Date().toISOString(),
      });
      saveStore(store);

      res.status(201).json({
        videoId,
        videoUrl: buildVideoUrl(videoId),
        sizeBytes: buf.length,
        mimeType: contentType,
      });
    },
  );

  app.get('/api/media/:id', (req, res) => {
    const videoId = String(req.params.id || '').trim();
    const sig = String(req.query.sig || '');
    if (!verifyMediaToken(videoId, sig)) {
      res.status(403).json({ error: 'Invalid or expired media signature.' });
      return;
    }

    const store = loadStore();
    const meta = store.videos.find((v) => v.id === videoId);
    if (!meta) {
      res.status(404).json({ error: 'Video not found.' });
      return;
    }

    const resolved = path.resolve(UPLOADS_DIR, path.basename(meta.filename));
    if (!resolved.startsWith(UPLOADS_DIR + path.sep) || !fs.existsSync(resolved)) {
      res.status(404).json({ error: 'Video file missing.' });
      return;
    }

    res.setHeader('Content-Type', meta.mimeType);
    res.sendFile(resolved);
  });

  // ---------------------------------------------------------------------------
  // CUSTOMER PANEL: List received order (auto-linked to logged-in customer PK)
  // ---------------------------------------------------------------------------
  app.post('/api/orders', requireAuth, requireVerified, requireAuthorize(['customer'], 'orders:create'), (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const {
      orderId,
      productName,
      productCategory,
      productDetails,
      orderValueInr,
      phoneNumber,
      email,
    } = req.body ?? {};

    const cleanOrderId = String(orderId || '').trim();
    const cleanProductName = String(productName || '').trim();
    const cleanPhone = String(phoneNumber || user.phoneNumber || '').trim();
    const cleanEmail = normalizeEmail(email || user.email);

    if (!cleanOrderId || !cleanProductName || !normalizePhone(cleanPhone) || !cleanEmail.includes('@')) {
      res.status(400).json({
        error: 'Order ID, product name, phone number, and email ID are required.',
      });
      return;
    }

    const store = loadStore();
    const existing = store.orders.find(
      (o) =>
        o.orderId.toLowerCase() === cleanOrderId.toLowerCase() &&
        makePrimaryKey(o.phoneNumber, o.email) === makePrimaryKey(cleanPhone, cleanEmail),
    );
    if (existing) {
      res.status(409).json({
        error: `Order ${cleanOrderId} is already listed for this phone number and email.`,
      });
      return;
    }

    const newOrder: CustomerOrder = {
      id: `ord_${crypto.randomUUID().slice(0, 8)}`,
      billId: generateBillId(null),
      orderId: cleanOrderId,
      customerId: user.customerId || `CUST-${Math.floor(1000 + Math.random() * 8999)}`,
      customerUserId: user.id,
      customerName: user.name,
      phoneNumber: cleanPhone,
      email: cleanEmail,
      productName: cleanProductName,
      productCategory: String(productCategory || 'Electronics').trim(),
      productDetails: String(productDetails || cleanProductName).trim(),
      sellerId: null,
      orderValueInr: Number(orderValueInr) > 0 ? Number(orderValueInr) : 0,
      listedBy: 'customer',
      deliveredAt: new Date().toISOString(),
    };

    store.orders.unshift(newOrder);
    saveStore(store);
    res.status(201).json(newOrder);
  });

  // ---------------------------------------------------------------------------
  // SELLER PANEL: Register Customer Bill (indexed immediately in Agent CHECK O(1) map)
  // ---------------------------------------------------------------------------
  app.post('/api/seller/bills', requireAuth, requireVerified, requireAuthorize(['seller'], 'bills:manage'), (req: AuthedRequest, res) => {
    const sellerId = req.authUser!.sellerId;
    if (!sellerId) {
      res.status(400).json({ error: 'Seller profile missing.' });
      return;
    }

    const {
      billId,
      orderId,
      customerName,
      phoneNumber,
      email,
      productName,
      productCategory,
      orderValueInr,
    } = req.body ?? {};

    const cleanOrderId = String(orderId || '').trim();
    const cleanPhone = String(phoneNumber || '').trim();
    const cleanEmail = normalizeEmail(email);
    const cleanProductName = String(productName || '').trim();

    if (!cleanOrderId || !normalizePhone(cleanPhone) || !cleanEmail.includes('@') || !cleanProductName) {
      res.status(400).json({
        error: 'Order ID, phone number, email ID, and product name are required to create a seller bill.',
      });
      return;
    }

    const store = loadStore();
    const newBill: CustomerOrder = {
      id: `ord_${crypto.randomUUID().slice(0, 8)}`,
      billId: String(billId || '').trim() || generateBillId(sellerId),
      orderId: cleanOrderId,
      customerId: `CUST-${Math.floor(1000 + Math.random() * 8999)}`,
      customerName: String(customerName || cleanEmail.split('@')[0]).trim(),
      phoneNumber: cleanPhone,
      email: cleanEmail,
      productName: cleanProductName,
      productCategory: String(productCategory || req.authUser!.category || 'Electronics').trim(),
      productDetails: `Billed under ${String(billId || '').trim() || 'generated invoice'} by ${req.authUser!.storeName || req.authUser!.name}.`,
      sellerId,
      orderValueInr: Number(orderValueInr) > 0 ? Number(orderValueInr) : 0,
      listedBy: 'seller',
      deliveredAt: new Date().toISOString(),
    };

    store.orders.unshift(newBill);
    indexSingleSellerBill(newBill);
    saveStore(store);
    res.status(201).json(newBill);
  });

  // ---------------------------------------------------------------------------
  // DELIVERY PANEL: Send delivery proof photo -> BOTH Customer & Seller dashboards
  // ---------------------------------------------------------------------------
  app.post('/api/delivery-proofs', requireAuth, requireVerified, requireAuthorize(['delivery'], 'delivery:upload'), (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const {
      orderId,
      customerId,
      customerName,
      phoneNumber,
      email,
      sellerId,
      productName,
      photoDataUrl,
      notes,
    } = req.body ?? {};

    const cleanOrderId = String(orderId || '').trim();
    const cleanCustomerId = String(customerId || '').trim();
    const cleanCustomerName = String(customerName || '').trim();
    const cleanPhone = String(phoneNumber || '').trim();
    const cleanEmail = normalizeEmail(email);
    const cleanProductName = String(productName || '').trim();
    const cleanPhoto = String(photoDataUrl || '').trim();

    if (
      !cleanOrderId ||
      !cleanCustomerId ||
      !cleanCustomerName ||
      !normalizePhone(cleanPhone) ||
      !cleanEmail.includes('@') ||
      !cleanProductName ||
      !cleanPhoto
    ) {
      res.status(400).json({
        error: 'Order ID, Customer ID, Customer Name, Phone Number, Email ID, Product Name, and delivery photo are all required.',
      });
      return;
    }

    if (!/^data:image\/(?:jpeg|jpg|png|webp);base64,/i.test(cleanPhoto)) {
      res.status(400).json({ error: 'Delivery proof photo must be a captured or uploaded JPG/PNG/WebP image.' });
      return;
    }

    const store = loadStore();
    const seller = store.sellers.find((s) => s.id === sellerId);
    const sellerOwner = seller
      ? store.users.find((u) => u.id === seller.ownerUserId)
      : null;
    if (
      !seller ||
      !sellerOwner ||
      sellerOwner.verificationStatus !== 'verified' ||
      !sellerOwner.authorized
    ) {
      res.status(400).json({ error: 'Please select a verified and authorized seller.' });
      return;
    }

    const nowMs = Date.now();
    const deliveredAt = new Date(nowMs).toISOString();
    const pk = makePrimaryKey(cleanPhone, cleanEmail);

    // Match registered customer account by Phone + Email primary key (if already registered)
    const matchedCustomerUser = store.users.find(
      (u) => u.role === 'customer' && makePrimaryKey(u.phoneNumber, u.email) === pk,
    );

    // Ensure seller AND customer both have this order linked in their respective lists
    let linkedBillId: string;
    const existingOrder = store.orders.find(
      (o) =>
        o.orderId.toLowerCase() === cleanOrderId.toLowerCase() &&
        makePrimaryKey(o.phoneNumber, o.email) === pk,
    );
    if (existingOrder) {
      existingOrder.sellerId = seller.id;
      existingOrder.customerId = cleanCustomerId;
      existingOrder.customerUserId = existingOrder.customerUserId || matchedCustomerUser?.id;
      existingOrder.customerName = cleanCustomerName;
      existingOrder.productName = cleanProductName;
      existingOrder.deliveredAt = deliveredAt;
      if (!existingOrder.billId) {
        existingOrder.billId = generateBillId(seller.id);
      }
      linkedBillId = existingOrder.billId;
      indexSingleSellerBill(existingOrder);
    } else {
      linkedBillId = generateBillId(seller.id);
      const createdBill: CustomerOrder = {
        id: `ord_${crypto.randomUUID().slice(0, 8)}`,
        billId: linkedBillId,
        orderId: cleanOrderId,
        customerId: cleanCustomerId,
        customerUserId: matchedCustomerUser?.id,
        customerName: cleanCustomerName,
        phoneNumber: cleanPhone,
        email: cleanEmail,
        productName: cleanProductName,
        productCategory: seller.category,
        productDetails: String(notes || 'Doorstep delivery photo recorded upon handover.').trim(),
        sellerId: seller.id,
        orderValueInr: 0,
        listedBy: 'delivery',
        deliveredAt,
      };
      store.orders.unshift(createdBill);
      indexSingleSellerBill(createdBill);
    }

    const proof: DeliveryProof = {
      id: `proof_${crypto.randomUUID().slice(0, 8)}`,
      orderId: cleanOrderId,
      billId: linkedBillId,
      customerId: cleanCustomerId,
      customerUserId: matchedCustomerUser?.id,
      customerName: cleanCustomerName,
      phoneNumber: cleanPhone,
      email: cleanEmail,
      sellerId: seller.id,
      sellerName: seller.name,
      deliveryUserId: user.id,
      productName: cleanProductName,
      photoDataUrl: cleanPhoto,
      deliveryAgentName: user.name,
      notes: String(notes || 'Doorstep delivery photo recorded upon handover.').trim(),
      deliveredAt,
      expiresAt: new Date(nowMs + SEVEN_DAYS_MS).toISOString(),
    };

    store.deliveryProofs.unshift(proof);
    saveStore(store);
    res.status(201).json(proof);
  });

  // ---------------------------------------------------------------------------
  // AGENT 1: REAL-TIME LIVE BOUNDING-BOX SCANNER
  // ---------------------------------------------------------------------------
  app.post('/api/agents/live-scan', requireAuth, requireVerified, requireAuthorize(['customer'], 'live_cam:use'), async (req, res) => {
    try {
      const { imageDataUrl, claimedProductName } = req.body ?? {};
      if (!imageDataUrl) {
        res.status(400).json({ error: 'Live camera frame is required.' });
        return;
      }
      const result = await scanLiveFrame({
        imageDataUrl: String(imageDataUrl),
        claimedProductName: String(claimedProductName || ''),
      });
      res.json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Live scan failed.';
      res.status(502).json({ error: message });
    }
  });

  app.post('/api/agents/vision-detect', requireAuth, requireVerified, requireAuthorize(['customer'], 'live_cam:use'), async (req, res) => {
    try {
      const { imageDataUrl, claimedProductName, claimedCategory, customerNote } = req.body ?? {};
      if (!imageDataUrl) {
        res.status(400).json({ error: 'Image photo is required.' });
        return;
      }

      const vision = await analyzeCustomerFrame({
        imageDataUrl: String(imageDataUrl),
        claimedProductName: String(claimedProductName || ''),
        claimedCategory: String(claimedCategory || ''),
        customerNote: String(customerNote || ''),
      });

      const triage: CustomerTriageResult = vision.hasPhysicalDamage
        ? {
            issueType: 'physical_damage',
            routeAction: 'PROCEED_RETURN_REQUEST',
            humanAttentionNeeded: false,
            generatedIssueTitle: `Physical damage detected: ${vision.damageLocation !== 'None visible' ? vision.damageLocation : vision.detectedObject}`,
            summary: `Agent 1 detected physical damage (${vision.severity}): ${vision.damageSummary}. Agent 2 cleared the return request to proceed to the Broker Agent.`,
            recommendedNextStep: 'Send to Broker Agent to query registered sellers by phone + email primary key.',
            processedAt: new Date().toISOString(),
          }
        : {
            issueType: 'internal_or_software_damage',
            routeAction: 'HUMAN_MANUAL_ATTENTION_NEEDED',
            humanAttentionNeeded: true,
            generatedIssueTitle: 'Internal damage / software damage suspected',
            summary: 'No visible external physical damage detected on camera. Agent 2 logged Internal Damage / Software Damage and flagged Human Manual Attention Needed.',
            recommendedNextStep: 'Forward to Broker Agent with Human Manual Attention Needed attached.',
            processedAt: new Date().toISOString(),
          };

      res.json({ vision, triage });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Vision detection failed.';
      res.status(502).json({ error: message });
    }
  });

  // ---------------------------------------------------------------------------
  // SUBMIT RETURN REQUEST -> BROKER AGENT -> SELLER REVIEW AGENT
  // STRICTLY enforces:
  //   1. claimedDamageType ('internal' | 'external')
  //   2. uploadedImageDataUrl (real image upload)
  //   3. uploadedVideoId (real video uploaded by this customer)
  //   4. liveCamVerified === true && liveCamScanCount >= 1 && returnPhotoDataUrl (mandatory live cam test!)
  // ---------------------------------------------------------------------------
  app.post('/api/agents/submit-return', requireAuth, requireVerified, requireAuthorize(['customer'], 'returns:submit'), async (req: AuthedRequest, res) => {
    try {
      const user = req.authUser!;
      const {
        orderId,
        phoneNumber,
        email,
        productName,
        productCategory,
        claimedDamageType,
        customerNote,
        uploadedImageDataUrl,
        uploadedVideoId,
        liveCamVerified,
        liveCamScanCount,
        returnPhotoDataUrl,
        visionDetection,
        customerTriage,
      } = req.body ?? {};

      const missing: string[] = [];
      if (!String(orderId || '').trim()) missing.push('Order ID');
      if (!normalizePhone(String(phoneNumber || ''))) missing.push('Phone Number');
      if (!String(email || '').trim().includes('@')) missing.push('Email ID');
      if (!String(productName || '').trim()) missing.push('Product Name');

      const validDamageType: DamageType | null =
        claimedDamageType === 'internal' || claimedDamageType === 'external'
          ? claimedDamageType
          : null;
      if (!validDamageType) missing.push('Damage Type (Internal or External)');

      if (!String(uploadedImageDataUrl || '').startsWith('data:image/')) {
        missing.push('Uploaded Product Image');
      }

      const store = loadStore();
      const uploadedVideo = store.videos.find(
        (v) => v.id === String(uploadedVideoId || '') && v.ownerUserId === user.id,
      );
      if (!uploadedVideo) {
        missing.push('Uploaded Product Video');
      }

      if (
        liveCamVerified !== true ||
        Number(liveCamScanCount) < 1 ||
        !String(returnPhotoDataUrl || '').startsWith('data:image/')
      ) {
        missing.push('Mandatory Live Camera Detection Test');
      }

      if (!visionDetection || typeof visionDetection.hasPhysicalDamage !== 'boolean') {
        missing.push('Agent 1 Live Vision Report');
      }
      if (!customerTriage || !customerTriage.issueType) {
        missing.push('Agent 2 Triage Report');
      }

      if (missing.length > 0) {
        res.status(400).json({
          error: `Return request blocked. Missing mandatory requirements: ${missing.join(', ')}.`,
          missingFields: missing,
        });
        return;
      }

      purgeExpiredDeliveryProofs(store);

      const pk = makePrimaryKey(phoneNumber, email);
      const nowIso = new Date().toISOString();

      // -----------------------------------------------------------------------
      // AGENT "CHECK": O(1) Composite Index Lookup
      // Checks (Phone Number + Email ID + Order ID + Product Name) across ALL
      // sellers and ALL bills in O(1) time (scales effortlessly to 10k sellers
      // x 1k bills = 10M bills). Routes ONLY to the single confirmed seller.
      // -----------------------------------------------------------------------
      const checkResult = runAgentCheckLookup({
        store,
        phoneNumber: String(phoneNumber),
        email: String(email),
        orderId: String(orderId),
        productName: String(productName),
      });

      const matchedSeller = checkResult.matchedSeller;
      const matchedOrder = checkResult.matchedBill;
      const agentCheck = checkResult.report;

      // Record targeted Agent CHECK log (no broadcast to unrelated sellers!)
      const brokerQueries: BrokerSellerQuery[] = matchedSeller && matchedOrder
        ? [
            {
              sellerId: matchedSeller.id,
              sellerName: matchedSeller.name,
              agentName: 'Agent CHECK',
              matched: true,
              matchedBillId: matchedOrder.billId,
              matchedOrderId: matchedOrder.orderId,
              reason: agentCheck.verdictSummary,
              queriedAt: agentCheck.checkedAt,
            },
          ]
        : [
            {
              sellerId: 'agent_check',
              sellerName: 'Agent CHECK Index',
              agentName: 'Agent CHECK',
              matched: false,
              matchedBillId: agentCheck.matchedBillId,
              matchedOrderId: agentCheck.matchedOrderId,
              reason: agentCheck.verdictSummary,
              queriedAt: agentCheck.checkedAt,
            },
          ];

      if (!matchedSeller) {
        const unmatchedReq: ReturnRequest = {
          id: `RET-${Math.floor(1000 + Math.random() * 8999)}`,
          orderId: String(orderId).trim(),
          customerId: user.customerId || 'CUST-0000',
          customerUserId: user.id,
          customerName: user.name,
          phoneNumber: String(phoneNumber).trim(),
          email: normalizeEmail(email),
          productName: String(productName).trim(),
          productCategory: String(productCategory || 'General'),
          claimedDamageType: validDamageType!,
          customerNote: String(customerNote || ''),
          uploadedImageDataUrl: String(uploadedImageDataUrl),
          uploadedVideoId: uploadedVideo!.id,
          uploadedVideoUrl: buildVideoUrl(uploadedVideo!.id),
          liveCamVerified: true,
          liveCamScanCount: Number(liveCamScanCount),
          returnPhotoDataUrl: String(returnPhotoDataUrl),
          visionDetection,
          customerTriage,
          brokerValidationPassed: true,
          brokerMissingFields: [],
          agentCheck,
          brokerQueries,
          matchedSellerId: null,
          matchedSellerName: null,
          matchedBillId: null,
          deliveryProofSnapshot: null,
          sellerReview: null,
          status: 'unmatched_seller',
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        store.returnRequests.unshift(unmatchedReq);
        saveStore(store);
        res.status(201).json(unmatchedReq);
        return;
      }

      const activeProof =
        store.deliveryProofs.find(
          (p) =>
            p.sellerId === matchedSeller.id &&
            makePrimaryKey(p.phoneNumber, p.email) === pk &&
            p.orderId.toLowerCase() === String(orderId).trim().toLowerCase(),
        ) ||
        store.deliveryProofs.find(
          (p) => p.sellerId === matchedSeller.id && makePrimaryKey(p.phoneNumber, p.email) === pk,
        ) ||
        null;

      const sellerReview = await runSellerComparisonReview({
        sellerName: matchedSeller.name,
        orderProductName: matchedOrder?.productName || String(productName).trim(),
        orderDetails: matchedOrder?.productDetails || `Order ${orderId} matched via phone + email.`,
        claimedDamageType: validDamageType!,
        returnPhotoDataUrl: String(returnPhotoDataUrl),
        deliveryPhotoDataUrl: activeProof ? activeProof.photoDataUrl : null,
        deliveryProofId: activeProof ? activeProof.id : null,
        customerNote: String(customerNote || ''),
        visionDetection,
      });

      let finalStatus: ReturnStatus = 'routed_to_seller';
      if (sellerReview.decision === 'PHYSICAL_DAMAGE_VERIFIED') {
        finalStatus = 'approved_return';
      } else if (
        sellerReview.decision === 'HUMAN_REVIEW_INTERNAL_OR_SOFTWARE' ||
        validDamageType === 'internal'
      ) {
        finalStatus = 'human_review_required';
      } else if (sellerReview.decision === 'PRODUCT_MISMATCH') {
        finalStatus = 'rejected_mismatch';
      } else if (sellerReview.decision === 'NO_DAMAGE_FOUND') {
        finalStatus = customerTriage.humanAttentionNeeded ? 'human_review_required' : 'rejected_no_damage';
      }

      const record: ReturnRequest = {
        id: `RET-${Math.floor(1000 + Math.random() * 8999)}`,
        orderId: String(orderId).trim(),
        customerId: matchedOrder?.customerId || user.customerId || 'CUST-0000',
        customerUserId: user.id,
        customerName: matchedOrder?.customerName || user.name,
        phoneNumber: String(phoneNumber).trim(),
        email: normalizeEmail(email),
        productName: String(productName).trim(),
        productCategory: String(productCategory || matchedOrder?.productCategory || 'General'),
        claimedDamageType: validDamageType!,
        customerNote: String(customerNote || ''),
        uploadedImageDataUrl: String(uploadedImageDataUrl),
        uploadedVideoId: uploadedVideo!.id,
        uploadedVideoUrl: buildVideoUrl(uploadedVideo!.id),
        liveCamVerified: true,
        liveCamScanCount: Number(liveCamScanCount),
        returnPhotoDataUrl: String(returnPhotoDataUrl),
        visionDetection,
        customerTriage,
        brokerValidationPassed: true,
        brokerMissingFields: [],
        agentCheck,
        brokerQueries,
        matchedSellerId: matchedSeller.id,
        matchedSellerName: matchedSeller.name,
        matchedBillId: matchedOrder?.billId || null,
        deliveryProofSnapshot: activeProof
          ? {
              id: activeProof.id,
              photoDataUrl: activeProof.photoDataUrl,
              deliveredAt: activeProof.deliveredAt,
              expiresAt: activeProof.expiresAt,
              deliveryAgentName: activeProof.deliveryAgentName,
            }
          : null,
        sellerReview,
        status: finalStatus,
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      store.returnRequests.unshift(record);
      saveStore(store);
      res.status(201).json(record);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Return submission failed.';
      res.status(502).json({ error: message });
    }
  });

  // Seller manual resolution (strictly scoped to the owning seller!)
  app.patch('/api/returns/:id/resolve', requireAuth, requireVerified, requireAuthorize(['seller'], 'returns:resolve'), (req: AuthedRequest, res) => {
    const store = loadStore();
    const record = store.returnRequests.find((r) => r.id === req.params.id);
    if (!record) {
      res.status(404).json({ error: 'Return request not found.' });
      return;
    }
    if (record.matchedSellerId !== req.authUser!.sellerId) {
      res.status(403).json({ error: 'You do not have permission to resolve this return request.' });
      return;
    }

    const { action, note } = req.body ?? {};
    const validActions = ['approve_refund', 'approve_replacement', 'request_inspection', 'reject_return'];
    if (!validActions.includes(action)) {
      res.status(400).json({ error: 'Invalid resolution action.' });
      return;
    }

    record.sellerOverrideAction = action;
    record.sellerOverrideNote = String(note || '').trim();
    record.status =
      action === 'reject_return'
        ? 'rejected_no_damage'
        : action === 'request_inspection'
          ? 'human_review_required'
          : 'resolved_by_seller';
    record.updatedAt = new Date().toISOString();

    saveStore(store);
    res.json(record);
  });

  // Vite dev middleware vs static production serving
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distPath, 'index.html'));
      });
    }
  }

  const server = http.createServer(app);

  // Authenticated WebSocket for optional Gemini Live Voice + Video (/api/live-cam?token=...)
  const wss = new WebSocketServer({ server, path: '/api/live-cam' });

  wss.on('connection', async (clientWs: WebSocket, req) => {
    const reqUrl = new URL(req.url || '/api/live-cam', `http://${req.headers.host || 'localhost'}`);
    const token = reqUrl.searchParams.get('token');
    const user = getUserBySessionToken(token);
    if (
      !user ||
      user.role !== 'customer' ||
      user.verificationStatus !== 'verified' ||
      !user.authorized ||
      !user.permissions.includes('live_cam:use')
    ) {
      clientWs.send(
        JSON.stringify({
          type: 'error',
          message: 'Verified & authorized customer account required for live camera voice session.',
        }),
      );
      clientWs.close();
      return;
    }

    if (!isGeminiConfigured()) {
      clientWs.send(
        JSON.stringify({
          type: 'error',
          message: 'GEMINI_API_KEY is not configured on the server. Add it in Settings > Secrets.',
        }),
      );
      clientWs.close();
      return;
    }

    let sessionClosed = false;
    let liveSession: Awaited<ReturnType<typeof liveAi.live.connect>> | null = null;

    const sendSafe = (payload: Record<string, unknown>) => {
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(JSON.stringify(payload));
      }
    };

    try {
      liveSession = await liveAi.live.connect({
        model: LIVE_MODEL,
        config: {
          responseModalities: [Modality.AUDIO],
          outputAudioTranscription: {},
          inputAudioTranscription: {},
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Zephyr' } },
          },
          systemInstruction:
            'You are Agent 1, a concise live camera product inspection assistant. Describe what object you see and state clearly in 1 short sentence whether visible physical damage exists.',
        },
        callbacks: {
          onopen: () => sendSafe({ type: 'ready', model: LIVE_MODEL }),
          onmessage: (message: LiveServerMessage) => {
            const content = message.serverContent;
            if (content?.outputTranscription?.text) {
              sendSafe({ type: 'transcript', role: 'agent', text: content.outputTranscription.text });
            }
            if (content?.inputTranscription?.text) {
              sendSafe({ type: 'transcript', role: 'user', text: content.inputTranscription.text });
            }
            for (const part of content?.modelTurn?.parts ?? []) {
              if (part.inlineData?.data) sendSafe({ type: 'audio', data: part.inlineData.data });
              if (part.text) sendSafe({ type: 'transcript', role: 'agent', text: part.text });
            }
            if (content?.interrupted) sendSafe({ type: 'interrupted' });
            if (content?.turnComplete) sendSafe({ type: 'turnComplete' });
          },
          onerror: (err: unknown) => {
            sendSafe({ type: 'error', message: err instanceof Error ? err.message : 'Live voice error.' });
          },
          onclose: () => {
            sessionClosed = true;
            sendSafe({ type: 'closed' });
          },
        },
      });
    } catch (err) {
      sendSafe({ type: 'error', message: err instanceof Error ? err.message : 'Failed to connect Gemini Live API.' });
      clientWs.close();
      return;
    }

    clientWs.on('message', (raw) => {
      if (sessionClosed || !liveSession) return;
      try {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'video' && typeof msg.data === 'string') {
          liveSession.sendRealtimeInput({ video: { data: msg.data, mimeType: 'image/jpeg' } });
        } else if (msg.type === 'audio' && typeof msg.data === 'string') {
          liveSession.sendRealtimeInput({ audio: { data: msg.data, mimeType: 'audio/pcm;rate=16000' } });
        } else if (msg.type === 'prompt' && typeof msg.text === 'string') {
          liveSession.sendRealtimeInput({ text: msg.text });
        }
      } catch {
        // Ignore malformed packets
      }
    });

    clientWs.on('close', () => {
      sessionClosed = true;
      try {
        liveSession?.close();
      } catch {
        // Ignore
      }
    });
  });

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`VeriReturn server running on http://localhost:${PORT}`);
  });
}

bootstrapServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
