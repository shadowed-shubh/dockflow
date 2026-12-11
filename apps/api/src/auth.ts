import bcrypt from 'bcryptjs';
import { Router, type RequestHandler } from 'express';
import rateLimit from 'express-rate-limit';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { jwtSecret, pool } from './db.js';

type User = { id: string; email: string; role: 'admin' | 'operator' | 'viewer' };
const loginInput = z.object({ email: z.string().email().max(254), password: z.string().min(1).max(200) });

export const authRequired: RequestHandler = async (req, res, next) => {
  const token = req.header('authorization')?.match(/^Bearer (.+)$/i)?.[1];
  if (!token) return res.status(401).json({ error: { code: 'UNAUTHENTICATED', message: 'Sign in to continue.' } });
  let userId: string;
  try {
    const payload = jwt.verify(token, jwtSecret);
    if (typeof payload === 'string' || !payload.sub) throw new Error('Invalid token');
    userId = payload.sub;
  } catch {
    return res.status(401).json({ error: { code: 'UNAUTHENTICATED', message: 'The access token is invalid or expired.' } });
  }
  const { rows } = await pool.query('SELECT id, email, role FROM users WHERE id = $1 AND active = true', [userId]);
  if (!rows[0]) return res.status(401).json({ error: { code: 'UNAUTHENTICATED', message: 'This account is inactive or no longer available.' } });
  res.locals.user = rows[0] as User;
  next();
};

export const authRouter = Router();
authRouter.post('/login', rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: 'draft-8', legacyHeaders: false }), async (req, res) => {
  const parsed = loginInput.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: { code: 'INVALID_INPUT', message: 'Enter a valid email and password.' } });
  const { rows } = await pool.query('SELECT id, email, password_hash, role FROM users WHERE email = $1 AND active = true', [parsed.data.email.toLowerCase()]);
  const user = rows[0];
  if (!user || !(await bcrypt.compare(parsed.data.password, user.password_hash))) {
    return res.status(401).json({ error: { code: 'INVALID_CREDENTIALS', message: 'Email or password is incorrect.' } });
  }
  const token = jwt.sign({}, jwtSecret, { subject: user.id, expiresIn: '15m' });
  res.json({ data: { token, user: { id: user.id, email: user.email, role: user.role } } });
});

authRouter.get('/me', authRequired, (_req, res) => res.json({ data: res.locals.user }));
