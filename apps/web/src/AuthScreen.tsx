import { useState, type FormEvent } from 'react';
import { api, errorText } from './api';
import { isAdult } from './forms';
import { RouteLink } from './navigation';
import { setSession } from './state';
import { ErrorNotice } from './ui';

export function AuthScreen({ signup }: { signup: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setError('');
    const data = new FormData(event.currentTarget);
    const email = String(data.get('email') ?? '').trim();
    const password = String(data.get('password') ?? '');
    const dateOfBirth = String(data.get('dateOfBirth') ?? '');
    try {
      const normalized = email.toLowerCase();
      const isAlias = !signup && (normalized === 'test' || normalized === 'demo');
      if ((!isAlias && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) || email.length > 254) {
        throw new Error(signup ? 'Enter a valid email address.' : 'Enter a valid email address or username.');
      }
      if (new TextEncoder().encode(password).length > 128 || password.length < (signup ? 10 : 1)) {
        throw new Error(signup ? 'Use a password of at least 10 characters and at most 128 bytes.' : 'Enter your password.');
      }
      if (signup && !isAdult(dateOfBirth)) throw new Error('Enter a valid date of birth. You must be at least 18.');
      if (signup && !data.has('isIntrovert')) throw new Error('Confirm that you identify as an introvert.');
      setBusy(true);
      const account = signup ? await api.register({ email, password, dateOfBirth, isIntrovert: true })
        : await api.login({ email, password });
      setSession(account);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }
  async function loginDemo() {
    if (busy) return;
    setError('');
    setBusy(true);
    try {
      const account = await api.login({ email: 'demo', password: 'demo' });
      setSession(account);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }
  return <section className="panel auth-panel" aria-labelledby="auth-heading">
    <h1 id="auth-heading">{signup ? 'A quieter way to meet.' : 'Welcome back.'}</h1>
    <p className="muted">{signup ? 'Create your Quietly account.' : 'Sign in to your Quietly account.'}</p>
    <form className="form-stack" onSubmit={submit} noValidate>
      <label>{signup ? 'Email' : 'Email or username'}
        <input name="email" type={signup ? 'email' : 'text'} autoComplete={signup ? 'email' : 'username'}
          autoCapitalize="none" spellCheck={false} maxLength={254} required />
      </label>
      <label>Password<input name="password" type="password" autoComplete={signup ? 'new-password' : 'current-password'}
        maxLength={128} required /></label>
      {signup && <>
        <label>Date of birth<input name="dateOfBirth" type="date" required aria-describedby="adult-note" /></label>
        <p className="small muted" id="adult-note">Quietly is for adults 18 and older.</p>
        <label className="check"><input name="isIntrovert" type="checkbox" required /> I identify as an introvert</label>
      </>}
      <ErrorNotice message={error} />
      <button className="button primary" disabled={busy}>{busy ? 'Please wait…' : signup ? 'Create account' : 'Sign in'}</button>
    </form>
    <p className="auth-switch">{signup
      ? <>Already have an account? <RouteLink href="#/login">Sign in</RouteLink></>
      : <>New to Quietly? <RouteLink href="#/signup">Create an account</RouteLink></>}</p>
    <div className="auth-demo">
      <p className="small muted">Want to explore first? Try a pre-populated account with active matches and messages.</p>
      <button type="button" className="button demo-login" disabled={busy} onClick={() => void loginDemo()}>
        {busy ? 'Please wait…' : 'Login as Demo'}
      </button>
    </div>
  </section>;
}
