import { useState, type FormEvent } from 'react';
import { api, errorText, type Profile } from './api';
import { Dialog, ErrorNotice, Portrait } from './ui';

export function PersonDialog({ person, close, onBlock, like }: {
  person: Profile; close: () => void; onBlock: () => void;
  like?: { run: () => void; busy: boolean; error: string };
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
        await api.block(person.id);
        onBlock();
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

  return <Dialog title={`${person.name}, ${person.age}`} close={close}>
    <div className="person-summary">
      <Portrait profile={person} />
      <p className="muted">{person.city}</p>
    </div>
    <dl className="person-prompts">
      {person.bio && <div><dt>About me</dt><dd>{person.bio}</dd></div>}
      {person.idealWeekend && <div><dt>Ideal weekend</dt><dd>{person.idealWeekend}</dd></div>}
      {!!person.interests.length && <div><dt>Interests</dt><dd className="chips">{person.interests.map((interest, index) =>
        <span key={index}>{interest}</span>)}</dd></div>}
      {person.relationshipIntent && <div><dt>Relationship intent</dt><dd>{person.relationshipIntent}</dd></div>}
    </dl>
    {reported && <p role="status" className="notice">Report submitted.</p>}
    <ErrorNotice message={error || like?.error || ''} />
    {action ? <form className="form-stack person-action" onSubmit={submit} noValidate>
      {action === 'report'
        ? <label>Reason<textarea name="reason" rows={3} maxLength={500} required /></label>
        : <p>Blocking hides both profiles from each other and closes any conversation.</p>}
      <div className="dialog-actions">
        <button type="button" className="button secondary" disabled={busy} onClick={() => choose(null)}>Cancel</button>
        <button className={'button ' + (action === 'block' ? 'danger' : 'primary')} disabled={busy}>
          {action === 'block' ? 'Block ' + person.name : 'Submit report'}
        </button>
      </div>
    </form> : <div className="dialog-actions">
      <button type="button" className="button secondary" disabled={like?.busy} onClick={() => choose('report')}>Report</button>
      <button type="button" className="button danger-outline" disabled={like?.busy} onClick={() => choose('block')}>Block</button>
      {like && <button type="button" className="button primary" disabled={like.busy}
        aria-label={'Like ' + person.name} onClick={like.run}>♡ Like</button>}
    </div>}
  </Dialog>;
}
