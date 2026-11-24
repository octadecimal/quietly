import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, errorText, genders, type Account, type Gender, type OwnProfile } from './api';
import { draftFrom, validateProfile, type ProfileDraft } from './forms';
import { finishOnboarding, setSession } from './state';
import { ConfirmDialog, ErrorNotice, usePhoto } from './ui';

export function ProfileScreen({ account, onboarding }: { account: Account; onboarding: boolean }) {
  const [profile, setProfile] = useState<OwnProfile | null | undefined>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [leaving, setLeaving] = useState(false);
  const [actionError, setActionError] = useState('');
  const [deleteOpen, setDeleteOpen] = useState(false);
  useEffect(() => {
    let current = true;
    setError('');
    void api.profile().then(result => {
      if (current) setProfile(result.profile);
    }, failure => {
      if (current) setError(errorText(failure));
    });
    return () => { current = false; };
  }, [account.id, attempt]);

  async function signOut() {
    setLeaving(true);
    setActionError('');
    try {
      await api.logout();
      setSession(null);
    } catch (failure) {
      setActionError(errorText(failure));
      setLeaving(false);
    }
  }

  return <section className="panel profile-panel" aria-labelledby="profile-heading">
    <h1 id="profile-heading">{onboarding ? 'Make yourself at home.' : 'Your profile'}</h1>
    <p className="muted">{onboarding ? 'Share a little about yourself and who you’d like to meet.' : 'Edit what other people see and who appears in Discover.'}</p>
    {profile === undefined && !error && <p role="status">Loading your profile…</p>}
    <ErrorNotice message={error} retry={() => setAttempt(attempt + 1)} />
    {profile !== undefined && <>
      <ProfileForm initial={profile} onboarding={onboarding} />
      <PhotoEditor initialUrl={profile?.photoUrl ?? null} />
    </>}
    <section className="account-controls" aria-label="Account controls">
      <h2>Account</h2>
      <p className="muted">{account.email}</p>
      <ErrorNotice message={actionError} />
      <div className="flex flex-wrap gap-2">
        <button type="button" className="button secondary" disabled={leaving} onClick={() => void signOut()}>Sign out</button>
        <button type="button" className="button danger-outline" onClick={() => setDeleteOpen(true)}>Delete account</button>
      </div>
    </section>
    {deleteOpen && <ConfirmDialog title="Delete your account?" detail="Your profile, photo, and conversations will be permanently deleted."
      confirmLabel="Delete my account" cancelLabel="Keep account" close={() => setDeleteOpen(false)} confirm={async () => {
        await api.deleteAccount();
        setSession(null);
      }} />}
  </section>;
}

function ProfileForm({ initial, onboarding }: { initial: OwnProfile | null; onboarding: boolean }) {
  const [draft, setDraft] = useState(() => draftFrom(initial));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  function set<K extends keyof ProfileDraft>(field: K, value: ProfileDraft[K]) {
    setDraft(current => ({ ...current, [field]: value }));
    setNotice('');
  }
  function toggle(gender: Gender, checked: boolean) {
    set('preferredGenders', checked ? [...draft.preferredGenders, gender] : draft.preferredGenders.filter(item => item !== gender));
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setError('');
    setNotice('');
    try {
      const payload = validateProfile(draft);
      setBusy(true);
      const { profile } = await api.saveProfile(payload);
      if (onboarding) finishOnboarding();
      else {
        setDraft(draftFrom(profile));
        setNotice('Profile saved.');
      }
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  return <form className="form-stack" onSubmit={submit} noValidate>
    <div className="form-row">
      <label>Name<input value={draft.name} onChange={event => set('name', event.target.value)} autoComplete="name" maxLength={60} required /></label>
      <label>City<input value={draft.city} onChange={event => set('city', event.target.value)} autoComplete="address-level2" maxLength={80} required /></label>
    </div>
    <div className="field"><label htmlFor="profile-gender">Gender</label><select id="profile-gender" value={draft.gender} onChange={event => set('gender', event.target.value)} required>
      <option value="">Choose a gender</option>
      {genders.map(([gender, label]) => <option key={gender} value={gender}>{label}</option>)}
    </select></div>
    <fieldset>
      <legend>Open to meeting</legend>
      <div className="check-row">
        {genders.map(([id, label]) => <label className="check" key={id}>
          <input type="checkbox" checked={draft.preferredGenders.includes(id)} onChange={event => toggle(id, event.target.checked)} />
          {label}
        </label>)}
      </div>
    </fieldset>
    <div className="form-row">
      <label>Minimum age<input type="number" inputMode="numeric" min={18} max={9999} value={draft.minAge}
        onChange={event => set('minAge', event.target.value)} required /></label>
      <label>Maximum age<input type="number" inputMode="numeric" min={18} max={9999} value={draft.maxAge}
        onChange={event => set('maxAge', event.target.value)} required /></label>
    </div>
    <label>Bio<textarea value={draft.bio} onChange={event => set('bio', event.target.value)} maxLength={500} rows={3}
      placeholder="A little about you (optional)" /></label>
    <details className="optional-prompts">
      <summary>Optional prompts</summary>
      <div className="form-stack">
        <label>Ideal weekend<textarea rows={2} maxLength={300} value={draft.idealWeekend}
          onChange={event => set('idealWeekend', event.target.value)} /></label>
        <label>Interests<input value={draft.interests} onChange={event => set('interests', event.target.value)} maxLength={318}
          aria-describedby="interests-help" placeholder="Books, Tea, Walking" /></label>
        <p id="interests-help" className="small muted">Separate up to 10 interests with commas.</p>
        <label>Relationship intent<input value={draft.relationshipIntent} maxLength={120}
          onChange={event => set('relationshipIntent', event.target.value)} /></label>
      </div>
    </details>
    <ErrorNotice message={error} />
    {notice && <p role="status">{notice}</p>}
    <button className="button primary self-start" disabled={busy}>{busy ? 'Saving…' : onboarding ? 'Save and discover' : 'Save profile'}</button>
  </form>;
}

function PhotoEditor({ initialUrl }: { initialUrl: string | null }) {
  const [photo, setPhoto] = useState(initialUrl);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);

  async function change(remove: boolean) {
    if (busy) return;
    setError('');
    if (!remove && (!file || file.size > 4 * 1024 * 1024 ||
      (file.type && !['image/jpeg', 'image/png', 'image/webp'].includes(file.type)))) {
      setError('Choose a JPEG, PNG or WebP file up to 4 MiB.');
      return;
    }
    setBusy(true);
    try {
      if (remove) {
        await api.removePhoto();
        setPhoto(null);
      } else {
        const result = await api.uploadPhoto(file!);
        setPhoto(result.photoUrl);
      }
      if (input.current) input.current.value = '';
      setFile(null);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  const source = usePhoto(photo);
  return <section className="account-controls" aria-labelledby="photo-heading">
    <h2 id="photo-heading">Profile photo</h2>
    {source && <img className="own-portrait" src={source} alt="Your profile photo" />}
    <label className="file-label">Choose a portrait<input ref={input} type="file" accept="image/jpeg,image/png,image/webp"
      onChange={event => { setFile(event.target.files?.[0] ?? null); setError(''); }} disabled={busy} /></label>
    <p className="small muted">Optional. JPEG, PNG or WebP, up to 4 MiB.</p>
    <ErrorNotice message={error} />
    <div className="flex flex-wrap gap-2">
      <button type="button" className="button secondary" disabled={busy || !file} onClick={() => void change(false)}>Upload photo</button>
      {photo && <button type="button" className="button danger-outline" disabled={busy} onClick={() => void change(true)}>Remove photo</button>}
    </div>
  </section>;
}
