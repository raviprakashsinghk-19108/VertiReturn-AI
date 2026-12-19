import type { NextFunction, Request, Response } from 'express';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { adminAuth } from '../lib/firebase-admin.ts';
import {
  getUserBySessionToken,
  upsertFirebaseUser,
  type StoredUserRecord,
} from '../db/repository.ts';
import type { Permission, UserRole } from '../types.ts';

export interface AuthedRequest extends Request {
  authUser?: StoredUserRecord;
  authToken?: string;
  firebaseToken?: DecodedIdToken;
}

export function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  const token = header.slice('Bearer '.length).trim();
  return token.length > 0 ? token : null;
}

export async function resolveUserFromToken(
  token: string | null | undefined,
): Promise<{ user: StoredUserRecord; firebaseToken?: DecodedIdToken } | null> {
  if (!token || typeof token !== 'string') return null;

  // Cryptographic Firebase ID token verification for JWT-formatted Bearer tokens
  if (token.split('.').length === 3) {
    try {
      const decoded = await adminAuth.verifyIdToken(token);
      if (!decoded.email) return null;
      const { user } = await upsertFirebaseUser({
        uid: decoded.uid,
        email: decoded.email,
        name: decoded.name || decoded.email.split('@')[0],
      });
      return { user, firebaseToken: decoded };
    } catch (error) {
      console.error('Error verifying Firebase ID token:', error);
      return null;
    }
  }

  // Fallback for opaque server-issued PostgreSQL session tokens (email/password & admin passcode login)
  const dbUser = await getUserBySessionToken(token);
  if (!dbUser) return null;
  return { user: dbUser };
}

export const requireFirebaseTokenOnly = async (
  req: AuthedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  const token = extractBearerToken(req);
  if (!token || token.split('.').length !== 3) {
    res.status(401).json({ code: 'AUTH_REQUIRED', error: 'Firebase ID token required.' });
    return;
  }
  try {
    req.firebaseToken = await adminAuth.verifyIdToken(token);
    req.authToken = token;
    next();
  } catch (error) {
    console.error('Error verifying Firebase ID token:', error);
    res.status(401).json({ code: 'INVALID_TOKEN', error: 'Unauthorized: Invalid token' });
  }
};

export const requireAuth = async (
  req: AuthedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ code: 'AUTH_REQUIRED', error: 'Authentication required. Please sign in.' });
    return;
  }
  try {
    const resolved = await resolveUserFromToken(token);
    if (!resolved) {
      res.status(401).json({ code: 'AUTH_REQUIRED', error: 'Authentication required. Please sign in.' });
      return;
    }
    req.authUser = resolved.user;
    req.authToken = token;
    req.firebaseToken = resolved.firebaseToken;
    next();
  } catch (error) {
    console.error('Auth middleware database error:', error);
    res.status(500).json({ error: 'Database query failed. Please try again later.' });
  }
};

export function requireVerified(req: AuthedRequest, res: Response, next: NextFunction): void {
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

export function requireAuthorize(roles: UserRole[], requiredPermission: Permission) {
  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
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
