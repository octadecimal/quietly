import { useEffect, useState } from 'react';
import { api, errorText, type Profile } from './api';
import { navigate, personPath, RouteLink } from './navigation';
import { PersonDialog } from './PersonDialog';
import { refreshMatches, rememberMatch } from './state';
import { ErrorNotice, Portrait } from './ui';

export function DiscoverScreen() {
  const [profiles, setProfiles] = useState<Profile[] | null>(null);
  const [loadError, setLoadError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [actionError, setActionError] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<Profile | null>(null);
  useEffect(() => {
    let current = true;
    setLoadError('');
    void api.discover().then(({ profiles }) => {
      if (current) setProfiles(profiles);
    }, error => {
      if (current) setLoadError(errorText(error));
    });
    return () => { current = false; };
  }, [attempt]);

  function remove(person: Profile) {
    setProfiles(current => current?.filter(profile => profile.id !== person.id) ?? null);
    setSelected(null);
  }

  async function like(person: Profile) {
    setBusy(true);
    setActionError('');
    setStatus('');
    try {
      const { match } = await api.like(person.id);
      remove(person);
      if (match) {
        rememberMatch(match);
        if (window.location.hash === '#/discover') navigate('#/matches/' + match.id);
      } else setStatus(`You liked ${person.name}.`);
    } catch (error) {
      setActionError(errorText(error));
    } finally {
      setBusy(false);
    }
  }

  return <>
    <div className="intro">
      <h1>Find your kind of company.</h1>
      <p className="muted">Different stories. A few things in common. Take a look around and see who catches your eye.</p>
    </div>
    <ErrorNotice message={loadError} retry={() => setAttempt(current => current + 1)} />
    {!selected && <ErrorNotice message={actionError} />}
    {status && <p role="status" className="notice">{status}</p>}
    {!profiles && !loadError && <p role="status" className="muted">Loading profiles…</p>}
    {profiles?.length === 0 && <p className="panel">No profiles to show right now.</p>}
    {!!profiles?.length && <section className="discover-grid" aria-label="Discover profiles">
      {profiles.map(person => {
        const label = `${person.name.split(/\s+/)[0]}, ${person.age}`;
        return <article className="profile-card" aria-labelledby={'person-' + person.id} key={person.id}>
          <Portrait profile={person} />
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
                  disabled={busy} onClick={() => { setActionError(''); setSelected(person); }}>Quick view</button>
              </div>
              <button className="button primary like-button" type="button" aria-label={'Like ' + person.name}
                disabled={busy} onClick={() => void like(person)}><span aria-hidden="true">♡ </span>Like</button>
            </div>
          </div>
        </article>;
      })}
    </section>}
    {profiles?.some(person => person.isDemo) && <p className="demo-note">Profiles tagged “Demo profile” are fictional and automatically match for testing.</p>}
    {selected && <PersonDialog person={selected} close={() => setSelected(null)} onBlock={() => {
      remove(selected);
      setStatus(`${selected.name} was blocked.`);
      void refreshMatches();
    }} like={{ run: () => void like(selected), busy, error: actionError }} />}
  </>;
}
