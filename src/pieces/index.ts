import type { PieceDefinition } from '../gallery/types.ts';
import { accordionPiece } from './accordion/index.ts';
import { cleavePiece } from './cleave/index.ts';
import { fusePiece } from './fuse/index.ts';

export const pieces: readonly PieceDefinition[] = [
  cleavePiece,
  accordionPiece,
  fusePiece,
];
