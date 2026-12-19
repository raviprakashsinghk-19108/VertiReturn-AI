import 'dotenv/config';
import http from 'http';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import express, { Request } from 'express';
import { WebSocketServer, WebSocket } from 'ws';
import { LiveServerMessage, Modality } from '@google/genai';
import {
  verifyPassword,
  safeSecretEqual,
  verifyMediaToken,
  buildVideoUrl,
  normalizePhone,
  normalizeEmail,
  makePrimaryKey,
  DEFAULT_ROLE_PERMISSIONS,
  ASSIGNABLE_USER_PERMISSIONS,
  SEVEN_DAYS_MS,
  UPLOADS_DIR,
} from './server/store.ts';
import {
  addAuditLog,
  claimAdminAccount,
  createDbSession,
  createDeliveryProofRecord,
  createReturnRequestRecord,
  createSellerBill,
  createVideoRecord,
  ensureEnvAdminUser,
  ensureSellerProfileForUser,
  findDeliveryProofById,
  findRegisteredCustomerByPk,
  findReturnRequestById,
  findUserByEmail,
  findUserById,
  findVerifiedSellerById,
  findVideoById,
  findVideoOwnedByUser,
  getAdminAgentSettings,
  hasClaimedAdmin,
  listActiveSellersWithCounts,
  listAllReturnRequests,
  listAllUsers,
  listAuditLogs,
  listDeliveryProofsForCustomer,
  listDeliveryProofsForDeliveryUser,
  listDeliveryProofsForSeller,
  listExpiryLogsForSeller,
  listOrdersForCustomer,
  listOrdersForSeller,
  listReturnRequestsForCustomer,
  listReturnRequestsForSeller,
  purgeExpiredDeliveryProofsDb,
  purgeExpiredSessions,
  registerLocalAccount,
  removeDbSession,
  runAgentCheckLookupDb,
  sanitizeStoredUser,
  updateAdminAgentSettings,
  updateReturnResolution,
  updateUserRecord,
  upsertFirebaseUser,
  upsertOrderFromDelivery,
  type StoredUserRecord,
} from './src/db/repository.ts';
import {
  requireAuth,
  requireAuthorize,
  requireFirebaseTokenOnly,
  requireVerified,
  resolveUserFromToken,
  type AuthedRequest,
} from './src/middleware/auth.ts';
import {
  liveAi,
  isGeminiConfigured,
  scanLiveFrame,
  analyzeCustomerFrame,
  runSellerComparisonReview,
  runAdminAccessAgent,
  verifyDeliveryProofPhoto,
  LIVE_MODEL,
  VISION_MODEL,
} from './server/gemini.ts';
import type {
  UserRole,
  Permission,
  DamageType,
  DeliveryProof,
  CustomerTriageResult,
  BrokerSellerQuery,
  ReturnRequest,
  ReturnStatus,
} from './src/types.ts';

const PORT = Number(process.env.PORT) || 3000;
const isProd = process.env.NODE_ENV === 'production';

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

function ensureUploadsDir() {
  if (!fs.existsSync(UPLOADS_DIR)) {
    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  }
}

async function buildRoleState(user: StoredUserRecord) {
  // Strictly block all business data for unverified or unauthorized users
  if (user.verificationStatus !== 'verified' || !user.authorized) {
    return {
      user: sanitizeStoredUser(user),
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

  const sellerRegistry = await listActiveSellersWithCounts();
  const sellerNameById = new Map(sellerRegistry.map((s) => [s.id, s.name]));
  const enrichProof = (p: DeliveryProof): DeliveryProof => ({
    ...p,
    sellerName: p.sellerName || sellerNameById.get(p.sellerId) || p.sellerId,
    deliveryVideoUrl: p.deliveryVideoId ? buildVideoUrl(p.deliveryVideoId) : p.deliveryVideoUrl,
  });

  if (user.role === 'admin') {
    const canVerify = user.permissions.includes('users:verify');
    const [allUsers, logs, returns, agentSettings] = await Promise.all([
      canVerify ? listAllUsers() : Promise.resolve([]),
      canVerify ? listAuditLogs(200) : Promise.resolve([]),
      user.permissions.includes('broker:view') ? listAllReturnRequests() : Promise.resolve([]),
      canVerify ? getAdminAgentSettings() : Promise.resolve(undefined),
    ]);
    return {
      user: sanitizeStoredUser(user),
      sellers: sellerRegistry,
      orders: [],
      deliveryProofs: [],
      returnRequests: returns,
      expiryLogs: [],
      adminUsers: allUsers.map(sanitizeStoredUser),
      auditLogs: logs,
      adminAgentSettings: agentSettings,
      serverTime: new Date().toISOString(),
      geminiConfigured: isGeminiConfigured(),
      liveModel: LIVE_MODEL,
      visionModel: VISION_MODEL,
    };
  }

  if (user.role === 'customer') {
    const [myOrders, myProofs, myReturns] = await Promise.all([
      listOrdersForCustomer(user.id, user.phoneNumber, user.email),
      listDeliveryProofsForCustomer(user.id, user.phoneNumber, user.email),
      listReturnRequestsForCustomer(user.id, user.phoneNumber, user.email),
    ]);
    return {
      user: sanitizeStoredUser(user),
      sellers: sellerRegistry,
      orders: myOrders,
      deliveryProofs: myProofs.map(enrichProof),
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
    const [myProofs, myReturns, myOrders, myExpiryLogs] = await Promise.all([
      user.permissions.includes('proofs:view') && sellerId
        ? listDeliveryProofsForSeller(sellerId)
        : Promise.resolve([]),
      sellerId ? listReturnRequestsForSeller(sellerId) : Promise.resolve([]),
      sellerId ? listOrdersForSeller(sellerId) : Promise.resolve([]),
      sellerId ? listExpiryLogsForSeller(sellerId) : Promise.resolve([]),
    ]);
    return {
      user: sanitizeStoredUser(user),
      sellers: sellerRegistry,
      orders: myOrders,
      deliveryProofs: myProofs.map(enrichProof),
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
    ? await listDeliveryProofsForDeliveryUser(user.id)
    : [];
  return {
    user: sanitizeStoredUser(user),
    sellers: sellerRegistry,
    orders: [],
    deliveryProofs: myProofs.map(enrichProof),
    returnRequests: [],
    expiryLogs: [],
    serverTime: new Date().toISOString(),
    geminiConfigured: isGeminiConfigured(),
    liveModel: LIVE_MODEL,
    visionModel: VISION_MODEL,
  };
}

function handleRouteError(res: Response, context: string, error: unknown) {
  console.error(`Route error [${context}]:`, error);
  res.status(500).json({ error: 'Database query failed. Please try again later.' });
}

/**
 * Executes the Gemini Admin Access Agent on a pending non-admin user.
 * Grants ONLY the user's requested role permissions (customer/seller/delivery).
 * Never grants admin access and never re-approves rejected/suspended accounts.
 */
async function executeAdminAccessAgentForUser(
  target: StoredUserRecord,
  triggerActor: { id: string; email: string } = {
    id: 'ai_access_agent',
    email: 'ai-access-agent@verireturn.local',
  },
): Promise<{ user: StoredUserRecord; decision: Awaited<ReturnType<typeof runAdminAccessAgent>> }> {
  if (
    target.role === 'admin' ||
    target.verificationStatus !== 'pending'
  ) {
    throw new Error('AI Access Agent can only evaluate pending Customer, Seller, or Delivery accounts.');
  }

  const decision = await runAdminAccessAgent({
    role: target.role,
    name: target.name,
    email: target.email,
    phoneNumber: target.phoneNumber,
    storeName: target.storeName,
    category: target.category,
    city: target.city,
  });

  if (decision.approved) {
    // Strictly clamp to the user's requested non-admin role and its exact default permissions
    const rolePerms = [...DEFAULT_ROLE_PERMISSIONS[target.role]];
    const now = new Date();
    const updated =
      (await updateUserRecord(target.id, {
        verificationStatus: 'verified',
        authorized: true,
        permissions: rolePerms,
        verifiedAt: now,
        verifiedBy: `ai-access-agent (${decision.modelUsed})`,
        verificationNote: `AI Access Agent approved (${Math.round(decision.confidence * 100)}%): ${decision.reason}`,
      })) || target;

    if (updated.role === 'seller') {
      await ensureSellerProfileForUser(updated);
    }

    await addAuditLog({
      targetUserId: updated.id,
      targetEmail: updated.email,
      actorUserId: triggerActor.id,
      actorEmail: triggerActor.email,
      action: 'ai_agent_verified',
      details: `AI Agent granted ${updated.role} access (${rolePerms.length} permissions). Reason: ${decision.reason}`,
    });

    return { user: updated, decision };
  }

  const flaggedNote = `AI Access Agent flagged for manual review: ${decision.reason}`;
  const updated =
    (await updateUserRecord(target.id, {
      verificationNote: flaggedNote,
    })) || target;

  await addAuditLog({
    targetUserId: updated.id,
    targetEmail: updated.email,
    actorUserId: triggerActor.id,
    actorEmail: triggerActor.email,
    action: 'ai_agent_flagged',
    details: `Flagged (${decision.riskFlags.join(', ') || 'review_needed'}): ${decision.reason}`,
  });

  return { user: updated, decision };
}

type Response = express.Response;

async function bootstrapServer() {
  const app = express();
  app.use(express.json({ limit: '25mb' }));
  ensureUploadsDir();

  // Periodic background sweep for expired 7-day delivery proofs & sessions.
  // No eager startup probe is executed so pg.Pool connects lazily on demand.
  const cleanupTimer = setInterval(() => {
    void purgeExpiredDeliveryProofsDb().catch((err) => {
      console.error('Scheduled proof cleanup failed:', err);
    });
    void purgeExpiredSessions().catch((err) => {
      console.error('Scheduled session cleanup failed:', err);
    });
  }, 60_000);
  cleanupTimer.unref();

  // ---------------------------------------------------------------------------
  // AUTH ROUTES (Firebase Google Sign-In + PostgreSQL Email/Password & Admin)
  // ---------------------------------------------------------------------------
  app.post('/api/auth/firebase-sync', requireFirebaseTokenOnly, async (req: AuthedRequest, res) => {
    try {
      const decoded = req.firebaseToken!;
      const email = normalizeEmail(decoded.email || '');
      if (!email) {
        res.status(400).json({ error: 'Google account email is required.' });
        return;
      }

      const { role, phoneNumber, storeName, category, city } = req.body ?? {};
      const validRoles: Array<Exclude<UserRole, 'admin'>> = ['customer', 'seller', 'delivery'];
      const chosenRole = validRoles.includes(role) ? role : undefined;

      if (chosenRole === 'seller' && storeName !== undefined && !String(storeName).trim()) {
        res.status(400).json({ error: 'Store name is required for seller accounts.' });
        return;
      }

      const { user, isNew } = await upsertFirebaseUser({
        uid: decoded.uid,
        email,
        name: String(decoded.name || req.body?.name || email.split('@')[0]).trim(),
        role: chosenRole,
        phoneNumber: phoneNumber ? String(phoneNumber).trim() : undefined,
        storeName: storeName ? String(storeName).trim() : undefined,
        category: category ? String(category).trim() : undefined,
        city: city ? String(city).trim() : undefined,
      });

      const needsProfile =
        user.role !== 'admin' &&
        (!normalizePhone(user.phoneNumber) ||
          (user.role === 'seller' && !String(user.storeName || '').trim()));

      let finalUser = user;
      if (!needsProfile && finalUser.role !== 'admin' && finalUser.verificationStatus === 'pending') {
        const settings = await getAdminAgentSettings();
        if (settings.autoApproveEnabled) {
          const evaluated = await executeAdminAccessAgentForUser(finalUser);
          finalUser = evaluated.user;
        }
      }

      const state = await buildRoleState(finalUser);
      res.json({ isNew, needsProfile, state });
    } catch (error) {
      handleRouteError(res, 'firebase-sync', error);
    }
  });

  app.get('/api/auth/admin-status', async (_req, res) => {
    try {
      const adminClaimed = await hasClaimedAdmin();
      const envPasscodeConfigured = Boolean(getEnvAdminPasscode());
      res.json({ adminClaimed, envPasscodeConfigured });
    } catch (error) {
      handleRouteError(res, 'admin-status', error);
    }
  });

  app.post('/api/auth/admin-setup', async (req, res) => {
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
      const { user, token } = await claimAdminAccount({
        name: String(name).trim(),
        email: cleanEmail,
        password: cleanPassword,
      });
      res.status(201).json({ token, state: await buildRoleState(user) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Admin setup failed.';
      if (msg.includes('Database query failed')) {
        handleRouteError(res, 'admin-setup', err);
        return;
      }
      res.status(403).json({ error: msg });
    }
  });

  app.post('/api/auth/admin-login', async (req, res) => {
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

    try {
      const envPasscode = getEnvAdminPasscode();
      if (envPasscode) {
        if (!safeSecretEqual(cleanPassword, envPasscode)) {
          res.status(401).json({ error: 'Invalid administrator credentials.' });
          return;
        }
        const admin = await ensureEnvAdminUser();
        const token = await createDbSession(admin.id);
        res.json({ token, state: await buildRoleState(admin) });
        return;
      }

      const cleanEmail = normalizeEmail(email);
      if (!cleanEmail) {
        res.status(400).json({ error: 'Admin email and password are required.' });
        return;
      }
      const admin = await findUserByEmail(cleanEmail);
      if (
        !admin ||
        admin.role !== 'admin' ||
        !admin.passwordHash ||
        !verifyPassword(cleanPassword, admin.passwordHash)
      ) {
        res.status(401).json({ error: 'Invalid administrator credentials.' });
        return;
      }

      const token = await createDbSession(admin.id);
      res.json({ token, state: await buildRoleState(admin) });
    } catch (error) {
      handleRouteError(res, 'admin-login', error);
    }
  });

  app.post('/api/auth/register', async (req, res) => {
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
      const { user, token } = await registerLocalAccount({
        role,
        name: cleanName,
        email: cleanEmail,
        phoneNumber: cleanPhone,
        password: cleanPassword,
        storeName,
        category,
        city,
      });

      let finalUser = user;
      const settings = await getAdminAgentSettings();
      if (settings.autoApproveEnabled && finalUser.verificationStatus === 'pending') {
        const evaluated = await executeAdminAccessAgentForUser(finalUser);
        finalUser = evaluated.user;
      }

      res.status(201).json({ token, state: await buildRoleState(finalUser) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Registration failed.';
      if (msg.includes('Database query failed')) {
        handleRouteError(res, 'register', err);
        return;
      }
      res.status(409).json({ error: msg });
    }
  });

  app.post('/api/auth/login', async (req, res) => {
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

    try {
      const user = await findUserByEmail(cleanEmail);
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

      const token = await createDbSession(user.id);
      res.json({ token, state: await buildRoleState(user) });
    } catch (error) {
      handleRouteError(res, 'login', error);
    }
  });

  app.post('/api/auth/logout', requireAuth, async (req: AuthedRequest, res) => {
    try {
      if (req.authToken && req.authToken.split('.').length !== 3) {
        await removeDbSession(req.authToken);
      }
      res.json({ ok: true });
    } catch (error) {
      handleRouteError(res, 'logout', error);
    }
  });

  app.get('/api/state', requireAuth, async (req: AuthedRequest, res) => {
    try {
      res.json(await buildRoleState(req.authUser!));
    } catch (error) {
      handleRouteError(res, 'state', error);
    }
  });

  // ---------------------------------------------------------------------------
  // ADMIN VERIFICATION & AUTHORIZATION ROUTES
  // ---------------------------------------------------------------------------
  app.get(
    '/api/admin/users',
    requireAuth,
    requireVerified,
    requireAuthorize(['admin'], 'users:verify'),
    async (_req: AuthedRequest, res) => {
      try {
        const [allUsers, logs] = await Promise.all([listAllUsers(), listAuditLogs(200)]);
        res.json({
          users: allUsers.map(sanitizeStoredUser),
          auditLogs: logs,
        });
      } catch (error) {
        handleRouteError(res, 'admin/users', error);
      }
    },
  );

  app.patch(
    '/api/admin/users/:id/verify',
    requireAuth,
    requireVerified,
    requireAuthorize(['admin'], 'users:verify'),
    async (req: AuthedRequest, res) => {
      try {
        const target = await findUserById(String(req.params.id));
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
        const now = new Date();
        const cleanNote = String(note || '').trim().slice(0, 300);

        let updated: StoredUserRecord | null = null;
        if (action === 'verify') {
          const requestedPerms = Array.isArray(permissions)
            ? permissions.filter((p): p is Permission => ASSIGNABLE_USER_PERMISSIONS.includes(p))
            : DEFAULT_ROLE_PERMISSIONS[target.role];
          const finalPerms = [...new Set(requestedPerms)];
          updated = await updateUserRecord(target.id, {
            verificationStatus: 'verified',
            authorized: true,
            permissions: finalPerms,
            verifiedAt: now,
            verifiedBy: actor.email,
            verificationNote: cleanNote || 'Verified and authorized by administrator.',
          });

          if (updated && updated.role === 'seller') {
            await ensureSellerProfileForUser(updated);
          }

          await addAuditLog({
            targetUserId: target.id,
            targetEmail: target.email,
            actorUserId: actor.id,
            actorEmail: actor.email,
            action: 'verified',
            details: `Verified as ${target.role} with ${finalPerms.length} permission(s).`,
          });
        } else if (action === 'reject') {
          const reason = cleanNote || 'Verification rejected by administrator.';
          updated = await updateUserRecord(target.id, {
            verificationStatus: 'rejected',
            authorized: false,
            permissions: [],
            verifiedBy: actor.email,
            verificationNote: reason,
          });
          await addAuditLog({
            targetUserId: target.id,
            targetEmail: target.email,
            actorUserId: actor.id,
            actorEmail: actor.email,
            action: 'rejected',
            details: reason,
          });
        } else {
          const reason = cleanNote || 'Account suspended and authorization revoked.';
          updated = await updateUserRecord(target.id, {
            verificationStatus: 'suspended',
            authorized: false,
            permissions: [],
            verifiedBy: actor.email,
            verificationNote: reason,
          });
          await addAuditLog({
            targetUserId: target.id,
            targetEmail: target.email,
            actorUserId: actor.id,
            actorEmail: actor.email,
            action: 'suspended',
            details: reason,
          });
        }

        res.json(sanitizeStoredUser(updated || target));
      } catch (error) {
        handleRouteError(res, 'admin/verify', error);
      }
    },
  );

  app.patch(
    '/api/admin/users/:id/authorization',
    requireAuth,
    requireVerified,
    requireAuthorize(['admin'], 'users:authorize'),
    async (req: AuthedRequest, res) => {
      try {
        const target = await findUserById(String(req.params.id));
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
        const patch: {
          role?: UserRole;
          permissions?: Permission[];
          authorized?: boolean;
        } = {};

        if (role !== undefined) {
          if (!['customer', 'seller', 'delivery'].includes(role)) {
            res.status(400).json({ error: 'Invalid role selection.' });
            return;
          }
          patch.role = role;
        }

        if (Array.isArray(permissions)) {
          patch.permissions = [
            ...new Set(
              permissions.filter((p): p is Permission => ASSIGNABLE_USER_PERMISSIONS.includes(p)),
            ),
          ];
        }

        if (typeof authorized === 'boolean') {
          patch.authorized = authorized;
        }

        const updated = await updateUserRecord(target.id, patch);
        if (updated && updated.role === 'seller') {
          await ensureSellerProfileForUser(updated);
        }

        const finalUser = updated || target;
        await addAuditLog({
          targetUserId: finalUser.id,
          targetEmail: finalUser.email,
          actorUserId: req.authUser!.id,
          actorEmail: req.authUser!.email,
          action: 'authorization_updated',
          details: `Role=${finalUser.role}, authorized=${finalUser.authorized}, permissions=${finalUser.permissions.join(', ') || 'none'}.`,
        });

        res.json(sanitizeStoredUser(finalUser));
      } catch (error) {
        handleRouteError(res, 'admin/authorization', error);
      }
    },
  );

  // ---------------------------------------------------------------------------
  // ADMIN AI ACCESS AGENT ROUTES
  // ---------------------------------------------------------------------------
  app.patch(
    '/api/admin/agent/settings',
    requireAuth,
    requireVerified,
    requireAuthorize(['admin'], 'users:verify'),
    async (req: AuthedRequest, res) => {
      try {
        const { autoApproveEnabled } = req.body ?? {};
        if (typeof autoApproveEnabled !== 'boolean') {
          res.status(400).json({ error: 'autoApproveEnabled boolean is required.' });
          return;
        }
        const updated = await updateAdminAgentSettings(autoApproveEnabled, req.authUser!.email);
        res.json(updated);
      } catch (error) {
        handleRouteError(res, 'admin/agent/settings', error);
      }
    },
  );

  app.post(
    '/api/admin/users/:id/ai-review',
    requireAuth,
    requireVerified,
    requireAuthorize(['admin'], 'users:verify'),
    async (req: AuthedRequest, res) => {
      try {
        const target = await findUserById(String(req.params.id));
        if (!target) {
          res.status(404).json({ error: 'User not found.' });
          return;
        }
        if (target.role === 'admin' || target.verificationStatus !== 'pending') {
          res.status(400).json({
            error: 'AI Access Agent only reviews pending Customer, Seller, or Delivery accounts.',
          });
          return;
        }
        const result = await executeAdminAccessAgentForUser(target, {
          id: req.authUser!.id,
          email: req.authUser!.email,
        });
        res.json({
          user: sanitizeStoredUser(result.user),
          decision: result.decision,
        });
      } catch (error) {
        handleRouteError(res, 'admin/users/ai-review', error);
      }
    },
  );

  app.post(
    '/api/admin/agent/run-pending',
    requireAuth,
    requireVerified,
    requireAuthorize(['admin'], 'users:verify'),
    async (req: AuthedRequest, res) => {
      try {
        const allUsers = await listAllUsers();
        const pending = allUsers.filter(
          (u) => u.role !== 'admin' && u.verificationStatus === 'pending',
        );
        const actor = { id: req.authUser!.id, email: req.authUser!.email };
        const results: Array<{
          userId: string;
          email: string;
          role: string;
          approved: boolean;
          reason: string;
        }> = [];

        for (const target of pending) {
          const { decision } = await executeAdminAccessAgentForUser(target, actor);
          results.push({
            userId: target.id,
            email: target.email,
            role: target.role,
            approved: decision.approved,
            reason: decision.reason,
          });
        }

        res.json({
          processed: results.length,
          approvedCount: results.filter((r) => r.approved).length,
          flaggedCount: results.filter((r) => !r.approved).length,
          results,
        });
      } catch (error) {
        handleRouteError(res, 'admin/agent/run-pending', error);
      }
    },
  );

  // ---------------------------------------------------------------------------
  // AUTHENTICATED VIDEO UPLOAD & SIGNED MEDIA STREAMING
  // ---------------------------------------------------------------------------
  app.post(
    '/api/uploads/video',
    requireAuth,
    requireVerified,
    (req: AuthedRequest, res, next) => {
      const user = req.authUser;
      const canCustomerUpload = user?.role === 'customer' && user.permissions.includes('media:upload');
      const canDeliveryUpload = user?.role === 'delivery' && user.permissions.includes('delivery:upload');
      if (!user || !user.authorized || (!canCustomerUpload && !canDeliveryUpload)) {
        res.status(403).json({
          error: 'Authorization required: customer (media:upload) or delivery partner (delivery:upload).',
        });
        return;
      }
      next();
    },
    express.raw({
      type: ['video/mp4', 'video/webm', 'video/quicktime', 'application/octet-stream'],
      limit: '15mb',
    }),
    async (req: AuthedRequest, res) => {
      try {
        const contentType = String(req.headers['content-type'] || 'video/mp4')
          .split(';')[0]
          .trim()
          .toLowerCase();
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

        ensureUploadsDir();
        const videoId = `vid_${crypto.randomUUID().slice(0, 12)}`;
        const filename = `${videoId}${ext}`;
        const targetPath = path.resolve(UPLOADS_DIR, filename);
        if (!targetPath.startsWith(UPLOADS_DIR + path.sep)) {
          res.status(400).json({ error: 'Invalid upload destination.' });
          return;
        }

        fs.writeFileSync(targetPath, buf);
        await createVideoRecord({
          id: videoId,
          filename,
          mimeType: contentType,
          ownerUserId: req.authUser!.id,
          sizeBytes: buf.length,
        });

        res.status(201).json({
          videoId,
          videoUrl: buildVideoUrl(videoId),
          sizeBytes: buf.length,
          mimeType: contentType,
        });
      } catch (error) {
        handleRouteError(res, 'uploads/video', error);
      }
    },
  );

  app.get('/api/media/:id', async (req, res) => {
    try {
      const videoId = String(req.params.id || '').trim();
      const sig = String(req.query.sig || '');
      if (!verifyMediaToken(videoId, sig)) {
        res.status(403).json({ error: 'Invalid or expired media signature.' });
        return;
      }

      const meta = await findVideoById(videoId);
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
    } catch (error) {
      handleRouteError(res, 'media', error);
    }
  });

  // ---------------------------------------------------------------------------
  // CUSTOMER SELF-LIST ORDER BLOCKED
  // ---------------------------------------------------------------------------
  app.post(
    '/api/orders',
    requireAuth,
    requireVerified,
    requireAuthorize(['customer'], 'orders:create'),
    (_req: AuthedRequest, res) => {
      res.status(403).json({
        error:
          'Customers cannot manually create orders. Please wait for your delivery partner to deliver your product and upload the handover photo, then select it to request a return.',
      });
    },
  );

  // ---------------------------------------------------------------------------
  // SELLER PANEL: Register Customer Bill (indexed in PostgreSQL composite B-tree)
  // ---------------------------------------------------------------------------
  app.post(
    '/api/seller/bills',
    requireAuth,
    requireVerified,
    requireAuthorize(['seller'], 'bills:manage'),
    async (req: AuthedRequest, res) => {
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

      try {
        const newBill = await createSellerBill({
          billId: String(billId || '').trim() || undefined,
          orderId: cleanOrderId,
          customerName: String(customerName || cleanEmail.split('@')[0]).trim(),
          phoneNumber: cleanPhone,
          email: cleanEmail,
          productName: cleanProductName,
          productCategory: String(productCategory || req.authUser!.category || 'Electronics').trim(),
          productDetails: `Billed under ${String(billId || '').trim() || 'generated invoice'} by ${req.authUser!.storeName || req.authUser!.name}.`,
          sellerId,
          orderValueInr: Number(orderValueInr) > 0 ? Number(orderValueInr) : 0,
        });
        res.status(201).json(newBill);
      } catch (error) {
        handleRouteError(res, 'seller/bills', error);
      }
    },
  );

  // ---------------------------------------------------------------------------
  // DELIVERY PANEL: Send delivery proof photo -> BOTH Customer & Seller dashboards
  // ---------------------------------------------------------------------------
  app.post(
    '/api/delivery-proofs',
    requireAuth,
    requireVerified,
    requireAuthorize(['delivery'], 'delivery:upload'),
    async (req: AuthedRequest, res) => {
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
        photo2DataUrl,
        deliveryVideoId,
        notes,
      } = req.body ?? {};

      const cleanOrderId = String(orderId || '').trim();
      const cleanCustomerId = String(customerId || '').trim();
      const cleanCustomerName = String(customerName || '').trim();
      const cleanPhone = String(phoneNumber || '').trim();
      const cleanEmail = normalizeEmail(email);
      const cleanProductName = String(productName || '').trim();
      const cleanPhoto = String(photoDataUrl || '').trim();
      const cleanPhoto2 = String(photo2DataUrl || '').trim();
      const cleanVideoId = String(deliveryVideoId || '').trim();

      if (
        !cleanOrderId ||
        !cleanCustomerId ||
        !cleanCustomerName ||
        !normalizePhone(cleanPhone) ||
        !cleanEmail.includes('@') ||
        !cleanProductName ||
        !cleanPhoto ||
        !cleanPhoto2 ||
        !cleanVideoId
      ) {
        res.status(400).json({
          error:
            'Order ID, Customer ID, Customer Name, Phone Number, Email ID, Product Name, 2 delivery photos, and 1 delivery video are all required.',
        });
        return;
      }

      if (
        !/^data:image\/(?:jpeg|jpg|png|webp);base64,/i.test(cleanPhoto) ||
        !/^data:image\/(?:jpeg|jpg|png|webp);base64,/i.test(cleanPhoto2)
      ) {
        res.status(400).json({ error: 'Both delivery proof photos must be captured or uploaded JPG/PNG/WebP images.' });
        return;
      }

      try {
        const uploadedVideo = await findVideoOwnedByUser(cleanVideoId, user.id);
        if (!uploadedVideo) {
          res.status(400).json({
            error: 'A valid delivery product video uploaded by your account is required.',
          });
          return;
        }
        const signedVideoUrl = buildVideoUrl(uploadedVideo.id);

        const seller = await findVerifiedSellerById(String(sellerId || ''));
        if (!seller) {
          res.status(400).json({ error: 'Please select a verified and authorized seller.' });
          return;
        }

        const nowMs = Date.now();
        const deliveredAt = new Date(nowMs);
        const expiresAt = new Date(nowMs + SEVEN_DAYS_MS);
        const matchedCustomerUser = await findRegisteredCustomerByPk(cleanPhone, cleanEmail);

        const linkedBillId = await upsertOrderFromDelivery({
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
          deliveredAt,
        });

        const aiDeliveryStatus = await verifyDeliveryProofPhoto({
          photoDataUrl: cleanPhoto,
          productName: cleanProductName,
          notes: String(notes || '').trim(),
        });

        const proof = await createDeliveryProofRecord({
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
          photo2DataUrl: cleanPhoto2,
          deliveryVideoId: uploadedVideo.id,
          deliveryVideoUrl: signedVideoUrl,
          deliveryAgentName: user.name,
          notes: String(notes || 'Doorstep delivery 2 photos & 1 video recorded upon handover.').trim(),
          aiDeliveryStatus,
          deliveredAt,
          expiresAt,
        });

        res.status(201).json(proof);
      } catch (error) {
        handleRouteError(res, 'delivery-proofs', error);
      }
    },
  );

  // ---------------------------------------------------------------------------
  // AGENT 1: REAL-TIME LIVE BOUNDING-BOX SCANNER
  // ---------------------------------------------------------------------------
  app.post(
    '/api/agents/live-scan',
    requireAuth,
    requireVerified,
    requireAuthorize(['customer'], 'live_cam:use'),
    async (req, res) => {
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
    },
  );

  app.post(
    '/api/agents/vision-detect',
    requireAuth,
    requireVerified,
    requireAuthorize(['customer'], 'live_cam:use'),
    async (req, res) => {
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
              summary:
                'No visible external physical damage detected on camera. Agent 2 logged Internal Damage / Software Damage and flagged Human Manual Attention Needed.',
              recommendedNextStep: 'Forward to Broker Agent with Human Manual Attention Needed attached.',
              processedAt: new Date().toISOString(),
            };

        res.json({ vision, triage });
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Vision detection failed.';
        res.status(502).json({ error: message });
      }
    },
  );

  // ---------------------------------------------------------------------------
  // SUBMIT RETURN REQUEST -> AGENT CHECK (PostgreSQL) -> SELLER REVIEW AGENT
  // ---------------------------------------------------------------------------
  app.post(
    '/api/agents/submit-return',
    requireAuth,
    requireVerified,
    requireAuthorize(['customer'], 'returns:submit'),
    async (req: AuthedRequest, res) => {
      try {
        const user = req.authUser!;
        const {
          deliveryProofId,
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

        await purgeExpiredDeliveryProofsDb();

        const cleanProofId = String(deliveryProofId || '').trim();
        if (!cleanProofId) {
          res.status(400).json({
            error: 'Return request blocked. You must select a delivered product uploaded by your delivery partner.',
            missingFields: ['Delivered Product Selection'],
          });
          return;
        }

        const selectedProof = await findDeliveryProofById(cleanProofId);
        if (!selectedProof) {
          res.status(400).json({
            error: 'Selected delivered product was not found or its 7-day return policy window has expired.',
          });
          return;
        }

        const userPk = makePrimaryKey(user.phoneNumber, user.email);
        const proofPk = makePrimaryKey(selectedProof.phoneNumber, selectedProof.email);
        if (selectedProof.customerUserId !== user.id && proofPk !== userPk) {
          res.status(403).json({
            error: 'You are not authorized to request a return for this delivered order.',
          });
          return;
        }

        const orderId = selectedProof.orderId;
        const phoneNumber = selectedProof.phoneNumber;
        const email = selectedProof.email;
        const productName = selectedProof.productName;

        const missing: string[] = [];
        const validDamageType: DamageType | null =
          claimedDamageType === 'internal' || claimedDamageType === 'external'
            ? claimedDamageType
            : null;
        if (!validDamageType) missing.push('Damage Type (Internal or External)');

        if (!String(uploadedImageDataUrl || '').startsWith('data:image/')) {
          missing.push('Uploaded Product Image');
        }

        const uploadedVideo = await findVideoOwnedByUser(String(uploadedVideoId || ''), user.id);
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

        const nowIso = new Date().toISOString();
        const checkResult = await runAgentCheckLookupDb({
          phoneNumber: String(phoneNumber),
          email: String(email),
          orderId: String(orderId),
          productName: String(productName),
        });

        const matchedSeller = checkResult.matchedSeller;
        const matchedOrder = checkResult.matchedBill;
        const agentCheck = checkResult.report;

        const brokerQueries: BrokerSellerQuery[] =
          matchedSeller && matchedOrder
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
            id: `RET-${crypto.randomInt(1000, 9999)}`,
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
          const saved = await createReturnRequestRecord(unmatchedReq);
          res.status(201).json(saved);
          return;
        }

        const sellerReview = await runSellerComparisonReview({
          sellerName: matchedSeller.name,
          orderProductName: matchedOrder?.productName || String(productName).trim(),
          orderDetails:
            matchedOrder?.productDetails || `Order ${orderId} matched via phone + email.`,
          claimedDamageType: validDamageType!,
          returnPhotoDataUrl: String(returnPhotoDataUrl),
          deliveryPhotoDataUrl: selectedProof.photoDataUrl,
          deliveryProofId: selectedProof.id,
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
          finalStatus = customerTriage.humanAttentionNeeded
            ? 'human_review_required'
            : 'rejected_no_damage';
        }

        const record: ReturnRequest = {
          id: `RET-${crypto.randomInt(1000, 9999)}`,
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
          deliveryProofSnapshot: {
            id: selectedProof.id,
            photoDataUrl: selectedProof.photoDataUrl,
            deliveredAt: selectedProof.deliveredAt,
            expiresAt: selectedProof.expiresAt,
            deliveryAgentName: selectedProof.deliveryAgentName,
          },
          sellerReview,
          status: finalStatus,
          createdAt: nowIso,
          updatedAt: nowIso,
        };

        const saved = await createReturnRequestRecord(record);
        res.status(201).json(saved);
      } catch (err) {
        if (err instanceof Error && err.message.includes('Database query failed')) {
          handleRouteError(res, 'submit-return', err);
          return;
        }
        const message = err instanceof Error ? err.message : 'Return submission failed.';
        res.status(502).json({ error: message });
      }
    },
  );

  // Seller manual resolution (strictly scoped to the owning seller!)
  app.patch(
    '/api/returns/:id/resolve',
    requireAuth,
    requireVerified,
    requireAuthorize(['seller'], 'returns:resolve'),
    async (req: AuthedRequest, res) => {
      try {
        const record = await findReturnRequestById(String(req.params.id));
        if (!record) {
          res.status(404).json({ error: 'Return request not found.' });
          return;
        }
        if (record.matchedSellerId !== req.authUser!.sellerId) {
          res.status(403).json({ error: 'You do not have permission to resolve this return request.' });
          return;
        }

        const { action, note } = req.body ?? {};
        const validActions = [
          'approve_refund',
          'approve_replacement',
          'request_inspection',
          'reject_return',
        ];
        if (!validActions.includes(action)) {
          res.status(400).json({ error: 'Invalid resolution action.' });
          return;
        }

        const nextStatus: ReturnStatus =
          action === 'reject_return'
            ? 'rejected_no_damage'
            : action === 'request_inspection'
              ? 'human_review_required'
              : 'resolved_by_seller';

        const updated = await updateReturnResolution(
          record.id,
          action,
          String(note || '').trim(),
          nextStatus,
        );
        res.json(updated);
      } catch (error) {
        handleRouteError(res, 'returns/resolve', error);
      }
    },
  );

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
    let user: StoredUserRecord | null = null;
    try {
      const resolved = await resolveUserFromToken(token);
      user = resolved?.user || null;
    } catch {
      user = null;
    }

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

    const claimedProduct = (reqUrl.searchParams.get('claimedProduct') || '').trim().slice(0, 120);
    const damageType = (reqUrl.searchParams.get('damageType') || '').trim().slice(0, 20);
    let sessionClosed = false;
    let liveSession: Awaited<ReturnType<typeof liveAi.live.connect>> | null = null;

    const sendSafe = (payload: Record<string, unknown>) => {
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(JSON.stringify(payload));
      }
    };

    try {
      const inspectionContext = claimedProduct
        ? `The customer claims to be returning: "${claimedProduct}"${damageType ? ` (reported as ${damageType} damage)` : ''}.`
        : 'Inspect whatever product the customer shows on camera.';

      liveSession = await liveAi.live.connect({
        model: LIVE_MODEL,
        config: {
          responseModalities: [Modality.AUDIO],
          outputAudioTranscription: {},
          inputAudioTranscription: {},
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Zephyr' } },
          },
          systemInstruction: `You are Agent 1, VeriReturn's live camera AI product inspection and voice assistant.
${inspectionContext}
When inspecting frames or responding to the customer:
1. Clearly name every main object visible in the frame and state whether it matches the claimed ordered product.
2. Describe any visible physical damage (crack, dent, scratch, broken part, liquid mark, torn box), its location, and estimate the severity (none, minor, moderate, or severe) and rough visible damage percentage. If no external physical damage is visible, say so clearly and note it may be an internal or software issue.
3. Keep each spoken reply crisp (1 to 3 short sentences) and natural, matching the user's language (English, Hindi, or Hinglish). Never fabricate damage you cannot clearly see.`,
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
      sendSafe({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to connect Gemini Live API.',
      });
      clientWs.close();
      return;
    }

    clientWs.on('message', (raw) => {
      if (sessionClosed || !liveSession) return;
      try {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'video' && typeof msg.data === 'string' && msg.data.length > 0 && msg.data.length < 400_000) {
          liveSession.sendRealtimeInput({ video: { data: msg.data, mimeType: 'image/jpeg' } });
        } else if (msg.type === 'audio' && typeof msg.data === 'string' && msg.data.length > 0 && msg.data.length < 150_000) {
          liveSession.sendRealtimeInput({ audio: { data: msg.data, mimeType: 'audio/pcm;rate=16000' } });
        } else if (msg.type === 'prompt' && typeof msg.text === 'string' && msg.text.trim().length > 0) {
          liveSession.sendRealtimeInput({ text: msg.text.trim().slice(0, 600) });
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
