import { config } from 'dotenv';
import { Pool } from 'pg';
import { z } from 'zod';

config({ path: '../../.env' });

const env = z.object({
  DATABASE_URL: z.string().url(),
  API_PORT: z.coerce.number().int().positive().default(3000),
  JWT_SECRET: z.string().min(32),
  SEED_ADMIN_EMAIL: z.string().email(),
  SEED_ADMIN_PASSWORD: z.string().min(12),
}).parse(process.env);

export const pool = new Pool({ connectionString: env.DATABASE_URL });
export const port = env.API_PORT;
export const jwtSecret = env.JWT_SECRET;
export const seedAdmin = { email: env.SEED_ADMIN_EMAIL.toLowerCase(), password: env.SEED_ADMIN_PASSWORD };
