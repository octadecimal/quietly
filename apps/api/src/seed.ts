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

export function seedDemos(db: Database) {
  db.transaction(() => {
    for (const [slug, name, dob, gender, preferences, minAge, maxAge, city, interests, idealWeekend] of demos) {
      const profile: Profile = {
        name, city, gender, preferredGenders: [...preferences], minAge, maxAge,
        interests: [...interests], idealWeekend,
        bio: 'Fictional demo profile for exploring Quietly.',
        relationshipIntent: 'A steady connection at an easy pace',
      };
      db.run(`
        INSERT INTO users (id, date_of_birth, is_demo, profile, photo) VALUES (?, ?, 1, ?, ?)
        ON CONFLICT(id) DO NOTHING
      `, 'demo-' + slug, dob, JSON.stringify(profile), '/demo/' + slug + '.png');
    }
  });
}
