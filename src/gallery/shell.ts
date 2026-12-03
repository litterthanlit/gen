import type { PieceDefinition, PieceHandle, PieceTheme } from './types.ts';

export interface GalleryShell {
  openIndex(): void;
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

const BACK_ICON =
  '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M10.25 3.75 6 8l4.25 4.25"/>' +
  '</svg>';

interface PreviewController {
  redraw(): void;
  destroy(): void;
}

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

function createThemeButton(onToggle: () => void): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'strip-button strip-button--icon';
  btn.id = 'theme-toggle';
  btn.addEventListener('click', onToggle);
  return btn;
}

function syncThemeButtonEl(btn: HTMLButtonElement | null, theme: PieceTheme): void {
  if (!btn) return;
  const isLight = theme === 'light';
  const label = isLight ? 'Switch to dark mode' : 'Switch to light mode';
  btn.innerHTML = isLight ? MOON_ICON : SUN_ICON;
  btn.setAttribute('aria-label', label);
  btn.setAttribute('aria-pressed', String(isLight));
  btn.title = label;
}

export function createGalleryShell(
  root: HTMLElement,
  pieces: readonly PieceDefinition[],
): GalleryShell {
  if (pieces.length === 0) {
    throw new Error('Gallery requires at least one piece.');
  }

  const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  const urlTheme = parseTheme(new URLSearchParams(window.location.search).get('theme'));
  let activeTheme: PieceTheme = urlTheme ?? readStoredTheme() ?? 'light';

  let currentView: 'index' | 'piece' | null = null;
  let currentPiece: PieceDefinition | null = null;
  let currentHandle: PieceHandle | null = null;
  let activeThemeButton: HTMLButtonElement | null = null;
  let previewControllers: PreviewController[] = [];
  let announceTimer = 0;

  const liveRegion = document.createElement('div');
  liveRegion.className = 'sr-only';
  liveRegion.setAttribute('role', 'status');
  liveRegion.setAttribute('aria-live', 'polite');
  liveRegion.setAttribute('aria-atomic', 'true');

  function announce(message: string): void {
    window.clearTimeout(announceTimer);
    liveRegion.textContent = '';
    announceTimer = window.setTimeout(() => {
      liveRegion.textContent = message;
    }, 20);
  }

  function clearCurrentView(): void {
    currentHandle?.destroy();
    currentHandle = null;
    currentPiece = null;
    for (const ctrl of previewControllers) {
      ctrl.destroy();
    }
    previewControllers = [];
    activeThemeButton = null;
    root.innerHTML = '';
  }

  function applyTheme(theme: PieceTheme, persist = false, shouldAnnounce = false): void {
    activeTheme = theme;
    if (persist) {
      writeStoredTheme(theme);
    }
    document.documentElement.dataset.theme = theme;
    syncThemeButtonEl(activeThemeButton, theme);
    currentHandle?.onThemeChange?.(theme);
    for (const ctrl of previewControllers) {
      ctrl.redraw();
    }
    if (shouldAnnounce) {
      announce(theme === 'light' ? 'Light mode' : 'Dark mode');
    }
  }

  function toggleTheme(): void {
    applyTheme(activeTheme === 'light' ? 'dark' : 'light', true, true);
  }

  function buildUrl(pathname: string): string {
    const url = new URL(window.location.href);
    url.pathname = pathname;
    url.searchParams.delete('piece');
    url.hash = '';
    return `${url.pathname}${url.search}`;
  }

  function resolveRouteFromUrl(): PieceDefinition | null {
    const params = new URLSearchParams(window.location.search);
    const queryId = params.get('piece');
    if (queryId) {
      const match = pieces.find((p) => p.id === queryId);
      if (match) return match;
    }

    const hashId = window.location.hash.replace(/^#\/?/, '');
    if (hashId) {
      const match = pieces.find((p) => p.id === hashId);
      if (match) return match;
    }

    const pathSlug = window.location.pathname.replace(/^\/+|\/+$/g, '');
    if (pathSlug) {
      const match = pieces.find((p) => p.id === pathSlug);
      if (match) return match;
    }

    return null;
  }

  function mountPreview(
    card: HTMLElement,
    frame: HTMLElement,
    canvas: HTMLCanvasElement,
    piece: PieceDefinition,
  ): PreviewController {
    const ctx = canvas.getContext('2d');
    let hoverTarget = 0;
    let hoverAmount = 0;
    let hoverX = 0.5;
    let hoverY = 0.5;
    let targetX = 0.5;
    let targetY = 0.5;
    let time = 0;
    let rafId = 0;
    let running = false;
    let lastTime = performance.now();
    let cssW = 320;
    let cssH = 240;

    function syncSize(): void {
      const rect = frame.getBoundingClientRect();
      cssW = Math.max(120, Math.round(rect.width || 320));
      cssH = Math.max(90, Math.round(rect.height || 240));
      const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
      canvas.width = Math.max(1, Math.round(cssW * dpr));
      canvas.height = Math.max(1, Math.round(cssH * dpr));
      if (ctx) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
    }

    function draw(): void {
      if (!ctx) return;
      const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      piece.renderPreview(ctx, {
        width: cssW,
        height: cssH,
        theme: activeTheme,
        hoverX,
        hoverY,
        hoverAmount: reducedMotionQuery.matches ? 0 : hoverAmount,
        time: reducedMotionQuery.matches ? 0 : time,
      });
    }

    function ensureTick(): void {
      if (running || reducedMotionQuery.matches) return;
      running = true;
      lastTime = performance.now();
      rafId = window.requestAnimationFrame(tick);
    }

    function tick(now: number): void {
      const dt = Math.max(0, Math.min(0.05, (now - lastTime) / 1000));
      lastTime = now;

      const rate = 1 - Math.exp(-dt * 9);
      hoverAmount += (hoverTarget - hoverAmount) * rate;
      hoverX += (targetX - hoverX) * rate;
      hoverY += (targetY - hoverY) * rate;
      if (hoverTarget > 0) {
        time += dt;
      }

      draw();

      const settled =
        hoverTarget === 0 &&
        hoverAmount < 0.005 &&
        Math.abs(hoverX - 0.5) < 0.005 &&
        Math.abs(hoverY - 0.5) < 0.005;

      if (settled) {
        hoverAmount = 0;
        hoverX = 0.5;
        hoverY = 0.5;
        draw();
        running = false;
      } else {
        rafId = window.requestAnimationFrame(tick);
      }
    }

    function updatePointer(event: PointerEvent): void {
      const rect = frame.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      targetX = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
      targetY = Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height));
    }

    const onEnter = (event: PointerEvent): void => {
      if (event.pointerType === 'touch') return;
      hoverTarget = 1;
      updatePointer(event);
      ensureTick();
    };

    const onMove = (event: PointerEvent): void => {
      if (event.pointerType === 'touch') return;
      hoverTarget = 1;
      updatePointer(event);
      ensureTick();
    };

    const onLeave = (): void => {
      hoverTarget = 0;
      targetX = 0.5;
      targetY = 0.5;
      ensureTick();
    };

    card.addEventListener('pointerenter', onEnter);
    card.addEventListener('pointermove', onMove);
    card.addEventListener('pointerleave', onLeave);

    const observer = new ResizeObserver(() => {
      syncSize();
      draw();
    });
    observer.observe(frame);

    syncSize();
    draw();

    return {
      redraw() {
        draw();
      },
      destroy() {
        window.cancelAnimationFrame(rafId);
        observer.disconnect();
        card.removeEventListener('pointerenter', onEnter);
        card.removeEventListener('pointermove', onMove);
        card.removeEventListener('pointerleave', onLeave);
      },
    };
  }

  function renderIndex(pushUrl = false): void {
    if (currentView === 'index') return;
    clearCurrentView();

    currentView = 'index';
    document.documentElement.dataset.view = 'index';
    document.documentElement.dataset.theme = activeTheme;
    delete document.documentElement.dataset.piece;
    document.title = 'gen — Interactive studies';

    if (pushUrl) {
      window.history.pushState({ view: 'index' }, '', buildUrl('/'));
    }

    const page = document.createElement('div');
    page.className = 'gallery-index';

    const header = document.createElement('header');
    header.className = 'index-header';

    const brand = document.createElement('div');
    brand.className = 'index-brand';

    const wordmark = document.createElement('h1');
    wordmark.className = 'index-wordmark';
    wordmark.textContent = 'gen';

    const subtitle = document.createElement('p');
    subtitle.className = 'index-subtitle';
    subtitle.textContent = 'Interactive studies';

    brand.append(wordmark, subtitle);

    const themeButton = createThemeButton(toggleTheme);
    activeThemeButton = themeButton;
    syncThemeButtonEl(themeButton, activeTheme);

    header.append(brand, themeButton);

    const main = document.createElement('main');
    main.className = 'index-main';

    const grid = document.createElement('ul');
    grid.className = 'piece-grid';
    grid.setAttribute('aria-label', 'Interactive works');

    const pendingPreviews: Array<{
      card: HTMLElement;
      frame: HTMLElement;
      canvas: HTMLCanvasElement;
      piece: PieceDefinition;
    }> = [];

    for (const piece of pieces) {
      const item = document.createElement('li');

      const card = document.createElement('a');
      card.className = 'piece-card';
      card.href = buildUrl(`/${piece.id}`);
      card.dataset.pieceId = piece.id;
      card.addEventListener('click', (event: MouseEvent) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
          return;
        }
        event.preventDefault();
        selectPiece(piece.id, true);
      });

      const frame = document.createElement('div');
      frame.className = 'piece-frame';

      const canvas = document.createElement('canvas');
      canvas.className = 'piece-preview-canvas';
      canvas.setAttribute('aria-hidden', 'true');
      frame.appendChild(canvas);

      const meta = document.createElement('div');
      meta.className = 'piece-meta';

      const row = document.createElement('div');
      row.className = 'piece-meta-row';

      const titleEl = document.createElement('span');
      titleEl.className = 'piece-title';
      titleEl.textContent = piece.title;

      const yearEl = document.createElement('span');
      yearEl.className = 'piece-year';
      yearEl.textContent = piece.year;

      row.append(titleEl, yearEl);

      const mediumEl = document.createElement('p');
      mediumEl.className = 'piece-medium';
      mediumEl.textContent = piece.medium;

      meta.append(row, mediumEl);
      card.append(frame, meta);
      item.appendChild(card);
      grid.appendChild(item);

      pendingPreviews.push({ card, frame, canvas, piece });
    }

    main.appendChild(grid);
    page.append(header, main);
    root.append(page, liveRegion);

    // Mount live canvas previews after DOM attachment so initial bounds are real
    for (const entry of pendingPreviews) {
      previewControllers.push(mountPreview(entry.card, entry.frame, entry.canvas, entry.piece));
    }

    window.scrollTo({ top: 0, behavior: 'auto' });
  }

  function selectPiece(id: string, pushUrl = false): void {
    const next = pieces.find((p) => p.id === id) ?? pieces[0];
    if (currentView === 'piece' && currentPiece?.id === next.id && currentHandle) {
      return;
    }

    clearCurrentView();

    currentView = 'piece';
    currentPiece = next;
    document.documentElement.dataset.view = 'piece';
    document.documentElement.dataset.theme = activeTheme;
    document.documentElement.dataset.piece = next.id;
    document.title = `${next.title} — gen`;

    if (pushUrl) {
      window.history.pushState({ view: 'piece', piece: next.id }, '', buildUrl(`/${next.id}`));
    }

    const strip = document.createElement('header');
    strip.className = 'strip';
    strip.id = 'gallery-strip';

    const identity = document.createElement('div');
    identity.className = 'strip-identity';

    const crumb = document.createElement('div');
    crumb.className = 'strip-crumb';

    const backLink = document.createElement('a');
    backLink.className = 'strip-back';
    backLink.id = 'piece-back';
    backLink.href = buildUrl('/');
    backLink.setAttribute('aria-label', 'Back to index');
    backLink.innerHTML = `${BACK_ICON}<span>Index</span>`;
    backLink.addEventListener('click', (event: MouseEvent) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
        return;
      }
      event.preventDefault();
      renderIndex(true);
    });

    const titleEl = document.createElement('h1');
    titleEl.className = 'strip-title';
    titleEl.id = 'piece-title';
    titleEl.textContent = next.title;

    crumb.append(backLink, titleEl);

    const hintEl = document.createElement('p');
    hintEl.className = 'strip-hint';
    hintEl.id = 'piece-hint';
    hintEl.textContent = next.hint;

    identity.append(crumb, hintEl);

    const actions = document.createElement('div');
    actions.className = 'strip-actions';

    const themeButton = createThemeButton(toggleTheme);
    activeThemeButton = themeButton;
    syncThemeButtonEl(themeButton, activeTheme);

    const resetButton = document.createElement('button');
    resetButton.type = 'button';
    resetButton.className = 'strip-button';
    resetButton.id = 'piece-reset';
    resetButton.textContent = 'Reset';
    resetButton.addEventListener('click', () => {
      currentHandle?.reset();
      announce(`Reset ${currentPiece?.title ?? 'piece'}`);
    });

    actions.append(themeButton, resetButton);
    strip.append(identity, actions);

    const stage = document.createElement('main');
    stage.className = 'stage';
    stage.id = 'stage';

    root.append(strip, stage, liveRegion);

    const getTopInset = (): number => {
      const h = strip.getBoundingClientRect().height;
      return Math.max(48, Math.ceil(h));
    };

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
    if (isInput) return;

    if (event.key === 't' || event.key === 'T') {
      event.preventDefault();
      toggleTheme();
      return;
    }

    if (currentView !== 'piece') return;

    if (event.key === 'Escape') {
      event.preventDefault();
      renderIndex(true);
      announce('Returned to index');
      return;
    }

    if (event.key === 'r' || event.key === 'R') {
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
      announce(pieces[nextIdx].title);
    }
  };
  window.addEventListener('keydown', onKeyDown);

  const onPopState = (): void => {
    const popTheme = parseTheme(new URLSearchParams(window.location.search).get('theme'));
    if (popTheme) {
      activeTheme = popTheme;
    }
    const matched = resolveRouteFromUrl();
    if (matched) {
      selectPiece(matched.id, false);
    } else {
      renderIndex(false);
    }
  };
  window.addEventListener('popstate', onPopState);

  const initialPiece = resolveRouteFromUrl();
  if (initialPiece) {
    selectPiece(initialPiece.id, false);
  } else {
    renderIndex(false);
  }

  return {
    openIndex: () => renderIndex(true),
    selectPiece: (id: string) => selectPiece(id, true),
    setTheme: (theme: PieceTheme) => applyTheme(theme, true, false),
    destroy: () => {
      window.clearTimeout(announceTimer);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('popstate', onPopState);
      clearCurrentView();
    },
  };
}
