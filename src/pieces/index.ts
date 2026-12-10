import type { PieceDefinition } from '../gallery/types.ts';
import { accordionPiece } from './accordion/index.ts';
import { cleavePiece } from './cleave/index.ts';
import { phasePiece } from './phase/index.ts';

export const pieces: readonly PieceDefinition[] = [phasePiece, cleavePiece, accordionPiece];
