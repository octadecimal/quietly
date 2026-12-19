import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { App } from '../src/App';

const mock = vi.hoisted(() => ({ io: vi.fn() }));
vi.mock('socket.io-client', () => ({ io: mock.io }));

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
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

test.each([
  [account.email, 'synthetic-password'],
  ['test', 'test'],
  ['demo', 'demo'],
])('auth guard signs in with %s and resets the shell on sign-out', async (identifier, password) => {
  window.history.replaceState(null, '', '/#/matches');
  let signedIn = false;
  request.mockImplementation(async (path, options) => {
    if (path === '/api/auth/me') return signedIn ? response(account) : response(null, 401);
    if (path === '/api/auth/login') {
      expect(JSON.parse(String(options?.body))).toEqual({ email: identifier, password });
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
  await user.type(screen.getByRole('textbox'), identifier);
  await user.type(screen.getByLabelText('Password'), password);
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
  await screen.findByRole('heading', { name: 'Find your kind of company.' });
  expect(socket.connected).toBe(true);
  await user.click(screen.getByRole('link', { name: 'You' }));
  await user.click(await screen.findByRole('button', { name: 'Sign out' }));
  await screen.findByRole('heading', { name: 'Welcome back.' });
  expect(socket.connected).toBe(false);
  expect(screen.queryByRole('navigation')).toBeNull();
});

test('Login as Demo button signs in with demo credentials', async () => {
  let signedIn = false;
  request.mockImplementation(async (path, options) => {
    if (path === '/api/auth/me') return signedIn ? response(account) : response(null, 401);
    if (path === '/api/auth/login') {
      expect(JSON.parse(String(options?.body))).toEqual({ email: 'demo', password: 'demo' });
      signedIn = true;
      return response(account);
    }
    if (path === '/api/discovery') return response({ profiles: [] });
    if (path === '/api/matches') return response({ matches: [] });
    return response(null, 404);
  });
  const user = userEvent.setup();
  render(<App />);
  await user.click(await screen.findByRole('button', { name: 'Login as Demo' }));
  await screen.findByRole('heading', { name: 'Find your kind of company.' });
});

test('demo cards stay labeled and their like opens a fictional conversation', async () => {
  let matches: typeof match[] = [];
  request.mockImplementation(async path => {
    if (path === '/api/auth/me') return response(account);
    if (path === '/api/discovery') return response({ profiles: [{ ...demo, liked: false }], nextCursor: null });
    if (path === '/api/matches') return response({ matches });
    if (path === '/api/likes/' + demo.id) {
      matches = [match];
      return response({ match });
    }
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
