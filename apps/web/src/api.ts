import { androidSession, isAndroid, replaceAndroidSession, validToken } from './android';

export const genders = [
  ['woman', 'Woman'], ['man', 'Man'], ['nonbinary', 'Nonbinary'], ['other', 'Other'],
] as const;

export type Gender = typeof genders[number][0];
export interface Account {
  id: string;
  email: string;
  profileComplete: boolean;
}
export interface Profile {
  id: string;
  name: string;
  age: number;
  city: string;
  gender: Gender;
  bio: string;
  idealWeekend: string;
  interests: readonly string[];
  relationshipIntent: string;
  photoUrl: string | null;
  isDemo: boolean;
}
export interface OwnProfile extends Profile {
  preferredGenders: Gender[];
  minAge: number;
  maxAge: number;
}
export type ProfileInput = Pick<OwnProfile, 'name' | 'city' | 'gender' | 'bio' | 'idealWeekend' | 'interests'
  | 'relationshipIntent' | 'preferredGenders' | 'minAge' | 'maxAge'>;
export interface Match {
  id: string;
  createdAt: string;
  other: Profile;
  isDemo: boolean;
  unreadCount: number;
  lastMessage: Message | null;
}
export interface Message {
  id: number;
  matchId: string;
  senderId: string;
  text: string;
  clientMessageId: string;
  createdAt: string;
}
export interface HistoryPage {
  messages: Message[];
  nextBefore: number | null;
}
export interface MessageInput {
  matchId: string;
  clientMessageId: string;
  text: string;
}
export type MessageAck = { ok: true; message: Message; duplicate: boolean }
  | { ok: false; error: { code: string; message: string } };

export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export function errorText(error: unknown) {
  return error instanceof Error ? error.message : 'Something went wrong. Try again.';
}

let onExpired: (() => void) | undefined;
export function onSessionExpired(handler?: () => void) {
  onExpired = handler;
}

type AndroidSession = Awaited<ReturnType<typeof androidSession>>;

async function send(path: string, method: string, body: unknown, requiresSession: boolean,
  native?: AndroidSession, signingIn = false, cancellation?: AbortSignal) {
  const expire = onExpired;
  const form = body instanceof FormData;
  const headers = new Headers();
  if (body !== undefined && !form) headers.set('Content-Type', 'application/json');
  if (native?.token) headers.set('Authorization', 'Bearer ' + native.token);
  if (native && signingIn) headers.set('X-Quietly-Session', 'bearer');
  const sessionSignal = native?.controller.signal;
  // WebView versions before AbortSignal.any still support abortable fetch.
  const signal = cancellation ?? sessionSignal;
  const abort = () => cancellation?.throwIfAborted();
  sessionSignal?.throwIfAborted();
  abort();
  if (native && !native.token && !signingIn) throw new ApiError(401, 'Sign in required');
  let response: Response;
  try {
    response = await fetch((native?.origin ?? '') + path, {
      method, credentials: native ? 'omit' : 'same-origin', headers, signal,
      redirect: native ? 'error' : 'follow',
      body: form ? body : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'Unable to reach Quietly. Check your connection and try again.');
  }
  sessionSignal?.throwIfAborted();
  abort();
  if (!response.ok) {
    if (response.status === 401 && !signingIn && (requiresSession || native)) {
      const cleared = native && replaceAndroidSession(native);
      expire?.();
      await cleared?.catch(() => {});
    }
    const error = await response.json().catch(() => null) as { message?: unknown } | null;
    const message = typeof error?.message === 'string' && response.status < 500
      ? error.message : 'Quietly could not complete the request. Try again.';
    throw new ApiError(response.status, message);
  }
  return response;
}

async function json<T>(response: Response, native?: AndroidSession): Promise<T> {
  if (response.status === 204) return undefined as T;
  const content = await response.text();
  native?.controller.signal.throwIfAborted();
  return (content ? JSON.parse(content) : undefined) as T;
}

async function request<T>(path: string, method = 'GET', body?: unknown, requiresSession = true): Promise<T> {
  const native = isAndroid() ? await androidSession() : undefined;
  return json(await send('/api' + path, method, body, requiresSession, native), native);
}

let signInAttempt = 0;
async function signIn(path: string, body: unknown): Promise<Account> {
  if (!isAndroid()) return request(path, 'POST', body, false);
  const attempt = ++signInAttempt;
  const native = await androidSession();
  const response = await send('/api' + path, 'POST', body, false, native, true);
  const { account, token } = await json<{ account: Account; token: string }>(response, native);
  if (attempt !== signInAttempt) throw new Error('The session changed. Try again.');
  if (typeof token !== 'string' || !validToken.test(token)) throw new Error('Quietly returned an invalid session.');
  await replaceAndroidSession(native, token);
  if (attempt !== signInAttempt) throw new Error('The session changed. Try again.');
  return account;
}

async function endSession(path: string, method: string) {
  if (!isAndroid()) return request<void>(path, method, undefined, method !== 'POST');
  const native = await androidSession();
  await send('/api' + path, method, undefined, true, native);
  await replaceAndroidSession(native);
}

const protectedPhoto = /^\/api\/photos\/[0-9a-f-]{36}-[0-9a-f-]{36}\.webp$/;
export const bundledPhoto = /^\/demo\/[a-z-]+\.png$/;

export async function loadAndroidPhoto(path: string, cancellation: AbortController) {
  if (!protectedPhoto.test(path) || !isAndroid()) return;
  const native = await androidSession();
  const session = native.controller.signal;
  const abort = () => cancellation.abort();
  session.addEventListener('abort', abort, { once: true, signal: cancellation.signal });
  const response = await send(path, 'GET', undefined, true, native, false, cancellation.signal);
  const blob = await response.blob();
  session.throwIfAborted();
  cancellation.signal.throwIfAborted();
  return blob;
}

const person = (id: string) => encodeURIComponent(id);
const matchPath = (id: string) => '/matches/' + encodeURIComponent(id);

export const api = {
  me: () => request<Account>('/auth/me', 'GET', undefined, false),
  login: (body: { email: string; password: string }) => signIn('/auth/login', body),
  register: (body: { email: string; password: string; dateOfBirth: string; isIntrovert: true }) =>
    signIn('/auth/register', body),
  logout: () => endSession('/auth/logout', 'POST'),
  profile: () => request<{ profile: OwnProfile | null }>('/profile'),
  saveProfile: (body: ProfileInput) => request<{ profile: OwnProfile }>('/profile', 'PATCH', body),
  uploadPhoto: (photo: File) => {
    const body = new FormData();
    body.set('photo', photo);
    return request<{ photoUrl: string }>('/profile/photo', 'POST', body);
  },
  removePhoto: () => request<void>('/profile/photo', 'DELETE'),
  discover: () => request<{ profiles: Profile[] }>('/discovery'),
  person: (id: string) => request<{ profile: Profile }>('/discovery/' + person(id)),
  like: (id: string) => request<{ match: Match | null }>('/likes/' + person(id), 'POST'),
  matches: () => request<{ matches: Match[] }>('/matches'),
  history: (id: string, before?: number) => request<HistoryPage>(
    matchPath(id) + '/messages' + (before === undefined ? '' : '?before=' + before),
  ),
  read: (id: string, throughMessageId: number) => request<void>(matchPath(id) + '/read', 'POST', { throughMessageId }),
  unmatch: (id: string) => request<void>(matchPath(id), 'DELETE'),
  block: (id: string) => request<void>('/blocks/' + person(id), 'POST'),
  report: (id: string, reason: string) => request<void>('/reports/' + person(id), 'POST', { reason }),
  deleteAccount: () => endSession('/account', 'DELETE'),
};
