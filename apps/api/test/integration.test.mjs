import assert from 'node:assert/strict';
import { createHash, scryptSync } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { io } from 'socket.io-client';
import sharp from 'sharp';
import { test } from 'node:test';
import { Database } from '../dist/database.js';
import { createApp } from '../dist/main.js';

const origin = 'http://localhost:5173';
const password = 'synthetic-passphrase';
let serial = 0;

async function fixture(t, configOverrides = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'quietly-test-'));
  const config = { dataDir, origins: [origin], secureCookies: false };
  let app;
  let url;
  async function restart(overrides = {}) {
    await app?.close();
    app = await createApp({ ...config, ...configOverrides, ...overrides });
    await app.listen(0, '127.0.0.1');
    url = await app.getUrl();
  }
  t.after(async () => {
    await app?.close();
    await rm(dataDir, { recursive: true, force: true });
  });
  await restart();

  async function request(path, { method = 'GET', cookie, body, rawBody, headers = {}, requestOrigin = origin } = {}) {
    const response = await fetch(url + '/api' + path, {
      method,
      headers: {
        ...(requestOrigin ? { Origin: requestOrigin } : {}),
        ...(cookie ? { Cookie: cookie } : {}),
        ...(body !== undefined && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      body: rawBody ?? (body instanceof FormData ? body : JSON.stringify(body)),
    });
    const type = response.headers.get('content-type') ?? '';
    return {
      status: response.status,
      body: type.includes('json') ? await response.json() : await response.bytes(),
      setCookie: response.headers.get('set-cookie'),
      headers: response.headers,
    };
  }

  async function register(overrides = {}) {
    const credentials = { email: 'fixture-' + ++serial + '@example.test', password,
      dateOfBirth: '1997-04-05', isIntrovert: true, ...overrides };
    const response = await request('/auth/register', { method: 'POST', body: credentials });
    assert.equal(response.status, 201, JSON.stringify(response.body));
    return { ...credentials, id: response.body.id, cookie: response.setCookie.split(';')[0], response };
  }

  return { request, register, restart, dataDir, get database() { return app.get(Database); }, get url() { return url; } };
}

test('auth validates adult introvert registration and keeps an opaque revocable session', async t => {
  const api = await fixture(t);
  const credentials = { email: 'first@example.test', password, dateOfBirth: '1997-04-05', isIntrovert: true };
  const send = (path, body, options) => api.request(path, { method: 'POST', body, ...options });
  assert.equal((await send('/auth/register', credentials, { requestOrigin: 'https://untrusted.example.test' })).status, 403);
  assert.equal((await send('/auth/register', credentials, { requestOrigin: null })).status, 403);
  for (const invalid of [
    { dateOfBirth: new Date().toISOString().slice(0, 10) }, { dateOfBirth: '1997-02-31' },
    { isIntrovert: false }, { password: 'short' }, { email: 'bad email' },
  ]) {
    assert.equal((await send('/auth/register', { ...credentials, ...invalid })).status, 400);
  }

  const user = await api.register({ email: 'First@example.test' });
  assert.match(user.response.setCookie, /^quietly_session=[\w-]{43};/);
  assert.match(user.response.setCookie, /HttpOnly/i);
  assert.match(user.response.setCookie, /SameSite=Lax/i);
  assert.match(user.response.setCookie, /Path=\//i);
  assert.deepEqual(user.response.body, { id: user.id, email: credentials.email, profileComplete: false });
  assert.equal((await send('/auth/register', credentials)).status, 409);
  const samePassword = await api.register();
  const storedPassword = id => api.database.get('SELECT password_hash AS hash FROM users WHERE id = ?', id).hash;
  const [salt, hash] = storedPassword(user.id).split(':');
  assert.match(salt, /^[0-9a-f]{32}$/);
  assert.equal(scryptSync(password, Buffer.from(salt, 'hex'), 64).toString('hex'), hash);
  assert.notEqual(storedPassword(samePassword.id), storedPassword(user.id));
  const token = user.cookie.split('=')[1];
  assert.equal(api.database.get('SELECT token_hash FROM sessions WHERE user_id = ?', user.id).token_hash,
    createHash('sha256').update(token).digest('hex'));

  assert.equal((await api.request('/auth/me')).status, 401);
  assert.equal((await api.request('/auth/me', { cookie: 'quietly_session=bad' })).status, 401);
  assert.deepEqual((await api.request('/auth/me', { cookie: user.cookie })).body, user.response.body);
  const login = (email, secret) => send('/auth/login', { email, password: secret });
  const wrong = await login(credentials.email, 'wrong');
  const unknown = await login('missing@example.test', 'wrong');
  assert.equal(wrong.status, 401);
  assert.deepEqual(wrong.body, unknown.body);
  const signedIn = await login('FIRST@example.test', password);
  assert.equal(signedIn.status, 200);
  const secondCookie = signedIn.setCookie.split(';')[0];
  assert.notEqual(secondCookie, user.cookie);

  await api.restart();
  assert.equal((await api.request('/auth/me', { cookie: secondCookie })).status, 200);
  const logout = await send('/auth/logout', undefined, { cookie: secondCookie });
  assert.equal(logout.status, 204);
  assert.match(logout.setCookie, /Expires=/i);
  assert.equal((await api.request('/auth/me', { cookie: secondCookie })).status, 401);
  assert.equal((await api.request('/auth/me', { cookie: user.cookie })).status, 200);
});

test('auth rate limits repeated login attempts', async t => {
  const api = await fixture(t);
  const login = () => api.request('/auth/login', { method: 'POST',
    body: { email: 'missing@example.test', password: 'wrong' } });
  const responses = [];
  for (let attempt = 0; attempt < 11; attempt++) responses.push((await login()).status);
  assert.deepEqual(responses, [...Array(10).fill(401), 429]);
});

test('the optional test login uses a persistent, complete account and stops working when disabled', async t => {
  const api = await fixture(t, { testAccount: true });
  const login = (email, password) => api.request('/auth/login', { method: 'POST', body: { email, password } });
  assert.equal((await login('test', 'wrong')).status, 401);
  const signedIn = await login(' TEST ', 'test');
  assert.equal(signedIn.status, 200, JSON.stringify(signedIn.body));
  const { id } = signedIn.body;
  assert.equal(signedIn.body.profileComplete, true);
  const cookie = signedIn.setCookie.split(';')[0];
  const ownProfile = (await api.request('/profile', { cookie })).body.profile;
  assert.equal(ownProfile.isDemo, false);
  assert.deepEqual(ownProfile.preferredGenders, ['woman', 'man', 'nonbinary', 'other']);
  assert.deepEqual([ownProfile.minAge, ownProfile.maxAge], [18, 100]);

  const storedHash = () => api.database.get('SELECT password_hash AS hash FROM users WHERE id = ?', id).hash;
  const originalHash = storedHash();
  const [salt, hash] = originalHash.split(':');
  assert.match(salt, /^[0-9a-f]{32}$/);
  assert.equal(scryptSync('test', Buffer.from(salt, 'hex'), 64).toString('hex'), hash);
  assert.equal((await api.request('/profile', { method: 'PATCH', cookie, body: { name: 'Renamed' } })).status, 200);
  const liked = await api.request('/likes/demo-fern-fable', { method: 'POST', cookie });
  assert.equal(liked.status, 200);
  assert.ok(liked.body.match);

  await api.restart();
  assert.equal((await login('test', 'test')).body.id, id);
  assert.equal((await api.request('/profile', { cookie })).body.profile.name, 'Renamed');
  assert.equal((await api.request('/matches', { cookie })).body.matches[0].id, liked.body.match.id);
  assert.equal(storedHash(), originalHash);

  await api.restart({ testAccount: false });
  assert.equal((await login('test', 'test')).status, 401);
  assert.equal((await login(signedIn.body.email, 'test')).status, 401);
  assert.equal((await api.request('/auth/me', { cookie })).status, 401);
  assert.equal((await api.request('/profile', { cookie })).status, 401);
});

test('test seeding preserves an ordinary account using the test seed email', async t => {
  const api = await fixture(t);
  assert.equal(api.database.get('SELECT COUNT(*) AS count FROM users WHERE is_demo = 0').count, 0);
  const credentials = { email: 'test@quietly.test', dateOfBirth: '1997-04-05', isIntrovert: true };
  const register = overrides => api.request('/auth/register', {
    method: 'POST', body: { ...credentials, password, ...overrides },
  });
  const ordinary = await register();
  assert.equal(ordinary.status, 201);

  await api.restart({ testAccount: true });
  assert.equal((await register({ email: 'test' })).status, 400);
  assert.equal((await register({ email: 'another@example.test', password: 'test' })).status, 400);
  const login = email => api.request('/auth/login', { method: 'POST', body: { email, password } });
  assert.equal((await login('test')).status, 401);
  assert.equal((await login(credentials.email)).body.id, ordinary.body.id);
});

const completeProfile = {
  name: 'Fern Fable', city: 'Paper Harbor', gender: 'woman', preferredGenders: ['man'],
  minAge: 19, maxAge: 70, bio: 'Quiet walks', idealWeekend: 'A puzzle',
  interests: ['Books', 'Tea'], relationshipIntent: 'Long-term',
};

async function profile(api, user, updates = {}) {
  const response = await api.request('/profile', {
    method: 'PATCH', cookie: user.cookie, body: { ...completeProfile, ...updates },
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return response.body.profile;
}

function photoForm(bytes, contentType = 'image/png', filename = 'portrait.png') {
  const form = new FormData();
  form.set('photo', new Blob([bytes], { type: contentType }), filename);
  return form;
}

test('profile is private, validates bounded editable fields and publishes no private credentials', async t => {
  const api = await fixture(t);
  const user = await api.register();
  const patch = body => api.request('/profile', { method: 'PATCH', cookie: user.cookie, body });
  assert.equal((await api.request('/profile')).status, 401);
  assert.deepEqual((await api.request('/profile', { cookie: user.cookie })).body, { profile: null });
  assert.equal((await patch({ name: 'Only a name' })).status, 400);
  assert.equal((await patch({ ...completeProfile, dateOfBirth: '2000-01-01' })).status, 400);
  assert.equal((await patch({ ...completeProfile, preferredGenders: [] })).status, 400);
  assert.equal((await patch({ ...completeProfile, minAge: 71 })).status, 400);
  assert.equal((await patch({ ...completeProfile, interests: ['x'.repeat(31)] })).status, 400);
  assert.equal((await patch({ ...completeProfile, bio: 'x'.repeat(17000) })).status, 413);
  const saved = await profile(api, user, { name: '  Fern Fable  ' });
  assert.deepEqual(saved, { ...completeProfile, id: user.id, age: new Date().getUTCFullYear() - 1997 -
    (new Date().toISOString().slice(5, 10) < '04-05' ? 1 : 0), isDemo: false, photoUrl: null });
  assert.equal((await patch({ idealWeekend: '', interests: [] })).body.profile.idealWeekend, '');
  assert.deepEqual((await api.request('/profile', { cookie: user.cookie })).body.profile.interests, []);
  assert.equal((await api.request('/auth/me', { cookie: user.cookie })).body.profileComplete, true);
});

test('photo rejects impostors and oversized files, re-encodes valid images and protects paths', async t => {
  const api = await fixture(t);
  const owner = await api.register();
  const other = await api.register();
  await profile(api, owner);
  const upload = (body, cookie = owner.cookie) => api.request('/profile/photo', { method: 'POST', cookie, body });
  const photo = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'plum' } })
    .png().withMetadata().toBuffer();
  assert.ok((await sharp(photo).metadata()).exif);
  assert.equal((await api.request('/profile/photo', { method: 'POST', body: photoForm(photo) })).status, 401);
  assert.equal((await upload(photoForm('<svg xmlns="http://www.w3.org/2000/svg"/>'))).status, 400);
  assert.equal((await upload(photoForm(photo.subarray(0, 20)))).status, 400);
  assert.equal((await upload(photoForm(new Uint8Array(4 * 1024 * 1024 + 1)))).status, 413);

  const saved = await upload(photoForm(photo, 'application/octet-stream', '../ignore-me.svg'));
  assert.equal(saved.status, 201, JSON.stringify(saved.body));
  assert.match(saved.body.photoUrl, /^\/api\/photos\/[a-f\d-]+\.webp$/);
  const path = saved.body.photoUrl.slice(4);
  assert.equal((await api.request(path)).status, 401);
  assert.equal((await api.request(path, { cookie: other.cookie })).status, 404);
  assert.equal((await api.request('/photos/..%2fquietly.sqlite', { cookie: owner.cookie })).status, 404);
  const image = await api.request(path, { cookie: owner.cookie });
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('content-type'), 'image/webp');
  const metadata = await sharp(Buffer.from(image.body)).metadata();
  assert.equal(metadata.format, 'webp');
  for (const key of ['exif', 'icc', 'xmp', 'iptc']) assert.equal(metadata[key], undefined);
  assert.equal((await api.request('/profile', { cookie: owner.cookie })).body.profile.photoUrl, saved.body.photoUrl);

  const replacement = await upload(photoForm(photo));
  assert.equal(replacement.status, 201);
  assert.notEqual(replacement.body.photoUrl, saved.body.photoUrl);
  assert.equal((await api.request(path, { cookie: owner.cookie })).status, 404);
  assert.deepEqual(await readdir(join(api.dataDir, 'uploads')), [replacement.body.photoUrl.split('/').at(-1)]);
  assert.equal((await api.request('/profile/photo', { method: 'DELETE', cookie: owner.cookie })).status, 204);
  assert.deepEqual(await readdir(join(api.dataDir, 'uploads')), []);
  assert.equal((await api.request('/profile', { cookie: owner.cookie })).body.profile.photoUrl, null);
});

const browse = (api, cookie) => api.request('/discovery', { cookie });

for (const operation of ['replace photo', 'remove photo', 'delete account']) {
  test('failed commit preserves the existing photo and session: ' + operation, async t => {
    const api = await fixture(t);
    const owner = await api.register();
    await profile(api, owner);
    const photo = await sharp({ create: { width: 4, height: 4, channels: 3, background: 'plum' } }).png().toBuffer();
    const original = await api.request('/profile/photo', {
      method: 'POST', cookie: owner.cookie, body: photoForm(photo),
    });
    assert.equal(original.status, 201);
    api.database.run(`CREATE TABLE commit_failure (
      user_id TEXT REFERENCES users(id) DEFERRABLE INITIALLY DEFERRED
    )`);
    const transaction = api.database.transaction.bind(api.database);
    const failure = t.mock.method(api.database, 'transaction', work => transaction(() => {
      const result = work();
      api.database.run("INSERT INTO commit_failure VALUES ('nonexistent-account')");
      return result;
    }));
    let response;
    try {
      response = await api.request(operation === 'delete account' ? '/account' : '/profile/photo', {
        method: operation === 'replace photo' ? 'POST' : 'DELETE', cookie: owner.cookie,
        ...(operation === 'replace photo' ? { body: photoForm(photo) } : {}),
      });
    } finally {
      failure.mock.restore();
    }
    assert.equal(response.status, 500);
    assert.equal((await api.request('/auth/me', { cookie: owner.cookie })).status, 200);
    assert.equal((await api.request('/profile', { cookie: owner.cookie })).body.profile.photoUrl, original.body.photoUrl);
    assert.equal((await api.request(original.body.photoUrl.slice(4), { cookie: owner.cookie })).status, 200);
    assert.deepEqual(await readdir(join(api.dataDir, 'uploads')), [original.body.photoUrl.split('/').at(-1)]);
  });
}

const like = (api, cookie, userId) => api.request('/likes/' + userId, { method: 'POST', cookie });
const matches = (api, cookie) => api.request('/matches', { cookie });

test('discovery requires reciprocal gender and age preferences and keeps public profiles private', async t => {
  const api = await fixture(t);
  const alice = await api.register({ dateOfBirth: '1990-01-01' });
  const bob = await api.register({ dateOfBirth: '1998-01-01' });
  const noReciprocalGender = await api.register({ dateOfBirth: '1998-01-01' });
  const noReciprocalAge = await api.register({ dateOfBirth: '1998-01-01' });
  const tooOld = await api.register({ dateOfBirth: '1970-01-01' });
  const incomplete = await api.register();
  const male = { city: 'Elsewhere', gender: 'man', preferredGenders: ['woman'] };

  assert.equal((await browse(api)).status, 401);
  assert.deepEqual((await browse(api, alice.cookie)).body, { profiles: [], nextCursor: null });
  await profile(api, alice, { minAge: 18, maxAge: 35 });
  await profile(api, bob, male);
  await profile(api, noReciprocalGender, { ...male, preferredGenders: ['man'] });
  await profile(api, noReciprocalAge, { ...male, maxAge: 22 });
  await profile(api, tooOld, male);
  const known = [alice, bob, noReciprocalGender, noReciprocalAge, tooOld, incomplete].map(user => user.id);
  const result = await browse(api, alice.cookie);
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.profiles.filter(person => known.includes(person.id)).map(person => person.id), [bob.id]);
  assert.equal(result.body.profiles.find(person => person.id === bob.id).city, 'Elsewhere');
  assert.ok((await browse(api, bob.cookie)).body.profiles.some(person => person.id === alice.id));
  assert.equal((await api.request('/discovery/' + noReciprocalAge.id, { cookie: alice.cookie })).status, 404);
  const detail = await api.request('/discovery/' + bob.id, { cookie: alice.cookie });
  assert.equal(detail.status, 200);
  assert.equal(detail.body.liked, false);
  for (const field of ['email', 'dateOfBirth', 'preferredGenders', 'minAge', 'maxAge', 'liked']) {
    assert.equal(Object.hasOwn(detail.body.profile, field), false, field);
  }

  const photo = await sharp({ create: { width: 4, height: 4, channels: 3, background: 'plum' } }).png().toBuffer();
  const uploaded = await api.request('/profile/photo', { method: 'POST', cookie: bob.cookie, body: photoForm(photo) });
  const photoPath = uploaded.body.photoUrl.slice(4);
  assert.equal((await api.request(photoPath, { cookie: alice.cookie })).status, 200);
  assert.equal((await api.request(photoPath, { cookie: noReciprocalGender.cookie })).status, 404);
});

test('liking requires a compatible profile and concurrent or repeated likes create one reciprocal match', async t => {
  const api = await fixture(t);
  const alice = await api.register();
  const bob = await api.register();
  const other = await api.register();
  await profile(api, alice);
  await profile(api, bob, { gender: 'man', preferredGenders: ['woman'] });
  assert.equal((await like(api, alice.cookie, other.id)).status, 404);
  assert.equal((await like(api, alice.cookie, alice.id)).status, 404);
  assert.deepEqual((await like(api, alice.cookie, bob.id)).body, { match: null });
  assert.equal((await api.request('/discovery/' + bob.id, { cookie: alice.cookie })).body.liked, true);
  assert.deepEqual((await like(api, alice.cookie, bob.id)).body, { match: null });
  const listed = (me, them) => browse(api, me.cookie)
    .then(result => result.body.profiles.find(person => person.id === them.id));
  assert.equal((await listed(alice, bob))?.liked, true);
  assert.equal((await listed(bob, alice))?.liked, false);
  await profile(api, other);
  assert.equal((await listed(other, bob))?.liked, false);
  assert.deepEqual((await matches(api, alice.cookie)).body, { matches: [] });

  const responses = await Promise.all([like(api, bob.cookie, alice.id), like(api, bob.cookie, alice.id)]);
  responses.push(await like(api, alice.cookie, bob.id));
  for (const response of responses) assert.equal(response.status, 200);
  const ids = responses.map(response => response.body.match.id);
  assert.equal(new Set(ids).size, 1);
  for (const [me, them] of [[alice, bob], [bob, alice]]) {
    const result = await matches(api, me.cookie);
    assert.equal(Object.hasOwn(result.body.matches[0].other, 'liked'), false);
    assert.deepEqual(result.body.matches.map(match => [match.id, match.other.id, match.isDemo,
      match.unreadCount, match.lastMessage]), [[ids[0], them.id, false, 0, null]]);
  }
});

test('discovery cursors visit eligible people exactly once even after the cursor profile is liked', async t => {
  const api = await fixture(t);
  const viewer = await api.register();
  const blocked = await api.register();
  const incompatible = await api.register();
  await profile(api, viewer, { minAge: 18, maxAge: 120 });
  await profile(api, blocked, { gender: 'man', preferredGenders: ['woman'] });
  await profile(api, incompatible, { gender: 'man', preferredGenders: ['man'] });
  assert.equal((await api.request('/blocks/' + blocked.id, { method: 'POST', cookie: viewer.cookie })).status, 204);
  const expected = api.database.all(`SELECT id FROM users WHERE is_demo = 1
    AND json_extract(profile, '$.gender') = 'man' ORDER BY id`).map(row => row.id);
  const get = query => api.request('/discovery' + query, { cookie: viewer.cookie });
  const first = await get('');
  assert.equal(first.status, 200);
  assert.deepEqual(first.body.profiles.map(person => person.id), expected.slice(0, 24));
  assert.equal(typeof first.body.nextCursor, 'string');
  const id = first.body.profiles.at(-1).id;
  assert.equal(first.body.profiles.at(-1).liked, false);
  assert.equal((await like(api, viewer.cookie, id)).status, 200);
  const refreshed = await get('');
  assert.deepEqual(refreshed.body.profiles.map(person => person.id), expected.slice(0, 24));
  assert.equal(refreshed.body.profiles.at(-1).liked, true);
  assert.equal(refreshed.body.nextCursor, first.body.nextCursor);
  assert.equal((await api.request('/discovery/' + blocked.id, { cookie: viewer.cookie })).status, 404);
  assert.equal((await api.request('/discovery/' + incompatible.id, { cookie: viewer.cookie })).status, 404);
  const seen = first.body.profiles.map(person => person.id);
  let nextCursor = first.body.nextCursor;
  for (let pages = 0; nextCursor && pages < expected.length; pages++) {
    const next = await get('?limit=7&cursor=' + encodeURIComponent(nextCursor));
    assert.equal(next.status, 200);
    assert.ok(next.body.profiles.length <= 7);
    seen.push(...next.body.profiles.map(person => person.id));
    nextCursor = next.body.nextCursor;
  }
  assert.equal(nextCursor, null);
  assert.deepEqual(seen, expected);
  for (const query of ['?cursor=', '?cursor=bad', '?limit=0', '?limit=101', '?limit=2.5', '?limit=2&limit=3']) {
    assert.equal((await get(query)).status, 400, query);
  }
});

test('216 labeled demos seed idempotently with distinct bundled portraits and broad discovery', async t => {
  const api = await fixture(t);
  const demoRows = api.database.all('SELECT id, email, password_hash, photo, profile FROM users WHERE is_demo = 1');
  assert.equal(demoRows.length, 216);
  const portraits = new URL('../../web/public/demo/', import.meta.url);
  const originals = (await readdir(portraits)).filter(asset => asset.endsWith('.png'));
  assert.equal(originals.length, 8);
  const originalIds = new Set(originals.map(asset => 'demo-' + asset.slice(0, -4)));
  assert.equal(new Set(demoRows.map(row => row.photo)).size, 216);
  const portraitHashes = new Set();
  const genders = { man: 0, woman: 0 };
  for (const row of demoRows) {
    assert.equal(row.email, null);
    assert.equal(row.password_hash, null);
    assert.match(row.photo, /^\/demo\/[a-z-]+\.(?:png|webp)$/);
    const file = await readFile(new URL(row.photo.slice('/demo/'.length), portraits));
    const format = row.photo.split('.').at(-1);
    const metadata = await sharp(file).metadata();
    assert.equal(metadata.format, format);
    if (format === 'webp') assert.deepEqual([metadata.width, metadata.height], [512, 512]);
    await sharp(file).stats();
    portraitHashes.add(createHash('sha256').update(file).digest('hex'));
    if (!originalIds.has(row.id)) genders[JSON.parse(row.profile).gender]++;
  }
  assert.equal(portraitHashes.size, 216);
  assert.deepEqual(genders, { man: 104, woman: 104 });
  for (const asset of originals) {
    const id = 'demo-' + asset.slice(0, -4);
    assert.equal(demoRows.find(row => row.id === id)?.photo, '/demo/' + asset);
  }

  const woman = await api.register();
  const man = await api.register();
  await profile(api, woman, { name: 'Edited account', minAge: 18, maxAge: 100 });
  await profile(api, man, { gender: 'man', preferredGenders: ['woman'], minAge: 18, maxAge: 100 });
  async function allDemos(cookie, gender) {
    const first = await api.request('/discovery?limit=100', { cookie });
    assert.equal(first.status, 200);
    assert.equal(first.body.profiles.length, 100);
    const last = await api.request('/discovery?limit=100&cursor=' + encodeURIComponent(first.body.nextCursor), { cookie });
    assert.equal(last.status, 200);
    assert.equal(last.body.nextCursor, null);
    const people = [...first.body.profiles, ...last.body.profiles];
    const candidates = people.filter(person => person.isDemo && !originalIds.has(person.id));
    assert.equal(new Set(candidates.map(person => person.id)).size, 104);
    assert.ok(candidates.every(person => person.gender === gender));
    return people;
  }

  const men = await allDemos(woman.cookie, 'man');
  const women = await allDemos(man.cookie, 'woman');
  const demo = men.find(person => person.id === 'demo-seeded-adrian-aster');
  assert.ok(demo);
  assert.deepEqual((await matches(api, woman.cookie)).body, { matches: [] });
  assert.equal((await api.request('/auth/login', { method: 'POST',
    body: { email: demo.id + '@example.test', password } })).status, 401);
  const pending = await like(api, woman.cookie, demo.id);
  assert.equal(pending.status, 200);
  assert.deepEqual(pending.body, { match: null });
  assert.deepEqual((await like(api, woman.cookie, demo.id)).body, { match: null });
  const likesBetween = () => api.database.all(`SELECT actor_id, target_id FROM likes
    WHERE (actor_id = ? AND target_id = ?) OR (actor_id = ? AND target_id = ?)`,
    woman.id, demo.id, demo.id, woman.id).map(row => [row.actor_id, row.target_id]);
  assert.deepEqual(likesBetween(), [[woman.id, demo.id]]);
  assert.deepEqual((await matches(api, woman.cookie)).body, { matches: [] });
  const detail = () => api.request('/discovery/' + demo.id, { cookie: woman.cookie });
  const { liked: initiallyLiked, ...publicDemo } = demo;
  assert.equal(initiallyLiked, false);
  assert.deepEqual((await detail()).body, { profile: publicDemo, liked: true });
  assert.equal((await browse(api, woman.cookie)).body.profiles.find(person => person.id === demo.id)?.liked, true);
  for (const person of [...men, ...women].filter(person => person.isDemo)) {
    assert.equal(person.autoMatches, originalIds.has(person.id), person.id);
  }

  const matched = await like(api, woman.cookie, 'demo-milo-murmur');
  assert.equal(matched.status, 200);
  assert.equal(matched.body.match.isDemo, true);
  assert.equal(matched.body.match.other.autoMatches, true);

  const legacyDemo = 'demo-seeded-ada-alden';
  const legacyMatch = 'f47d51ff-6c80-47c2-b596-4c9db07d2fb9';
  api.database.run('INSERT INTO likes (actor_id, target_id) VALUES (?, ?), (?, ?)',
    man.id, legacyDemo, legacyDemo, man.id);
  api.database.run('INSERT INTO matches (id, low_id, high_id, created_at) VALUES (?, ?, ?, ?)',
    legacyMatch, ...[man.id, legacyDemo].sort(), '2026-01-01T00:00:00.000Z');

  api.database.run("UPDATE users SET profile = json_set(profile, '$.city', 'Operator edit') WHERE id IN (?, ?)",
    demo.id, 'demo-milo-murmur');
  const accounts = () => api.database.all('SELECT * FROM users ORDER BY id');
  const beforeRestart = accounts();
  await api.restart();
  assert.deepEqual(accounts(), beforeRestart);
  const stored = (await matches(api, woman.cookie)).body.matches;
  assert.equal(stored.length, 1);
  assert.equal(stored[0].id, matched.body.match.id);
  assert.equal(stored[0].other.city, 'Operator edit');
  assert.deepEqual(likesBetween(), [[woman.id, demo.id]]);
  assert.equal((await detail()).body.liked, true);
  assert.equal((await detail()).body.profile.city, 'Operator edit');
  assert.deepEqual((await matches(api, man.cookie)).body.matches.map(match => match.id), [legacyMatch]);
  assert.equal((await like(api, man.cookie, legacyDemo)).body.match.id, legacyMatch);
});

test('startup replaces shared demo portraits and preserves operator edits', async t => {
  const api = await fixture(t);
  const id = 'demo-seeded-adrian-aster';
  const editedId = 'demo-seeded-ada-alden';
  api.database.run(`UPDATE users SET photo = ?, profile = json_set(profile, '$.city', 'Operator edit')
    WHERE id = ?`, '/demo/milo-murmur.png#seeded-adrian-aster', id);
  api.database.run('UPDATE users SET photo = NULL WHERE id = ?', editedId);

  await api.restart();

  const find = userId => ({ ...api.database.get(`SELECT photo, json_extract(profile, '$.city') AS city
    FROM users WHERE id = ?`, userId) });
  assert.deepEqual(find(id), { photo: '/demo/seeded-adrian-aster.webp', city: 'Operator edit' });
  assert.equal(find(editedId).photo, null);
});

function socketFor(t, api, cookie, requestOrigin = origin, transports = ['websocket']) {
  const socket = io(api.url, {
    autoConnect: false, forceNew: true, reconnection: false, timeout: 1500, transports,
    extraHeaders: { ...(cookie ? { Cookie: cookie } : {}), ...(requestOrigin ? { Origin: requestOrigin } : {}) },
  });
  t.after(() => socket.disconnect());
  return socket;
}

function event(socket, name) {
  const pending = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(name, handler);
      reject(new Error('Socket event timed out: ' + name));
    }, 2500);
    function handler(payload) {
      clearTimeout(timer);
      resolve(payload);
    }
    socket.once(name, handler);
  });
  // A preceding HTTP assertion can fail before the caller awaits the event.
  void pending.catch(() => {});
  return pending;
}

async function connect(t, api, cookie) {
  const socket = socketFor(t, api, cookie);
  const pending = event(socket, 'connect');
  socket.connect();
  await pending;
  assert.equal(socket.io.engine.transport.name, 'websocket');
  return socket;
}

async function refuseConnection(socket, message) {
  const rejected = event(socket, 'connect_error');
  socket.connect();
  const error = await rejected;
  if (message) assert.equal(error.message, message);
  assert.equal(socket.connected, false);
}

async function pair(api) {
  const alice = await api.register();
  const bob = await api.register();
  await profile(api, alice);
  await profile(api, bob, { gender: 'man', preferredGenders: ['woman'] });
  return { alice, bob };
}

async function mutuallyLike(api, alice, bob) {
  assert.deepEqual((await like(api, alice.cookie, bob.id)).body, { match: null });
  const response = await like(api, bob.cookie, alice.id);
  assert.equal(response.status, 200);
  return response.body.match.id;
}

const sendChat = (socket, matchId, clientMessageId, text) =>
  socket.timeout(2000).emitWithAck('message:send', { matchId, clientMessageId, text });
const history = (api, cookie, matchId, query = '') => api.request('/matches/' + matchId + '/messages' + query, { cookie });
const read = (api, cookie, matchId, throughMessageId) => api.request('/matches/' + matchId + '/read', {
  method: 'POST', cookie, body: { throughMessageId },
});

test('unlike is idempotent and removes only the signed-in account’s pending like', async t => {
  const api = await fixture(t);
  const { alice, bob } = await pair(api);
  const other = await api.register();
  await profile(api, other);
  const path = '/likes/' + bob.id;
  const unlike = (cookie, requestOrigin = origin) => api.request(path, { method: 'DELETE', cookie, requestOrigin });
  const listed = async user => (await browse(api, user.cookie)).body.profiles.find(person => person.id === bob.id)?.liked;
  await like(api, alice.cookie, bob.id);
  await like(api, other.cookie, bob.id);
  assert.equal((await unlike()).status, 401);
  assert.equal((await unlike(alice.cookie, 'https://untrusted.example.test')).status, 403);
  assert.equal(await listed(alice), true);

  await profile(api, bob, { gender: 'man', preferredGenders: ['man'] });
  assert.equal((await api.request('/discovery/' + bob.id, { cookie: alice.cookie })).status, 404);
  for (let i = 0; i < 2; i++) {
    const removed = await unlike(alice.cookie);
    assert.equal(removed.status, 200);
    assert.deepEqual(removed.body, { match: null });
  }
  await profile(api, bob, { gender: 'man', preferredGenders: ['woman'] });
  await api.restart();
  assert.equal(await listed(alice), false);
  assert.equal(await listed(other), true);
  assert.deepEqual((await like(api, alice.cookie, bob.id)).body, { match: null });
  assert.equal(await listed(alice), true);
});

test('unlike preserves an active match and its messages when reciprocation wins', async t => {
  const api = await fixture(t);
  const { alice, bob } = await pair(api);
  const matchId = await mutuallyLike(api, alice, bob);
  const connection = await connect(t, api, alice.cookie);
  const sent = await sendChat(connection, matchId, 'before-unlike', 'Keep this chat');
  assert.equal(sent.ok, true);
  for (const [me, them] of [[alice, bob], [bob, alice]]) {
    const result = await api.request('/likes/' + them.id, { method: 'DELETE', cookie: me.cookie });
    assert.equal(result.status, 200);
    assert.equal(result.body.match.id, matchId);
    assert.equal((await api.request('/discovery/' + them.id, { cookie: me.cookie })).body.liked, true);
    assert.deepEqual((await history(api, me.cookie, matchId)).body.messages, [sent.message]);
  }
  assert.equal((await api.request('/matches/' + matchId, { method: 'DELETE', cookie: alice.cookie })).status, 204);
  assert.deepEqual((await api.request('/likes/' + bob.id, { method: 'DELETE', cookie: alice.cookie })).body, { match: null });
  assert.equal((await like(api, alice.cookie, bob.id)).status, 404);
  assert.equal((await history(api, alice.cookie, matchId)).status, 404);
});

test('socket validates origins and sessions on connect and rechecks revocation on every write', async t => {
  const api = await fixture(t);
  const { alice, bob } = await pair(api);
  const matchId = await mutuallyLike(api, alice, bob);
  await refuseConnection(socketFor(t, api, undefined), 'Sign in required');
  const cookie = alice.cookie + 'x';
  await refuseConnection(socketFor(t, api, cookie), 'Sign in required');
  await refuseConnection(socketFor(t, api, alice.cookie, 'https://untrusted.example.test'));
  await refuseConnection(socketFor(t, api, alice.cookie, null));
  await refuseConnection(socketFor(t, api, alice.cookie, origin, ['polling']));

  const socket = await connect(t, api, alice.cookie);
  api.database.run('UPDATE sessions SET expires_at = 0 WHERE user_id = ?', alice.id);
  assert.equal((await api.request('/auth/me', { cookie: alice.cookie })).status, 401);
  const denied = await sendChat(socket, matchId, 'expired-1', 'hello');
  assert.equal(denied.ok, false);
  assert.equal(denied.error.code, 'UNAUTHENTICATED');
  await refuseConnection(socketFor(t, api, alice.cookie), 'Sign in required');
  assert.deepEqual((await history(api, bob.cookie, matchId)).body, { messages: [], nextBefore: null });
});

for (const action of ['message', 'unmatch']) {
  test('expired recipients receive no private socket events: ' + action, async t => {
    const api = await fixture(t);
    const { alice, bob } = await pair(api);
    const matchId = await mutuallyLike(api, alice, bob);
    const a = await connect(t, api, alice.cookie);
    const b = await connect(t, api, bob.cookie);
    const received = [];
    a.on('message:new', value => received.push(value));
    a.on('matches:changed', value => received.push(value));
    // Expire the session before its original disconnect timer would fire.
    api.database.run('UPDATE sessions SET expires_at = 0 WHERE user_id = ?', alice.id);
    const disconnected = event(a, 'disconnect');
    if (action === 'message') {
      assert.equal((await sendChat(b, matchId, 'expired-recipient', 'Private message')).ok, true);
    } else {
      assert.equal((await api.request('/matches/' + matchId, { method: 'DELETE', cookie: bob.cookie })).status, 204);
    }
    await disconnected;
    assert.deepEqual(received, []);
  });
}

test('socket chat delivers only to participants, deduplicates, paginates, and persists unread across restart', async t => {
  const api = await fixture(t);
  const { alice, bob } = await pair(api);
  const outsider = await api.register();
  const a = await connect(t, api, alice.cookie);
  const b = await connect(t, api, bob.cookie);
  const c = await connect(t, api, outsider.cookie);
  const aliceChanged = event(a, 'matches:changed');
  const bobChanged = event(b, 'matches:changed');
  const matchId = await mutuallyLike(api, alice, bob);
  assert.deepEqual(await aliceChanged, { matchId });
  assert.deepEqual(await bobChanged, { matchId });

  const unauthorized = await sendChat(c, matchId, 'outsider-1', 'No access');
  assert.equal(unauthorized.error.code, 'NOT_FOUND');
  assert.equal((await history(api, outsider.cookie, matchId)).status, 404);
  assert.equal((await read(api, outsider.cookie, matchId, 1)).status, 404);
  assert.equal((await sendChat(a, matchId, 'bad-1', ' \n ')).error.code, 'INVALID_PAYLOAD');
  assert.equal((await sendChat(a, matchId, 'bad-2', 'x'.repeat(2001))).error.code, 'INVALID_PAYLOAD');
  const spoofed = await a.timeout(2000).emitWithAck('message:send', {
    matchId, clientMessageId: 'spoof-1', text: 'hi', senderId: bob.id,
  });
  assert.equal(spoofed.error.code, 'INVALID_PAYLOAD');

  const received = [];
  const outsiders = [];
  b.on('message:new', message => received.push(message));
  c.on('message:new', message => outsiders.push(message));
  const bobReceived = event(b, 'message:new');
  const senderReceived = event(a, 'message:new');
  const first = await sendChat(a, matchId, 'client-1', '  Hello from Alice  ');
  assert.equal(first.ok, true);
  assert.equal(first.duplicate, false);
  assert.deepEqual(await bobReceived, first.message);
  assert.deepEqual(await senderReceived, first.message);
  assert.deepEqual(first.message, {
    id: first.message.id, matchId, senderId: alice.id, text: 'Hello from Alice',
    clientMessageId: 'client-1', createdAt: first.message.createdAt,
  });
  assert.ok(Number.isSafeInteger(first.message.id));
  assert.ok(Number.isFinite(Date.parse(first.message.createdAt)));
  assert.deepEqual(await sendChat(a, matchId, 'client-1', 'Different retry text'), { ...first, duplicate: true });
  const nextEvent = event(b, 'message:new');
  const second = await sendChat(a, matchId, 'client-2', 'A second message');
  assert.equal(second.ok, true);
  assert.deepEqual(await nextEvent, second.message);
  assert.deepEqual(received, [first.message, second.message]);
  assert.deepEqual(outsiders, []);
  assert.equal((await matches(api, alice.cookie)).body.matches[0].unreadCount, 0);
  assert.equal((await matches(api, bob.cookie)).body.matches[0].unreadCount, 2);
  assert.deepEqual((await matches(api, bob.cookie)).body.matches[0].lastMessage, second.message);

  a.disconnect();
  b.disconnect();
  c.disconnect();
  await api.restart();
  await connect(t, api, bob.cookie);
  const restartedAlice = await connect(t, api, alice.cookie);
  assert.deepEqual(await sendChat(restartedAlice, matchId, 'client-1', 'Retry after restart'), { ...first, duplicate: true });
  assert.equal((await matches(api, bob.cookie)).body.matches[0].unreadCount, 2);
  assert.deepEqual((await history(api, bob.cookie, matchId)).body, {
    messages: [first.message, second.message], nextBefore: null,
  });
  assert.deepEqual((await history(api, bob.cookie, matchId, '?limit=1')).body, {
    messages: [second.message], nextBefore: second.message.id,
  });
  assert.deepEqual((await history(api, bob.cookie, matchId, '?limit=1&before=' + second.message.id)).body, {
    messages: [first.message], nextBefore: null,
  });
  assert.equal((await history(api, bob.cookie, matchId, '?limit=0')).status, 400);
  assert.equal((await history(api, bob.cookie, matchId, '?before=NaN')).status, 400);
  assert.equal((await read(api, bob.cookie, matchId, second.message.id + 1)).status, 404);
  assert.equal((await read(api, bob.cookie, matchId, first.message.id)).status, 204);
  assert.equal((await matches(api, bob.cookie)).body.matches[0].unreadCount, 1);
  assert.equal((await read(api, bob.cookie, matchId, second.message.id)).status, 204);
  assert.equal((await read(api, bob.cookie, matchId, first.message.id)).status, 204);
  assert.equal((await matches(api, bob.cookie)).body.matches[0].unreadCount, 0);
});

test('demo match chat persists a message without a reply', async t => {
  const api = await fixture(t);
  const user = await api.register();
  await profile(api, user);
  const demo = (await browse(api, user.cookie)).body.profiles.find(person => person.id === 'demo-milo-murmur');
  const match = (await like(api, user.cookie, demo.id)).body.match;
  const socket = await connect(t, api, user.cookie);
  const sent = await sendChat(socket, match.id, 'to-demo', 'Hello, demo');
  assert.equal(sent.ok, true);
  assert.deepEqual((await history(api, user.cookie, match.id)).body.messages, [sent.message]);
  assert.equal((await matches(api, user.cookie)).body.matches[0].unreadCount, 0);
});

const post = (api, path, cookie, body) => api.request(path, { method: 'POST', cookie, body });
const remove = (api, path, cookie) => api.request(path, { method: 'DELETE', cookie });

async function uploadFixturePhoto(api, user) {
  const image = await sharp({ create: { width: 4, height: 4, channels: 3, background: 'plum' } }).png().toBuffer();
  const response = await post(api, '/profile/photo', user.cookie, photoForm(image));
  assert.equal(response.status, 201);
  return response.body.photoUrl.slice(4);
}

test('unmatch closes history and chat, notifies both peers, and prevents matching again', async t => {
  const api = await fixture(t);
  const { alice, bob } = await pair(api);
  const stranger = await api.register();
  const matchId = await mutuallyLike(api, alice, bob);
  const a = await connect(t, api, alice.cookie);
  const b = await connect(t, api, bob.cookie);
  const path = '/matches/' + matchId;
  assert.equal((await remove(api, path, stranger.cookie)).status, 404);
  assert.equal((await sendChat(a, matchId, 'one', 'Before unmatch')).ok, true);
  const updateA = event(a, 'matches:changed');
  const updateB = event(b, 'matches:changed');

  assert.equal((await remove(api, path, alice.cookie)).status, 204);
  assert.deepEqual(await updateA, { matchId });
  assert.deepEqual(await updateB, { matchId });
  for (const [me, them] of [[alice, bob], [bob, alice]]) {
    assert.deepEqual((await matches(api, me.cookie)).body, { matches: [] });
    assert.equal((await history(api, me.cookie, matchId)).status, 404);
    assert.equal((await like(api, me.cookie, them.id)).status, 404);
    assert.equal((await api.request('/discovery/' + them.id, { cookie: me.cookie })).status, 404);
  }
  assert.equal((await sendChat(a, matchId, 'one', 'Duplicate after unmatch')).error.code, 'NOT_FOUND');
  assert.equal((await sendChat(b, matchId, 'two', 'After unmatch')).error.code, 'NOT_FOUND');
});

test('block and bounded reports persist and block peers from profile, photo, and chat', async t => {
  const api = await fixture(t);
  const { alice, bob } = await pair(api);
  const matchId = await mutuallyLike(api, alice, bob);
  const photo = await uploadFixturePhoto(api, bob);
  const a = await connect(t, api, alice.cookie);
  const b = await connect(t, api, bob.cookie);
  const report = '/reports/' + bob.id;
  assert.equal((await post(api, report, alice.cookie, { reason: ' ' })).status, 400);
  assert.equal((await post(api, report, alice.cookie, { reason: 'x'.repeat(501) })).status, 400);
  assert.equal((await post(api, '/reports/' + alice.id, alice.cookie, { reason: 'self' })).status, 404);
  assert.equal((await api.request(photo, { cookie: alice.cookie })).status, 200);
  const updateA = event(a, 'matches:changed');
  const updateB = event(b, 'matches:changed');

  assert.equal((await post(api, '/blocks/' + bob.id, alice.cookie)).status, 204);
  assert.deepEqual(await updateA, { matchId });
  assert.deepEqual(await updateB, { matchId });
  assert.equal((await post(api, '/blocks/' + bob.id, alice.cookie)).status, 204);
  assert.equal((await post(api, report, alice.cookie, { reason: '  Synthetic harassment report  ' })).status, 201);
  assert.equal((await sendChat(b, matchId, 'after-block', 'No delivery')).error.code, 'NOT_FOUND');
  assert.equal((await api.request(photo, { cookie: alice.cookie })).status, 404);
  assert.equal((await history(api, bob.cookie, matchId)).status, 404);
  a.disconnect();
  b.disconnect();
  await api.restart();
  assert.deepEqual((await matches(api, bob.cookie)).body, { matches: [] });
  assert.equal((await browse(api, bob.cookie)).body.profiles.some(person => person.id === alice.id), false);
  assert.equal((await like(api, bob.cookie, alice.id)).status, 404);
  assert.deepEqual({ ...api.database.get('SELECT reporter_id, target_id, reason FROM reports') }, {
    reporter_id: alice.id, target_id: bob.id, reason: 'Synthetic harassment report',
  });
});

test('logout disconnects only that session and deleting the account revokes all sessions and removes content', async t => {
  const api = await fixture(t);
  const { alice, bob } = await pair(api);
  const matchId = await mutuallyLike(api, alice, bob);
  const second = await post(api, '/auth/login', undefined, { email: alice.email, password });
  assert.equal(second.status, 200);
  const otherCookie = second.setCookie.split(';')[0];
  const a = await connect(t, api, alice.cookie);
  const secondA = await connect(t, api, otherCookie);
  const b = await connect(t, api, bob.cookie);
  const photo = await uploadFixturePhoto(api, alice);
  assert.equal((await sendChat(a, matchId, 'delete-me', 'Sensitive message')).ok, true);
  assert.equal((await post(api, '/reports/' + bob.id, alice.cookie, { reason: 'Reporter content' })).status, 201);
  assert.equal((await post(api, '/reports/' + alice.id, bob.cookie, { reason: 'Peer report' })).status, 201);

  const logout = event(a, 'disconnect');
  assert.equal((await post(api, '/auth/logout', alice.cookie)).status, 204);
  await logout;
  assert.equal(secondA.connected, true);
  await refuseConnection(socketFor(t, api, alice.cookie), 'Sign in required');

  const third = await post(api, '/auth/login', undefined, { email: alice.email, password });
  const thirdCookie = third.setCookie.split(';')[0];
  const thirdA = await connect(t, api, thirdCookie);
  const changed = event(b, 'matches:changed');
  const disconnected = Promise.all([event(secondA, 'disconnect'), event(thirdA, 'disconnect')]);
  assert.equal((await remove(api, '/account', undefined)).status, 401);
  assert.equal((await api.request('/account', { method: 'DELETE', cookie: otherCookie,
    requestOrigin: 'https://untrusted.example.test' })).status, 403);
  const deleted = await remove(api, '/account', otherCookie);
  assert.equal(deleted.status, 204);
  assert.match(deleted.setCookie, /Expires=/i);
  assert.deepEqual(await changed, { matchId });
  await disconnected;
  await refuseConnection(socketFor(t, api, thirdCookie), 'Sign in required');
  assert.equal((await api.request('/auth/me', { cookie: otherCookie })).status, 401);
  assert.equal((await sendChat(b, matchId, 'after-delete', 'No delivery')).error.code, 'NOT_FOUND');
  assert.equal((await history(api, bob.cookie, matchId)).status, 404);
  assert.equal((await api.request(photo, { cookie: bob.cookie })).status, 404);
  assert.deepEqual(await readdir(join(api.dataDir, 'uploads')), []);
  await api.restart();
  assert.equal((await post(api, '/auth/login', undefined, { email: alice.email, password })).status, 401);
  assert.equal(api.database.get('SELECT id FROM users WHERE id = ?', alice.id), undefined);
  assert.equal(api.database.get('SELECT COUNT(*) AS count FROM sessions WHERE user_id = ?', alice.id).count, 0);
  assert.equal(api.database.get('SELECT COUNT(*) AS count FROM messages WHERE match_id = ?', matchId).count, 0);
  assert.deepEqual(api.database.all('SELECT target_id, reason FROM reports').map(row => ({ ...row })),
    [{ target_id: null, reason: 'Peer report' }]);
});

test('malformed JSON returns a generic error without echoing credential input', async t => {
  const api = await fixture(t);
  const result = await api.request('/auth/login', {
    method: 'POST', rawBody: 'invalid-synthetic-secret',
    headers: { 'Content-Type': 'application/json' },
  });
  assert.equal(result.status, 400);
  assert.deepEqual(result.body, { statusCode: 400, message: 'Malformed JSON body' });
});

test('activity seeding populates realistic members, matches, conversations, and likes idempotently', async t => {
  const api = await fixture(t, { seedActivity: true });
  const signIn = await api.request('/auth/login', {
    method: 'POST', body: { email: 'demo', password: 'demo' },
  });
  assert.equal(signIn.status, 200, JSON.stringify(signIn.body));
  assert.equal(signIn.body.email, 'demo@quietly.test');
  assert.equal(signIn.body.profileComplete, true);
  const cookie = signIn.setCookie.split(';')[0];

  const ownProfile = (await api.request('/profile', { cookie })).body.profile;
  assert.equal(ownProfile.name, 'Alex Mercer');
  assert.match(ownProfile.photoUrl, /^\/api\/photos\/.+\.webp$/);
  const photoResponse = await api.request(ownProfile.photoUrl.replace(/^\/api/, ''), { cookie });
  assert.equal(photoResponse.status, 200);

  const initialMatches = (await matches(api, cookie)).body.matches;
  assert.equal(initialMatches.length, 6);
  assert.deepEqual(
    initialMatches.map(m => [m.other.name, m.isDemo, m.unreadCount]),
    [
      ['Claire Bennett', false, 2],
      ['Juniper Jot', true, 1],
      ['Maya Lin', false, 0],
      ['Sienna Brooks', false, 0],
      ['Noah Alvarez', false, 0],
      ['Quill Quartz', true, 0],
    ],
  );

  const claireMatch = initialMatches[0];
  const claireHistory = (await history(api, cookie, claireMatch.id)).body;
  assert.equal(claireHistory.messages.length, 6);
  assert.equal(claireHistory.messages.at(-1).senderId, claireMatch.other.id);

  const outgoingPending = await api.request('/discovery/demo-seeded-keira-gale', { cookie });
  assert.equal(outgoingPending.status, 200);
  assert.equal(outgoingPending.body.liked, true);

  const elenaId = 'a1000001-0000-4000-8000-000000000007';
  const reciprocated = await like(api, cookie, elenaId);
  assert.equal(reciprocated.status, 200);
  assert.equal(reciprocated.body.match.other.name, 'Elena Vance');
  assert.equal(reciprocated.body.match.isDemo, false);

  await api.restart();
  const afterRestart = (await matches(api, cookie)).body.matches;
  assert.equal(afterRestart.length, 7);
  assert.equal(afterRestart[0].other.name, 'Elena Vance');
});
