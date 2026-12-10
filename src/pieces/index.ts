import type { PieceDefinition } from '../gallery/types.ts';
import { accordionPiece } from './accordion/index.ts';
import { cleavePiece } from './cleave/index.ts';
import { driftPiece } from './drift/index.ts';
import { orderPiece } from './order/index.ts';
import { phasePiece } from './phase/index.ts';

export const pieces: readonly PieceDefinition[] = [
  driftPiece,
  orderPiece,
  phasePiece,
  cleavePiece,
  accordionPiece,
];
