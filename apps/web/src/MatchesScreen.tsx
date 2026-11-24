import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { api, type Account, type Match } from './api';
import { navigate } from './navigation';
import { PersonDialog } from './PersonDialog';
import { discardMessage, emptyThread, forgetMatch, markThreadRead, refreshMatches, reloadThread,
  retryMessage, sendMessage, setMessageDraft, type useQuietly, watchThread } from './state';
import { ConfirmDialog, ErrorNotice, Portrait } from './ui';

type QuietlyState = ReturnType<typeof useQuietly>;

export function MatchesScreen({ matchId, state, account }: {
  matchId?: string; state: QuietlyState; account: Account;
}) {
  const { matches, matchesError, connection } = state;
  const match = matches?.find(item => item.id === matchId);
  useEffect(() => {
    if (matches && matchId && !match) navigate('#/matches', true);
  }, [matches, matchId, match]);

  return <section className={'matches-layout' + (match ? ' thread-open' : '')} aria-label="Matches and conversations">
    <aside className="match-list panel">
      <h1>Matches</h1>
      <ErrorNotice message={matchesError} retry={() => void refreshMatches()} />
      {!matches && !matchesError && <p role="status" className="muted">Loading matches…</p>}
      {matches?.length === 0 && <p className="muted">No matches yet.</p>}
      {!!matches?.length && <ul>
        {matches.map(item => <li key={item.id}>
          <a href={'#/matches/' + item.id} aria-current={item.id === matchId ? 'page' : undefined}
            aria-label={`Conversation with ${item.other.name}${item.unreadCount ? `, ${item.unreadCount} unread` : ''}`}>
            <Portrait profile={item.other} />
            <span className="match-preview">
              <strong>{item.other.name}</strong>
              {item.isDemo && <small className="match-demo">Demo</small>}
              <span>{item.lastMessage?.text ?? 'New conversation'}</span>
            </span>
            {item.unreadCount > 0 && <span className="unread" aria-hidden="true">{item.unreadCount}</span>}
          </a>
        </li>)}
      </ul>}
    </aside>
    {match ? <Thread key={match.id} match={match} accountId={account.id} connection={connection}
      thread={state.threads[match.id] ?? emptyThread} />
      : <div className="thread-placeholder panel"><p className="muted">Select a match to open your conversation.</p></div>}
  </section>;
}

function Thread({ match, accountId, connection, thread }: {
  match: Match; accountId: string; connection: QuietlyState['connection']; thread: typeof emptyThread;
}) {
  const [open, setOpen] = useState<'profile' | 'unmatch' | null>(null);
  const log = useRef<HTMLDivElement>(null);
  const previous = useRef({ lastId: 0, firstId: 0, height: 0 });
  const nearBottom = useRef(true);
  const { id, other } = match;
  const { messages, draft } = thread;
  const setDraft = (value: string) => setMessageDraft(id, value);
  const incoming = messages.findLast(message => message.senderId !== accountId)?.id;
  const firstId = messages[0]?.id ?? 0;
  const lastId = messages.at(-1)?.id ?? 0;

  useEffect(() => watchThread(id), [id]);
  useEffect(() => {
    if (incoming !== undefined) void markThreadRead(id, incoming);
  }, [id, incoming, connection]);
  useLayoutEffect(() => {
    const element = log.current!;
    if (lastId !== previous.current.lastId && nearBottom.current) element.scrollTop = element.scrollHeight;
    else if (firstId < previous.current.firstId) element.scrollTop += element.scrollHeight - previous.current.height;
    previous.current = { firstId, lastId, height: element.scrollHeight };
  }, [firstId, lastId]);

  function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = draft.trim();
    if (text && sendMessage(id, text)) {
      nearBottom.current = true;
      setDraft('');
    }
  }

  function closed() {
    forgetMatch(id);
    navigate('#/matches', true);
    void refreshMatches();
  }

  return <section className="thread panel" aria-labelledby="thread-heading">
    <a className="back-link" href="#/matches">← Back to matches</a>
    <header className="thread-header">
      <div>
        <h1 id="thread-heading">{other.name}</h1>
        <p className={'connection ' + connection} role="status">
          {connection === 'online' ? 'Connected' : connection === 'connecting' ? 'Connecting…' : 'Reconnecting…'}
        </p>
      </div>
      <div className="thread-actions">
        <button className="button secondary" type="button" onClick={() => setOpen('profile')}>View profile</button>
        <button className="button danger-outline" type="button" onClick={() => setOpen('unmatch')}>Unmatch</button>
      </div>
    </header>
    {match.isDemo && <p className="demo-banner">This is a fictional demo. Messages are saved for testing. Nobody replies.</p>}
    <ErrorNotice message={thread.error} retry={() => reloadThread(id)} />
    <ErrorNotice message={thread.readError} retry={incoming === undefined ? undefined : () => void markThreadRead(id, incoming)} />
    <div className="message-log" role="log" aria-label="Messages" ref={log} onScroll={event => {
      const element = event.currentTarget;
      nearBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < 48;
    }}>
      {thread.nextBefore !== null && <button className="button secondary older-button" type="button" disabled={thread.loading}
        onClick={() => reloadThread(id, thread.nextBefore ?? undefined)}>Load older messages</button>}
      {!thread.ready && !thread.error && <p className="muted">Loading conversation…</p>}
      {thread.ready && !messages.length && <p className="muted">Say hello when you’re ready.</p>}
      {!!messages.length && <ol>
        {messages.map(message => <li className={message.senderId === accountId ? 'outgoing' : 'incoming'} key={message.id}>
          <p>{message.text}</p>
          <time dateTime={message.createdAt}>{new Date(message.createdAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</time>
        </li>)}
      </ol>}
    </div>
    {thread.pending && <div className="pending-message">
      <p>{thread.pending.input.text}</p>
      {thread.pending.error ? <>
        <ErrorNotice message={thread.pending.error} />
        <div className="dialog-actions">
          <button className="button secondary" type="button" disabled={connection !== 'online'}
            onClick={() => retryMessage(id)}>Retry message</button>
          <button className="button secondary" type="button" onClick={() => discardMessage(id)}>Dismiss</button>
        </div>
      </> : <p role="status" className="muted">Sending…</p>}
    </div>}
    <form className="message-form" onSubmit={send}>
      <textarea aria-label="Message" placeholder="Write a message" rows={2} maxLength={2000} value={draft}
        onChange={event => setDraft(event.target.value)} />
      <button className="button primary" disabled={connection !== 'online' || !!thread.pending || !draft.trim()}>Send</button>
    </form>
    {open === 'profile' && <PersonDialog person={other} conversationId={id} close={() => setOpen(null)} onBlock={closed} />}
    {open === 'unmatch' && <ConfirmDialog title={`Unmatch ${other.name}?`} detail="This closes the conversation for both of you."
      confirmLabel={'Unmatch ' + other.name} cancelLabel="Keep match" close={() => setOpen(null)} confirm={async () => {
        await api.unmatch(id);
        closed();
      }} />}
  </section>;
}
