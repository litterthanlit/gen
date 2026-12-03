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
  let userTheme: PieceTheme | null = urlTheme ?? readStoredTheme();
  let activePieceTheme: PieceTheme = userTheme ?? pieces[0].theme;

  let currentView: 'index' | 'piece' | null = null;
  let currentPiece: PieceDefinition | null = null;
  let currentHandle: PieceHandle | null = null;
  let activeThemeButton: HTMLButtonElement | null = null;
  let indexCleanup: (() => void) | null = null;
  let lastPreviewedIndex = 0;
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
    indexCleanup?.();
    indexCleanup = null;
    activeThemeButton = null;
    root.innerHTML = '';
  }

  function applyPieceTheme(theme: PieceTheme, persist = false, shouldAnnounce = false): void {
    activePieceTheme = theme;
    if (persist) {
      userTheme = theme;
      writeStoredTheme(theme);
    }
    if (currentView === 'piece') {
      document.documentElement.dataset.theme = theme;
      syncThemeButtonEl(activeThemeButton, theme);
      currentHandle?.onThemeChange?.(theme);
    }
    if (shouldAnnounce) {
      announce(theme === 'light' ? 'Light mode' : 'Dark mode');
    }
  }

  function togglePieceTheme(): void {
    applyPieceTheme(activePieceTheme === 'light' ? 'dark' : 'light', true, true);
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

  function renderIndex(pushUrl = false): void {
    if (currentView === 'index') return;
    clearCurrentView();

    currentView = 'index';
    // Index always lives in litt.design's pure light world
    document.documentElement.dataset.view = 'index';
    document.documentElement.dataset.theme = 'light';
    delete document.documentElement.dataset.piece;
    document.title = 'gen';

    if (pushUrl) {
      window.history.pushState({ view: 'index' }, '', buildUrl('/'));
    }

    const page = document.createElement('div');
    page.className = 'gallery-index';

    const header = document.createElement('header');
    header.className = 'index-header';

    const wordmark = document.createElement('h1');
    wordmark.className = 'index-wordmark';
    wordmark.textContent = 'gen';

    const extLink = document.createElement('a');
    extLink.className = 'index-ext-link';
    extLink.href = 'https://www.litt.design/';
    extLink.target = '_blank';
    extLink.rel = 'noopener noreferrer';
    extLink.textContent = 'litt.design ↗';

    header.append(wordmark, extLink);

    const main = document.createElement('main');
    main.className = 'index-main';

    const rowShell = document.createElement('section');
    rowShell.className = 'index-row-shell';
    rowShell.setAttribute('aria-labelledby', 'works-heading');

    const eyebrow = document.createElement('h2');
    eyebrow.className = 'index-eyebrow';
    eyebrow.id = 'works-heading';
    eyebrow.textContent = 'Index';

    const workspace = document.createElement('div');
    workspace.className = 'index-workspace';

    const list = document.createElement('ul');
    list.className = 'index-list';

    const previewLink = document.createElement('a');
    previewLink.className = 'index-preview-link';
    previewLink.id = 'index-preview-stage';

    const previewInner = document.createElement('div');
    previewInner.className = 'index-preview-inner';

    const previewCanvas = document.createElement('canvas');
    previewCanvas.className = 'piece-preview-canvas';
    previewCanvas.setAttribute('aria-hidden', 'true');
    previewInner.appendChild(previewCanvas);
    previewLink.appendChild(previewInner);

    let activeIdx = Math.max(0, Math.min(pieces.length - 1, lastPreviewedIndex));
    const rowLinks: HTMLAnchorElement[] = [];

    const ctx = previewCanvas.getContext('2d');
    let cssW = 400;
    let cssH = 250;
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

    function syncCanvasSize(): void {
      const rect = previewInner.getBoundingClientRect();
      cssW = Math.max(160, Math.round(rect.width || 400));
      cssH = Math.max(100, Math.round(rect.height || 250));
      const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
      previewCanvas.width = Math.max(1, Math.round(cssW * dpr));
      previewCanvas.height = Math.max(1, Math.round(cssH * dpr));
    }

    function drawPreview(): void {
      if (!ctx) return;
      const piece = pieces[activeIdx];
      const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      // Render each preview in its native resting theme (or light) so it matches what you open
      const previewTheme: PieceTheme = userTheme ?? piece.theme;
      const prevAttr = document.documentElement.dataset.theme;
      if (previewTheme !== prevAttr) {
        document.documentElement.dataset.theme = previewTheme;
      }
      piece.renderPreview(ctx, {
        width: cssW,
        height: cssH,
        theme: previewTheme,
        hoverX,
        hoverY,
        hoverAmount: reducedMotionQuery.matches ? 0 : hoverAmount,
        time: reducedMotionQuery.matches ? 0 : time,
      });
      if (previewTheme !== prevAttr) {
        document.documentElement.dataset.theme = 'light';
      }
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

      drawPreview();

      const settled =
        hoverTarget === 0 &&
        hoverAmount < 0.005 &&
        Math.abs(hoverX - 0.5) < 0.005 &&
        Math.abs(hoverY - 0.5) < 0.005;

      if (settled) {
        hoverAmount = 0;
        hoverX = 0.5;
        hoverY = 0.5;
        drawPreview();
        running = false;
      } else {
        rafId = window.requestAnimationFrame(tick);
      }
    }

    function setActivePiece(idx: number): void {
      activeIdx = Math.max(0, Math.min(pieces.length - 1, idx));
      lastPreviewedIndex = activeIdx;
      const piece = pieces[activeIdx];
      previewLink.href = buildUrl(`/${piece.id}`);
      previewLink.setAttribute('aria-label', `Open ${piece.title}`);
      rowLinks.forEach((link, i) => {
        link.dataset.active = String(i === activeIdx);
      });
      drawPreview();
    }

    previewLink.addEventListener('click', (event: MouseEvent) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
        return;
      }
      event.preventDefault();
      selectPiece(pieces[activeIdx].id, true);
    });

    const updatePointer = (event: PointerEvent): void => {
      const rect = previewInner.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      targetX = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
      targetY = Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height));
    };

    const onStageEnter = (event: PointerEvent): void => {
      if (event.pointerType === 'touch') return;
      hoverTarget = 1;
      updatePointer(event);
      ensureTick();
    };
    const onStageMove = (event: PointerEvent): void => {
      if (event.pointerType === 'touch') return;
      hoverTarget = 1;
      updatePointer(event);
      ensureTick();
    };
    const onStageLeave = (): void => {
      hoverTarget = 0;
      targetX = 0.5;
      targetY = 0.5;
      ensureTick();
    };

    previewLink.addEventListener('pointerenter', onStageEnter);
    previewLink.addEventListener('pointermove', onStageMove);
    previewLink.addEventListener('pointerleave', onStageLeave);

    pieces.forEach((piece, i) => {
      const li = document.createElement('li');
      li.className = 'index-list-item';

      const link = document.createElement('a');
      link.className = 'index-item-link';
      link.href = buildUrl(`/${piece.id}`);
      link.dataset.pieceId = piece.id;

      const titleEl = document.createElement('span');
      titleEl.className = 'index-item-title';
      titleEl.textContent = piece.title;

      const yearEl = document.createElement('span');
      yearEl.className = 'index-item-year';
      yearEl.textContent = piece.year;

      link.append(titleEl, yearEl);

      link.addEventListener('pointerenter', () => setActivePiece(i));
      link.addEventListener('focus', () => setActivePiece(i));
      link.addEventListener('click', (event: MouseEvent) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
          return;
        }
        event.preventDefault();
        selectPiece(piece.id, true);
      });

      rowLinks.push(link);
      li.appendChild(link);
      list.appendChild(li);
    });

    workspace.append(list, previewLink);
    rowShell.append(eyebrow, workspace);
    main.appendChild(rowShell);
    page.append(header, main);
    root.append(page, liveRegion);

    const observer = new ResizeObserver(() => {
      syncCanvasSize();
      drawPreview();
    });
    observer.observe(previewInner);

    syncCanvasSize();
    setActivePiece(activeIdx);

    indexCleanup = () => {
      window.cancelAnimationFrame(rafId);
      observer.disconnect();
      previewLink.removeEventListener('pointerenter', onStageEnter);
      previewLink.removeEventListener('pointermove', onStageMove);
      previewLink.removeEventListener('pointerleave', onStageLeave);
    };

    window.scrollTo({ top: 0, behavior: 'auto' });
  }

  function selectPiece(id: string, pushUrl = false): void {
    const idx = pieces.findIndex((p) => p.id === id);
    const next = idx >= 0 ? pieces[idx] : pieces[0];
    if (idx >= 0) {
      lastPreviewedIndex = idx;
    }
    if (currentView === 'piece' && currentPiece?.id === next.id && currentHandle) {
      return;
    }

    clearCurrentView();

    currentView = 'piece';
    currentPiece = next;
    activePieceTheme = userTheme ?? next.theme;
    document.documentElement.dataset.view = 'piece';
    document.documentElement.dataset.theme = activePieceTheme;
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

    const themeButton = document.createElement('button');
    themeButton.type = 'button';
    themeButton.className = 'strip-button strip-button--icon';
    themeButton.id = 'theme-toggle';
    themeButton.addEventListener('click', togglePieceTheme);
    activeThemeButton = themeButton;
    syncThemeButtonEl(themeButton, activePieceTheme);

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

    if (currentView !== 'piece') return;

    if (event.key === 'Escape') {
      event.preventDefault();
      renderIndex(true);
      announce('Returned to index');
      return;
    }

    if (event.key === 't' || event.key === 'T') {
      event.preventDefault();
      togglePieceTheme();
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
      userTheme = popTheme;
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
    setTheme: (theme: PieceTheme) => applyPieceTheme(theme, true, false),
    destroy: () => {
      window.clearTimeout(announceTimer);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('popstate', onPopState);
      clearCurrentView();
    },
  };
}
