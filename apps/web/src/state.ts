import { hookstate, useHookstate } from '@hookstate/core';
import { io, type Socket } from 'socket.io-client';
import { api, ApiError, errorText, onSessionExpired } from './api';
import type { Account, HistoryPage, Match, Message, MessageAck, MessageInput } from './api';
import { androidSocket, forgetAndroidToken, isAndroid, resetAndroidRuntime } from './android';

type Connection = 'offline' | 'connecting' | 'online';
type Pending = { input: MessageInput; error: string };
interface Thread {
  messages: readonly Message[];
  historyEnd: number | null;
  nextBefore: number | null;
  ready: boolean;
  loading: boolean;
  error: string;
  readError: string;
  pending: Pending | null;
}
interface Quietly {
  account: Account | null;
  loadingSession: boolean;
  sessionError: string;
  connection: Connection;
  matches: readonly Match[] | null;
  matchesError: string;
  threads: Record<string, Thread>;
}

const initial: Quietly = {
  account: null, loadingSession: true, sessionError: '', connection: 'offline',
  matches: null, matchesError: '', threads: {},
};
export const emptyThread: Thread = {
  messages: [], historyEnd: null, nextBefore: null, ready: false, loading: false, error: '', readError: '', pending: null,
};
const store = hookstate<Quietly>(initial);

export function useQuietly(): Quietly {
  return useHookstate(store).get({ noproxy: true });
}

type Events = {
  'message:new': (message: Message) => void;
  'matches:changed': (event: { matchId: string }) => void;
};
type Writes = { 'message:send': (data: MessageInput, ack: (result: MessageAck) => void) => void };
interface Runtime {
  accountId: string;
  socket: Socket<Events, Writes>;
  matchRequest: number;
  activeThread: string | null;
  revoked: Set<string>;
  historyRequests: Map<string, symbol>;
  reads: Map<string, { complete: number; pending: Set<number> }>;
}

let runtime: Runtime | undefined;
let generation = 0;
let foreground = true;
let foregroundChange = 0;
const snapshot = () => store.get({ noproxy: true });
const update = (patch: Partial<Quietly>) => store.set(current => ({ ...current, ...patch }));

function updateThread(id: string, edit: (thread: Thread) => Thread) {
  store.set(current => ({
    ...current, threads: { ...current.threads, [id]: edit(current.threads[id] ?? emptyThread) },
  }));
}

function stopSession() {
  const previous = runtime;
  runtime = undefined;
  previous?.socket.disconnect();
  onSessionExpired();
  return ++generation;
}

export function setSession(account: Account | null) {
  const identity = stopSession();
  store.set({ ...initial, account, loadingSession: false,
    connection: account?.profileComplete && foreground ? 'connecting' : 'offline' });
  if (!account) {
    if (isAndroid()) forgetAndroidToken();
    return;
  }
  onSessionExpired(() => {
    if (generation === identity) setSession(null);
  });
  if (!account.profileComplete) return;

  const options = { transports: ['websocket'], withCredentials: true, autoConnect: false };
  const native = isAndroid() ? androidSocket() : undefined;
  const socket: Runtime['socket'] = native
    ? io(native.origin, { ...options, withCredentials: false, auth: native.auth })
    : io(options);
  const active: Runtime = {
    accountId: account.id, socket, matchRequest: 0, activeThread: null, revoked: new Set(),
    historyRequests: new Map(), reads: new Map(),
  };
  runtime = active;
  socket.on('connect', () => {
    if (runtime !== active) return;
    update({ connection: 'online' });
    void refreshMatches();
    if (active.activeThread) void fetchThread(active, active.activeThread);
  });
  socket.on('disconnect', reason => {
    if (runtime !== active) return;
    update({ connection: 'offline' });
    if (reason === 'io server disconnect' && foreground) void verifySession(account.id);
  });
  socket.on('connect_error', error => {
    if (runtime !== active) return;
    if (error.message === 'Sign in required') setSession(null);
    else update({ connection: 'offline' });
  });
  socket.on('matches:changed', () => {
    if (runtime === active) void refreshMatches();
  });
  socket.on('message:new', message => {
    if (hasMatch(active, message.matchId)) updateThread(message.matchId, thread => mergeMessages(thread, [message], active.accountId));
  });
  if (foreground) {
    socket.connect();
    void refreshMatches();
  }
}

async function verifySession(accountId: string) {
  const identity = generation;
  const visibility = foregroundChange;
  const stillActive = () => generation === identity && foreground && foregroundChange === visibility;
  try {
    const account = await api.me();
    if (!stillActive()) return;
    if (account.id !== accountId) setSession(null);
    else if (account.profileComplete !== snapshot().account?.profileComplete) setSession(account);
    else runtime?.socket.connect();
  } catch (error) {
    if (!stillActive() || !(error instanceof ApiError)) return;
    if (error.status === 401) setSession(null);
    // The socket authenticates again and retries when connectivity returns.
    else if (error.status === 0 || error.status >= 500) runtime?.socket.connect();
  }
}

export function setForeground(active: boolean) {
  if (active === foreground) return;
  foreground = active;
  ++foregroundChange;
  if (!active) {
    runtime?.socket.disconnect();
    update({ connection: 'offline' });
    return;
  }
  const account = snapshot().account;
  if (account) void verifySession(account.id);
  else if (snapshot().sessionError) void loadSession();
}

export async function loadSession() {
  const identity = generation;
  update({ loadingSession: true, sessionError: '' });
  try {
    const account = await api.me();
    if (generation === identity) setSession(account);
  } catch (error) {
    if (generation !== identity) return;
    if (error instanceof ApiError && error.status === 401) setSession(null);
    else update({ loadingSession: false, sessionError: errorText(error) });
  }
}

export function disposeSession() {
  stopSession();
  if (isAndroid()) resetAndroidRuntime();
  foreground = true;
  ++foregroundChange;
  store.set(initial);
}

export function finishOnboarding() {
  const account = snapshot().account;
  if (account && !account.profileComplete) setSession({ ...account, profileComplete: true });
}

function hasMatch(active: Runtime, id: string) {
  return runtime === active && !active.revoked.has(id) && !!snapshot().matches?.some(match => match.id === id);
}

export async function refreshMatches() {
  const active = runtime;
  if (!active) return;
  const request = ++active.matchRequest;
  try {
    const { matches } = await api.matches();
    if (runtime !== active || request !== active.matchRequest) return;
    const available = matches.filter(match => !active.revoked.has(match.id));
    const ids = new Set(available.map(match => match.id));
    for (const previous of snapshot().matches ?? []) {
      if (!ids.has(previous.id)) {
        active.revoked.add(previous.id);
        active.historyRequests.delete(previous.id);
        active.reads.delete(previous.id);
      }
    }
    const threads = Object.fromEntries(Object.entries(snapshot().threads).filter(([id]) => ids.has(id)));
    update({ matches: available, matchesError: '', threads });
  } catch (error) {
    if (runtime === active && request === active.matchRequest) update({ matchesError: errorText(error) });
  }
}

export function rememberMatch(match: Match) {
  const current = snapshot().matches ?? [];
  if (!runtime || runtime.revoked.has(match.id)) return;
  ++runtime.matchRequest;
  update({ matches: [match, ...current.filter(item => item.id !== match.id)] });
}

export function forgetMatch(id: string) {
  if (!runtime) return;
  runtime.revoked.add(id);
  runtime.historyRequests.delete(id);
  runtime.reads.delete(id);
  const threads = { ...snapshot().threads };
  delete threads[id];
  update({ matches: snapshot().matches?.filter(match => match.id !== id) ?? [], threads });
}

export function watchThread(id: string) {
  const active = runtime;
  if (!active) return;
  active.activeThread = id;
  void fetchThread(active, id);
  return () => {
    if (active.activeThread === id) active.activeThread = null;
  };
}

export function reloadThread(id: string, before?: number) {
  if (runtime) void fetchThread(runtime, id, before);
}

function mergeMessages(thread: Thread, incoming: Message[], accountId: string): Thread {
  const items = new Map(thread.messages.map(message => [message.id, message]));
  for (const message of incoming) items.set(message.id, message);
  const pending = incoming.some(message => message.senderId === accountId &&
    message.clientMessageId === thread.pending?.input.clientMessageId) ? null : thread.pending;
  return { ...thread, pending, messages: [...items.values()].sort((a, b) => a.id - b.id) };
}

function applyHistory(thread: Thread, page: HistoryPage, accountId: string, before?: number): Thread {
  const oldest = page.messages[0]?.id;
  // Live events can jump across a gap; only fetched history proves continuity.
  const overlap = page.messages.some(message => message.id === thread.historyEnd);
  const keep = before !== undefined || overlap || oldest === undefined
    ? thread.messages : thread.messages.filter(message => message.id >= oldest);
  return {
    ...mergeMessages({ ...thread, messages: keep }, page.messages, accountId),
    ready: true, loading: false, error: '',
    historyEnd: before === undefined ? page.messages.at(-1)?.id ?? null : thread.historyEnd,
    nextBefore: before === undefined && overlap ? thread.nextBefore : page.nextBefore,
  };
}

async function fetchThread(active: Runtime, id: string, before?: number) {
  if (!hasMatch(active, id)) return;
  if (before !== undefined && active.historyRequests.has(id)) return;
  const request = Symbol();
  active.historyRequests.set(id, request);
  updateThread(id, thread => ({ ...thread, loading: true, error: '' }));
  try {
    const page = await api.history(id, before);
    if (!hasMatch(active, id) || active.historyRequests.get(id) !== request) return;
    updateThread(id, thread => applyHistory(thread, page, active.accountId, before));
  } catch (error) {
    if (!hasMatch(active, id) || active.historyRequests.get(id) !== request) return;
    if (error instanceof ApiError && error.status === 404) {
      forgetMatch(id);
      void refreshMatches();
    } else updateThread(id, thread => ({ ...thread, error: errorText(error), loading: false }));
  } finally {
    if (active.historyRequests.get(id) === request) active.historyRequests.delete(id);
  }
}

export async function markThreadRead(id: string, through: number) {
  const active = runtime;
  if (!active || active.activeThread !== id || !hasMatch(active, id)) return;
  const state = active.reads.get(id) ?? { complete: 0, pending: new Set<number>() };
  if (through <= state.complete || [...state.pending].some(id => id >= through)) return;
  active.reads.set(id, state);
  state.pending.add(through);
  try {
    await api.read(id, through);
    if (!hasMatch(active, id)) return;
    state.complete = Math.max(state.complete, through);
    if (snapshot().threads[id]?.readError) updateThread(id, thread => ({ ...thread, readError: '' }));
    void refreshMatches();
  } catch (error) {
    if (!hasMatch(active, id) || through <= state.complete) return;
    if (error instanceof ApiError && error.status === 404) void refreshMatches();
    else updateThread(id, thread => ({ ...thread, readError: errorText(error) }));
  } finally {
    state.pending.delete(through);
  }
}

export function sendMessage(id: string, text: string): boolean {
  const active = runtime;
  if (!active || !hasMatch(active, id) || snapshot().threads[id]?.pending || !active.socket.connected) return false;
  const input = { matchId: id, clientMessageId: Array.from(crypto.getRandomValues(new Uint8Array(16)), byte =>
    byte.toString(16).padStart(2, '0')).join(''), text };
  void deliver(active, input);
  return true;
}

export function retryMessage(id: string) {
  const pending = snapshot().threads[id]?.pending;
  if (runtime && pending?.error && runtime.socket.connected) void deliver(runtime, pending.input);
}

export function discardMessage(id: string) {
  if (runtime && hasMatch(runtime, id)) updateThread(id, thread => ({ ...thread, pending: null }));
}

async function deliver(active: Runtime, input: MessageInput) {
  const id = input.matchId;
  if (!hasMatch(active, id)) return;
  updateThread(id, thread => ({ ...thread, pending: { input, error: '' } }));
  const failure = (error: string) => {
    if (hasMatch(active, id) && snapshot().threads[id]?.pending?.input.clientMessageId === input.clientMessageId) {
      updateThread(id, thread => ({ ...thread, pending: { input, error } }));
    }
  };
  try {
    const result = await active.socket.timeout(5_000).emitWithAck('message:send', input);
    if (!hasMatch(active, id)) return;
    if (result.ok) updateThread(id, thread => mergeMessages(thread, [result.message], active.accountId));
    else if (result.error.code === 'UNAUTHENTICATED') setSession(null);
    else if (result.error.code === 'NOT_FOUND') {
      forgetMatch(id);
      void refreshMatches();
    } else failure(result.error.message);
  } catch {
    failure('Delivery could not be confirmed. You can retry this message.');
  }
}
