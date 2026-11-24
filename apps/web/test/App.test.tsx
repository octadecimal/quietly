import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { App } from '../src/App';
import { api, loadAndroidPhoto } from '../src/api';
import { resetAndroidRuntime } from '../src/android';

const mock = vi.hoisted(() => ({
  io: vi.fn(), platform: vi.fn(() => 'web'),
  secure: { load: vi.fn(), save: vi.fn(), clear: vi.fn() },
  addListener: vi.fn(), minimizeApp: vi.fn(),
}));
vi.mock('socket.io-client', () => ({ io: mock.io }));
vi.mock('@capacitor/core', () => ({
  Capacitor: { getPlatform: mock.platform },
  registerPlugin: () => mock.secure,
}));
vi.mock('@capacitor/app', () => ({ App: {
  addListener: mock.addListener, minimizeApp: mock.minimizeApp, getState: async () => ({ isActive: true }),
} }));

const matchId = 'aa98ebfe-220d-499a-93ca-c839ed3c6081';
const account = { id: 'me', email: 'me@example.test', profileComplete: true };
const demo = {
  id: 'demo-milo-murmur', name: 'Milo Murmur', age: 30, city: 'Moss Landing', isDemo: true,
  gender: 'man', bio: 'A fictional demo', idealWeekend: 'Read a book', interests: ['Baking'],
  relationshipIntent: 'A steady connection', photoUrl: '/demo/milo-murmur.png',
};
const match = { id: matchId, createdAt: '2026-01-01T00:00:00.000Z', other: demo, isDemo: true, unreadCount: 0, lastMessage: null };

function sampleMessage(id: number, text: string, senderId = demo.id, clientMessageId = 'id-' + id) {
  return { id, matchId, senderId, text, clientMessageId, createdAt: '2026-01-01T00:00:00.000Z' };
}

class TestSocket {
  private handlers = new Map<string, (...args: unknown[]) => void>();
  connected = false;
  emitWithAck = vi.fn();
  timeout() { return this; }
  on(name: string, callback: (...args: unknown[]) => void) {
    this.handlers.set(name, callback);
    return this;
  }
  fire(name: string, ...args: unknown[]) {
    this.handlers.get(name)?.(...args);
  }
  connect() {
    this.connected = true;
    this.fire('connect');
    return this;
  }
  disconnect() {
    this.connected = false;
    this.fire('disconnect', 'io client disconnect');
    return this;
  }
}

function response(body: unknown, status = 200) {
  return new Response(body === null ? null : JSON.stringify(body), { status });
}

let request: ReturnType<typeof vi.fn<(path: string, options?: RequestInit) => Promise<Response>>>;
let socket: TestSocket;

beforeEach(() => {
  window.history.replaceState(null, '', '/');
  request = vi.fn(async () => response({ message: 'Unexpected test request' }, 500));
  vi.stubGlobal('fetch', request);
  socket = new TestSocket();
  mock.io.mockReturnValue(socket);
});

afterEach(() => {
  cleanup();
  resetAndroidRuntime();
  mock.platform.mockReturnValue('web');
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

test('Android ignores a stale 401 after sign-in and never fetches an arbitrary portrait URL', async () => {
  mock.platform.mockReturnValue('android');
  const old = 'a'.repeat(43);
  const next = 'b'.repeat(43);
  const origin = 'https://test.example';
  mock.secure.load.mockResolvedValue({ apiOrigin: origin, token: old });
  mock.secure.save.mockResolvedValue(undefined);
  let settle!: (result: Response) => void;
  const pending = new Promise<Response>(resolve => { settle = resolve; });
  request.mockImplementation(async (url, options) => {
    const headers = new Headers(options?.headers);
    if (url === origin + '/api/auth/login') {
      expect(headers.get('X-Quietly-Session')).toBe('bearer');
      expect(headers.get('Authorization')).toBe('Bearer ' + old);
      return response({ account, token: next });
    }
    if (url === origin + '/api/profile') return pending;
    if (url === origin + '/api/profile/photo') {
      expect(headers.get('Authorization')).toBe('Bearer ' + next);
      expect(headers.get('Content-Type')).toBe(null);
      expect((options?.body as FormData).get('photo')).toMatchObject({ name: 'portrait.png' });
      return response({ photoUrl: '/api/photos/portrait.webp' }, 201);
    }
    throw new Error('Unexpected request');
  });
  const outdated = api.profile();
  await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
  await expect(api.login({ email: account.email, password: 'test-password' })).resolves.toEqual(account);
  settle(response(null, 401));
  await expect(outdated).rejects.toMatchObject({ name: 'AbortError' });
  expect(mock.secure.save).toHaveBeenCalledWith({ token: next });
  expect(mock.secure.clear).not.toHaveBeenCalled();
  await api.uploadPhoto(new File(['bytes'], 'portrait.png', { type: 'image/png' }));
  await expect(loadAndroidPhoto('https://other.example/api/photos/picture.webp', new AbortController())).resolves.toBeUndefined();
  expect(request).toHaveBeenCalledTimes(3);
});

test('Android restores its bearer session, revokes photo URLs and keeps the session on offline sign-out', async () => {
  const token = 'a'.repeat(43);
  const origin = 'http://127.0.0.1:3001';
  const photoUrl = '/api/photos/11111111-1111-1111-1111-111111111111-22222222-2222-2222-2222-222222222222.webp';
  mock.platform.mockReturnValue('android');
  mock.secure.load.mockResolvedValue({ apiOrigin: origin, token });
  mock.secure.clear.mockResolvedValue(undefined);
  mock.addListener.mockResolvedValue({ remove: async () => {} });
  const create = vi.fn(() => 'blob:quietly-photo');
  const revoke = vi.fn();
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = create;
    static revokeObjectURL = revoke;
  });
  let offline = true;
  request.mockImplementation(async (url, options) => {
    expect(new Headers(options?.headers).get('Authorization')).toBe('Bearer ' + token);
    expect(options?.credentials).toBe('omit');
    if (url === origin + '/api/auth/me') return response(account);
    if (url === origin + '/api/matches') return response({ matches: [] });
    if (url === origin + '/api/discovery') return response({ profiles: [demo] });
    if (url === origin + '/api/profile') return response({ profile: { ...demo, photoUrl } });
    if (url === origin + photoUrl) return new Response(new Blob(['photo'], { type: 'image/webp' }));
    if (url === origin + '/api/auth/logout') {
      if (offline) throw new Error('Offline');
      return response(null, 204);
    }
    return response(null, 404);
  });
  const user = userEvent.setup();
  render(<App />);
  await screen.findByRole('heading', { name: 'Find your kind of company.' });
  const article = await screen.findByRole('article', { name: 'Milo, 30' });
  expect(article.querySelector('img')?.getAttribute('src')).toBe(demo.photoUrl);
  expect(mock.io).toHaveBeenCalledWith(origin, expect.objectContaining({
    auth: { token }, withCredentials: false, transports: ['websocket'],
  }));
  await user.click(screen.getByRole('link', { name: 'You' }));
  await waitFor(() => expect(screen.getByAltText('Your profile photo').getAttribute('src')).toBe('blob:quietly-photo'));
  await user.click(screen.getByRole('button', { name: 'Sign out' }));
  await screen.findByRole('alert');
  expect(mock.secure.clear).not.toHaveBeenCalled();
  expect(screen.getByRole('navigation')).toBeTruthy();
  offline = false;
  await user.click(screen.getByRole('button', { name: 'Sign out' }));
  await screen.findByRole('heading', { name: 'Welcome back.' });
  expect(mock.secure.clear).toHaveBeenCalledTimes(1);
  expect(revoke).toHaveBeenCalledWith('blob:quietly-photo');
});

test('Android Back dismisses a dialog, returns from chat, then minimizes from Discover', async () => {
  mock.platform.mockReturnValue('android');
  mock.secure.load.mockResolvedValue({ apiOrigin: 'http://127.0.0.1:3001', token: 'a'.repeat(43) });
  mock.addListener.mockResolvedValue({ remove: async () => {} });
  window.history.replaceState(null, '', '/#/matches/' + matchId);
  request.mockImplementation(async url => {
    if (url.endsWith('/auth/me')) return response(account);
    if (url.endsWith('/matches')) return response({ matches: [match] });
    if (url.endsWith('/messages')) return response({ messages: [], nextBefore: null });
    if (url.endsWith('/discovery')) return response({ profiles: [] });
    return response(null, 404);
  });
  render(<App />);
  await waitFor(() => expect(window.location.hash).toBe('#/matches/' + matchId));
  await screen.findByRole('navigation');
  const back = mock.addListener.mock.calls.find(([name]) => name === 'backButton')?.[1];
  expect(typeof back).toBe('function');
  const dialog = document.createElement('dialog');
  dialog.open = true;
  dialog.addEventListener('cancel', () => dialog.remove());
  document.body.append(dialog);
  try {
    act(() => back());
    expect(dialog.isConnected).toBe(false);
    expect(window.location.hash).toBe('#/matches/' + matchId);
    act(() => back());
    await waitFor(() => expect(window.location.hash).toBe('#/matches'));
    act(() => back());
    await waitFor(() => expect(window.location.hash).toBe('#/discover'));
    act(() => back());
    expect(mock.minimizeApp).toHaveBeenCalledTimes(1);
  } finally {
    dialog.remove();
  }
});

test('Android reconnects only after a foreground session check and revalidates onboarding on resume', async () => {
  mock.platform.mockReturnValue('android');
  mock.secure.load.mockResolvedValue({ apiOrigin: 'http://127.0.0.1:3001', token: 'a'.repeat(43) });
  mock.secure.clear.mockResolvedValue(undefined);
  mock.addListener.mockResolvedValue({ remove: async () => {} });
  let lookup: Promise<Response> | undefined;
  let offline = false;
  request.mockImplementation(async url => {
    if (url.endsWith('/auth/me')) {
      if (offline) throw new Error('Network unavailable');
      return lookup ?? response(account);
    }
    if (url.endsWith('/matches')) return response({ matches: [] });
    if (url.endsWith('/discovery')) return response({ profiles: [] });
    return response(null, 404);
  });
  const first = render(<App />);
  await screen.findByRole('heading', { name: 'Find your kind of company.' });
  const state = () => mock.addListener.mock.calls.filter(([name]) => name === 'appStateChange').at(-1)?.[1];
  expect(typeof state()).toBe('function');
  let settle!: (result: Response) => void;
  lookup = new Promise(resolve => { settle = resolve; });
  act(() => state()({ isActive: false }));
  expect(socket.connected).toBe(false);
  act(() => state()({ isActive: true }));
  expect(socket.connected).toBe(false);
  act(() => state()({ isActive: false }));
  await act(async () => { settle(response(account)); });
  expect(socket.connected).toBe(false);
  lookup = undefined;
  act(() => state()({ isActive: true }));
  await waitFor(() => expect(socket.connected).toBe(true));

  act(() => state()({ isActive: false }));
  offline = true;
  act(() => state()({ isActive: true }));
  await waitFor(() => expect(socket.connected).toBe(true));
  offline = false;

  first.unmount();
  lookup = Promise.resolve(response({ ...account, profileComplete: false }));
  render(<App />);
  await screen.findByRole('heading', { name: 'Make yourself at home.' });
  act(() => state()({ isActive: false }));
  lookup = Promise.resolve(response(null, 401));
  act(() => state()({ isActive: true }));
  await screen.findByRole('heading', { name: 'Welcome back.' });
  expect(mock.secure.clear).toHaveBeenCalledTimes(1);
});

test('auth guard restores a session and resets the shell on sign-out', async () => {
  window.history.replaceState(null, '', '/#/matches');
  let signedIn = false;
  request.mockImplementation(async path => {
    if (path === '/api/auth/me') return signedIn ? response(account) : response(null, 401);
    if (path === '/api/auth/login') {
      signedIn = true;
      return response(account);
    }
    if (path === '/api/auth/logout') {
      signedIn = false;
      return response(null, 204);
    }
    if (path === '/api/discovery') return response({ profiles: [] });
    if (path === '/api/matches') return response({ matches: [] });
    if (path === '/api/profile') return response({ profile: null });
    return response(null, 404);
  });
  const user = userEvent.setup();
  render(<App />);
  await screen.findByRole('heading', { name: 'Welcome back.' });
  expect(screen.queryByRole('navigation')).toBeNull();
  await user.type(screen.getByLabelText('Email'), account.email);
  await user.type(screen.getByLabelText('Password'), 'synthetic-password');
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
  await screen.findByRole('heading', { name: 'Find your kind of company.' });
  expect(socket.connected).toBe(true);
  await user.click(screen.getByRole('link', { name: 'You' }));
  await user.click(await screen.findByRole('button', { name: 'Sign out' }));
  await screen.findByRole('heading', { name: 'Welcome back.' });
  expect(socket.connected).toBe(false);
  expect(screen.queryByRole('navigation')).toBeNull();
});

test('demo cards stay labeled and their like opens a fictional conversation', async () => {
  request.mockImplementation(async path => {
    if (path === '/api/auth/me') return response(account);
    if (path === '/api/discovery') return response({ profiles: [demo] });
    if (path === '/api/matches') return response({ matches: [] });
    if (path === '/api/likes/' + demo.id) return response({ match });
    if (path === '/api/matches/' + matchId + '/messages') return response({ messages: [], nextBefore: null });
    return response(null, 404);
  });
  const user = userEvent.setup();
  render(<App />);
  const card = await screen.findByRole('article', { name: 'Milo, 30' });
  expect(within(card).getByText('Demo profile')).toBeTruthy();
  await user.click(within(card).getByRole('button', { name: 'Like Milo Murmur' }));
  expect(await screen.findByText('This is a fictional demo. Messages are saved for testing. Nobody replies.')).toBeTruthy();
  expect(request.mock.calls.some(([path, options]) => path.endsWith('/likes/' + demo.id) && options?.method === 'POST')).toBe(true);
});

test('onboarding validates preference selection and age range before PATCH', async () => {
  request.mockImplementation(async path => {
    if (path === '/api/auth/me') return response({ ...account, profileComplete: false });
    if (path === '/api/profile') return response({ profile: null });
    return response(null, 404);
  });
  const user = userEvent.setup();
  render(<App />);
  await screen.findByRole('heading', { name: 'Make yourself at home.' });
  expect(screen.queryByRole('navigation')).toBeNull();
  await user.type(screen.getByLabelText('Name'), 'Testing Test');
  await user.type(screen.getByLabelText('City'), 'Paper Harbor');
  await user.selectOptions(screen.getByLabelText('Gender'), 'woman');
  await user.click(screen.getByRole('button', { name: 'Save and discover' }));
  expect(await screen.findByText('Choose at least one preferred gender.')).toBeTruthy();
  await user.click(screen.getByRole('checkbox', { name: 'Man' }));
  const min = screen.getByLabelText('Minimum age');
  await user.clear(min);
  await user.type(min, '80');
  await user.click(screen.getByRole('button', { name: 'Save and discover' }));
  expect(await screen.findByText('Enter a valid age range starting at 18.')).toBeTruthy();
  expect(request.mock.calls.some(([path, options]) => path === '/api/profile' && options?.method === 'PATCH')).toBe(false);
});

test('chat merges duplicate delivery, reconciles history and unread on reconnect, and clears state on logout', async () => {
  const first = sampleMessage(1, 'Live message');
  const second = sampleMessage(2, 'Recovered history');
  let history = [first];
  let unreadCount = 1;
  let signedIn = true;
  request.mockImplementation(async (path, options) => {
    if (path === '/api/auth/me') return signedIn ? response(account) : response(null, 401);
    if (path === '/api/auth/logout') {
      signedIn = false;
      return response(null, 204);
    }
    if (path === '/api/profile') return response({ profile: null });
    if (path === '/api/discovery') return response({ profiles: [] });
    if (path === '/api/matches') return response({ matches: [{ ...match, unreadCount, lastMessage: history.at(-1) }] });
    if (path === '/api/matches/' + matchId + '/messages') return response({ messages: history, nextBefore: null });
    if (path === '/api/matches/' + matchId + '/read') {
      const { throughMessageId } = JSON.parse(String(options?.body));
      unreadCount = history.filter(message => message.id > throughMessageId).length;
      return response(null, 204);
    }
    return response(null, 404);
  });
  const user = userEvent.setup();
  render(<App />);
  await user.click(await screen.findByRole('link', { name: 'Matches, 1 unread' }));
  await user.click(await screen.findByRole('link', { name: /Conversation with Milo Murmur/ }));
  await screen.findByRole('log', { name: 'Messages' });
  const thread = within(screen.getByRole('log', { name: 'Messages' }));
  await thread.findByText(first.text);
  act(() => {
    socket.fire('message:new', first);
    socket.fire('message:new', first);
  });
  expect(thread.getAllByText(first.text)).toHaveLength(1);
  await screen.findByRole('link', { name: 'Matches' });
  act(() => socket.disconnect());
  await screen.findByText('Reconnecting…');
  history = [first, second];
  unreadCount = 1;
  act(() => socket.connect());
  await thread.findByText(second.text);
  await waitFor(() => expect(request.mock.calls.some(([path, options]) => path.endsWith('/read') &&
    options?.body === '{"throughMessageId":2}')).toBe(true));
  await user.click(screen.getByRole('link', { name: 'You' }));
  await user.click(await screen.findByRole('button', { name: 'Sign out' }));
  await screen.findByRole('heading', { name: 'Welcome back.' });
  act(() => socket.fire('message:new', second));
  expect(screen.queryByText(second.text)).toBeNull();
});

test('an ambiguous socket acknowledgement keeps the original client message ID for retry', async () => {
  window.history.replaceState(null, '', '/#/matches/' + matchId);
  let randomFill = 0;
  vi.stubGlobal('crypto', { getRandomValues: (bytes: Uint8Array) => { bytes.fill(++randomFill); return bytes; } });
  request.mockImplementation(async path => {
    if (path === '/api/auth/me') return response(account);
    if (path === '/api/matches') return response({ matches: [match] });
    if (path === '/api/matches/' + matchId + '/messages') return response({ messages: [], nextBefore: null });
    return response(null, 404);
  });
  socket.emitWithAck.mockRejectedValueOnce(new Error('timeout')).mockImplementation(async (_event, data) => ({
    ok: true, duplicate: true, message: sampleMessage(3, data.text, 'me', data.clientMessageId),
  }));
  const user = userEvent.setup();
  render(<App />);
  await user.type(await screen.findByLabelText('Message'), 'Retry this');
  await user.click(screen.getByRole('button', { name: 'Send' }));
  await user.click(await screen.findByRole('button', { name: 'Retry message' }));
  const thread = within(screen.getByRole('log', { name: 'Messages' }));
  await thread.findByText('Retry this');
  expect(socket.emitWithAck.mock.calls).toHaveLength(2);
  expect(socket.emitWithAck.mock.calls[0]).toEqual(socket.emitWithAck.mock.calls[1]);
  const firstId = socket.emitWithAck.mock.calls[0][1].clientMessageId;
  expect(firstId).toMatch(/^[a-f0-9]{32}$/);
  await user.type(screen.getByLabelText('Message'), 'A separate send');
  await user.click(screen.getByRole('button', { name: 'Send' }));
  await thread.findByText('A separate send');
  expect(socket.emitWithAck.mock.calls[2][1].clientMessageId).toMatch(/^[a-f0-9]{32}$/);
  expect(socket.emitWithAck.mock.calls[2][1].clientMessageId).not.toBe(firstId);
});

test('a replacement account cookie clears the old profile draft and requires sign-in', async () => {
  window.history.replaceState(null, '', '/#/you');
  let replacement = false;
  request.mockImplementation(async path => {
    if (path === '/api/auth/me') return response(replacement ? { ...account, id: 'other', email: 'other@example.test' } : account);
    if (path === '/api/profile') return response({ profile: {
      ...demo, id: account.id, name: 'Original account', preferredGenders: ['man'], minAge: 18, maxAge: 65,
    } });
    if (path === '/api/matches') return response({ matches: [] });
    return response(null, 404);
  });
  const user = userEvent.setup();
  render(<App />);
  const name = await screen.findByLabelText('Name');
  await user.clear(name);
  await user.type(name, 'Unsaved original draft');
  replacement = true;
  act(() => {
    socket.connected = false;
    socket.fire('disconnect', 'io server disconnect');
  });
  await screen.findByRole('heading', { name: 'Welcome back.' });
  expect(screen.queryByDisplayValue('Unsaved original draft')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Save profile' })).toBeNull();
  expect(socket.connected).toBe(false);
});

test('a live message racing reconnect history cannot hide the missing older page', async () => {
  window.history.replaceState(null, '', '/#/matches/' + matchId);
  const messages = Array.from({ length: 71 }, (_, index) => sampleMessage(index + 1, `Message ${index + 1}`));
  let reconnect = false;
  let resolveHistory: ((value: Response) => void) | undefined;
  request.mockImplementation(async path => {
    if (path === '/api/auth/me') return response(account);
    if (path === '/api/matches') return response({ matches: [match] });
    if (path.endsWith('/read')) return response(null, 204);
    if (path.endsWith('/messages?before=22')) return response({ messages: messages.slice(0, 21), nextBefore: null });
    if (path.endsWith('/messages')) {
      if (reconnect) return new Promise<Response>(resolve => { resolveHistory = resolve; });
      return response({ messages: messages.slice(0, 10), nextBefore: null });
    }
    return response(null, 404);
  });
  const user = userEvent.setup();
  render(<App />);
  await screen.findByText('Message 10', { exact: true });
  reconnect = true;
  act(() => { socket.disconnect(); socket.connect(); });
  await waitFor(() => expect(resolveHistory).toBeDefined());
  act(() => socket.fire('message:new', messages[70]));
  await act(async () => resolveHistory!(response({ messages: messages.slice(21), nextBefore: 22 })));
  await user.click(await screen.findByRole('button', { name: 'Load older messages' }));
  const log = within(screen.getByRole('log', { name: 'Messages' }));
  await log.findByText('Message 11', { exact: true });
  expect(log.getAllByRole('listitem')).toHaveLength(71);
  expect(log.getAllByText('Message 71', { exact: true })).toHaveLength(1);
});
