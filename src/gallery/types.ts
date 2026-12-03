export type PieceTheme = 'dark' | 'light';

export interface PiecePreviewOptions {
  width: number;
  height: number;
  theme: PieceTheme;
  /** Normalized pointer coordinates in [0, 1]; (0.5, 0.5) at rest */
  hoverX: number;
  hoverY: number;
  /** Smoothly interpolated hover intensity in [0, 1] */
  hoverAmount: number;
  /** Elapsed hover time in seconds (0 at rest or reduced motion) */
  time: number;
}

export interface PieceMountContext {
  stage: HTMLElement;
  getTopInset(): number;
  announce(message: string): void;
  prefersReducedMotion(): boolean;
}

export interface PieceHandle {
  reset(): void;
  onThemeChange?(theme: PieceTheme): void;
  destroy(): void;
}

export interface PieceDefinition {
  id: string;
  title: string;
  year: string;
  medium: string;
  hint: string;
  theme: PieceTheme;
  mount(context: PieceMountContext): PieceHandle;
  renderPreview(ctx: CanvasRenderingContext2D, options: PiecePreviewOptions): void;
}
