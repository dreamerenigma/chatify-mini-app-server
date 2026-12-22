import { randomUUID } from 'node:crypto';
import { firestore } from '../../config/firebase.js';
import type { DocumentData } from 'firebase-admin/firestore';
import { createTicTacToeState, makeTicTacToeMove } from '../games/tic-tac-toe/tic-tac-toe.engine.js';
import type { CreateGameSessionInput, GameSession, GameSessionParticipant, GameSessionRematch } from './sessions.types.js';

const SESSIONS_COLLECTION = 'miniAppInstances';
const INVITATION_TTL_MS = 5 * 60 * 1000;
const REMATCH_TTL_MS = 5 * 60 * 1000;

function toIsoString(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }

  if (value instanceof Date) {
    return value.toISOString();
  }

  if (typeof value === 'object' && value !== null && 'toDate' in value && typeof value.toDate === 'function') {
    return value.toDate().toISOString();
  }

  throw new Error('Invalid date value in game session.');
}

function toNullableIsoString(value: unknown): string | null {
  return value === null || value === undefined ? null : toIsoString(value);
}

function normalizeGameSession(data: DocumentData, id: string): GameSession {
  const invitation = data.invitation ? { ...data.invitation, invitedAt: toIsoString(data.invitation.invitedAt), respondedAt: toNullableIsoString(data.invitation.respondedAt)} : null;

  const participants: GameSessionParticipant[] = (data.participants ?? []).map((participant: GameSessionParticipant) => ({ 
    ...participant, joinedAt: toNullableIsoString(participant.joinedAt) 
  }));

  const rematch: GameSessionRematch | null = data.rematch
    ? {
        ...data.rematch,
        createdAt: toIsoString(data.rematch.createdAt),
        expiresAt: toIsoString(data.rematch.expiresAt),
        respondedAt: toNullableIsoString(data.rematch.respondedAt),
      }
    : null;

  return {
    ...data,
    id,
    invitation,
    participants,
    rematch,
    createdAt: toIsoString(data.createdAt),
    updatedAt: toIsoString(data.updatedAt),
    startedAt: toNullableIsoString(data.startedAt),
    finishedAt: toNullableIsoString(data.finishedAt),
    expiresAt: toNullableIsoString(data.expiresAt),
  } as GameSession;
}

export async function createGameSession(hostUid: string, input: CreateGameSessionInput): Promise<GameSession> {
  if (!hostUid.trim()) {
    throw new Error('Host UID is required.');
  }

  if (input.invitedUid && input.invitedUid === hostUid) {
    throw new Error('You cannot invite yourself.');
  }

  if (input.gameType === 'tic-tac-toe' && input.visibility === 'private' && !input.invitedUid) {
    throw new Error('An invited player is required for a private game.');
  }

  const sessionId = randomUUID();
  const now = new Date();
  const timestamp = now.toISOString();
  const invitationExpiresAt = new Date(now.getTime() + INVITATION_TTL_MS);
  const host: GameSessionParticipant = { uid: hostUid, role: 'host', joinedAt: timestamp };

  const session: GameSession = {
    id: sessionId,
    gameType: input.gameType,
    status: 'pending',
    visibility: input.visibility,
    hostUid,
    guestUid: null,
    participants: [host],
    invitation: input.invitedUid ? { invitedUid: input.invitedUid, invitedAt: timestamp, respondedAt: null } : null,
    gameState: null,
    createdAt: timestamp,
    updatedAt: timestamp,
    startedAt: null,
    finishedAt: null,
    expiresAt: invitationExpiresAt.toISOString(),
    rematch: null,
  };

  const sessionRef = firestore.collection(SESSIONS_COLLECTION).doc(sessionId);

  await sessionRef.create(session);

  return session;
}

export async function joinGameSession(sessionId: string, guestUid: string): Promise<GameSession> {
  if (!sessionId.trim()) {
    throw new Error('Session ID is required.');
  }

  if (!guestUid.trim()) {
    throw new Error('Guest UID is required.');
  }

  const sessionRef = firestore.collection(SESSIONS_COLLECTION).doc(sessionId);

  const result = await firestore.runTransaction<GameSession | null>(async (transaction) => {
    const snapshot = await transaction.get(sessionRef);

    if (!snapshot.exists) {
      throw new Error('Game session not found.');
    }

  const session = normalizeGameSession(snapshot.data()!, snapshot.id);

    if (session.status !== 'pending') {
      throw new Error('Game session is not available.');
    }

    if (session.gameType !== 'tic-tac-toe') {
      throw new Error('Unsupported game type.');
    }

    if (session.hostUid === guestUid) {
      throw new Error('Host cannot join their own game.');
    }

    if (session.guestUid !== null) {
      throw new Error('Game session already has a guest.');
    }

    if (session.invitation?.invitedUid && session.invitation.invitedUid !== guestUid) {
      throw new Error('You are not invited to this game.');
    }

    if (session.expiresAt && new Date(session.expiresAt).getTime() <= Date.now()) {
      transaction.update(sessionRef, { status: 'expired', updatedAt: new Date().toISOString() });

      return null;
    }

    const now = new Date().toISOString();
    const guest: GameSessionParticipant = { uid: guestUid,  role: 'guest', joinedAt: now };

    let gameState = null;

    if (session.gameType === 'tic-tac-toe') {
      gameState = createTicTacToeState(session.hostUid, guestUid);
    }

    const participants = [...session.participants, guest];
    const updatedInvitation = session.invitation ? { ...session.invitation, respondedAt: now } : null;

    transaction.update(sessionRef, {
      status: 'active',
      guestUid,
      participants,
      gameState,
      startedAt: now,
      updatedAt: now,
      invitation: updatedInvitation,
    });

    const updatedSession: GameSession = {
      ...session,
      status: 'active',
      guestUid,
      participants,
      gameState,
      startedAt: now,
      updatedAt: now,
      invitation: session.invitation ? { ...session.invitation, respondedAt: now } : null,
    };

    return updatedSession;
  });

  if (result === null) {
    throw new Error('Game invitation has expired.');
  }

  return result;
}

export async function getGameSession(sessionId: string, uid: string): Promise<GameSession> {
  if (!sessionId.trim() || !uid.trim()) {
    throw new Error('Session ID and user UID are required.');
  }

  const snapshot = await firestore.collection(SESSIONS_COLLECTION).doc(sessionId).get();

  if (!snapshot.exists) {
    throw new Error('Game session not found.');
  }

  const data = snapshot.data();

  if (!data) {
    throw new Error('Game session data is missing.');
  }

  const session = normalizeGameSession(data, snapshot.id);
  const isHost = session.hostUid === uid;
  const isGuest = session.guestUid === uid;
  const isInvited = session.invitation?.invitedUid === uid;

  if (!isHost && !isGuest && !isInvited) {
    throw new Error('You do not have access to this game session.');
  }

  return session;
}

export async function cancelGameSession(sessionId: string, uid: string): Promise<GameSession> {
  if (!sessionId.trim() || !uid.trim()) {
    throw new Error('Session ID and user UID are required.');
  }

  const sessionRef = firestore.collection(SESSIONS_COLLECTION).doc(sessionId);

  return firestore.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(sessionRef);

    if (!snapshot.exists) {
      throw new Error('Game session not found.');
    }

    const data = snapshot.data();

    if (!data) {
      throw new Error('Game session data is missing.');
    }

    const session = normalizeGameSession(data, snapshot.id);

    if (session.hostUid !== uid) {
      throw new Error('Only the host can cancel this game session.');
    }

    if (session.status !== 'pending') {
      throw new Error('Only pending game sessions can be cancelled.');
    }

    const now = new Date().toISOString();

    transaction.update(sessionRef, { status: 'cancelled', updatedAt: now });

    return { ...session, status: 'cancelled', updatedAt: now };
  });
}

export async function finishGameSession(sessionId: string, uid: string): Promise<GameSession> {
  if (!sessionId.trim() || !uid.trim()) {
    throw new Error('Session ID and user UID are required.');
  }

  const sessionRef = firestore.collection(SESSIONS_COLLECTION).doc(sessionId);

  return firestore.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(sessionRef);

    if (!snapshot.exists) {
      throw new Error('Game session not found.');
    }

    const data = snapshot.data();

    if (!data) {
      throw new Error('Game session data is missing.');
    }

    const session = normalizeGameSession(data, snapshot.id);
    const isParticipant = session.hostUid === uid || session.guestUid === uid;

    if (!isParticipant) {
      throw new Error('Only participants can finish the game.');
    }

    if (session.status === 'finished') {
      return session;
    }

    if (session.status !== 'active') {
      throw new Error('Only active games can be finished.');
    }

    if (session.gameType === 'tic-tac-toe' && session.gameState?.status !== 'finished') {
      throw new Error('The game has not reached a finished state.');
    }

    const now = new Date().toISOString();

    transaction.update(sessionRef, { status: 'finished', finishedAt: now, updatedAt: now });

    return { ...session, status: 'finished', finishedAt: now, updatedAt: now };
  });
}

export async function makeGameMove(sessionId: string, uid: string, position: number): Promise<GameSession> {
  if (!sessionId.trim() || !uid.trim()) {
    throw new Error('Session ID and user UID are required.');
  }

  if (!Number.isInteger(position) || position < 0 || position > 8) {
    throw new Error('Position must be an integer between 0 and 8.');
  }

  const sessionRef = firestore.collection(SESSIONS_COLLECTION).doc(sessionId);

  return firestore.runTransaction<GameSession>(
    async (transaction) => {
      const snapshot = await transaction.get(sessionRef);

      if (!snapshot.exists) {
        throw new Error('Game session not found.');
      }

      const data = snapshot.data();

      if (!data) {
        throw new Error('Game session data is missing.');
      }

      const session = normalizeGameSession(data, snapshot.id);

      if (session.status !== 'active') {
        throw new Error('Game session is not active.');
      }

      if (session.gameType !== 'tic-tac-toe' || session.gameState === null) {
        throw new Error('Unsupported game type or missing game state.');
      }

      const isParticipant = session.hostUid === uid || session.guestUid === uid;

      if (!isParticipant) {
        throw new Error('You are not a participant in this game.');
      }

      const { state: updatedGameState } = makeTicTacToeMove(session.gameState, uid, position);
      const now = new Date().toISOString();

      transaction.update(sessionRef, {
        gameState: updatedGameState,
        updatedAt: now,
        ...(updatedGameState.status === 'finished' ? { status: 'finished', finishedAt: now } : {}),
      });

      return {
        ...session,
        gameState: updatedGameState,
        updatedAt: now, ...(updatedGameState.status === 'finished' ? { status: 'finished', finishedAt: now } : {}),
      };
    },
  );
}

export async function requestGameRematch(sessionId: string, uid: string): Promise<GameSession> {
  if (!sessionId.trim() || !uid.trim()) {
    throw new Error('Session ID and user UID are required.');
  }

  const sessionRef = firestore.collection(SESSIONS_COLLECTION).doc(sessionId);

  return firestore.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(sessionRef);

    if (!snapshot.exists) {
      throw new Error('Game session not found.');
    }

    const session = normalizeGameSession(snapshot.data()!, snapshot.id);

    if (session.status !== 'finished') {
      throw new Error('Rematch is available only after the game has finished.');
    }

    if (!session.guestUid) {
      throw new Error('Both players must participate in the game.');
    }

    if (session.hostUid !== uid && session.guestUid !== uid) {
      throw new Error('You are not a participant in this game.');
    }

    if (session.rematch?.status === 'accepted') {
      throw new Error('Rematch has already been accepted.');
    }

    if (session.rematch?.status === 'pending' && new Date(session.rematch.expiresAt).getTime() > Date.now()) {
      throw new Error('A rematch invitation is already pending.');
    }

    const now = new Date();
    const timestamp = now.toISOString();
    const targetUid = session.hostUid === uid ? session.guestUid : session.hostUid;

    const rematch: GameSessionRematch = {
      status: 'pending',
      requestedByUid: uid,
      targetUid,
      createdAt: timestamp,
      expiresAt: new Date(now.getTime() + REMATCH_TTL_MS).toISOString(),
      respondedAt: null,
      newSessionId: null,
    };

    transaction.update(sessionRef, { rematch, updatedAt: timestamp });

    return { ...session, rematch, updatedAt: timestamp };
  });
}

export async function respondGameRematch(sessionId: string, uid: string, accept: boolean): Promise<{ session: GameSession; rematchSession: GameSession | null}> {
  if (!sessionId.trim() || !uid.trim()) {
    throw new Error('Session ID and user UID are required.');
  }

  const sessionRef = firestore.collection(SESSIONS_COLLECTION).doc(sessionId);

  return firestore.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(sessionRef);

    if (!snapshot.exists) {
      throw new Error('Game session not found.');
    }

    const session = normalizeGameSession(snapshot.data()!, snapshot.id);
    const rematch = session.rematch;

    if (!rematch || rematch.status !== 'pending') {
      throw new Error('There is no pending rematch invitation.');
    }

    if (rematch.targetUid !== uid) {
      throw new Error('You are not allowed to respond to this invitation.');
    }

    const now = new Date();
    const timestamp = now.toISOString();

    if (new Date(rematch.expiresAt).getTime() <= now.getTime()) {
      const expiredRematch: GameSessionRematch = { ...rematch, status: 'expired', respondedAt: timestamp };

      transaction.update(sessionRef, { rematch: expiredRematch, updatedAt: timestamp });

      return { session: { ...session, rematch: expiredRematch, updatedAt: timestamp }, rematchSession: null };
    }

    if (!accept) {
      const declinedRematch: GameSessionRematch = { ...rematch, status: 'declined', respondedAt: timestamp };

      transaction.update(sessionRef, { rematch: declinedRematch, updatedAt: timestamp });

      return { session: { ...session, rematch: declinedRematch, updatedAt: timestamp }, rematchSession: null };
    }

    if (!session.guestUid) {
      throw new Error('Both players must participate in the game.');
    }

    const newSessionId = randomUUID();
    const newSessionRef = firestore.collection(SESSIONS_COLLECTION).doc(newSessionId);
    const participants: GameSessionParticipant[] = session.participants.map((participant) => ({ ...participant, joinedAt: timestamp }));

    const rematchSession: GameSession = {
      id: newSessionId,
      gameType: session.gameType,
      status: 'active',
      visibility: session.visibility,
      hostUid: session.hostUid,
      guestUid: session.guestUid,
      participants,
      invitation: null,
      gameState: createTicTacToeState(session.hostUid, session.guestUid),
      createdAt: timestamp,
      updatedAt: timestamp,
      startedAt: timestamp,
      finishedAt: null,
      expiresAt: null,
      rematch: null,
    };

    const acceptedRematch: GameSessionRematch = { ...rematch, status: 'accepted', respondedAt: timestamp, newSessionId };

    transaction.create(newSessionRef, rematchSession);
    transaction.update(sessionRef, { rematch: acceptedRematch, updatedAt: timestamp });

    return { session: { ...session, rematch: acceptedRematch, updatedAt: timestamp }, rematchSession };
  });
}
