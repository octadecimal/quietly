import { useState, type FormEvent, type ReactNode } from 'react';
import { api, errorText, type Profile } from './api';
import { personPath, RouteLink } from './navigation';
import { blockPerson, type LikeState } from './state';
import { Dialog, ErrorNotice, Portrait } from './ui';

export function PersonDialog({ person, conversationId, close, onBlock, like }: {
  person: Profile; conversationId?: string; close: () => void; onBlock: () => void;
  like?: { run: () => void; action?: LikeState; matchId?: string };
}) {
  return <Dialog title={`${person.name}, ${person.age}`} close={close}>
    <div className="person-portrait"><Portrait profile={person} /></div>
    <PersonDetails person={person} />
    <ErrorNotice message={like?.action?.error ?? ''} />
    <PersonActions person={person} onBlock={onBlock}>
      <RouteLink className="button secondary" href={personPath(person.id, conversationId)}>Open full profile</RouteLink>
      {like && <LikeAction person={person} {...like} />}
    </PersonActions>
  </Dialog>;
}

export function LikeAction({ person, action, matchId, run }: {
  person: Profile; action?: LikeState; matchId?: string; run: () => void;
}) {
  const pending = action?.status === 'pending';
  const liked = action?.liked ?? false;
  if (matchId && (!pending || !liked)) {
    return <RouteLink className="button primary like-button" href={'#/matches/' + matchId}
      aria-label={'Chat with ' + person.name}>Chat</RouteLink>;
  }
  const retry = !liked && Boolean(action?.error);
  const label = liked ? 'Liked' : retry ? 'Retry' : 'Like';
  const announcement = pending ? (liked ? `Liking ${person.name}…` : `Removing like for ${person.name}…`)
    : action?.status === 'settled' && !action.error ? (liked ? `You liked ${person.name}.` : `Like removed for ${person.name}.`) : '';
  return <>
    <button type="button" className={'button like-button ' + (liked ? 'primary' : 'secondary')}
      disabled={pending} aria-busy={pending || undefined} aria-label={(retry ? 'Retry like' : label) + ' ' + person.name}
      title={liked && !pending ? 'Unlike' : undefined}
      onClick={run}><span aria-hidden="true">{liked ? '♥' : '♡'}</span>{label}</button>
    <span className="sr-only" role="status">{announcement}</span>
  </>;
}

export function PersonDetails({ person }: { person: Profile }) {
  return <>
    <p className="muted">{person.city}</p>
    {person.isDemo && person.autoMatches !== undefined && <p className="muted">
      {person.autoMatches ? 'Auto-matches for testing' : 'Likes stay pending for testing'}
    </p>}
    <dl className="person-prompts">
      {person.relationshipIntent && <div><dt>Relationship intent</dt><dd>{person.relationshipIntent}</dd></div>}
      {person.bio && <div><dt>A little about me</dt><dd>{person.bio}</dd></div>}
      {person.idealWeekend && <div><dt>My ideal weekend</dt><dd>{person.idealWeekend}</dd></div>}
      {!!person.interests.length && <div><dt>A few favorite things</dt><dd className="chips">{person.interests.map((interest, index) =>
        <span key={index}>{interest}</span>)}</dd></div>}
    </dl>
  </>;
}

export function PersonActions({ person, onBlock, modal, children }: {
  person: Profile; onBlock: () => void; modal?: boolean; children: ReactNode;
}) {
  const [action, setAction] = useState<'report' | 'block' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [reported, setReported] = useState(false);
  function choose(next: typeof action) {
    setError('');
    setAction(next);
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const reason = String(new FormData(event.currentTarget).get('reason') ?? '').trim();
    if (action === 'report' && !reason) {
      setError('Enter a reason for this report.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      if (action === 'block') {
        if (await blockPerson(person.id)) onBlock();
      } else if (action === 'report') {
        await api.report(person.id, reason);
        setReported(true);
        setAction(null);
      }
    } catch (error) {
      setError(errorText(error));
    } finally {
      setBusy(false);
    }
  }

  const form = action && <form className="form-stack person-action" onSubmit={submit} noValidate>
    {action === 'report'
      ? <label>Reason<textarea name="reason" rows={3} maxLength={500} required autoFocus={!modal} /></label>
      : <p>Blocking hides both profiles from each other and closes any conversation.</p>}
    <ErrorNotice message={error} />
    <div className="dialog-actions">
      <button type="button" className="button secondary" disabled={busy}
        autoFocus={!modal && action === 'block'} onClick={() => choose(null)}>Cancel</button>
      <button className={'button ' + (action === 'block' ? 'danger' : 'primary')} disabled={busy}>
        {action === 'block' ? 'Block ' + person.name : 'Submit report'}
      </button>
    </div>
  </form>;

  return <>
    {reported && <p role="status" className="notice">Report submitted.</p>}
    {(!action || modal) && <div className="dialog-actions">
      {children}
      <button type="button" className="button secondary" disabled={busy} onClick={() => choose('report')}>Report</button>
      <button type="button" className="button danger-outline" disabled={busy} onClick={() => choose('block')}>Block</button>
    </div>}
    {action && (modal
      ? <Dialog title={`${action === 'report' ? 'Report' : 'Block'} ${person.name}?`} close={() => choose(null)}>{form}</Dialog>
      : form)}
  </>;
}
