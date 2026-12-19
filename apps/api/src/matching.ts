import {
  BadRequestException, Body, Controller, Delete, Get, HttpCode, Injectable, NotFoundException, Param, Post, Query, Req, UseGuards,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { SessionGuard, type SignedInRequest } from './auth.js';
import { Database } from './database.js';
import { Profiles, publicProfile } from './profiles.js';
import { demoAutoMatches } from './seed.js';
import { fields, integer, RateLimit } from './validation.js';

interface MatchRow {
  id: string;
  low_id: string;
  high_id: string;
  active: number;
  created_at: string;
  low_read_id: number;
  high_read_id: number;
}

interface Message {
  id: number;
  matchId: string;
  senderId: string;
  text: string;
  clientMessageId: string;
  createdAt: string;
}

const messageColumns = `
  id, match_id AS matchId, sender_id AS senderId, text, client_message_id AS clientMessageId, created_at AS createdAt
`;

function cursor(value: unknown, name: string, max?: number): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !/^\d{1,16}$/.test(value)) throw new BadRequestException(`Invalid ${name}`);
  return integer(Number(value), name, 1, max);
}

function otherId(match: MatchRow, userId: string) {
  return match.low_id === userId ? match.high_id : match.low_id;
}

@Injectable()
export class Matching {
  readonly changes = new EventEmitter<{ match: [string[], string] }>();

  constructor(private readonly db: Database, private readonly profiles: Profiles) {}

  like(actor: string, target: string) {
    const result = this.db.transaction(() => {
      const candidate = this.profiles.visible(actor, target);
      if (!candidate) throw new NotFoundException('Profile not found');
      const [low, high] = [actor, target].sort();
      const existing = this.findPair(actor, target);
      if (existing) return { match: this.format(existing, actor), created: false };
      this.insertLike(actor, target);
      if (demoAutoMatches(candidate)) this.insertLike(target, actor);
      const reciprocal = this.db.get('SELECT 1 FROM likes WHERE actor_id = ? AND target_id = ?', target, actor);
      if (!reciprocal) return { match: null, created: false };

      const match: MatchRow = {
        id: randomUUID(), low_id: low, high_id: high, active: 1, created_at: new Date().toISOString(),
        low_read_id: 0, high_read_id: 0,
      };
      this.db.run('INSERT INTO matches (id, low_id, high_id, created_at) VALUES (?, ?, ?, ?)',
        match.id, low, high, match.created_at);
      return { match: this.format(match, actor), created: true };
    });
    if (result.created && result.match) this.changes.emit('match', [actor, target], result.match.id);
    return result.match;
  }

  unlike(actor: string, target: string) {
    return this.db.transaction(() => {
      const pair = this.findPair(actor, target);
      if (pair) return pair.active ? this.format(pair, actor) : null;
      this.db.run('DELETE FROM likes WHERE actor_id = ? AND target_id = ?', actor, target);
      return null;
    });
  }

  list(userId: string) {
    return this.activeMatches(userId).map(match => this.format(match, userId));
  }

  activeMatches(userId: string) {
    return this.db.all<MatchRow>(`
      SELECT * FROM matches WHERE active = 1 AND (low_id = ? OR high_id = ?)
      ORDER BY max(created_at, coalesce((
        SELECT created_at FROM messages WHERE match_id = matches.id ORDER BY id DESC LIMIT 1
      ), created_at)) DESC, id DESC
    `, userId, userId);
  }

  requireKnownProfile(actor: string, target: string) {
    if (actor === target) throw new NotFoundException('Profile not found');
    const pair = this.findPair(actor, target);
    if (!pair && !this.profiles.visible(actor, target) && !this.db.get(`
      SELECT 1 FROM blocks WHERE actor_id = ? AND target_id = ?
      UNION ALL SELECT 1 FROM likes WHERE actor_id = ? AND target_id = ?
    `, actor, target, actor, target)) throw new NotFoundException('Profile not found');
    return pair;
  }

  block(actor: string, target: string) {
    const matchId = this.db.transaction(() => {
      const match = this.requireKnownProfile(actor, target);
      this.db.run('INSERT INTO blocks (actor_id, target_id) VALUES (?, ?) ON CONFLICT DO NOTHING', actor, target);
      if (match?.active) {
        this.deactivate(match.id);
        return match.id;
      }
    });
    if (matchId) this.changes.emit('match', [actor, target], matchId);
  }

  unmatch(userId: string, matchId: string) {
    const match = this.db.transaction(() => {
      const match = this.requireActive(userId, matchId);
      this.deactivate(match.id);
      return match;
    });
    this.changes.emit('match', [match.low_id, match.high_id], matchId);
  }

  private findPair(actor: string, target: string) {
    return this.db.get<MatchRow>(`
      SELECT * FROM matches WHERE low_id = min(?, ?) AND high_id = max(?, ?)
    `, actor, target, actor, target);
  }

  private deactivate(id: string) {
    this.db.run('UPDATE matches SET active = 0 WHERE id = ?', id);
  }

  private requireActive(userId: string, matchId: string): MatchRow {
    const match = this.db.get<MatchRow>(`
      SELECT * FROM matches WHERE id = ? AND active = 1 AND (low_id = ? OR high_id = ?)
    `, matchId, userId, userId);
    if (!match) throw new NotFoundException('Match not found');
    return match;
  }

  history(userId: string, matchId: string, before: number, limit: number) {
    this.requireActive(userId, matchId);
    const result = this.db.all<Message>(`
      SELECT ${messageColumns} FROM messages WHERE match_id = ? AND id < ? ORDER BY id DESC LIMIT ?
    `, matchId, before, limit + 1);
    const messages = result.slice(0, limit).reverse();
    return { messages, nextBefore: result.length > limit ? messages[0].id : null };
  }

  read(userId: string, matchId: string, throughId: number) {
    const changed = this.db.transaction(() => {
      const match = this.requireActive(userId, matchId);
      if (!this.db.get('SELECT 1 FROM messages WHERE match_id = ? AND id = ?', matchId, throughId)) {
        throw new NotFoundException('Message not found');
      }
      const column = match.low_id === userId ? 'low_read_id' : 'high_read_id';
      return this.db.run(`UPDATE matches SET ${column} = ? WHERE id = ? AND ${column} < ?`,
        throughId, matchId, throughId).changes;
    });
    if (changed) this.changes.emit('match', [userId], matchId);
  }

  send(userId: string, matchId: string, clientMessageId: string, text: string) {
    return this.db.transaction(() => {
      const match = this.requireActive(userId, matchId);
      const people = [match.low_id, match.high_id];
      const previous = this.db.get<Message>(`
        SELECT ${messageColumns} FROM messages WHERE match_id = ? AND sender_id = ? AND client_message_id = ?
      `, matchId, userId, clientMessageId);
      if (previous) return { message: previous, duplicate: true, people };
      const createdAt = new Date().toISOString();
      const message = this.db.get<Message>(`
        INSERT INTO messages (match_id, sender_id, client_message_id, text, created_at)
        VALUES (?, ?, ?, ?, ?) RETURNING ${messageColumns}
      `, matchId, userId, clientMessageId, text, createdAt)!;
      return { message, duplicate: false, people };
    });
  }

  private insertLike(actor: string, target: string) {
    this.db.run('INSERT INTO likes (actor_id, target_id) VALUES (?, ?) ON CONFLICT DO NOTHING', actor, target);
  }

  private format(match: MatchRow, user: string) {
    const other = publicProfile(this.profiles.person(otherId(match, user))!)!;
    const lastMessage = this.db.get<Message>(`
      SELECT ${messageColumns} FROM messages WHERE match_id = ? ORDER BY id DESC LIMIT 1
    `, match.id) ?? null;
    const watermark = match.low_id === user ? match.low_read_id : match.high_read_id;
    const { count } = this.db.get<{ count: number }>(`
      SELECT COUNT(*) AS count FROM messages WHERE match_id = ? AND id > ? AND sender_id != ?
    `, match.id, watermark, user)!;
    return { id: match.id, createdAt: match.created_at, other, isDemo: other.isDemo, unreadCount: count, lastMessage };
  }
}

@Controller()
@UseGuards(SessionGuard)
export class MatchingController {
  private readonly likeLimit = new RateLimit(60, 60_000);

  constructor(private readonly profiles: Profiles, private readonly matching: Matching) {}

  @Get('discovery')
  discovery(@Req() req: SignedInRequest, @Query('limit') size: unknown, @Query('cursor') after: unknown) {
    const limit = cursor(size, 'limit', 100) ?? 24;
    if (after !== undefined && (typeof after !== 'string' || !/^[01]\.[\w-]{1,100}$/.test(after))) {
      throw new BadRequestException('Invalid discovery cursor');
    }
    return this.profiles.discovery(req.session.userId, limit, after);
  }

  @Get('discovery/:userId')
  detail(@Req() req: SignedInRequest, @Param('userId') target: string) {
    const person = this.profiles.visible(req.session.userId, target);
    if (!person) throw new NotFoundException('Profile not found');
    return { profile: publicProfile(person), liked: this.profiles.hasLiked(req.session.userId, target) };
  }

  @Post('likes/:userId')
  @HttpCode(200)
  like(@Req() req: SignedInRequest, @Param('userId') target: string) {
    this.likeLimit.take(req.session.userId);
    return { match: this.matching.like(req.session.userId, target) };
  }

  @Delete('likes/:userId')
  unlike(@Req() req: SignedInRequest, @Param('userId') target: string) {
    this.likeLimit.take(req.session.userId);
    return { match: this.matching.unlike(req.session.userId, target) };
  }

  @Get('matches')
  matches(@Req() req: SignedInRequest) {
    return { matches: this.matching.list(req.session.userId) };
  }

  @Delete('matches/:matchId')
  @HttpCode(204)
  unmatch(@Req() req: SignedInRequest, @Param('matchId') matchId: string) {
    this.matching.unmatch(req.session.userId, matchId);
  }

  @Get('matches/:matchId/messages')
  history(@Req() req: SignedInRequest, @Param('matchId') matchId: string, @Query() input: unknown) {
    const query = fields(input, ['before', 'limit']);
    return this.matching.history(req.session.userId, matchId,
      cursor(query.before, 'before') ?? Number.MAX_SAFE_INTEGER, cursor(query.limit, 'limit', 100) ?? 50);
  }

  @Post('matches/:matchId/read')
  @HttpCode(204)
  read(@Req() req: SignedInRequest, @Param('matchId') matchId: string, @Body() input: unknown) {
    const { throughMessageId } = fields(input, ['throughMessageId']);
    this.matching.read(req.session.userId, matchId, integer(throughMessageId, 'throughMessageId', 1));
  }
}
