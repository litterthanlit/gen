export type PieceTheme = 'dark' | 'light';

export interface PieceMountContext {
  stage: HTMLElement;
  getTopInset(): number;
  announce(message: string): void;
  prefersReducedMotion(): boolean;
}

export interface ExportedImage {
  dataUrl: string;
  filename: string;
}

export interface PieceHandle {
  reset(): void;
  onThemeChange?(theme: PieceTheme): void;
  exportImage?(): ExportedImage | null;
  destroy(): void;
}

export interface PieceDefinition {
  id: string;
  title: string;
  hint: string;
  theme: PieceTheme;
  resetLabel?: string;
  mount(context: PieceMountContext): PieceHandle;
}
