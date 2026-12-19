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
  autoMatches?: boolean;
}
export type DiscoveryProfile = Profile & { liked: boolean };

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

async function request<T>(path: string, method = 'GET', body?: unknown, requiresSession = true): Promise<T> {
  const expire = onExpired;
  const form = body instanceof FormData;
  let response: Response;
  try {
    response = await fetch('/api' + path, {
      method, credentials: 'same-origin',
      headers: body !== undefined && !form ? { 'Content-Type': 'application/json' } : undefined,
      body: form ? body : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'Unable to reach Quietly. Check your connection and try again.');
  }
  if (!response.ok) {
    if (requiresSession && response.status === 401) expire?.();
    const error = await response.json().catch(() => null) as { message?: unknown } | null;
    const message = typeof error?.message === 'string' && response.status < 500
      ? error.message : 'Quietly could not complete the request. Try again.';
    throw new ApiError(response.status, message);
  }
  if (response.status === 204) return undefined as T;
  const content = await response.text();
  return (content ? JSON.parse(content) : undefined) as T;
}

const person = (id: string) => encodeURIComponent(id);
const matchPath = (id: string) => '/matches/' + encodeURIComponent(id);

export const api = {
  me: () => request<Account>('/auth/me', 'GET', undefined, false),
  login: (body: { email: string; password: string }) => request<Account>('/auth/login', 'POST', body, false),
  register: (body: { email: string; password: string; dateOfBirth: string; isIntrovert: true }) =>
    request<Account>('/auth/register', 'POST', body, false),
  logout: () => request<void>('/auth/logout', 'POST', undefined, false),
  profile: () => request<{ profile: OwnProfile | null }>('/profile'),
  saveProfile: (body: ProfileInput) => request<{ profile: OwnProfile }>('/profile', 'PATCH', body),
  uploadPhoto: (photo: File) => {
    const body = new FormData();
    body.set('photo', photo);
    return request<{ photoUrl: string }>('/profile/photo', 'POST', body);
  },
  removePhoto: () => request<void>('/profile/photo', 'DELETE'),
  discover: (cursor?: string) => request<{ profiles: DiscoveryProfile[]; nextCursor: string | null }>(
    '/discovery' + (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''),
  ),
  person: (id: string) => request<{ profile: Profile; liked: boolean }>('/discovery/' + person(id)),
  like: (id: string) => request<{ match: Match | null }>('/likes/' + person(id), 'POST'),
  unlike: (id: string) => request<{ match: Match | null }>('/likes/' + person(id), 'DELETE'),
  matches: () => request<{ matches: Match[] }>('/matches'),
  history: (id: string, before?: number) => request<HistoryPage>(
    matchPath(id) + '/messages' + (before === undefined ? '' : '?before=' + before),
  ),
  read: (id: string, throughMessageId: number) => request<void>(matchPath(id) + '/read', 'POST', { throughMessageId }),
  unmatch: (id: string) => request<void>(matchPath(id), 'DELETE'),
  block: (id: string) => request<void>('/blocks/' + person(id), 'POST'),
  report: (id: string, reason: string) => request<void>('/reports/' + person(id), 'POST', { reason }),
  deleteAccount: () => request<void>('/account', 'DELETE'),
};
