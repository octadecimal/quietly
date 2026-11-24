import { useEffect, useState } from 'react';
import { ApiError, errorText, type Profile } from './api';
import { navigate, personPath, RouteLink } from './navigation';
import { LikeAction, PersonActions, PersonDetails } from './PersonDialog';
import { forgetMatch, likePerson, loadPerson, refreshMatches, type useQuietly } from './state';
import { ErrorNotice, Portrait } from './ui';

export function PersonScreen({ id, conversationId, state }: {
  id: string; conversationId?: string; state: ReturnType<typeof useQuietly>;
}) {
  const { matches, matchesError, likes, hiddenPeople } = state;
  const matchId = matches?.find(match => match.other.id === id)?.id;
  const [detail, setDetail] = useState<Profile | null>(null);
  const [loadError, setLoadError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const back = conversationId ? '#/matches/' + conversationId : '#/discover';
  const hidden = hiddenPeople[id];
  const action = likes[id];
  const unavailable = action?.status === 'unavailable';
  const profile = hidden || unavailable ? null : detail;

  useEffect(() => {
    if (hidden) return;
    let current = true;
    setLoadError('');
    void loadPerson(id, () => current).then(result => {
      if (current) setDetail(result ?? null);
    }, error => {
      if (!current) return;
      if (error instanceof ApiError && error.status === 404) setDetail(null);
      setLoadError(errorText(error));
    });
    return () => { current = false; };
  }, [id, hidden, matchId, attempt]);

  function blocked() {
    if (matchId) forgetMatch(matchId);
    if (window.location.hash === personPath(id, conversationId)) navigate(conversationId ? '#/matches' : back, true);
    void refreshMatches();
  }

  return <div className="person-page">
    <RouteLink className="person-back" href={back}>
      <span aria-hidden="true">← </span>{conversationId ? 'Back to conversation' : 'Back to Discover'}
    </RouteLink>
    {hidden
      ? <ErrorNotice message="Profile not found." />
      : <ErrorNotice message={loadError || (unavailable ? action.error ?? '' : '')}
        retry={() => setAttempt(current => current + 1)} />}
    {!profile && !loadError && !hidden && !unavailable && <p className="muted" role="status">Loading profile…</p>}
    {profile && <section className="panel person-layout" aria-labelledby="person-heading">
      <div className="person-portrait"><Portrait profile={profile} /></div>
      <div>
        <h1 id="person-heading">{profile.name}, {profile.age}</h1>
        <PersonDetails person={profile} />
        <ErrorNotice message={action?.error ?? ''} />
        {!matches && <ErrorNotice message={matchesError} retry={() => void refreshMatches()} />}
        <PersonActions person={profile} modal onBlock={blocked} disabled={action?.status === 'pending'}>
          {matchId && action?.status !== 'pending'
            ? <RouteLink className="button primary" href={'#/matches/' + matchId}>Open conversation</RouteLink>
            : <LikeAction person={profile} action={action} run={() => void likePerson(profile)} />}
        </PersonActions>
      </div>
    </section>}
  </div>;
}
