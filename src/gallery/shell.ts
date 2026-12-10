import type { PieceDefinition, PieceHandle, PieceTheme } from './types.ts';

export interface GalleryShell {
  selectPiece(id: string): void;
  setTheme(theme: PieceTheme): void;
  destroy(): void;
}

const THEME_STORAGE_KEY = 'gen-theme';

const SUN_ICON =
  '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true">' +
  '<circle cx="8" cy="8" r="3"/>' +
  '<path d="M8 1.75v1.5M8 12.75v1.5M1.75 8h1.5M12.75 8h1.5M3.58 3.58l1.06 1.06M11.36 11.36l1.06 1.06M12.42 3.58l-1.06 1.06M4.64 11.36l-1.06 1.06"/>' +
  '</svg>';

const MOON_ICON =
  '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M13.25 9.85A5.5 5.5 0 0 1 6.15 2.75a5.5 5.5 0 1 0 7.1 7.1Z"/>' +
  '</svg>';

const SAVE_ICON =
  '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M8 2.25v7.5M5 7.25 8 10.25l3-3M2.75 12.75h10.5"/>' +
  '</svg>';

function parseTheme(value: string | null): PieceTheme | null {
  return value === 'light' || value === 'dark' ? value : null;
}

function readStoredTheme(): PieceTheme | null {
  try {
    return parseTheme(window.localStorage.getItem(THEME_STORAGE_KEY));
  } catch {
    return null;
  }
}

function writeStoredTheme(theme: PieceTheme): void {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Storage unavailable (private browsing / sandbox)
  }
}

export function createGalleryShell(
  root: HTMLElement,
  pieces: readonly PieceDefinition[],
): GalleryShell {
  if (pieces.length === 0) {
    throw new Error('Gallery requires at least one piece.');
  }

  root.innerHTML = '';

  const strip = document.createElement('header');
  strip.className = 'strip';
  strip.id = 'gallery-strip';

  const identity = document.createElement('div');
  identity.className = 'strip-identity';

  // Accessible page heading updated to active piece title (said once visually via switcher)
  const srHeading = document.createElement('h1');
  srHeading.className = 'sr-only';
  srHeading.id = 'piece-title';

  const switcher = document.createElement('nav');
  switcher.className = 'strip-switcher';
  switcher.setAttribute('aria-label', 'Pieces');

  const navButtons = new Map<string, HTMLButtonElement>();
  for (const piece of pieces) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'strip-tab';
    btn.id = `piece-tab-${piece.id}`;
    btn.textContent = piece.title;
    btn.addEventListener('click', () => {
      selectPiece(piece.id, true);
    });
    navButtons.set(piece.id, btn);
    switcher.appendChild(btn);
  }

  const hintEl = document.createElement('p');
  hintEl.className = 'strip-hint';
  hintEl.id = 'piece-hint';

  identity.append(srHeading, switcher, hintEl);

  const actions = document.createElement('div');
  actions.className = 'strip-actions';

  const saveButton = document.createElement('button');
  saveButton.type = 'button';
  saveButton.className = 'strip-button strip-button--icon';
  saveButton.id = 'piece-save';
  saveButton.innerHTML = SAVE_ICON;
  saveButton.setAttribute('aria-label', 'Save image');
  saveButton.title = 'Save image (S)';

  const themeButton = document.createElement('button');
  themeButton.type = 'button';
  themeButton.className = 'strip-button strip-button--icon';
  themeButton.id = 'theme-toggle';

  const resetButton = document.createElement('button');
  resetButton.type = 'button';
  resetButton.className = 'strip-button';
  resetButton.id = 'piece-reset';
  resetButton.textContent = 'Reset';

  actions.append(saveButton, themeButton, resetButton);
  strip.append(identity, actions);

  const stage = document.createElement('main');
  stage.className = 'stage';
  stage.id = 'stage';

  const liveRegion = document.createElement('div');
  liveRegion.className = 'sr-only';
  liveRegion.setAttribute('role', 'status');
  liveRegion.setAttribute('aria-live', 'polite');
  liveRegion.setAttribute('aria-atomic', 'true');

  root.append(strip, stage, liveRegion);

  const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  let currentPiece: PieceDefinition | null = null;
  let currentHandle: PieceHandle | null = null;
  let announceTimer = 0;

  const urlTheme = parseTheme(new URLSearchParams(window.location.search).get('theme'));
  let userTheme: PieceTheme | null = urlTheme ?? readStoredTheme();
  let activeTheme: PieceTheme = userTheme ?? pieces[0].theme;

  function announce(message: string): void {
    window.clearTimeout(announceTimer);
    liveRegion.textContent = '';
    announceTimer = window.setTimeout(() => {
      liveRegion.textContent = message;
    }, 20);
  }

  function getTopInset(): number {
    const h = strip.getBoundingClientRect().height;
    return Math.max(48, Math.ceil(h));
  }

  function syncThemeButton(theme: PieceTheme): void {
    const isLight = theme === 'light';
    const label = isLight ? 'Switch to dark mode' : 'Switch to light mode';
    themeButton.innerHTML = isLight ? MOON_ICON : SUN_ICON;
    themeButton.setAttribute('aria-label', label);
    themeButton.setAttribute('aria-pressed', String(isLight));
    themeButton.title = label;
  }

  function applyTheme(theme: PieceTheme, persist = false, shouldAnnounce = false): void {
    activeTheme = theme;
    if (persist) {
      userTheme = theme;
      writeStoredTheme(theme);
    }
    document.documentElement.dataset.theme = theme;
    syncThemeButton(theme);
    currentHandle?.onThemeChange?.(theme);
    if (shouldAnnounce) {
      announce(theme === 'light' ? 'Light mode' : 'Dark mode');
    }
  }

  function saveCurrentImage(): void {
    let exported = currentHandle?.exportImage?.() ?? null;
    if (!exported) {
      const canvas = stage.querySelector<HTMLCanvasElement>('canvas.stage-canvas');
      if (canvas) {
        try {
          exported = {
            dataUrl: canvas.toDataURL('image/png'),
            filename: `gen-${currentPiece?.id ?? 'piece'}.png`,
          };
        } catch {
          exported = null;
        }
      }
    }
    if (!exported) {
      announce('Unable to save image');
      return;
    }

    const link = document.createElement('a');
    link.href = exported.dataUrl;
    link.download = exported.filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    announce(`Saved ${exported.filename}`);
  }

  function triggerReset(): void {
    currentHandle?.reset();
    const verb = currentPiece?.resetLabel ?? 'Reset';
    announce(`${verb} ${currentPiece?.title ?? 'piece'}`);
  }

  saveButton.addEventListener('click', saveCurrentImage);

  themeButton.addEventListener('click', () => {
    applyTheme(activeTheme === 'light' ? 'dark' : 'light', true, true);
  });

  resetButton.addEventListener('click', triggerReset);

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
    activeTheme = userTheme ?? next.theme;
    document.documentElement.dataset.theme = activeTheme;
    document.documentElement.dataset.piece = next.id;
    document.title = `${next.title} — gen`;
    syncThemeButton(activeTheme);

    srHeading.textContent = next.title;
    hintEl.textContent = next.hint;
    const actionLabel = next.resetLabel ?? 'Reset';
    resetButton.textContent = actionLabel;
    resetButton.title = `${actionLabel} (R)`;

    for (const [pieceId, btn] of navButtons.entries()) {
      if (pieceId === next.id) {
        btn.setAttribute('aria-current', 'page');
      } else {
        btn.removeAttribute('aria-current');
      }
    }

    if (pushUrl) {
      const url = new URL(window.location.href);
      url.searchParams.set('piece', next.id);
      window.history.pushState({ piece: next.id }, '', url);
    }

    currentHandle = next.mount({
      stage,
      getTopInset,
      announce,
      prefersReducedMotion: () => reducedMotionQuery.matches,
    });
  }

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) {
      return;
    }
    const target = event.target as HTMLElement | null;
    const isInput =
      target?.tagName === 'INPUT' ||
      target?.tagName === 'SELECT' ||
      target?.tagName === 'TEXTAREA';
    const isButton = target?.tagName === 'BUTTON';

    if ((event.key === 'r' || event.key === 'R') && !isInput) {
      event.preventDefault();
      triggerReset();
      return;
    }

    if (event.key === ' ' && !isInput && !isButton && currentPiece?.resetLabel === 'New') {
      event.preventDefault();
      triggerReset();
      return;
    }

    if ((event.key === 's' || event.key === 'S') && !isInput) {
      event.preventDefault();
      saveCurrentImage();
      return;
    }

    if ((event.key === 't' || event.key === 'T') && !isInput) {
      event.preventDefault();
      applyTheme(activeTheme === 'light' ? 'dark' : 'light', true, true);
      return;
    }

    if (pieces.length > 1 && (event.key === '[' || event.key === ']')) {
      event.preventDefault();
      const idx = pieces.findIndex((p) => p.id === currentPiece?.id);
      const delta = event.key === ']' ? 1 : -1;
      const nextIdx = (idx + delta + pieces.length) % pieces.length;
      selectPiece(pieces[nextIdx].id, true);
      announce(pieces[nextIdx].title);
    }
  };
  window.addEventListener('keydown', onKeyDown);

  const onPopState = (): void => {
    const popTheme = parseTheme(new URLSearchParams(window.location.search).get('theme'));
    if (popTheme) {
      userTheme = popTheme;
    }
    selectPiece(resolvePieceFromUrl().id, false);
  };
  window.addEventListener('popstate', onPopState);

  selectPiece(resolvePieceFromUrl().id, false);

  return {
    selectPiece: (id: string) => selectPiece(id, true),
    setTheme: (theme: PieceTheme) => applyTheme(theme, true, false),
    destroy: () => {
      window.clearTimeout(announceTimer);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('popstate', onPopState);
      currentHandle?.destroy();
      root.innerHTML = '';
    },
  };
}
