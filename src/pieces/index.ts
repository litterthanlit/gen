import type { PieceDefinition } from '../gallery/types.ts';
import { accordionPiece } from './accordion/index.ts';
import { burlPiece } from './burl/index.ts';
import { cleavePiece } from './cleave/index.ts';
import { phasePiece } from './phase/index.ts';
import { tidePiece } from './tide/index.ts';

export const pieces: readonly PieceDefinition[] = [
  phasePiece,
  tidePiece,
  cleavePiece,
  accordionPiece,
  burlPiece,
];
