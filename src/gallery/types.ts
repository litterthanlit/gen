export type PieceTheme = 'dark' | 'light';

export interface PieceMountContext {
  stage: HTMLElement;
  getTopInset(): number;
  announce(message: string): void;
  isPaused(): boolean;
  prefersReducedMotion(): boolean;
}

export interface PieceHandle {
  setPaused(paused: boolean): void;
  reset(): void;
  destroy(): void;
}

export interface PieceDefinition {
  id: string;
  title: string;
  hint: string;
  theme: PieceTheme;
  mount(context: PieceMountContext): PieceHandle;
}
