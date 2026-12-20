// The full-tab web app, served as app.html (PROJECT_PLAN §4.6, P2.1).
import { render } from 'preact';
import { App } from '../../ui/app/App';
import '../../ui/design/tokens.css';
import '../../ui/design/app.css';

const root = document.getElementById('app');
if (root) render(<App />, root);
