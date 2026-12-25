import { createRoot } from 'react-dom/client';
import '@/input.scss';
import App from '@/pages/App';
import '@/main.typings';
createRoot(document.getElementById('root')!).render(<App />);
