import type { TicTacToeState } from '../games/tic-tac-toe/tic-tac-toe.engine.js';

export type GameType = 'tic-tac-toe';
export type GameSessionStatus = | 'pending' | 'active' | 'finished' | 'cancelled' | 'expired';
export type GameSessionVisibility = 'private' | 'public';
export type GameSessionRematchStatus = | 'pending' | 'accepted' | 'declined' | 'expired';

export interface GameSessionParticipant { uid: string; role: 'host' | 'guest'; joinedAt: string | null; }
export interface GameSessionInvitation { invitedUid: string | null; invitedAt: string; respondedAt: string | null; }
export interface RequestRematchResult { session: GameSession; }
export interface RespondRematchResult { session: GameSession; rematchSession: GameSession | null; }

export interface GameSession {
  id: string;
  gameType: GameType;
  status: GameSessionStatus;
  visibility: GameSessionVisibility;
  hostUid: string;
  guestUid: string | null;
  participants: GameSessionParticipant[];
  invitation: GameSessionInvitation | null;
  gameState: TicTacToeState | null;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  expiresAt: string | null;
  rematch: GameSessionRematch | null;
}

export interface GameSessionRematch {
  status: GameSessionRematchStatus;
  requestedByUid: string;
  targetUid: string;
  createdAt: string;
  expiresAt: string;
  respondedAt: string | null;
  newSessionId: string | null;
}

export interface CreateGameSessionInput { gameType: GameType; visibility: GameSessionVisibility; invitedUid?: string; }
export interface JoinGameSessionInput { sessionId: string; }
export interface MakeGameMoveInput { sessionId: string; position: number; }
export interface GameSessionResponse { success: boolean; session: GameSession; }
export interface GameSessionListResponse { success: boolean; sessions: GameSession[]; }
export interface GameSessionErrorResponse { success: false; code: string; message: string; }
