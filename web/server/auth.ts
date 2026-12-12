import { Router } from 'express';
import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import type { AuthConfigResponse, AuthUser, Permission } from '../shared/types.js';
import type { PortalConfig } from './config.js';
import type { PortalDb } from './db.js';

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

interface RawJwtPayload extends jwt.JwtPayload {
  sub?: string;
  id?: string | number;
  userId?: string | number;
  email?: string;
  name?: string;
  fullName?: string;
  role?: string;
  permissions?: unknown;
  scopes?: unknown;
  authSource?: 'standalone' | 'sso';
  user?: {
    id?: string | number;
    email?: string;
    name?: string;
    role?: string;
    permissions?: unknown;
  };
}

function extractPermissions(role: string, rawPerms: unknown): Permission[] {
  const perms = new Set<Permission>();
  const normalizedRole = role.toLowerCase();

  if (normalizedRole === 'super_admin' || normalizedRole === 'admin') {
    perms.add('telecom_view');
    perms.add('telecom_manage');
  }

  const list: string[] = [];
  if (Array.isArray(rawPerms)) {
    for (const item of rawPerms) {
      if (typeof item === 'string') list.push(item);
    }
  } else if (rawPerms && typeof rawPerms === 'object') {
    for (const [k, v] of Object.entries(rawPerms as Record<string, unknown>)) {
      if (v === true) list.push(k);
    }
  }

  for (const item of list) {
    const clean = item.trim().toLowerCase();
    if (clean === 'telecom_manage' || clean === 'telecom:manage' || clean === '*') {
      perms.add('telecom_manage');
      perms.add('telecom_view');
    } else if (clean === 'telecom_view' || clean === 'telecom:view') {
      perms.add('telecom_view');
    }
  }

  return Array.from(perms);
}

export function extractBearerToken(req: Request, allowQueryToken = false): string | null {
  const header = req.headers.authorization;
  if (header && header.startsWith('Bearer ')) {
    const token = header.slice('Bearer '.length).trim();
    if (token) return token;
  }
  const cookieToken =
    typeof req.cookies?.klue_token === 'string'
      ? req.cookies.klue_token
      : typeof req.cookies?.token === 'string'
        ? req.cookies.token
        : null;
  if (cookieToken) return cookieToken;

  if (allowQueryToken && typeof req.query.token === 'string' && req.query.token.trim()) {
    return req.query.token.trim();
  }
  return null;
}

export function verifyPortalToken(
  token: string,
  config: PortalConfig,
  db: PortalDb,
): AuthUser | null {
  let decoded: RawJwtPayload;
  try {
    decoded = jwt.verify(token, config.jwtSecret) as RawJwtPayload;
  } catch {
    return null;
  }

  const nested = decoded.user ?? {};
  const source: 'standalone' | 'sso' =
    decoded.authSource === 'standalone' ? 'standalone' : 'sso';

  if (source === 'standalone' && config.authMode === 'sso') {
    return null;
  }
  if (source === 'sso' && config.authMode === 'standalone') {
    return null;
  }

  const id = String(decoded.sub ?? decoded.id ?? decoded.userId ?? nested.id ?? '').trim();
  const email = String(decoded.email ?? nested.email ?? '').trim();
  const name = String(
    decoded.name ?? decoded.fullName ?? nested.name ?? email ?? 'User',
  ).trim();
  const role = String(decoded.role ?? nested.role ?? 'viewer').trim();

  if (!id && !email) {
    return null;
  }

  // If standalone token, verify the user still exists & is active in SQLite and use fresh permissions
  if (source === 'standalone') {
    const dbUser = db.findUserById(id);
    if (!dbUser || dbUser.active !== 1) {
      return null;
    }
    let parsedPerms: unknown = [];
    try {
      parsedPerms = JSON.parse(dbUser.permissions);
    } catch {
      parsedPerms = [];
    }
    return {
      id: dbUser.id,
      email: dbUser.email,
      name: dbUser.name,
      role: dbUser.role,
      permissions: extractPermissions(dbUser.role, parsedPerms),
      authSource: 'standalone',
    };
  }

  // Shared HR Portal JWT (SSO)
  const rawPerms = decoded.permissions ?? nested.permissions ?? decoded.scopes;
  const permissions = extractPermissions(role, rawPerms);

  return {
    id: id || email,
    email: email || `${id}@sso.local`,
    name,
    role,
    permissions,
    authSource: 'sso',
  };
}

export function createAuthMiddleware(config: PortalConfig, db: PortalDb) {
  const requireAuth = (options?: { allowQueryToken?: boolean }) => {
    return (req: Request, res: Response, next: NextFunction): void => {
      const token = extractBearerToken(req, options?.allowQueryToken ?? false);
      if (!token) {
        res.status(401).json({ error: 'Authentication required' });
        return;
      }
      const user = verifyPortalToken(token, config, db);
      if (!user) {
        res.status(401).json({ error: 'Invalid or expired session token' });
        return;
      }
      req.user = user;
      next();
    };
  };

  const requirePermission = (permission: Permission) => {
    return (req: Request, res: Response, next: NextFunction): void => {
      const user = req.user;
      if (!user) {
        res.status(401).json({ error: 'Authentication required' });
        return;
      }
      const role = user.role.toLowerCase();
      if (role === 'super_admin' || user.permissions.includes(permission)) {
        next();
        return;
      }
      res.status(403).json({
        error: `Missing required permission: ${permission}`,
      });
    };
  };

  const requireAdmin = (req: Request, res: Response, next: NextFunction): void => {
    const user = req.user;
    if (!user) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    const role = user.role.toLowerCase();
    if (role === 'super_admin' || role === 'admin') {
      next();
      return;
    }
    res.status(403).json({ error: 'Administrator access required' });
  };

  return { requireAuth, requirePermission, requireAdmin };
}

export function createAuthRouter(config: PortalConfig, db: PortalDb): Router {
  const router = Router();
  const { requireAuth, requireAdmin } = createAuthMiddleware(config, db);

  router.get('/config', (_req, res) => {
    const payload: AuthConfigResponse = {
      mode: config.authMode,
      standaloneEnabled: config.authMode === 'standalone' || config.authMode === 'hybrid',
      ssoEnabled: config.authMode === 'sso' || config.authMode === 'hybrid',
      defaultBrand: config.defaultBrand,
    };
    res.json(payload);
  });

  router.post('/login', (req, res) => {
    if (config.authMode === 'sso') {
      res.status(403).json({
        error: 'Standalone login is disabled; please sign in via HR Portal SSO',
      });
      return;
    }

    const email = typeof req.body?.email === 'string' ? req.body.email.trim() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!email || !password) {
      res.status(400).json({ error: 'Email and password are required' });
      return;
    }

    const dbUser = db.findUserByEmail(email);
    if (!dbUser || dbUser.active !== 1 || !bcrypt.compareSync(password, dbUser.password_hash)) {
      res.status(401).json({ error: 'Invalid email or password' });
      return;
    }

    let parsedPerms: unknown = [];
    try {
      parsedPerms = JSON.parse(dbUser.permissions);
    } catch {
      parsedPerms = [];
    }
    const permissions = extractPermissions(dbUser.role, parsedPerms);

    const user: AuthUser = {
      id: dbUser.id,
      email: dbUser.email,
      name: dbUser.name,
      role: dbUser.role,
      permissions,
      authSource: 'standalone',
    };

    const token = jwt.sign(
      {
        sub: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        permissions: user.permissions,
        authSource: 'standalone',
      },
      config.jwtSecret,
      { expiresIn: config.jwtExpiresIn as jwt.SignOptions['expiresIn'] },
    );

    res.json({ token, user });
  });

  router.get('/me', requireAuth(), (req, res) => {
    res.json({ user: req.user });
  });

  router.post('/logout', (_req, res) => {
    res.clearCookie('klue_token');
    res.json({ ok: true });
  });

  // Standalone user management (admin only)
  router.get('/users', requireAuth(), requireAdmin, (_req, res) => {
    res.json({ users: db.listUsers() });
  });

  router.post('/users', requireAuth(), requireAdmin, (req, res) => {
    if (config.authMode === 'sso') {
      res.status(400).json({ error: 'User management is handled by HR Portal in SSO mode' });
      return;
    }
    const email = typeof req.body?.email === 'string' ? req.body.email.trim() : '';
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const role = req.body?.role === 'admin' ? 'admin' : 'viewer';
    const permissions = Array.isArray(req.body?.permissions)
      ? (req.body.permissions as Permission[])
      : undefined;

    if (!email || !name || password.length < 6) {
      res.status(400).json({
        error: 'Valid email, name, and password (at least 6 characters) are required',
      });
      return;
    }

    try {
      const created = db.createUser({ email, name, password, role, permissions });
      res.status(201).json({ user: created });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to create user';
      const status = msg.includes('UNIQUE') ? 409 : 400;
      res.status(status).json({
        error: status === 409 ? 'A user with this email already exists' : msg,
      });
    }
  });

  router.patch('/users/:id', requireAuth(), requireAdmin, (req, res) => {
    const id = String(req.params.id);
    const updated = db.updateUser(id, {
      name: typeof req.body?.name === 'string' ? req.body.name : undefined,
      role:
        req.body?.role === 'admin' || req.body?.role === 'viewer'
          ? req.body.role
          : undefined,
      permissions: Array.isArray(req.body?.permissions)
        ? (req.body.permissions as Permission[])
        : undefined,
      active: typeof req.body?.active === 'boolean' ? req.body.active : undefined,
      password: typeof req.body?.password === 'string' ? req.body.password : undefined,
    });
    if (!updated) {
      res.status(404).json({ error: 'User not found' });
      return;
    }
    res.json({ user: updated });
  });

  router.delete('/users/:id', requireAuth(), requireAdmin, (req, res) => {
    const id = String(req.params.id);
    if (req.user?.id === id) {
      res.status(400).json({ error: 'Cannot delete your own active account' });
      return;
    }
    const deleted = db.deleteUser(id);
    if (!deleted) {
      res.status(404).json({ error: 'User not found' });
      return;
    }
    res.status(204).end();
  });

  return router;
}
