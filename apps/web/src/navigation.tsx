import { useSyncExternalStore, type ComponentPropsWithoutRef } from 'react';

const hash = () => window.location.hash;
function subscribe(callback: () => void) {
  window.addEventListener('hashchange', callback);
  return () => window.removeEventListener('hashchange', callback);
}

export function useRoute() {
  return useSyncExternalStore(subscribe, hash);
}

export function personPath(id: string, conversationId?: string) {
  return '#/people/' + encodeURIComponent(id) + (conversationId ? '?from=' + encodeURIComponent(conversationId) : '');
}

export function navigate(to: string, replace = false) {
  if (hash() === to) return;
  if (replace) window.history.replaceState(null, '', to);
  else window.history.pushState(null, '', to);
  window.dispatchEvent(new HashChangeEvent('hashchange'));
}

export function RouteLink({ href, ...props }: ComponentPropsWithoutRef<'a'> & { href: string }) {
  return <a {...props} href={href} onClick={event => {
    if (event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    navigate(href);
  }} />;
}
