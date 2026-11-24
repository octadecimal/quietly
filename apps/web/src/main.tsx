import { createRoot } from 'react-dom/client';
import { App } from './App';
import { isAndroid } from './android';
import './styles.css';

if (isAndroid()) {
  const viewport = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
  if (viewport) viewport.content += ', viewport-fit=cover';
}

createRoot(document.getElementById('root')!).render(<App />);
