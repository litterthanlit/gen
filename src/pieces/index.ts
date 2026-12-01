import type { PieceDefinition } from '../gallery/types.ts';
import { undertowPiece } from './undertow/index.ts';

export const pieces: readonly PieceDefinition[] = [undertowPiece];
