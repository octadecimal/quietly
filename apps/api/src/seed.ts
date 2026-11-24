import { hashPassword } from './auth.js';
import { TEST_ACCOUNT } from './config.js';
import { Database } from './database.js';
import type { Profile } from './profiles.js';

const demos = [
  ['fern-fable', 'Fern Fable', '1994-04-18', 'woman', ['woman', 'man', 'nonbinary'], 23, 60,
    'Paper Harbor', ['Used books', 'Tea', 'Watercolors'], 'A tiny bookshop and an afternoon with no plans.'],
  ['milo-murmur', 'Milo Murmur', '1996-08-02', 'man', ['woman', 'nonbinary', 'other'], 21, 58,
    'Moss Landing', ['Birdwatching', 'Baking', 'Puzzles'], 'Bread in the oven and a jigsaw by the window.'],
  ['quill-quartz', 'Quill Quartz', '1990-02-10', 'nonbinary', ['woman', 'man', 'nonbinary', 'other'], 24, 65,
    'Linden Bend', ['Botany', 'Pottery', 'Audiobooks'], 'Repotting plants with the radio on low.'],
  ['juniper-jot', 'Juniper Jot', '1987-06-08', 'woman', ['man', 'nonbinary'], 27, 65,
    'Sparrow Vale', ['Knitting', 'Indie films', 'Coffee'], 'One matinee, one long walk, and an early night.'],
  ['otto-orbit', 'Otto Orbit', '1985-11-09', 'man', ['woman', 'man'], 28, 67,
    'Willow Reach', ['Stargazing', 'Chess', 'Camping'], 'A thermos and a place dark enough to see Saturn.'],
  ['bixie-birch', 'Bixie Birch', '1999-03-12', 'nonbinary', ['woman', 'nonbinary', 'other'], 18, 52,
    'Maple Quay', ['Zines', 'Photography', 'Cycling'], 'Making a photo zine after a quiet bike ride.'],
  ['pippin-pause', 'Pippin Pause', '1992-10-21', 'other', ['woman', 'man', 'nonbinary', 'other'], 22, 62,
    'Hollowbrook', ['Gardening', 'Cozy games', 'Rain'], 'A cozy game while the rain waters the garden.'],
  ['lark-lantern', 'Lark Lantern', '1982-01-28', 'woman', ['woman', 'nonbinary', 'other'], 30, 72,
    'Clover Crossing', ['Sketching', 'History', 'Hiking'], 'Taking a sketchbook to a trail before the crowds arrive.'],
] as const;

const demoGroups = [
  {
    gender: 'man',
    previousPhotoSlugs: ['milo-murmur', 'otto-orbit'],
    names: [
      'Adrian Aster', 'Benji Bell', 'Caleb Brook', 'Dante Cedar', 'Eli Clover',
      'Felix Dale', 'Gabe Drift', 'Hugo Elm', 'Isaac Finch', 'Jasper Gale',
      'Kai Glen', 'Leo Harbor', 'Mateo Hawthorn', 'Nico Heath', 'Owen Ives',
      'Perry Lake', 'Quentin Lane', 'Rafael Linden', 'Sam Moss', 'Theo North',
      'Victor Oaks', 'Wes Park', 'Xavier Pine', 'Yusuf Reed', 'Zane Ridge',
      'Amir Rivers', 'Beck Rowan', 'Callum Sage', 'Dev Shaw', 'Emil Shore',
      'Finn Snow', 'Griffin Stone', 'Haris Vale', 'Idris Wells', 'Jonah West',
      'Kieran Wilde', 'Luis Willows', 'Micah Wren', 'Noah Alder', 'Oscar Ash',
      'Paolo Birch', 'Ronan Cliff', 'Soren Cove', 'Tariq Field', 'Vik Ford',
      'Wyatt Fox', 'Yuki Frost', 'Zach Grove', 'Alden Hill', 'Bennett Holt',
    ],
  },
  {
    gender: 'woman',
    previousPhotoSlugs: ['fern-fable', 'juniper-jot', 'lark-lantern'],
    names: [
      'Ada Alden', 'Bea Aster', 'Celia Bell', 'Dahlia Brook', 'Elsie Cedar',
      'Fatima Clover', 'Gia Dale', 'Hana Drift', 'Inez Elm', 'Jade Finch',
      'Keira Gale', 'Lena Glen', 'Maya Harbor', 'Nadia Hawthorn', 'Olive Heath',
      'Priya Ives', 'Rhea Lake', 'Sofia Lane', 'Tessa Linden', 'Uma Moss',
      'Vera North', 'Willa Oaks', 'Ximena Park', 'Yara Pine', 'Zoya Reed',
      'Amara Ridge', 'Brielle Rivers', 'Camila Rowan', 'Dina Sage', 'Elena Shaw',
      'Faye Shore', 'Greta Snow', 'Hazel Stone', 'Isla Vale', 'June Wells',
      'Kavya West', 'Leila Wilde', 'Mira Willows', 'Nina Wren', 'Opal Alder',
      'Pia Ash', 'Rosa Birch', 'Sana Cliff', 'Talia Cove', 'Una Field',
      'Viola Ford', 'Wendy Fox', 'Yumi Frost', 'Zara Grove', 'Alice Hill',
    ],
  },
] as const;

const extraDemos = demoGroups.flatMap(({ gender, previousPhotoSlugs, names }) => names.map((name, index) => {
  const slug = 'seeded-' + name.toLowerCase().replaceAll(' ', '-');
  const dob = `${1977 + index % 26}-06-15`;
  const [, , , , , , , city, interests, idealWeekend] = demos[index % demos.length];
  const previousPhoto = `/demo/${previousPhotoSlugs[index % previousPhotoSlugs.length]}.png#${slug}`;
  return [slug, name, dob, gender, ['woman', 'man', 'nonbinary', 'other'], 18, 120,
    city, interests, idealWeekend, `/demo/${slug}.webp`, previousPhoto] as const;
}));

export function seedDemos(db: Database) {
  db.transaction(() => {
    for (const demo of [...demos, ...extraDemos]) {
      const [slug, name, dob, gender, preferences, minAge, maxAge, city, interests, idealWeekend,
        photo = '/demo/' + slug + '.png', previousPhoto = null] = demo;
      const profile: Profile = {
        name, city, gender, preferredGenders: [...preferences], minAge, maxAge,
        interests: [...interests], idealWeekend,
        bio: 'Fictional demo profile for exploring Quietly.',
        relationshipIntent: 'A steady connection at an easy pace',
      };
      db.run(`
        INSERT INTO users (id, date_of_birth, is_demo, profile, photo) VALUES (?, ?, 1, ?, ?)
        ON CONFLICT(id) DO UPDATE SET photo = excluded.photo
        WHERE users.is_demo = 1 AND users.photo = ?
      `, 'demo-' + slug, dob, JSON.stringify(profile), photo, previousPhoto);
    }
  });
}

export async function seedTestAccount(db: Database) {
  const { id, email } = TEST_ACCOUNT;
  if (db.get('SELECT 1 FROM users WHERE id = ? OR email = ?', id, email)) return;

  const profile: Profile = {
    name: 'Test Account', city: 'Paper Harbor', gender: 'man',
    preferredGenders: ['woman', 'man', 'nonbinary', 'other'], minAge: 18, maxAge: 100,
    interests: ['Books', 'Walking', 'Tea'],
    bio: 'Fictional account for local testing.',
    idealWeekend: 'A walk and a good book.',
    relationshipIntent: 'Getting to know someone at an easy pace',
  };
  db.run(`
    INSERT INTO users (id, email, password_hash, date_of_birth, profile) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT DO NOTHING
  `, id, email, await hashPassword('test'), '1995-04-05', JSON.stringify(profile));
}
