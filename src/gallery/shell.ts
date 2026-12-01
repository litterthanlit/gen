import type { PieceDefinition, PieceHandle } from './types.ts';

export interface GalleryShell {
  selectPiece(id: string): void;
  destroy(): void;
}

export function createGalleryShell(
  root: HTMLElement,
  pieces: readonly PieceDefinition[],
): GalleryShell {
  if (pieces.length === 0) {
    throw new Error('Gallery requires at least one piece.');
  }

  root.innerHTML = '';

  const stage = document.createElement('main');
  stage.className = 'stage';
  stage.id = 'stage';

  const strip = document.createElement('header');
  strip.className = 'strip';

  const identity = document.createElement('div');
  identity.className = 'strip-identity';

  const titleEl = document.createElement('h1');
  titleEl.className = 'strip-title';
  titleEl.id = 'piece-title';

  const hintEl = document.createElement('p');
  hintEl.className = 'strip-hint';
  hintEl.id = 'piece-hint';

  identity.append(titleEl, hintEl);

  const actions = document.createElement('div');
  actions.className = 'strip-actions';

  let navEl: HTMLElement | null = null;
  const navButtons = new Map<string, HTMLButtonElement>();

  if (pieces.length > 1) {
    navEl = document.createElement('nav');
    navEl.className = 'strip-nav';
    navEl.setAttribute('aria-label', 'Pieces');

    for (const piece of pieces) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'strip-button';
      btn.id = `piece-nav-${piece.id}`;
      btn.textContent = piece.title;
      btn.addEventListener('click', () => {
        selectPiece(piece.id, true);
      });
      navButtons.set(piece.id, btn);
      navEl.appendChild(btn);
    }
    actions.appendChild(navEl);
  }

  const pauseButton = document.createElement('button');
  pauseButton.type = 'button';
  pauseButton.className = 'strip-button';
  pauseButton.id = 'piece-pause';

  const resetButton = document.createElement('button');
  resetButton.type = 'button';
  resetButton.className = 'strip-button';
  resetButton.id = 'piece-reset';
  resetButton.textContent = 'Reset';

  actions.append(pauseButton, resetButton);
  strip.append(identity, actions);

  const liveRegion = document.createElement('div');
  liveRegion.className = 'sr-only';
  liveRegion.setAttribute('role', 'status');
  liveRegion.setAttribute('aria-live', 'polite');
  liveRegion.setAttribute('aria-atomic', 'true');

  root.append(strip, stage, liveRegion);

  const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  let paused = reducedMotionQuery.matches;
  let currentPiece: PieceDefinition | null = null;
  let currentHandle: PieceHandle | null = null;
  let announceTimer = 0;

  function announce(message: string): void {
    window.clearTimeout(announceTimer);
    liveRegion.textContent = '';
    announceTimer = window.setTimeout(() => {
      liveRegion.textContent = message;
    }, 20);
  }

  function syncPauseControl(): void {
    pauseButton.textContent = paused ? 'Play' : 'Pause';
    pauseButton.setAttribute('aria-pressed', paused ? 'true' : 'false');
    pauseButton.setAttribute(
      'aria-label',
      paused ? 'Play the piece' : 'Pause the piece',
    );
  }

  function setPaused(next: boolean, notify = true): void {
    paused = next;
    syncPauseControl();
    currentHandle?.setPaused(paused);
    if (notify) {
      announce(paused ? 'Paused' : 'Playing');
    }
  }

  pauseButton.addEventListener('click', () => {
    setPaused(!paused, true);
  });

  resetButton.addEventListener('click', () => {
    currentHandle?.reset();
    announce(`Reset ${currentPiece?.title ?? 'piece'}`);
  });

  function resolvePieceFromUrl(): PieceDefinition {
    const params = new URLSearchParams(window.location.search);
    const requested = params.get('piece') ?? window.location.hash.replace(/^#\/?/, '');
    return pieces.find((p) => p.id === requested) ?? pieces[0];
  }

  function selectPiece(id: string, pushUrl = false): void {
    const next = pieces.find((p) => p.id === id) ?? pieces[0];
    if (currentPiece?.id === next.id && currentHandle) {
      return;
    }

    currentHandle?.destroy();
    stage.innerHTML = '';

    currentPiece = next;
    document.documentElement.dataset.theme = next.theme;
    document.documentElement.dataset.piece = next.id;
    document.title = `${next.title} — gen`;

    titleEl.textContent = next.title;
    hintEl.textContent = next.hint;

    for (const [pieceId, btn] of navButtons.entries()) {
      if (pieceId === next.id) {
        btn.setAttribute('aria-current', 'page');
      } else {
        btn.removeAttribute('aria-current');
      }
    }

    if (pushUrl && pieces.length > 1) {
      const url = new URL(window.location.href);
      url.searchParams.set('piece', next.id);
      window.history.pushState({ piece: next.id }, '', url);
    }

    syncPauseControl();

    currentHandle = next.mount({
      stage,
      announce,
      isPaused: () => paused,
      prefersReducedMotion: () => reducedMotionQuery.matches,
    });
  }

  const onReducedMotionChange = (event: MediaQueryListEvent): void => {
    if (event.matches && !paused) {
      setPaused(true, false);
    }
  };
  reducedMotionQuery.addEventListener('change', onReducedMotionChange);

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) {
      return;
    }
    const target = event.target as HTMLElement | null;
    const isButtonOrInput =
      target?.tagName === 'BUTTON' ||
      target?.tagName === 'INPUT' ||
      target?.tagName === 'SELECT' ||
      target?.tagName === 'TEXTAREA';

    if (event.code === 'Space' && !isButtonOrInput) {
      event.preventDefault();
      setPaused(!paused, true);
      return;
    }

    if ((event.key === 'r' || event.key === 'R') && !isButtonOrInput) {
      event.preventDefault();
      currentHandle?.reset();
      announce(`Reset ${currentPiece?.title ?? 'piece'}`);
      return;
    }

    if (pieces.length > 1 && (event.key === '[' || event.key === ']')) {
      event.preventDefault();
      const idx = pieces.findIndex((p) => p.id === currentPiece?.id);
      const delta = event.key === ']' ? 1 : -1;
      const nextIdx = (idx + delta + pieces.length) % pieces.length;
      selectPiece(pieces[nextIdx].id, true);
    }
  };
  window.addEventListener('keydown', onKeyDown);

  const onPopState = (): void => {
    const target = resolvePieceFromUrl();
    selectPiece(target.id, false);
  };
  window.addEventListener('popstate', onPopState);

  selectPiece(resolvePieceFromUrl().id, false);

  return {
    selectPiece: (id: string) => selectPiece(id, true),
    destroy: () => {
      window.clearTimeout(announceTimer);
      reducedMotionQuery.removeEventListener('change', onReducedMotionChange);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('popstate', onPopState);
      currentHandle?.destroy();
      root.innerHTML = '';
    },
  };
}
