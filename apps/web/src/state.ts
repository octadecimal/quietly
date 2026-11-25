import { hookstate, useHookstate } from '@hookstate/core';
import { io, type Socket } from 'socket.io-client';
import { api, ApiError, errorText, onSessionExpired } from './api';
import type { Account, DiscoveryProfile, HistoryPage, Match, Message, MessageAck, MessageInput, OwnProfile, Profile, ProfileInput } from './api';
import { navigate } from './navigation';

type Connection = 'offline' | 'connecting' | 'online';
type Pending = { input: MessageInput; error: string };
interface Thread {
  draft: string;
  messages: readonly Message[];
  historyEnd: number | null;
  nextBefore: number | null;
  ready: boolean;
  loading: boolean;
  error: string;
  readError: string;
  pending: Pending | null;
}
export type LikeState =
  | { status: 'pending' | 'settled'; liked: boolean; error?: string }
  | { status: 'unavailable'; liked?: undefined; error: string };
interface Discovery {
  profiles: readonly Profile[];
  cursor: string | null | undefined;
  pages: number;
  loading: false | 'refresh' | 'more';
  error: { message: string; refresh: boolean } | null;
}
const emptyDiscovery: Discovery = { profiles: [], cursor: undefined, pages: 0, loading: false, error: null };
interface Quietly {
  account: Account | null;
  loadingSession: boolean;
  sessionError: string;
  connection: Connection;
  matches: readonly Match[] | null;
  matchesError: string;
  threads: Record<string, Thread>;
  discovery: Discovery;
  likes: Record<string, LikeState>;
  hiddenPeople: Record<string, true>;
}

const initial: Quietly = {
  account: null, loadingSession: true, sessionError: '', connection: 'offline',
  matches: null, matchesError: '', threads: {}, discovery: emptyDiscovery, likes: {}, hiddenPeople: {},
};
export const emptyThread: Thread = {
  draft: '',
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
  matchRequest?: Promise<boolean>;
  activeThread: string | null;
  revoked: Set<string>;
  historyRequests: Map<string, symbol>;
  reads: Map<string, { complete: number; pending: Set<number> }>;
  discoveryRequest: symbol | undefined;
  discoveryScroll: number;
}

let runtime: Runtime | undefined;
let generation = 0;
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
  store.set({ ...initial, account, loadingSession: false, connection: account?.profileComplete ? 'connecting' : 'offline' });
  if (!account) return;
  onSessionExpired(() => {
    if (generation === identity) setSession(null);
  });
  if (!account.profileComplete) return;

  const socket: Runtime['socket'] = io({ transports: ['websocket'], withCredentials: true, autoConnect: false });
  const active: Runtime = {
    accountId: account.id, socket, activeThread: null, revoked: new Set(),
    historyRequests: new Map(), reads: new Map(), discoveryRequest: undefined, discoveryScroll: 0,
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
    if (reason === 'io server disconnect') void verifySession(active);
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
  socket.connect();
  void refreshMatches();
}

async function verifySession(active: Runtime) {
  try {
    const account = await api.me();
    if (runtime !== active) return;
    if (account.id !== active.accountId) setSession(null);
    else active.socket.connect();
  } catch (error) {
    if (runtime === active && error instanceof ApiError && error.status === 401) setSession(null);
  }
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
  store.set(initial);
}

export function finishOnboarding() {
  const account = snapshot().account;
  if (account && !account.profileComplete) setSession({ ...account, profileComplete: true });
}

export async function saveOwnProfile(input: ProfileInput, previous: OwnProfile | null) {
  const active = runtime;
  const { profile } = await api.saveProfile(input);
  if (active && runtime === active && previous && (
    profile.gender !== previous.gender || profile.minAge !== previous.minAge || profile.maxAge !== previous.maxAge
    || profile.preferredGenders.length !== previous.preferredGenders.length
    || profile.preferredGenders.some(gender => !previous.preferredGenders.includes(gender))
  )) {
    active.discoveryRequest = undefined;
    active.discoveryScroll = 0;
    update({ discovery: emptyDiscovery });
  }
  return profile;
}

export function restoreDiscoveryScroll() {
  const active = runtime;
  if (!active) return;
  if (window.scrollY !== active.discoveryScroll) window.scrollTo(0, active.discoveryScroll);
  const save = () => {
    if (window.location.hash === '#/discover') active.discoveryScroll = window.scrollY;
  };
  window.addEventListener('scroll', save);
  return () => window.removeEventListener('scroll', save);
}

export async function loadDiscovery(refresh = false) {
  const active = runtime;
  const { discovery: current, likes: previousLikes } = snapshot();
  if (!active || (!refresh && (active.discoveryRequest || current.cursor === null))) return;
  const request = Symbol();
  active.discoveryRequest = request;
  update({ discovery: { ...current, loading: refresh ? 'refresh' : 'more', error: null } });
  try {
    const pages = refresh ? Math.max(1, current.pages) : current.pages + 1;
    const fetched = new Map<string, DiscoveryProfile>();
    let cursor = refresh ? undefined : current.cursor ?? undefined;
    for (let index = refresh ? 0 : current.pages; index < pages; index++) {
      const page = await api.discover(cursor);
      if (runtime !== active || active.discoveryRequest !== request) return;
      for (const person of page.profiles) fetched.set(person.id, person);
      if (page.nextCursor === null) {
        cursor = undefined;
        break;
      }
      cursor = page.nextCursor;
    }
    const profiles = refresh ? fetched : new Map([
      ...current.profiles.map(person => [person.id, person] as const), ...fetched,
    ]);
    store.set(latest => {
      const likes = { ...latest.likes };
      for (const [id, action] of Object.entries(previousLikes)) {
        if (action.status === 'unavailable' && likes[id] === action && (refresh || fetched.has(id))) delete likes[id];
      }
      for (const [id, person] of fetched) {
        if (latest.hiddenPeople[id] || latest.likes[id] !== previousLikes[id]) continue;
        const action = confirmedLike(likes[id], person.liked);
        if (action) likes[id] = action;
      }
      return {
        ...latest, likes,
        discovery: {
          profiles: [...profiles.values()].filter(person => !latest.hiddenPeople[person.id]),
          cursor: cursor ?? null, pages, loading: false, error: null,
        },
      };
    });
  } catch (error) {
    if (runtime === active && active.discoveryRequest === request) {
      update({ discovery: { ...current, loading: false, error: { message: errorText(error), refresh } } });
    }
  } finally {
    if (active.discoveryRequest === request) active.discoveryRequest = undefined;
  }
}

function setPersonLike(id: string, action: LikeState | undefined) {
  store.set(current => {
    const likes = { ...current.likes };
    if (action) likes[id] = action;
    else delete likes[id];
    return { ...current, likes };
  });
}

function confirmedLike(previous: LikeState | undefined, liked: boolean): LikeState | undefined {
  if (previous?.status === 'pending' || previous?.liked === liked) return previous;
  return liked || previous?.status === 'settled' ? { status: 'settled', liked } : undefined;
}

function markUnavailable(person: Profile) {
  setPersonLike(person.id, { status: 'unavailable', error: `${person.name} is no longer available.` });
}

export async function loadPerson(id: string, isCurrent: () => boolean) {
  const active = runtime;
  const { likes, discovery } = snapshot();
  const previous = likes[id];
  const current = () => runtime === active && isCurrent() && !snapshot().hiddenPeople[id];
  const sameAction = () => snapshot().likes[id] === previous && previous?.status !== 'pending';
  if (!active || !current()) return;
  try {
    const { profile, liked } = await api.person(id);
    if (!current()) return;
    if (sameAction()) {
      const action = confirmedLike(previous, liked);
      if (action !== previous) setPersonLike(id, action);
    }
    return profile;
  } catch (error) {
    if (!current()) return;
    if (sameAction() && error instanceof ApiError && error.status === 404) {
      const cached = discovery.profiles.find(person => person.id === id);
      if (cached) markUnavailable(cached);
    }
    throw error;
  }
}

function hidePerson(id: string) {
  store.set(current => ({ ...current, hiddenPeople: { ...current.hiddenPeople, [id]: true } }));
}

export async function blockPerson(id: string) {
  const active = runtime;
  await api.block(id);
  if (active && runtime === active) hidePerson(id);
  return active !== undefined && runtime === active;
}

export async function toggleLike(person: Profile, mayNavigate = () => true) {
  const active = runtime;
  const { likes, hiddenPeople, matches } = snapshot();
  const previous = likes[person.id];
  if (!active || hiddenPeople[person.id] || previous?.status === 'pending' || previous?.status === 'unavailable'
    || matches?.some(match => match.other.id === person.id)) return;
  const wasLiked = previous?.liked ?? false;
  const liked = !wasLiked;
  const origin = window.location.hash;
  let left = false;
  const leave = () => { left = true; };
  const current = () => runtime === active && !snapshot().hiddenPeople[person.id];
  window.addEventListener('hashchange', leave, { once: true });
  setPersonLike(person.id, { status: 'pending', liked });
  try {
    const { match } = liked ? await api.like(person.id) : await api.unlike(person.id);
    if (!current()) return;
    // A match may have closed before the response arrived.
    const confirmed = match && await refreshMatches();
    if (!current()) return;
    if (match && confirmed && !hasMatch(active, match.id)) {
      active.revoked.add(match.id);
      hidePerson(person.id);
      return;
    }
    setPersonLike(person.id, { status: 'settled', liked: liked || Boolean(match) });
    if (liked && match && confirmed && !left && window.location.hash === origin && mayNavigate()) {
      navigate('#/matches/' + match.id);
    }
  } catch (error) {
    if (current()) {
      if (liked && error instanceof ApiError && error.status === 404) markUnavailable(person);
      else {
        const operation = liked ? `like ${person.name}` : `remove your like for ${person.name}`;
        setPersonLike(person.id, { status: 'settled', liked: wasLiked, error: `Could not ${operation}. ${errorText(error)}` });
      }
    }
  } finally {
    window.removeEventListener('hashchange', leave);
  }
}

function hasMatch(active: Runtime, id: string) {
  return runtime === active && !active.revoked.has(id) && !!snapshot().matches?.some(match => match.id === id);
}

export function setMessageDraft(id: string, draft: string) {
  if (runtime && hasMatch(runtime, id)) updateThread(id, thread => ({ ...thread, draft }));
}

export function refreshMatches(): Promise<boolean> {
  const active = runtime;
  if (!active) return Promise.resolve(false);
  const request: Promise<boolean> = api.matches().then(({ matches }) => {
    if (runtime !== active) return false;
    if (request !== active.matchRequest) return active.matchRequest!;
    const available = matches.filter(match => !active.revoked.has(match.id));
    const ids = new Set(available.map(match => match.id));
    for (const previous of snapshot().matches ?? []) {
      if (!ids.has(previous.id)) {
        hidePerson(previous.other.id);
        active.revoked.add(previous.id);
        active.historyRequests.delete(previous.id);
        active.reads.delete(previous.id);
      }
    }
    const threads = Object.fromEntries(Object.entries(snapshot().threads).filter(([id]) => ids.has(id)));
    update({ matches: available, matchesError: '', threads });
    return true;
  }, error => {
    if (runtime !== active) return false;
    if (request !== active.matchRequest) return active.matchRequest!;
    update({ matchesError: errorText(error) });
    return false;
  });
  active.matchRequest = request;
  return request;
}

export function forgetMatch(id: string) {
  if (!runtime) return;
  runtime.revoked.add(id);
  runtime.historyRequests.delete(id);
  runtime.reads.delete(id);
  const threads = { ...snapshot().threads };
  const person = snapshot().matches?.find(match => match.id === id)?.other;
  if (person) hidePerson(person.id);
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
