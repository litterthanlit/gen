export type PieceTheme = 'dark' | 'light';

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
  hint: string;
  theme: PieceTheme;
  mount(context: PieceMountContext): PieceHandle;
}
