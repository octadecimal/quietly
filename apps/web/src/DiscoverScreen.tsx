import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ApiError, errorText, type Profile } from './api';
import { personPath, RouteLink } from './navigation';
import { LikeAction, PersonDialog } from './PersonDialog';
import { toggleLike, loadDiscovery, loadPerson, refreshMatches, restoreDiscoveryScroll, type useQuietly } from './state';
import { ErrorNotice, Portrait } from './ui';

export function DiscoverScreen({ state }: { state: ReturnType<typeof useQuietly> }) {
  const { discovery: { profiles, cursor, loading, error }, likes, hiddenPeople, matches } = state;
  const loadingMessage = cursor === undefined ? 'Loading profiles…'
    : loading === 'refresh' ? 'Refreshing profiles…' : 'Loading more profiles…';
  const [status, setStatus] = useState('');
  const [selected, setSelected] = useState<Profile | null>(null);
  const [quickError, setQuickError] = useState<{ person: Profile; message: string } | null>(null);
  const interaction = useRef(0);
  const bottom = useRef<HTMLDivElement>(null);
  const matchIds = new Map(matches?.map(match => [match.other.id, match.id]));
  const visible = profiles.filter(person => !hiddenPeople[person.id] && likes[person.id]?.status !== 'unavailable');
  const errors = Object.entries(likes).filter(([id, action]) =>
    action.error && !hiddenPeople[id] && (id !== selected?.id || action.status === 'unavailable'));

  useLayoutEffect(restoreDiscoveryScroll, []);
  useEffect(() => {
    void loadDiscovery(true);
    return () => { interaction.current++; };
  }, []);
  useEffect(() => {
    if (!bottom.current || cursor == null || error || loading || !('IntersectionObserver' in window)) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) void loadDiscovery();
    }, { rootMargin: '300px' });
    observer.observe(bottom.current);
    return () => observer.disconnect();
  }, [cursor, error, loading]);

  async function openQuickView(person: Profile) {
    const opened = ++interaction.current;
    const current = () => interaction.current === opened;
    setQuickError(null);
    try {
      const detail = await loadPerson(person.id, current);
      if (detail && current()) setSelected(detail);
    } catch (error) {
      if (current() && !(error instanceof ApiError && error.status === 404)) {
        setQuickError({ person, message: errorText(error) });
      }
    }
  }

  function closeQuickView() {
    interaction.current++;
    setSelected(null);
  }

  function toggle(person: Profile) {
    const started = interaction.current;
    void toggleLike(person, () => interaction.current === started);
  }

  return <>
    <div className="intro">
      <h1>Find your kind of company.</h1>
      <p className="muted">Different stories. A few things in common. Take a look around and see who catches your eye.</p>
    </div>
    {status && <p role="status" className="notice">{status}</p>}
    {quickError && <ErrorNotice message={quickError.message} retry={() => void openQuickView(quickError.person)} />}
    {cursor === null && visible.length === 0 && <p className="panel">No profiles to show right now.</p>}
    {!!visible.length && <section className="discover-grid" aria-label="Discover profiles">
      {visible.map(person => {
        const label = `${person.name.split(/\s+/)[0]}, ${person.age}`;
        return <article className="profile-card" aria-labelledby={'person-' + person.id} key={person.id}>
          <Portrait profile={person} lazy />
          <div className="card-details">
            <h2 id={'person-' + person.id}>{label}</h2>
            <p className="city">{person.city}</p>
            <div className="chips">{person.interests.slice(0, 2).map((interest, index) => <span key={index}>{interest}</span>)}</div>
            <div className="card-actions">
              <div className="profile-links">
                <RouteLink className="view-link" href={personPath(person.id)} aria-label={'View profile for ' + person.name}>
                  View profile
                </RouteLink>
                <button className="view-link" type="button" aria-label={'Quick view for ' + person.name}
                  onClick={() => void openQuickView(person)}>Quick view</button>
              </div>
              <LikeAction person={person} action={likes[person.id]} matchId={matchIds.get(person.id)} run={() => toggle(person)} />
            </div>
          </div>
        </article>;
      })}
    </section>}
    {errors.map(([id, action]) => <ErrorNotice key={id} message={action.error ?? ''} />)}
    {visible.some(person => person.isDemo) && <p className="demo-note">
      Demo profiles are fictional. Some auto-match for testing, and others leave your like pending.
    </p>}
    <div ref={bottom} className="demo-note">
      {error && <ErrorNotice message={error.message} retry={() => void loadDiscovery(error.refresh)} />}
      {!error && (loading || cursor === undefined
        ? <p role="status" className="muted">{loadingMessage}</p>
        : cursor === null ? <p role="status" className="muted">No more profiles.</p>
        : <button type="button" className="button secondary" onClick={() => void loadDiscovery()}>Load more</button>)}
    </div>
    {selected && !hiddenPeople[selected.id] && likes[selected.id]?.status !== 'unavailable' &&
      <PersonDialog person={selected} close={closeQuickView} onBlock={() => {
        closeQuickView();
        setStatus(`${selected.name} was blocked.`);
        void refreshMatches();
      }} like={{ action: likes[selected.id], matchId: matchIds.get(selected.id), run: () => toggle(selected) }} />}
  </>;
}
