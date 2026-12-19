import {
  BadRequestException, Body, Controller, Delete, Get, HttpCode, Inject, Injectable, NotFoundException, Param,
  Patch, Post, Req, StreamableFile, UploadedFile, UseGuards, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { Auth, SessionGuard, type SignedInRequest } from './auth.js';
import { CONFIG, type AppConfig } from './config.js';
import { Database } from './database.js';
import { demoAutoMatches } from './seed.js';
import { ageOn, fields, integer, RateLimit, text } from './validation.js';

const genders = ['woman', 'man', 'nonbinary', 'other'] as const;
type Gender = typeof genders[number];

export interface Profile {
  name: string;
  city: string;
  gender: Gender;
  preferredGenders: Gender[];
  minAge: number;
  maxAge: number;
  bio: string;
  idealWeekend: string;
  interests: string[];
  relationshipIntent: string;
}

export interface PersonRow {
  id: string;
  date_of_birth: string;
  is_demo: number;
  profile: string | null;
  photo: string | null;
}

export function toProfile(row: PersonRow) {
  if (!row.profile) return null;
  const profile = JSON.parse(row.profile) as Profile;
  return {
    ...profile,
    id: row.id,
    age: ageOn(row.date_of_birth),
    isDemo: Boolean(row.is_demo),
    photoUrl: row.photo && (row.is_demo ? row.photo : '/api/photos/' + row.photo),
  };
}

export function publicProfile(row: PersonRow) {
  const profile = toProfile(row);
  if (!profile) return null;
  const { preferredGenders, minAge, maxAge, ...visible } = profile;
  return row.is_demo ? { ...visible, autoMatches: demoAutoMatches(row) } : visible;
}

const peopleColumns = 'p.id, p.date_of_birth, p.is_demo, p.profile, p.photo';
const visiblePeople = `
  p.id != $viewer AND p.profile IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM blocks b WHERE (b.actor_id = $viewer AND b.target_id = p.id)
      OR (b.actor_id = p.id AND b.target_id = $viewer)
  )
  AND NOT EXISTS (
    SELECT 1 FROM matches m WHERE m.active = 0
      AND m.low_id = min($viewer, p.id) AND m.high_id = max($viewer, p.id)
  )
`;

function compatible(viewer: NonNullable<ReturnType<typeof toProfile>>, candidate: PersonRow) {
  const other = toProfile(candidate);
  return other && viewer.preferredGenders.includes(other.gender) && other.preferredGenders.includes(viewer.gender)
    && other.age >= viewer.minAge && other.age <= viewer.maxAge
    && viewer.age >= other.minAge && viewer.age <= other.maxAge;
}

function gender(value: unknown): Gender {
  if (typeof value !== 'string' || !genders.includes(value as Gender)) {
    throw new BadRequestException('Invalid gender');
  }
  return value as Gender;
}

function validateProfile(input: unknown, previous: Profile | null): Profile {
  const body = fields(input, ['name', 'city', 'gender', 'preferredGenders', 'minAge', 'maxAge',
    'bio', 'idealWeekend', 'interests', 'relationshipIntent']);
  const updated = { bio: '', idealWeekend: '', interests: [], relationshipIntent: '', ...previous, ...body };
  if (!Array.isArray(updated.preferredGenders) || updated.preferredGenders.length < 1 ||
      updated.preferredGenders.length > genders.length) {
    throw new BadRequestException('Select at least one preferred gender');
  }
  if (!Array.isArray(updated.interests) || updated.interests.length > 10) {
    throw new BadRequestException('Use at most 10 interests');
  }
  const minAge = integer(updated.minAge, 'minimum age', 18, 9999);
  const maxAge = integer(updated.maxAge, 'maximum age', minAge, 9999);

  return {
    name: text(updated.name, 'Name', 60),
    city: text(updated.city, 'City', 80),
    gender: gender(updated.gender),
    preferredGenders: [...new Set(updated.preferredGenders.map(gender))],
    minAge, maxAge,
    bio: text(updated.bio, 'Bio', 500, 0),
    idealWeekend: text(updated.idealWeekend, 'Ideal weekend', 300, 0),
    interests: updated.interests.map(interest => text(interest, 'Interest', 30)),
    relationshipIntent: text(updated.relationshipIntent, 'Relationship intent', 120, 0),
  };
}

const maxPhotoBytes = 4 * 1024 * 1024;
const photoName = /^[0-9a-f-]{36}-[0-9a-f-]{36}\.webp$/;
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function photoFormat(bytes: Buffer) {
  if (bytes.subarray(0, 8).equals(pngSignature)) return 'png';
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'jpeg';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  throw new BadRequestException('Upload a JPEG, PNG or WebP image');
}

async function encodePhoto(file?: Express.Multer.File): Promise<Buffer> {
  if (!file?.buffer.length) throw new BadRequestException('A photo is required');
  const format = photoFormat(file.buffer);
  try {
    const image = sharp(file.buffer, { limitInputPixels: 16_000_000, failOn: 'warning' });
    const metadata = await image.metadata();
    if (metadata.format !== format || (metadata.pages ?? 1) !== 1) {
      throw new Error('Unsupported image');
    }
    return await image.autoOrient().resize(1024, 1024, { fit: 'inside', withoutEnlargement: true }).webp().toBuffer();
  } catch {
    throw new BadRequestException('Invalid photo or unsupported dimensions');
  }
}

@Injectable()
export class Profiles {
  private readonly uploads: string;

  constructor(private readonly db: Database, @Inject(CONFIG) config: AppConfig) {
    this.uploads = join(config.dataDir, 'uploads');
    mkdirSync(this.uploads, { recursive: true });
  }

  person(id: string): PersonRow | undefined {
    return this.db.get<PersonRow>('SELECT id, date_of_birth, is_demo, profile, photo FROM users WHERE id = ?', id);
  }

  discovery(id: string, limit: number, cursor: string | undefined) {
    const viewer = toProfile(this.person(id)!);
    const profiles: (NonNullable<ReturnType<typeof publicProfile>> & { liked: boolean })[] = [];
    if (!viewer) return { profiles, nextCursor: null };
    const lastDemo = cursor ? Number(cursor[0]) : -1;
    const lastId = cursor?.slice(2) ?? '';
    let nextCursor = null;
    let position = '';
    for (const candidate of this.db.iterateNamed<PersonRow & { liked: number }>(`
      SELECT ${peopleColumns},
        EXISTS (SELECT 1 FROM likes l WHERE l.actor_id = $viewer AND l.target_id = p.id) AS liked
      FROM users p WHERE ${visiblePeople}
        AND (p.is_demo, p.id) > ($lastDemo, $lastId)
      ORDER BY p.is_demo, p.id
    `, { $viewer: id, $lastDemo: lastDemo, $lastId: lastId })) {
      if (!compatible(viewer, candidate)) continue;
      if (profiles.length === limit) {
        nextCursor = position;
        break;
      }
      profiles.push({ ...publicProfile(candidate)!, liked: Boolean(candidate.liked) });
      position = `${candidate.is_demo}.${candidate.id}`;
    }
    return { profiles, nextCursor };
  }

  hasLiked(id: string, target: string) {
    return Boolean(this.db.get('SELECT 1 FROM likes WHERE actor_id = ? AND target_id = ?', id, target));
  }

  visible(id: string, target: string): PersonRow | undefined {
    const viewer = toProfile(this.person(id)!);
    if (!viewer) return undefined;
    const candidate = this.db.getNamed<PersonRow>(
      `SELECT ${peopleColumns} FROM users p WHERE p.id = $target AND ${visiblePeople}`,
      { $viewer: id, $target: target },
    );
    if (!candidate) return undefined;
    const active = this.db.get(`
      SELECT 1 FROM matches WHERE low_id = min(?, ?) AND high_id = max(?, ?) AND active = 1
    `, id, target, id, target);
    if (active || compatible(viewer, candidate)) return candidate;
  }

  update(id: string, input: unknown) {
    const row = this.person(id)!;
    const updated = validateProfile(input, row.profile ? JSON.parse(row.profile) as Profile : null);
    row.profile = JSON.stringify(updated);
    this.db.run('UPDATE users SET profile = ? WHERE id = ?', row.profile, id);
    return toProfile(row);
  }

  setPhoto(id: string, image: Buffer) {
    const file = id + '-' + randomUUID() + '.webp';
    const path = join(this.uploads, file);
    let previous: string | null;
    try {
      previous = this.db.transaction(() => {
        const previous = this.person(id)!.photo;
        writeFileSync(path, image, { flag: 'wx' });
        this.db.run('UPDATE users SET photo = ? WHERE id = ?', file, id);
        return previous;
      });
    } catch (error) {
      rmSync(path, { force: true });
      throw error;
    }
    // Unlink only after commit: rollback must retain the previous photo.
    this.removeFile(previous);
    return '/api/photos/' + file;
  }

  clearPhoto(id: string) {
    const previous = this.db.transaction(() => {
      const previous = this.person(id)!.photo;
      this.db.run('UPDATE users SET photo = NULL WHERE id = ?', id);
      return previous;
    });
    this.removeFile(previous);
  }

  removeUserPhotos(id: string, current: string | null) {
    for (const file of readdirSync(this.uploads)) {
      if (file !== current && file.startsWith(id + '-')) this.removeFile(file);
    }
    this.removeFile(current);
  }

  private removeFile(file: string | null) {
    if (file && photoName.test(file)) rmSync(join(this.uploads, file), { force: true });
  }

  readPhoto(id: string, file: string): Buffer {
    if (!photoName.test(file)) throw new NotFoundException('Photo not found');
    const owner = file.slice(0, 36);
    const visible = owner === id ? this.person(id) : this.visible(id, owner);
    if (visible?.photo !== file) throw new NotFoundException('Photo not found');
    try {
      return readFileSync(join(this.uploads, file));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new NotFoundException('Photo not found');
      throw error;
    }
  }
}

@Controller()
@UseGuards(SessionGuard)
export class ProfilesController {
  private readonly uploadLimit = new RateLimit(10, 60_000);

  constructor(private readonly profiles: Profiles, private readonly auth: Auth) {}

  @Get('profile')
  getProfile(@Req() req: SignedInRequest) {
    return { profile: toProfile(this.profiles.person(req.session.userId)!) };
  }

  @Patch('profile')
  updateProfile(@Req() req: SignedInRequest, @Body() input: unknown) {
    return { profile: this.profiles.update(req.session.userId, input) };
  }

  @Post('profile/photo')
  @UseInterceptors(FileInterceptor('photo', { limits: { fileSize: maxPhotoBytes, files: 1, fields: 0, parts: 2 } }))
  async upload(@Req() req: SignedInRequest, @UploadedFile() file?: Express.Multer.File) {
    this.uploadLimit.take(req.session.userId);
    const image = await encodePhoto(file);
    const session = this.auth.requireSession(req.headers.cookie);
    return { photoUrl: this.profiles.setPhoto(session.userId, image) };
  }

  @Delete('profile/photo')
  @HttpCode(204)
  deletePhoto(@Req() req: SignedInRequest) {
    this.profiles.clearPhoto(req.session.userId);
  }

  @Get('photos/:file')
  photo(@Req() req: SignedInRequest, @Param('file') file: string) {
    return new StreamableFile(this.profiles.readPhoto(req.session.userId, file), { type: 'image/webp' });
  }
}
