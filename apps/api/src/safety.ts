import {
  Body, Controller, Delete, HttpCode, Param, Post, Req, Res, UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { Auth, SessionGuard, type SignedInRequest } from './auth.js';
import { Database } from './database.js';
import { Matching } from './matching.js';
import { Profiles } from './profiles.js';
import { fields, RateLimit, text } from './validation.js';

@Controller()
@UseGuards(SessionGuard)
export class SafetyController {
  private readonly actionLimit = new RateLimit(20, 60_000);

  constructor(private readonly auth: Auth, private readonly db: Database, private readonly matches: Matching,
    private readonly profiles: Profiles) {}

  @Post('blocks/:userId')
  @HttpCode(204)
  block(@Req() req: SignedInRequest, @Param('userId') target: string) {
    const actor = req.session.userId;
    this.actionLimit.take(actor);
    this.matches.block(actor, target);
  }

  @Post('reports/:userId')
  @HttpCode(201)
  report(@Req() req: SignedInRequest, @Param('userId') target: string, @Body() input: unknown) {
    const actor = req.session.userId;
    this.actionLimit.take(actor);
    const reason = text(fields(input, ['reason']).reason, 'Report reason', 500);
    this.db.transaction(() => {
      this.matches.requireKnownProfile(actor, target);
      this.db.run('INSERT INTO reports (reporter_id, target_id, reason, created_at) VALUES (?, ?, ?, ?)',
        actor, target, reason, new Date().toISOString());
    });
  }

  @Delete('account')
  @HttpCode(204)
  deleteAccount(@Req() req: SignedInRequest, @Res({ passthrough: true }) res: Response) {
    const actor = req.session.userId;
    const { closed, photo } = this.db.transaction(() => {
      const matches = this.matches.activeMatches(actor);
      const photo = this.profiles.person(actor)!.photo;
      this.db.run('DELETE FROM users WHERE id = ?', actor);
      return { closed: matches, photo };
    });
    this.auth.revocations.emit('user', actor);
    for (const match of closed) {
      this.matches.changes.emit('match', [match.low_id === actor ? match.high_id : match.low_id], match.id);
    }
    if (req.headers.authorization === undefined) this.auth.clearCookie(res);
    this.profiles.removeUserPhotos(actor, photo);
  }
}
