import { Capacitor, registerPlugin } from '@capacitor/core';

const secure = registerPlugin<{
  load(): Promise<{ apiOrigin: string; token?: string }>;
  save(options: { token: string }): Promise<void>;
  clear(): Promise<void>;
}>('QuietlySession');

export const isAndroid = () => Capacitor.getPlatform() === 'android';
export const validToken = /^[\w-]{43}$/;

interface NativeSession {
  origin: string;
  token?: string;
  controller: AbortController;
}

let current: NativeSession | undefined;
let hydration: Promise<NativeSession> | undefined;
let storage: Promise<unknown> = Promise.resolve();

function serialize<T>(operation: () => Promise<T>): Promise<T> {
  const next = storage.then(operation);
  storage = next.catch(() => {});
  return next;
}

export function androidSession(): Promise<NativeSession> {
  if (current) return Promise.resolve(current);
  const opening = hydration ?? serialize(async () => {
    const { apiOrigin, token } = await secure.load();
    const origin = new URL(apiOrigin);
    if (origin.origin !== apiOrigin ||
        (origin.protocol !== 'https:' && apiOrigin !== 'http://127.0.0.1:3001')) {
      throw new Error('Invalid Android API origin.');
    }
    if (token !== undefined && !validToken.test(token)) await secure.clear();
    return { origin: apiOrigin, token: token && validToken.test(token) ? token : undefined,
      controller: new AbortController() };
  });
  hydration = opening;
  return opening.then(session => {
    if (opening !== hydration) throw new Error('The session changed. Try again.');
    return current ??= session;
  }, error => {
    if (opening === hydration) hydration = undefined;
    throw error;
  });
}

export async function replaceAndroidSession(expected: NativeSession, token?: string) {
  if (current !== expected) throw new Error('The session changed. Try again.');
  expected.controller.abort();
  const replacement = { origin: expected.origin, token, controller: new AbortController() };
  current = replacement;
  try {
    await serialize(() => token ? secure.save({ token }) : secure.clear());
  } catch (error) {
    if (token && current === replacement) await replaceAndroidSession(replacement).catch(() => {});
    throw error;
  }
  replacement.controller.signal.throwIfAborted();
}

export function forgetAndroidToken() {
  if (current?.token) void replaceAndroidSession(current).catch(() => {});
}

export function resetAndroidRuntime() {
  current?.controller.abort();
  current = undefined;
  hydration = undefined;
}

export function androidSocket() {
  if (!current?.token) throw new Error('Sign in required');
  return { origin: current.origin, auth: { token: current.token } };
}
