import {
  BadRequestException, Body, CanActivate, ConflictException, Controller, ExecutionContext, Get, HttpCode,
  Inject, Injectable, Post, Req, Res, UnauthorizedException, UseGuards,
} from '@nestjs/common';
import { createHash, randomBytes, randomUUID, scrypt as derive, timingSafeEqual } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { promisify } from 'node:util';
import type { CookieOptions, Request, Response } from 'express';
import { CONFIG, DEMO_USER_ACCOUNT, TEST_ACCOUNT, type AppConfig } from './config.js';
import { Database } from './database.js';
import { ageOn, fields, RateLimit } from './validation.js';

const scrypt = promisify(derive);
const cookieName = 'quietly_session';
const lifetime = 7 * 24 * 60 * 60 * 1000;
const dummySalt = randomBytes(16);

export interface Session {
  tokenHash: string;
  userId: string;
  expiresAt: number;
}

export type SignedInRequest = Request & { session: Session };

interface Account {
  id: string;
  email: string;
  profileComplete: boolean;
}

type AccountRow = Omit<Account, 'profileComplete'> & { complete: number };

function tokenHash(cookie?: string): string | undefined {
  const token = cookie?.match(/(?:^|;\s*)quietly_session=([\w-]{43})(?:;|$)/)?.[1];
  return token && createHash('sha256').update(token).digest('hex');
}

function parseCredentials(body: Record<string, unknown>, registering: boolean, allowTestAlias = false, allowDemoAlias = false) {
  const email = typeof body.email === 'string' && body.email.length <= 254
    ? body.email.trim().toLowerCase()
    : '';
  const password = body.password;
  const validIdentifier = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    || (allowTestAlias && email === 'test')
    || (allowDemoAlias && email === 'demo');
  if (!validIdentifier ||
      typeof password !== 'string' || Buffer.byteLength(password) > 128 ||
      password.length < (registering ? 10 : 1)) {
    if (!registering) throw new UnauthorizedException('Invalid email or password');
    throw new BadRequestException('Use a valid email and a password of at least 10 characters and at most 128 bytes');
  }
  return { email, password };
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scrypt(password, salt, 64) as Buffer;
  return `${salt.toString('hex')}:${hash.toString('hex')}`;
}

function adultDate(value: unknown): string {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !value.startsWith('0000')) {
    const date = new Date(value);
    if (Number.isFinite(+date) && date.toISOString().slice(0, 10) === value && ageOn(value) >= 18) return value;
  }
  throw new BadRequestException('A valid date of birth and age of at least 18 are required');
}

@Injectable()
export class Auth {
  readonly revocations = new EventEmitter<{ session: [string]; user: [string] }>();

  private readonly cookie: CookieOptions;

  constructor(private readonly db: Database, @Inject(CONFIG) private readonly config: AppConfig) {
    this.cookie = { httpOnly: true, sameSite: 'lax', secure: config.secureCookies, path: '/' };
  }

  setCookie(res: Response, token: string) {
    res.cookie(cookieName, token, { ...this.cookie, maxAge: lifetime });
  }

  clearCookie(res: Response) {
    res.clearCookie(cookieName, this.cookie);
  }

  async register(input: unknown) {
    const body = fields(input, ['email', 'password', 'dateOfBirth', 'isIntrovert']);
    const { email, password } = parseCredentials(body, true);
    const date = adultDate(body.dateOfBirth);
    if (body.isIntrovert !== true) throw new BadRequestException('Introvert self-identification is required');

    const hash = await hashPassword(password);
    const id = randomUUID();
    const result = this.db.run(`
      INSERT INTO users (id, email, password_hash, date_of_birth) VALUES (?, ?, ?, ?)
      ON CONFLICT(email) DO NOTHING
    `, id, email, hash, date);
    if (!result.changes) throw new ConflictException('Email already registered');
    return id;
  }

  async login(input: unknown) {
    const body = fields(input, ['email', 'password']);
    const { email, password } = parseCredentials(body, false, this.config.testAccount, this.config.seedActivity);
    const isTestAlias = email === 'test';
    const isDemoAlias = email === 'demo';
    const lookupEmail = isTestAlias ? TEST_ACCOUNT.email : isDemoAlias ? DEMO_USER_ACCOUNT.email : email;
    const row = this.db.get<{ id: string; hash: string }>(
      'SELECT id, password_hash AS hash FROM users WHERE email = ? AND is_demo = 0',
      lookupEmail,
    );
    const stored = row?.hash.split(':');
    const salt = stored ? Buffer.from(stored[0], 'hex') : dummySalt;
    const expected = stored ? Buffer.from(stored[1], 'hex') : Buffer.alloc(64);
    const candidate = await scrypt(password, salt, 64) as Buffer;
    if (!timingSafeEqual(candidate, expected) || !row ||
        (isTestAlias && row.id !== TEST_ACCOUNT.id) ||
        (isDemoAlias && row.id !== DEMO_USER_ACCOUNT.id) ||
        !this.account(row.id)) {
      throw new UnauthorizedException('Invalid email or password');
    }
    return row.id;
  }

  account(userId: string): Account | undefined {
    if (!this.config.testAccount && userId === TEST_ACCOUNT.id) return undefined;
    const row = this.db.get<AccountRow>(
      'SELECT id, email, profile IS NOT NULL AS complete FROM users WHERE id = ? AND is_demo = 0', userId,
    );
    return row && { id: row.id, email: row.email, profileComplete: Boolean(row.complete) };
  }

  issue(userId: string): string {
    const token = randomBytes(32).toString('base64url');
    const hash = createHash('sha256').update(token).digest('hex');
    const now = Date.now();
    this.db.transaction(() => {
      this.db.run('DELETE FROM sessions WHERE expires_at <= ?', now);
      this.db.run('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)', hash, userId, now + lifetime);
    });
    return token;
  }

  session(cookie?: string): Session | undefined {
    const hash = tokenHash(cookie);
    if (!hash) return undefined;
    const session = this.db.get<Session>(`
      SELECT token_hash AS tokenHash, user_id AS userId, expires_at AS expiresAt
      FROM sessions WHERE token_hash = ? AND expires_at > ?
    `, hash, Date.now());
    if (!this.config.testAccount && session?.userId === TEST_ACCOUNT.id) return undefined;
    return session;
  }

  requireSession(cookie?: string): Session {
    const session = this.session(cookie);
    if (!session) throw new UnauthorizedException('Sign in required');
    return session;
  }

  revoke(cookie?: string) {
    const hash = tokenHash(cookie);
    if (hash && this.db.run('DELETE FROM sessions WHERE token_hash = ?', hash).changes) {
      this.revocations.emit('session', hash);
    }
  }
}

@Injectable()
export class SessionGuard implements CanActivate {
  constructor(private readonly auth: Auth) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<SignedInRequest>();
    request.session = this.auth.requireSession(request.headers.cookie);
    return true;
  }
}

@Controller('auth')
export class AuthController {
  private readonly loginLimit = new RateLimit(10, 60_000);
  private readonly registrationLimit = new RateLimit(12, 60_000);
  constructor(private readonly auth: Auth) {}

  @Post('register')
  async register(@Body() input: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    this.registrationLimit.take(req.ip ?? req.socket.remoteAddress ?? '');
    return this.signIn(await this.auth.register(input), req, res);
  }

  @Post('login')
  @HttpCode(200)
  async login(@Body() input: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    this.loginLimit.take(req.ip ?? req.socket.remoteAddress ?? '');
    return this.signIn(await this.auth.login(input), req, res);
  }

  @Get('me')
  @UseGuards(SessionGuard)
  me(@Req() req: SignedInRequest) {
    return this.auth.account(req.session.userId);
  }

  @Post('logout')
  @HttpCode(204)
  logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    this.auth.revoke(req.headers.cookie);
    this.auth.clearCookie(res);
  }

  private signIn(id: string, req: Request, res: Response) {
    const account = this.auth.account(id);
    if (!account) throw new UnauthorizedException('Invalid email or password');
    const token = this.auth.issue(id);
    this.auth.revoke(req.headers.cookie);
    this.auth.setCookie(res, token);
    return account;
  }
}
