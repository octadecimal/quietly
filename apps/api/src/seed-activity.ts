import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashPassword } from './auth.js';
import { DEMO_USER_ACCOUNT } from './config.js';
import { Database } from './database.js';
import type { Profile } from './profiles.js';

export const SEEDED_MEMBER_PASSWORD = 'quietly-demo';

interface SeedMember {
  id: string;
  email: string;
  password?: string;
  dateOfBirth: string;
  demoPortrait?: string;
  photoSuffix: string;
  profile: Profile;
}

export const SEEDED_MEMBERS: readonly SeedMember[] = [
  {
    id: DEMO_USER_ACCOUNT.id,
    email: DEMO_USER_ACCOUNT.email,
    password: DEMO_USER_ACCOUNT.password,
    dateOfBirth: '1993-05-14',
    demoPortrait: 'seeded-benji-bell.webp',
    photoSuffix: '11111111-1111-4111-8111-111111111101',
    profile: {
      name: 'Alex Mercer',
      city: 'Paper Harbor',
      gender: 'man',
      preferredGenders: ['woman', 'nonbinary'],
      minAge: 24,
      maxAge: 42,
      interests: ['Used books', 'Pour-over coffee', 'Evening walks', 'Board games'],
      bio: 'Quietly curious software archivist who prefers two-person dinners over crowded bars.',
      idealWeekend: 'Saturday morning farmers market, a slow afternoon with a novel, and cooking something warm.',
      relationshipIntent: 'A steady, thoughtful connection at an easy pace',
    },
  },
  {
    id: 'a1000001-0000-4000-8000-000000000002',
    email: 'claire@quietly.test',
    dateOfBirth: '1994-09-22',
    demoPortrait: 'seeded-celia-bell.webp',
    photoSuffix: '11111111-1111-4111-8111-111111111102',
    profile: {
      name: 'Claire Bennett',
      city: 'Paper Harbor',
      gender: 'woman',
      preferredGenders: ['man', 'nonbinary'],
      minAge: 25,
      maxAge: 40,
      interests: ['Botany', 'Tea', 'Watercolors', 'Indie films'],
      bio: 'Botanical illustrator with too many ceramic mugs and a fondness for rainy-day museums.',
      idealWeekend: 'Sketching in the conservatory, then trading book recommendations over oolong tea.',
      relationshipIntent: 'Something long-term built on easy conversation',
    },
  },
  {
    id: 'a1000001-0000-4000-8000-000000000003',
    email: 'maya@quietly.test',
    dateOfBirth: '1991-11-03',
    demoPortrait: 'seeded-maya-harbor.webp',
    photoSuffix: '11111111-1111-4111-8111-111111111103',
    profile: {
      name: 'Maya Lin',
      city: 'Moss Landing',
      gender: 'woman',
      preferredGenders: ['man', 'woman', 'nonbinary'],
      minAge: 26,
      maxAge: 44,
      interests: ['Baking', 'Pottery', 'Birdwatching', 'Puzzles'],
      bio: 'Pastry baker who wakes up early and winds down with crosswords and herbal tea.',
      idealWeekend: 'Testing a new sourdough loaf, walking the coastal trail, and an early night.',
      relationshipIntent: 'A warm, unhurried partnership',
    },
  },
  {
    id: 'a1000001-0000-4000-8000-000000000004',
    email: 'noah@quietly.test',
    dateOfBirth: '1992-03-19',
    demoPortrait: 'seeded-noah-alder.webp',
    photoSuffix: '11111111-1111-4111-8111-111111111104',
    profile: {
      name: 'Noah Alvarez',
      city: 'Linden Bend',
      gender: 'nonbinary',
      preferredGenders: ['man', 'woman', 'nonbinary', 'other'],
      minAge: 24,
      maxAge: 42,
      interests: ['Audiobooks', 'Cycling', 'Photography', 'Cooking'],
      bio: 'Sound designer who loves quiet bike paths, analog cameras, and long-form podcasts.',
      idealWeekend: 'An early ride along the river trail followed by homemade ramen and a documentary.',
      relationshipIntent: 'Meaningful conversation and shared quiet time',
    },
  },
  {
    id: 'a1000001-0000-4000-8000-000000000005',
    email: 'sienna@quietly.test',
    dateOfBirth: '1995-07-28',
    demoPortrait: 'seeded-sofia-lane.webp',
    photoSuffix: '11111111-1111-4111-8111-111111111105',
    profile: {
      name: 'Sienna Brooks',
      city: 'Sparrow Vale',
      gender: 'woman',
      preferredGenders: ['man'],
      minAge: 25,
      maxAge: 39,
      interests: ['Knitting', 'Used books', 'Hiking', 'Chess'],
      bio: 'Librarian who collects vintage paperbacks and never turns down a quiet corner table.',
      idealWeekend: 'Browsing a secondhand bookstore and playing a slow game of chess at a cafe.',
      relationshipIntent: 'Looking for someone gentle, curious, and kind',
    },
  },
  {
    id: 'a1000001-0000-4000-8000-000000000006',
    email: 'david@quietly.test',
    dateOfBirth: '1989-12-09',
    demoPortrait: 'seeded-owen-ives.webp',
    photoSuffix: '11111111-1111-4111-8111-111111111106',
    profile: {
      name: 'David Kim',
      city: 'Willow Reach',
      gender: 'man',
      preferredGenders: ['woman', 'nonbinary'],
      minAge: 26,
      maxAge: 45,
      interests: ['Stargazing', 'Coffee', 'Woodworking', 'Jazz'],
      bio: 'Cabinetmaker who spends evenings listening to vinyl and restoring old hand planes.',
      idealWeekend: 'Workshop morning, afternoon espresso, and taking a telescope out past town.',
      relationshipIntent: 'A grounded, long-term relationship',
    },
  },
  {
    id: 'a1000001-0000-4000-8000-000000000007',
    email: 'elena@quietly.test',
    dateOfBirth: '1990-08-11',
    demoPortrait: 'seeded-elena-shaw.webp',
    photoSuffix: '11111111-1111-4111-8111-111111111107',
    profile: {
      name: 'Elena Vance',
      city: 'Clover Crossing',
      gender: 'woman',
      preferredGenders: ['man', 'woman', 'nonbinary'],
      minAge: 25,
      maxAge: 45,
      interests: ['Gardening', 'Sketching', 'Tea', 'History'],
      bio: 'Museum archivist happiest in sunlit greenhouses or quiet neighborhood bakeries.',
      idealWeekend: 'Pruning herbs on the balcony and visiting a local history exhibit.',
      relationshipIntent: 'Getting to know someone without the rush',
    },
  },
];

interface SeedMessageSpec {
  sender: string;
  text: string;
  minutesAgo: number;
}

interface SeedMatchSpec {
  id: string;
  a: string;
  b: string;
  createdMinutesAgo: number;
  /** Number of messages from the end that `a` has NOT read yet (0 = all read). */
  unreadForA?: number;
  /** Number of messages from the end that `b` has NOT read yet (0 = all read). */
  unreadForB?: number;
  messages: SeedMessageSpec[];
}

const ALEX = 'a1000001-0000-4000-8000-000000000001';
const CLAIRE = 'a1000001-0000-4000-8000-000000000002';
const MAYA = 'a1000001-0000-4000-8000-000000000003';
const NOAH = 'a1000001-0000-4000-8000-000000000004';
const SIENNA = 'a1000001-0000-4000-8000-000000000005';
const DAVID = 'a1000001-0000-4000-8000-000000000006';
const ELENA = 'a1000001-0000-4000-8000-000000000007';

const SEEDED_MATCHES: readonly SeedMatchSpec[] = [
  {
    id: 'b2000001-0000-4000-8000-000000000001',
    a: ALEX,
    b: CLAIRE,
    createdMinutesAgo: 3 * 24 * 60,
    unreadForA: 2,
    unreadForB: 0,
    messages: [
      { sender: CLAIRE, text: 'Hi Alex! Your note about two-person dinners over crowded bars really resonated with me.', minutesAgo: 3 * 24 * 60 - 40 },
      { sender: ALEX, text: 'Hi Claire! Glad it did. What kind of botanical illustration are you working on lately?', minutesAgo: 2 * 24 * 60 + 180 },
      { sender: CLAIRE, text: 'Mostly native ferns and moss specimens from the conservatory—lots of tiny stippling.', minutesAgo: 2 * 24 * 60 + 90 },
      { sender: ALEX, text: 'That sounds wonderfully meditative. Have you been to the Paper Harbor used bookshop near the pier?', minutesAgo: 24 * 60 + 120 },
      { sender: CLAIRE, text: 'Yes! The one with the creaky wooden stairs and the resident tabby cat.', minutesAgo: 52 },
      { sender: CLAIRE, text: 'If you’re free Saturday morning, I’d love to grab oolong tea nearby and browse for an hour.', minutesAgo: 38 },
    ],
  },
  {
    id: 'b2000001-0000-4000-8000-000000000002',
    a: ALEX,
    b: 'demo-juniper-jot',
    createdMinutesAgo: 4 * 24 * 60,
    unreadForA: 1,
    unreadForB: 0,
    messages: [
      { sender: ALEX, text: 'Hi Juniper! Any indie film recommendations for a quiet Friday night?', minutesAgo: 2 * 24 * 60 + 60 },
      { sender: 'demo-juniper-jot', text: 'Hi! Have you seen Past Lives or The Holdovers? Both feel very warm and unhurried.', minutesAgo: 2 * 24 * 60 + 15 },
      { sender: ALEX, text: 'Loved Past Lives—the quiet pacing was everything. Adding The Holdovers to my list.', minutesAgo: 18 * 60 },
      { sender: 'demo-juniper-jot', text: 'You’ll enjoy it, especially with a good mug of coffee nearby.', minutesAgo: 125 },
    ],
  },
  {
    id: 'b2000001-0000-4000-8000-000000000003',
    a: ALEX,
    b: MAYA,
    createdMinutesAgo: 5 * 24 * 60,
    unreadForA: 0,
    unreadForB: 1,
    messages: [
      { sender: MAYA, text: 'Hey Alex, fellow early-morning coffee person here. What’s your go-to pour-over bean?', minutesAgo: 4 * 24 * 60 + 200 },
      { sender: ALEX, text: 'Lately a washed Ethiopian—bright and floral without needing anything added.', minutesAgo: 4 * 24 * 60 + 90 },
      { sender: MAYA, text: 'Great choice. That pairs dangerously well with cardamom buns.', minutesAgo: 3 * 24 * 60 + 40 },
      { sender: ALEX, text: 'I definitely wouldn’t say no to testing that pairing sometime.', minutesAgo: 6 * 60 + 15 },
    ],
  },
  {
    id: 'b2000001-0000-4000-8000-000000000004',
    a: ALEX,
    b: NOAH,
    createdMinutesAgo: 6 * 24 * 60,
    unreadForA: 0,
    unreadForB: 0,
    messages: [
      { sender: ALEX, text: 'Hey Noah! What kind of analog camera do you shoot with?', minutesAgo: 5 * 24 * 60 + 120 },
      { sender: NOAH, text: 'An old Pentax K1000—nothing fancy, just reliable and quiet.', minutesAgo: 5 * 24 * 60 + 30 },
      { sender: ALEX, text: 'Classic. There’s something nice about only having 36 frames per roll.', minutesAgo: 4 * 24 * 60 + 300 },
    ],
  },
  {
    id: 'b2000001-0000-4000-8000-000000000005',
    a: ALEX,
    b: 'demo-quill-quartz',
    createdMinutesAgo: 7 * 24 * 60,
    unreadForA: 0,
    unreadForB: 0,
    messages: [
      { sender: 'demo-quill-quartz', text: 'What audiobook are you listening to on evening walks?', minutesAgo: 6 * 24 * 60 + 60 },
      { sender: ALEX, text: 'A Becky Chambers novella—short, gentle, and very comforting.', minutesAgo: 6 * 24 * 60 + 10 },
    ],
  },
  {
    id: 'b2000001-0000-4000-8000-000000000006',
    a: ALEX,
    b: SIENNA,
    createdMinutesAgo: 9 * 60,
    unreadForA: 0,
    unreadForB: 0,
    messages: [],
  },
  {
    id: 'b2000001-0000-4000-8000-000000000007',
    a: CLAIRE,
    b: DAVID,
    createdMinutesAgo: 4 * 24 * 60,
    unreadForA: 0,
    unreadForB: 1,
    messages: [
      { sender: DAVID, text: 'Hi Claire, your watercolor work sounds lovely. Do you paint outdoors much?', minutesAgo: 3 * 24 * 60 + 100 },
      { sender: CLAIRE, text: 'Mostly in sheltered gardens where the wind doesn’t steal my palette!', minutesAgo: 2 * 24 * 60 + 200 },
    ],
  },
  {
    id: 'b2000001-0000-4000-8000-000000000008',
    a: MAYA,
    b: NOAH,
    createdMinutesAgo: 3 * 24 * 60,
    unreadForA: 1,
    unreadForB: 0,
    messages: [
      { sender: MAYA, text: 'Do you have a favorite coastal trail for quiet mornings?', minutesAgo: 2 * 24 * 60 + 40 },
      { sender: NOAH, text: 'The bluff loop just north of Moss Landing—almost empty before 8am.', minutesAgo: 14 * 60 },
    ],
  },
];

const OUTGOING_PENDING_LIKES: ReadonlyArray<[string, string]> = [
  [ALEX, 'demo-seeded-keira-gale'],
  [ALEX, 'demo-seeded-nadia-hawthorn'],
  [ALEX, 'demo-seeded-priya-ives'],
  [ALEX, 'demo-seeded-willa-oaks'],
  [CLAIRE, 'demo-seeded-caleb-brook'],
  [MAYA, 'demo-seeded-felix-dale'],
];

const INCOMING_PENDING_LIKES: ReadonlyArray<[string, string]> = [
  [ELENA, ALEX],
  ['demo-seeded-rhea-lake', ALEX],
  ['demo-seeded-tessa-linden', ALEX],
  ['demo-seeded-uma-moss', ALEX],
  ['demo-seeded-vera-north', ALEX],
  [DAVID, MAYA],
];

const demoAssetsDir = fileURLToPath(new URL('../../web/public/demo/', import.meta.url));

function ensureMemberPhoto(uploadsDir: string, member: SeedMember): string | null {
  if (!member.demoPortrait) return null;
  const source = join(demoAssetsDir, member.demoPortrait);
  if (!existsSync(source)) return null;
  mkdirSync(uploadsDir, { recursive: true });
  const filename = `${member.id}-${member.photoSuffix}.webp`;
  const target = join(uploadsDir, filename);
  if (!existsSync(target)) copyFileSync(source, target);
  return filename;
}

export async function seedActivity(db: Database, dataDir: string) {
  const existing = db.get('SELECT 1 FROM users WHERE email = ?', DEMO_USER_ACCOUNT.email);
  if (existing) return;

  const demoPasswordHash = await hashPassword(DEMO_USER_ACCOUNT.password);
  const legacyAlex = db.get<{ id: string }>('SELECT id FROM users WHERE id = ? AND email = ?', DEMO_USER_ACCOUNT.id, 'alex@quietly.test');
  if (legacyAlex) {
    db.run('UPDATE users SET email = ?, password_hash = ? WHERE id = ?', DEMO_USER_ACCOUNT.email, demoPasswordHash, DEMO_USER_ACCOUNT.id);
    return;
  }

  const passwordHash = await hashPassword(SEEDED_MEMBER_PASSWORD);
  const uploadsDir = join(dataDir, 'uploads');
  const now = Date.now();
  const isoAt = (minutesAgo: number) => new Date(now - minutesAgo * 60_000).toISOString();

  db.transaction(() => {
    const insertedMembers = new Set<string>();
    for (const member of SEEDED_MEMBERS) {
      if (db.get('SELECT 1 FROM users WHERE id = ? OR email = ?', member.id, member.email)) continue;
      const photo = ensureMemberPhoto(uploadsDir, member);
      const memberHash = member.password === DEMO_USER_ACCOUNT.password ? demoPasswordHash : passwordHash;
      db.run(`
        INSERT INTO users (id, email, password_hash, date_of_birth, is_demo, profile, photo)
        VALUES (?, ?, ?, ?, 0, ?, ?)
      `, member.id, member.email, memberHash, member.dateOfBirth, JSON.stringify(member.profile), photo);
      insertedMembers.add(member.id);
    }

    for (const [actor, target] of [...OUTGOING_PENDING_LIKES, ...INCOMING_PENDING_LIKES]) {
      const actorExists = db.get('SELECT 1 FROM users WHERE id = ?', actor);
      const targetExists = db.get('SELECT 1 FROM users WHERE id = ?', target);
      if (!actorExists || !targetExists) continue;
      db.run('INSERT INTO likes (actor_id, target_id) VALUES (?, ?) ON CONFLICT DO NOTHING', actor, target);
    }

    for (const spec of SEEDED_MATCHES) {
      const aExists = db.get('SELECT 1 FROM users WHERE id = ?', spec.a);
      const bExists = db.get('SELECT 1 FROM users WHERE id = ?', spec.b);
      if (!aExists || !bExists) continue;

      const [low, high] = [spec.a, spec.b].sort();
      const existingMatch = db.get('SELECT 1 FROM matches WHERE low_id = ? AND high_id = ?', low, high);
      if (existingMatch) continue;

      db.run('INSERT INTO likes (actor_id, target_id) VALUES (?, ?) ON CONFLICT DO NOTHING', spec.a, spec.b);
      db.run('INSERT INTO likes (actor_id, target_id) VALUES (?, ?) ON CONFLICT DO NOTHING', spec.b, spec.a);

      db.run(`
        INSERT INTO matches (id, low_id, high_id, active, created_at, low_read_id, high_read_id)
        VALUES (?, ?, ?, 1, ?, 0, 0)
      `, spec.id, low, high, isoAt(spec.createdMinutesAgo));

      const messageIds: number[] = [];
      for (let i = 0; i < spec.messages.length; i++) {
        const msg = spec.messages[i];
        const inserted = db.get<{ id: number }>(`
          INSERT INTO messages (match_id, sender_id, client_message_id, text, created_at)
          VALUES (?, ?, ?, ?, ?) RETURNING id
        `, spec.id, msg.sender, `seed-${spec.id}-${i + 1}`, msg.text, isoAt(msg.minutesAgo))!;
        messageIds.push(inserted.id);
      }

      if (messageIds.length > 0) {
        const readIdFor = (unreadCount = 0) => {
          const readIndex = messageIds.length - 1 - unreadCount;
          return readIndex >= 0 ? messageIds[readIndex] : 0;
        };
        const lowUnread = low === spec.a ? spec.unreadForA : spec.unreadForB;
        const highUnread = high === spec.a ? spec.unreadForA : spec.unreadForB;
        db.run(
          'UPDATE matches SET low_read_id = ?, high_read_id = ? WHERE id = ?',
          readIdFor(lowUnread), readIdFor(highUnread), spec.id,
        );
      }
    }

    if (insertedMembers.has(ALEX)) {
      db.run(`
        INSERT INTO blocks (actor_id, target_id) VALUES (?, ?)
        ON CONFLICT DO NOTHING
      `, ALEX, 'demo-otto-orbit');
    }
  });
}
