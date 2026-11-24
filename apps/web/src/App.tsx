import { App as AndroidApp } from '@capacitor/app';
import { useEffect } from 'react';
import { isAndroid } from './android';
import { AuthScreen } from './AuthScreen';
import { DiscoverScreen } from './DiscoverScreen';
import { MatchesScreen } from './MatchesScreen';
import { navigate, useRoute } from './navigation';
import { ProfileScreen } from './ProfileScreen';
import { disposeSession, loadSession, setForeground, useQuietly } from './state';
import { ErrorNotice } from './ui';

const pages = [
  ['#/discover', 'Discover'],
  ['#/matches', 'Matches'],
  ['#/you', 'You'],
] as const;

export function App() {
  const state = useQuietly();
  const route = useRoute();
  const account = state.account;
  const signup = !account && route === '#/signup';
  const matchId = /^#\/matches\/([\w-]+)$/.exec(route)?.[1];
  const current = matchId ? '#/matches' : pages.find(([path]) => path === route)?.[0] ?? '#/discover';
  const canonical = account
    ? account.profileComplete ? matchId ? route : current : '#/onboarding'
    : signup ? '#/signup' : '#/login';
  const android = isAndroid();
  useEffect(() => {
    if (!android) {
      void loadSession();
      return disposeSession;
    }
    let closed = false;
    let stateChanged = false;
    const activity = AndroidApp.addListener('appStateChange', ({ isActive }) => {
      stateChanged = true;
      if (!closed) setForeground(isActive);
    });
    const back = AndroidApp.addListener('backButton', () => {
      if (closed) return;
      const dialog = document.querySelectorAll('dialog[open]');
      const route = window.location.hash;
      if (dialog.length) dialog[dialog.length - 1].dispatchEvent(new Event('cancel', { cancelable: true }));
      else if (/^#\/matches\/[\w-]+$/.test(route)) navigate('#/matches', true);
      else if (route === '#/matches' || route === '#/you') navigate('#/discover', true);
      else if (route === '#/signup') navigate('#/login', true);
      else void AndroidApp.minimizeApp();
    });
    void AndroidApp.getState().then(({ isActive }) => {
      if (!closed && !stateChanged) setForeground(isActive);
    }).catch(() => {}).then(() => {
      if (!closed) void loadSession();
    });
    return () => {
      closed = true;
      disposeSession();
      for (const listener of [activity, back]) void listener.then(handle => handle.remove()).catch(() => {});
    };
  }, [android]);
  useEffect(() => {
    if (!state.loadingSession && !state.sessionError) navigate(canonical, true);
  }, [canonical, route, state.loadingSession, state.sessionError]);

  const unread = state.matches?.reduce((total, match) => total + match.unreadCount, 0) ?? 0;
  return <div className={android ? 'app android' : 'app'}>
    <header className="app-header">
      <div className="brand">Quietly<span>.</span><small>Dating for introverts</small></div>
      {account?.profileComplete && <nav aria-label="Main navigation">
        {pages.map(([path, label]) => {
          const count = path === '#/matches' ? unread : 0;
          return <a key={path} href={path} aria-current={current === path ? 'page' : undefined}
            aria-label={count ? `Matches, ${count} unread` : undefined}>
            {label}{count > 0 && <span className="unread" aria-hidden="true">{count}</span>}
          </a>;
        })}
      </nav>}
    </header>
    <main key={account?.id}>
      {state.loadingSession ? <p className="intro muted" role="status">Opening Quietly…</p>
        : state.sessionError ? <ErrorNotice message={state.sessionError} retry={() => void loadSession()} />
        : !account ? <AuthScreen key={canonical} signup={signup} />
        : !account.profileComplete ? <ProfileScreen key="onboarding" account={account} onboarding />
        : current === '#/you' ? <ProfileScreen account={account} onboarding={false} />
        : current === '#/matches' ? <MatchesScreen matchId={matchId} state={state} account={account} />
        : <DiscoverScreen />}
    </main>
  </div>;
}
