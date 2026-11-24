import { useEffect, useState } from 'react';
import { api, ApiError, errorText, type Profile } from './api';
import { navigate, personPath, RouteLink } from './navigation';
import { PersonActions, PersonDetails } from './PersonDialog';
import { forgetMatch, refreshMatches, rememberMatch, type useQuietly } from './state';
import { ErrorNotice, Portrait } from './ui';

export function PersonScreen({ id, conversationId, state }: {
  id: string; conversationId?: string; state: ReturnType<typeof useQuietly>;
}) {
  const { matches, matchesError } = state;
  const matchId = matches?.find(match => match.other.id === id)?.id;
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loadError, setLoadError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [liked, setLiked] = useState<boolean | null>(null);
  const [lookupError, setLookupError] = useState('');
  const [lookupAttempt, setLookupAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [likeError, setLikeError] = useState('');
  const back = conversationId ? '#/matches/' + conversationId : '#/discover';

  useEffect(() => {
    let current = true;
    setLoadError('');
    void api.person(id).then(({ profile }) => {
      if (!current) return;
      setProfile(profile);
    }, error => {
      if (current) {
        if (error instanceof ApiError && error.status === 404) setProfile(null);
        setLoadError(error instanceof ApiError && error.status === 404 ? 'Profile not found.' : errorText(error));
      }
    });
    return () => { current = false; };
  }, [id, matchId, attempt]);

  useEffect(() => {
    if (matchId) return;
    let current = true;
    setLiked(null);
    setLookupError('');
    // Discover omits outgoing likes; its failure must not hide an authorized profile.
    void api.discover().then(({ profiles }) => {
      if (current) setLiked(!profiles.some(person => person.id === id));
    }, error => {
      if (current) setLookupError(errorText(error));
    });
    return () => { current = false; };
  }, [id, matchId, lookupAttempt]);

  async function like() {
    setBusy(true);
    setLikeError('');
    try {
      const { match } = await api.like(id);
      if (match) {
        rememberMatch(match);
        if (window.location.hash === personPath(id, conversationId)) navigate('#/matches/' + match.id);
      } else setLiked(true);
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        setProfile(null);
        setLoadError('Profile not found.');
      } else setLikeError(errorText(error));
    } finally {
      setBusy(false);
    }
  }

  function blocked() {
    if (matchId) forgetMatch(matchId);
    if (window.location.hash === personPath(id, conversationId)) navigate(conversationId ? '#/matches' : back, true);
    void refreshMatches();
  }

  return <div className="person-page">
    <RouteLink className="person-back" href={back}>
      <span aria-hidden="true">← </span>{conversationId ? 'Back to conversation' : 'Back to Discover'}
    </RouteLink>
    <ErrorNotice message={loadError} retry={() => setAttempt(current => current + 1)} />
    {!profile && !loadError && <p className="muted" role="status">Loading profile…</p>}
    {profile && <section className="panel person-layout" aria-labelledby="person-heading">
      <div className="person-portrait"><Portrait profile={profile} /></div>
      <div>
        <h1 id="person-heading">{profile.name}, {profile.age}</h1>
        <PersonDetails person={profile} />
        <ErrorNotice message={likeError} />
        {!matches && <ErrorNotice message={matchesError} retry={() => void refreshMatches()} />}
        {!matchId && <ErrorNotice message={lookupError} retry={() => setLookupAttempt(current => current + 1)} />}
        <PersonActions person={profile} modal onBlock={blocked} disabled={busy}>
          {matchId ? <RouteLink className="button primary" href={'#/matches/' + matchId}>Open conversation</RouteLink>
            : !matches ? !matchesError && <p role="status" className="muted">Checking for a match…</p>
            : liked === null ? !lookupError && <p role="status" className="muted">Checking like status…</p>
            : liked ? <p role="status" className="notice">You liked {profile.name}.</p>
            : <button className="button primary" type="button" aria-label={'Like ' + profile.name}
              onClick={() => void like()} disabled={busy}>Like</button>}
        </PersonActions>
      </div>
    </section>}
  </div>;
}
