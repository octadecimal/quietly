import assert from 'node:assert/strict';
import { createHash, scryptSync } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { io } from 'socket.io-client';
import sharp from 'sharp';
import { test } from 'node:test';
import { Database } from '../dist/database.js';
import { createApp } from '../dist/main.js';

const origin = 'http://localhost:5173';
const nativeOrigin = 'https://localhost';
const password = 'synthetic-passphrase';
let serial = 0;

async function fixture(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'quietly-test-'));
  const config = { dataDir, origins: [origin], nativeOrigins: [nativeOrigin], secureCookies: false };
  let app;
  let url;
  async function restart() {
    await app?.close();
    app = await createApp(config);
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
  assert.deepEqual((await browse(api, alice.cookie)).body, { profiles: [] });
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
  for (const field of ['email', 'dateOfBirth', 'preferredGenders', 'minAge', 'maxAge']) {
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
  assert.deepEqual((await like(api, alice.cookie, bob.id)).body, { match: null });
  assert.equal((await browse(api, alice.cookie)).body.profiles.some(person => person.id === bob.id), false);
  assert.deepEqual((await matches(api, alice.cookie)).body, { matches: [] });

  const responses = await Promise.all([like(api, bob.cookie, alice.id), like(api, bob.cookie, alice.id)]);
  responses.push(await like(api, alice.cookie, bob.id));
  for (const response of responses) assert.equal(response.status, 200);
  const ids = responses.map(response => response.body.match.id);
  assert.equal(new Set(ids).size, 1);
  for (const [me, them] of [[alice, bob], [bob, alice]]) {
    const result = await matches(api, me.cookie);
    assert.deepEqual(result.body.matches.map(match => [match.id, match.other.id, match.isDemo,
      match.unreadCount, match.lastMessage]), [[ids[0], them.id, false, 0, null]]);
  }
});

test('eight labeled demos seed idempotently, never log in and match only after a like', async t => {
  const api = await fixture(t);
  const user = await api.register();
  await profile(api, user, { gender: 'woman', preferredGenders: ['woman', 'man', 'nonbinary', 'other'],
    minAge: 18, maxAge: 100 });
  const original = api.database.all('SELECT id, email, password_hash, photo, profile FROM users WHERE is_demo = 1 ORDER BY id');
  assert.equal(original.length, 8);
  for (const row of original) {
    assert.equal(row.email, null);
    assert.equal(row.password_hash, null);
    assert.match(row.photo, /^\/demo\/[a-z-]+\.png$/);
  }
  const demo = (await browse(api, user.cookie)).body.profiles.find(person => person.isDemo);
  assert.ok(demo);
  assert.deepEqual((await matches(api, user.cookie)).body, { matches: [] });
  assert.equal((await api.request('/auth/login', { method: 'POST',
    body: { email: demo.id + '@example.test', password } })).status, 401);
  const matched = await like(api, user.cookie, demo.id);
  assert.equal(matched.status, 200);
  assert.equal(matched.body.match.isDemo, true);
  assert.equal(matched.body.match.other.isDemo, true);

  api.database.run("UPDATE users SET profile = json_set(profile, '$.city', 'Operator edit') WHERE id = ?", demo.id);
  await api.restart();
  assert.equal(api.database.get('SELECT COUNT(*) AS count FROM users WHERE is_demo = 1').count, 8);
  const stored = (await matches(api, user.cookie)).body.matches;
  assert.equal(stored.length, 1);
  assert.equal(stored[0].id, matched.body.match.id);
  assert.equal(stored[0].other.city, 'Operator edit');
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

test('native bearer sessions support photos and chat, rotate on login, and revoke or expire', async t => {
  const api = await fixture(t);
  const credentials = { email: 'native@example.test', password, dateOfBirth: '1997-04-05', isIntrovert: true };
  const negotiate = { 'X-Quietly-Session': 'bearer' };
  const register = options => api.request('/auth/register', { method: 'POST', body: credentials, ...options });
  assert.equal((await register({ headers: negotiate })).status, 403);
  assert.equal((await register({ requestOrigin: nativeOrigin })).status, 403);
  const signedUp = await register({ requestOrigin: nativeOrigin, headers: negotiate });
  assert.equal(signedUp.status, 201);
  const { account, token } = signedUp.body;
  assert.match(token, /^[\w-]{43}$/);
  assert.equal(signedUp.setCookie, null);

  const authorization = token => ({ Authorization: 'Bearer ' + token });
  const native = (path, options = {}, session = token) => api.request(path, {
    requestOrigin: nativeOrigin, ...options, headers: { ...authorization(session), ...options.headers },
  });
  const web = await api.register();
  assert.deepEqual((await native('/auth/me')).body, account);
  assert.equal((await api.request('/auth/me', { requestOrigin: nativeOrigin, cookie: web.cookie })).status, 403);
  assert.equal((await api.request('/auth/me', { headers: authorization(token) })).status, 403);
  assert.equal((await api.request('/auth/me', { cookie: web.cookie, headers: { Authorization: 'Basic bad' } })).status, 401);
  assert.equal((await native('/auth/me', { cookie: web.cookie, headers: { Authorization: 'Bearer bad' } })).status, 401);
  assert.equal((await api.request('/profile', { method: 'PATCH', requestOrigin: nativeOrigin, cookie: web.cookie, body: completeProfile })).status, 403);
  assert.equal((await native('/profile', { method: 'PATCH', requestOrigin: null, body: completeProfile })).status, 403);
  assert.equal((await native('/profile', { method: 'PATCH', body: completeProfile })).status, 200);

  const bytes = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'red' } }).png().toBuffer();
  const photo = await native('/profile/photo', { method: 'POST', body: photoForm(bytes) });
  assert.equal(photo.status, 201);
  const photoPath = photo.body.photoUrl.slice(4);
  assert.equal((await api.request(photoPath)).status, 401);
  assert.equal((await native(photoPath)).headers.get('content-type'), 'image/webp');
  const demo = (await native('/discovery')).body.profiles.find(person => person.isDemo);
  const match = (await native('/likes/' + demo.id, { method: 'POST' })).body.match;

  const socketWith = (session, requestOrigin = nativeOrigin, cookie) => {
    const socket = socketFor(t, api, cookie, requestOrigin);
    socket.auth = { token: session };
    return socket;
  };
  await refuseConnection(socketWith(token, 'https://untrusted.example.test'));
  await refuseConnection(socketWith(token, origin, web.cookie), 'Sign in required');
  await refuseConnection(socketWith(null, nativeOrigin, web.cookie), 'Sign in required');
  await refuseConnection(socketWith(null, origin, web.cookie), 'Sign in required');
  await refuseConnection(socketFor(t, api, web.cookie, nativeOrigin), 'Sign in required');
  const socket = socketWith(token);
  const connected = event(socket, 'connect');
  socket.connect();
  await connected;
  assert.equal((await sendChat(socket, match.id, 'native-1', 'Hello from Android')).ok, true);
  const revoked = event(socket, 'disconnect');
  const signIn = await native('/auth/login', { method: 'POST', body: { email: credentials.email, password }, headers: negotiate });
  assert.equal(signIn.status, 200);
  assert.equal(signIn.setCookie, null);
  await revoked;
  assert.equal((await native('/auth/me')).status, 401);
  const rotated = signIn.body.token;
  assert.notEqual(rotated, token);
  await api.restart();
  assert.equal((await native('/auth/me', {}, rotated)).status, 200);
  assert.equal((await native('/auth/logout', { method: 'POST' }, rotated)).status, 204);
  assert.equal((await native('/auth/me', {}, rotated)).status, 401);
  await refuseConnection(socketWith(rotated), 'Sign in required');
  assert.equal((await api.request('/auth/me', { cookie: web.cookie })).status, 200);

  const fresh = await api.request('/auth/login', { method: 'POST', requestOrigin: nativeOrigin,
    cookie: web.cookie, headers: negotiate, body: { email: credentials.email, password } });
  assert.equal(fresh.status, 200);
  assert.equal(fresh.setCookie, null);
  assert.equal((await api.request('/auth/me', { cookie: web.cookie })).status, 200);
  const expiring = socketWith(fresh.body.token);
  const ready = event(expiring, 'connect');
  expiring.connect();
  await ready;
  api.database.run('UPDATE sessions SET expires_at = 0 WHERE user_id = ?', account.id);
  assert.equal((await native('/auth/me', {}, fresh.body.token)).status, 401);
  assert.equal((await sendChat(expiring, match.id, 'native-2', 'Expired')).error.code, 'UNAUTHENTICATED');
  await refuseConnection(socketWith(fresh.body.token), 'Sign in required');

  const deletion = await api.request('/auth/login', { method: 'POST', requestOrigin: nativeOrigin,
    headers: negotiate, body: { email: credentials.email, password } });
  const deleted = await native('/account', { method: 'DELETE' }, deletion.body.token);
  assert.equal(deleted.status, 204);
  assert.equal(deleted.setCookie, null);
  assert.equal((await native('/auth/me', {}, deletion.body.token)).status, 401);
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
  const demo = (await browse(api, user.cookie)).body.profiles.find(person => person.isDemo);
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
