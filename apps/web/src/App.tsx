import { useEffect } from 'react';
import { AuthScreen } from './AuthScreen';
import { DiscoverScreen } from './DiscoverScreen';
import { MatchesScreen } from './MatchesScreen';
import { navigate, useRoute } from './navigation';
import { PersonScreen } from './PersonScreen';
import { ProfileScreen } from './ProfileScreen';
import { disposeSession, loadSession, useQuietly } from './state';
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
  const [, personId, conversationId] = /^#\/people\/([\w-]+)(?:\?from=([\w-]+))?$/.exec(route) ?? [];
  const current = matchId || conversationId ? '#/matches' : pages.find(([path]) => path === route)?.[0] ?? '#/discover';
  const canonical = account
    ? account.profileComplete ? (matchId || personId ? route : current) : '#/onboarding'
    : signup ? '#/signup' : '#/login';
  useEffect(() => {
    void loadSession();
    return disposeSession;
  }, []);
  useEffect(() => {
    if (!state.loadingSession && !state.sessionError) navigate(canonical, true);
  }, [canonical, route, state.loadingSession, state.sessionError]);

  const unread = state.matches?.reduce((total, match) => total + match.unreadCount, 0) ?? 0;
  return <div className="app">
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
    <main>
      {state.loadingSession ? <p className="intro muted" role="status">Opening Quietly…</p>
        : state.sessionError ? <ErrorNotice message={state.sessionError} retry={() => void loadSession()} />
        : !account ? <AuthScreen key={canonical} signup={signup} />
        : !account.profileComplete ? <ProfileScreen key="onboarding" account={account} onboarding />
        : personId ? <PersonScreen key={account.id + route} id={personId} conversationId={conversationId} state={state} />
        : current === '#/you' ? <ProfileScreen account={account} onboarding={false} />
        : current === '#/matches' ? <MatchesScreen matchId={matchId} state={state} account={account} />
        : <DiscoverScreen state={state} />}
    </main>
  </div>;
}
