import {
  BadRequestException, HttpException, Injectable, Logger, NotFoundException, type OnModuleDestroy,
  UnauthorizedException,
} from '@nestjs/common';
import type { Server as HttpServer } from 'node:http';
import { Server, type Socket } from 'socket.io';
import { Auth, requestToken, sessionToken } from './auth.js';
import { Matching } from './matching.js';
import { fields, RateLimit, text } from './validation.js';

const userRoom = (id: string) => 'user:' + id;
const sessionRoom = (hash: string) => 'session:' + hash;
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/;

function failure(error: unknown) {
  if (error instanceof UnauthorizedException) return { code: 'UNAUTHENTICATED', message: 'Sign in required' };
  if (error instanceof NotFoundException) return { code: 'NOT_FOUND', message: 'Match not found' };
  if (error instanceof BadRequestException) return { code: 'INVALID_PAYLOAD', message: error.message };
  if (error instanceof HttpException && error.getStatus() === 429) {
    return { code: 'RATE_LIMITED', message: 'Too many requests' };
  }
  return { code: 'INTERNAL_ERROR', message: 'Message could not be sent' };
}

@Injectable()
export class ChatGateway implements OnModuleDestroy {
  private readonly sendLimit = new RateLimit(60, 60_000);
  private readonly logger = new Logger(ChatGateway.name);
  private io?: Server;

  constructor(private readonly auth: Auth, private readonly matching: Matching) {
    auth.revocations.on('session', hash => this.io?.in(sessionRoom(hash)).disconnectSockets(true));
    auth.revocations.on('user', id => this.io?.in(userRoom(id)).disconnectSockets(true));
    matching.changes.on('match', (people, matchId) => this.emitToActive(people, 'matches:changed', { matchId }));
  }

  attach(server: HttpServer, origins: readonly string[], nativeOrigins: readonly string[]) {
    const io = this.io = new Server(server, {
      transports: ['websocket'],
      maxHttpBufferSize: 16 * 1024,
      serveClient: false,
      allowRequest: (req, callback) => {
        const origin = req.headers.origin ?? '';
        callback(null, origins.includes(origin) || nativeOrigins.includes(origin));
      },
    });
    io.use((socket, next) => {
      const { headers } = socket.request;
      const origin = headers.origin ?? '';
      const { auth } = socket.handshake;
      let token: string | undefined;
      if (headers.authorization === undefined) {
        if (Object.hasOwn(auth, 'token')) {
          if (nativeOrigins.includes(origin) && typeof auth.token === 'string' && sessionToken.test(auth.token)) {
            token = auth.token;
          }
        } else if (!nativeOrigins.includes(origin) && origins.includes(origin)) token = requestToken(headers);
      }
      if (!this.auth.session(token)) return next(new Error('Sign in required'));
      socket.data.token = token;
      next();
    });
    io.on('connection', socket => this.connect(socket));
  }

  onModuleDestroy() {
    this.io?.disconnectSockets(true);
    this.io?.engine.close();
  }

  private emitToActive(people: string[], event: string, payload: unknown) {
    const io = this.io;
    if (!io) return;
    const recipients = new Set(people.flatMap(id => [...(io.sockets.adapter.rooms.get(userRoom(id)) ?? [])]));
    for (const id of recipients) {
      const socket = io.sockets.sockets.get(id);
      if (!socket) continue;
      // The clock can advance past expiry before the disconnect timer runs.
      if (!this.auth.session(socket.data.token)) {
        socket.disconnect(true);
        continue;
      }
      socket.emit(event, payload);
    }
  }

  private connect(socket: Socket) {
    const session = this.auth.session(socket.data.token);
    if (!session) {
      socket.disconnect(true);
      return;
    }
    void socket.join([userRoom(session.userId), sessionRoom(session.tokenHash)]);
    const expiry = setTimeout(() => socket.disconnect(true), session.expiresAt - Date.now());
    expiry.unref();
    socket.once('disconnect', () => clearTimeout(expiry));
    socket.on('message:send', (input: unknown, ack: unknown) => {
      if (typeof ack !== 'function') return;
      try {
        const { userId } = this.auth.requireSession(socket.data.token);
        this.sendLimit.take(userId);
        const body = fields(input, ['matchId', 'clientMessageId', 'text']);
        const matchId = text(body.matchId, 'matchId', 36);
        const clientMessageId = text(body.clientMessageId, 'clientMessageId', 80);
        if (!uuid.test(matchId) || !/^[A-Za-z0-9_-]+$/.test(clientMessageId)) {
          throw new BadRequestException('Invalid matchId or clientMessageId');
        }
        const { message, duplicate, people } = this.matching.send(userId, matchId, clientMessageId,
          text(body.text, 'Message', 2000));
        if (!duplicate) {
          this.emitToActive(people, 'message:new', message);
          this.matching.changes.emit('match', people, matchId);
        }
        ack({ ok: true, message, duplicate });
      } catch (error) {
        const result = failure(error);
        if (result.code === 'INTERNAL_ERROR') this.logger.error('Chat message could not be persisted');
        ack({ ok: false, error: result });
        if (result.code === 'UNAUTHENTICATED') socket.disconnect();
      }
    });
  }
}
