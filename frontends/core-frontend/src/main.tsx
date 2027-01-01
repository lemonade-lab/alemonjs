import { render } from 'preact';
import '@/ui.css';
import '@/input.scss';
import App from '@/pages/App';
import '@/client.scss';
const root = document.getElementById('root');
if (!root) throw new Error('Missing console root');
render(<App />, root);
document.getElementById('loading')?.remove();
