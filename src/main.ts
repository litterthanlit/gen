import './styles/shell.css';
import { createGalleryShell } from './gallery/shell.ts';
import { pieces } from './pieces/index.ts';

const appRoot = document.querySelector<HTMLElement>('#app');
if (!appRoot) {
  throw new Error('Missing #app mount element.');
}

createGalleryShell(appRoot, pieces);
