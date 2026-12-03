import type { PieceDefinition } from '../gallery/types.ts';
import { accordionPiece } from './accordion/index.ts';
import { cleavePiece } from './cleave/index.ts';
import { strataPiece } from './strata/index.ts';

export const pieces: readonly PieceDefinition[] = [
  cleavePiece,
  accordionPiece,
  strataPiece,
];
