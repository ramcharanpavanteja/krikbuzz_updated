import { scrypt, scryptSync, randomBytes, timingSafeEqual, createHmac } from 'node:crypto';
import { promisify } from 'node:util';
import { q } from './db.js';
import { config } from './config.js';
import { HttpError } from './errors.js';

// Without JWT_SECRET, generate one once and keep it in the DB so all instances agree.
q('INSERT OR IGNORE INTO meta (k, v) VALUES (?, ?)').run('jwt', randomBytes(32).toString('hex'));
const secret = config.jwtSecret || q('SELECT v FROM meta WHERE k = ?').get('jwt').v;

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const sign = (s) => createHmac('sha256', secret).update(s).digest('base64url');

const scryptAsync = promisify(scrypt);
// Async, so a burst of logins never stalls the ball fan-out.
async function hashPassword(pw, salt = randomBytes(16).toString('hex')) {
  return `${salt}:${(await scryptAsync(pw, salt, 32)).toString('hex')}`;
}
async function checkPassword(pw, stored) {
  const [salt] = stored.split(':');
  return timingSafeEqual(Buffer.from(await hashPassword(pw, salt)), Buffer.from(stored));
}
function issue(user) {
  const body = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: user.id, exp: Math.floor(Date.now() / 1000) + 7 * 86400 })}`;
  return { token: `${body}.${sign(body)}`, user: { id: user.id, email: user.email, name: user.name, role: user.role } };
}

export async function signup({ email, password, name } = {}) {
  email = typeof email === 'string' ? email.trim().toLowerCase() : '';
  name = typeof name === 'string' ? name.trim() : '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) throw new HttpError(400, 'Enter a valid email');
  if (typeof password !== 'string' || password.length < 6 || password.length > 200) throw new HttpError(400, 'Password must be 6 to 200 characters');
  if (!name || name.length > 40) throw new HttpError(400, 'Name must be 1 to 40 characters');
  if (q('SELECT 1 FROM users WHERE email = ?').get(email)) throw new HttpError(409, 'That email is already registered');
  // Role is always 'fan' here; anything the client sends about roles is ignored.
  const added = q('INSERT OR IGNORE INTO users (email, name, hash, role, created) VALUES (?,?,?,?,?)').run(email, name, await hashPassword(password), 'fan', Date.now());
  if (!added.changes) throw new HttpError(409, 'That email is already registered');
  return issue(q('SELECT * FROM users WHERE email = ?').get(email));
}

export async function login({ email, password } = {}) {
  const user = q('SELECT * FROM users WHERE email = ?').get(String(email ?? '').trim().toLowerCase());
  if (!user || typeof password !== 'string' || !(await checkPassword(password, user.hash))) throw new HttpError(401, 'Wrong email or password');
  return issue(user);
}

export function requireUser(req, role) {
  const token = /^Bearer (.+)$/i.exec(req.headers.authorization || '')?.[1] || '';
  const [h, p, s] = token.split('.');
  const expected = h && p ? sign(`${h}.${p}`) : '';
  if (!s || s.length !== expected.length || !timingSafeEqual(Buffer.from(s), Buffer.from(expected))) throw new HttpError(401, 'Log in to continue');
  const claims = JSON.parse(Buffer.from(p, 'base64url').toString());
  if (claims.exp < Date.now() / 1000) throw new HttpError(401, 'Session expired, log in again');
  const user = q('SELECT id, email, name, role FROM users WHERE id = ?').get(claims.sub);
  if (!user) throw new HttpError(401, 'Log in to continue');
  if (role && user.role !== role) throw new HttpError(403, `Only ${role}s can do this`);
  return user;
}

export function seedAdmin() {
  if (q("SELECT 1 FROM users WHERE role = 'admin'").get()) return;
  const password = config.adminPassword || randomBytes(9).toString('base64url');
  const salt = randomBytes(16).toString('hex');
  q('INSERT OR IGNORE INTO users (email, name, hash, role, created) VALUES (?,?,?,?,?)')
    .run(config.adminEmail, 'Admin', `${salt}:${scryptSync(password, salt, 32).toString('hex')}`, 'admin', Date.now());
  console.log(`Admin account created: ${config.adminEmail}${config.adminPassword ? '' : `  password: ${password}  (shown once)`}`);
}
