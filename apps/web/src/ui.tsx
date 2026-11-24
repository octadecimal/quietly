import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { bundledPhoto, errorText, loadAndroidPhoto, type Profile } from './api';
import { isAndroid } from './android';

export function ErrorNotice({ message, retry }: { message: string; retry?: () => void }) {
  if (!message) return null;
  return <div className="error-notice" role="alert">
    <p>{message}</p>
    {retry && <button type="button" className="button secondary" onClick={retry}>Try again</button>}
  </div>;
}

export function usePhoto(path: string | null) {
  const protectedPhoto = isAndroid() && !!path && !bundledPhoto.test(path);
  const [loaded, setLoaded] = useState<{ path: string; url: string }>();
  useEffect(() => {
    if (!protectedPhoto || !path) return;
    const controller = new AbortController();
    let objectUrl: string | undefined;
    controller.signal.addEventListener('abort', () => {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      setLoaded(previous => previous?.url === objectUrl ? undefined : previous);
    }, { once: true });
    void loadAndroidPhoto(path, controller).then(blob => {
      if (!blob || controller.signal.aborted) return;
      objectUrl = URL.createObjectURL(blob);
      setLoaded({ path, url: objectUrl });
    }).catch(() => {});
    return () => controller.abort();
  }, [path, protectedPhoto]);
  return protectedPhoto ? loaded?.path === path ? loaded.url : null : path;
}

export function Portrait({ profile }: { profile: Pick<Profile, 'name' | 'photoUrl' | 'isDemo'> }) {
  const [failed, setFailed] = useState<string | null>(null);
  const photo = usePhoto(profile.photoUrl);
  const initials = profile.name.trim().split(/\s+/).slice(0, 2).map(name => name[0]?.toUpperCase()).join('');
  return <div className="portrait">
    {photo && failed !== photo
      ? <img src={photo} alt="" onError={() => setFailed(photo)} />
      : <span className="initials" aria-hidden="true">{initials}</span>}
    {profile.isDemo && <span className="demo-tag">Demo profile</span>}
  </div>;
}

export function Dialog({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const dialog = ref.current!;
    const focused = document.activeElement;
    dialog.showModal();
    return () => {
      dialog.close();
      if (focused instanceof HTMLElement && focused.isConnected) focused.focus();
    };
  }, []);
  return <dialog ref={ref} aria-labelledby={id} onCancel={event => { event.preventDefault(); close(); }}>
    <div className="dialog-heading">
      <h2 id={id}>{title}</h2>
      <button type="button" className="button secondary" onClick={close}>Close</button>
    </div>
    {children}
  </dialog>;
}

export function ConfirmDialog({ title, detail, confirmLabel, cancelLabel, close, confirm }: {
  title: string; detail: string; confirmLabel: string; cancelLabel: string; close: () => void;
  confirm: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function run() {
    setBusy(true);
    setError('');
    try {
      await confirm();
      close();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }
  return <Dialog title={title} close={close}>
    <p className="muted">{detail}</p>
    <ErrorNotice message={error} />
    <div className="dialog-actions">
      <button type="button" className="button secondary" onClick={close}>{cancelLabel}</button>
      <button type="button" className="button danger" disabled={busy} onClick={() => void run()}>{confirmLabel}</button>
    </div>
  </Dialog>;
}
