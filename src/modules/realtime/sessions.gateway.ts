import type { Server as SocketIOServer } from 'socket.io';
import type { GameSession } from '../sessions/sessions.types.js';
import { getGameSession, makeGameMove } from '../sessions/sessions.service.js';
import { emitGameState, setSessionsSocketServer } from './sessions.events.js';

interface SessionPayload { sessionId: string; }
interface MovePayload extends SessionPayload { position: number; }
interface GatewayResponse { success: boolean; code?: string; message?: string; session?: GameSession; }

type GatewayAck = (response: GatewayResponse) => void;

interface AuthenticatedUser { uid: string; email: string | null; }
interface SessionsGatewayDependencies { getGameSession: typeof getGameSession; makeGameMove: typeof makeGameMove; }

function getSessionId(payload: unknown): string | null {
  if (typeof payload !== 'object' || payload === null || !('sessionId' in payload) || typeof payload.sessionId !== 'string' || !payload.sessionId.trim()) {
    return null;
  }

  return payload.sessionId;
}

function getMovePayload(payload: unknown): MovePayload | null {
  const sessionId = getSessionId(payload);

  if (
    !sessionId ||
    typeof payload !== 'object' ||
    payload === null ||
    !('position' in payload) ||
    typeof payload.position !== 'number' ||
    !Number.isInteger(payload.position) ||
    payload.position < 0 ||
    payload.position > 8
  ) {
    return null;
  }

  return { sessionId, position: payload.position };
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'An unexpected error occurred.';
}

export function registerSessionsGateway(io: SocketIOServer, dependencies: SessionsGatewayDependencies = { getGameSession, makeGameMove }): void {
  setSessionsSocketServer(io);

  io.on('connection', (socket) => {
    const user = socket.data.user as AuthenticatedUser;

    void socket.join(`user:${user.uid}`);

    socket.on(
      'session:join',
      async (payload: unknown, ack?: GatewayAck) => {
        const sessionId = getSessionId(payload);

        if (!sessionId) {
          ack?.({ success: false, code: 'INVALID_SESSION_ID', message: 'A valid session ID is required.' });

          return;
        }

        let joinedRoom = false;

        try {
          const session = await dependencies.getGameSession(sessionId, user.uid);
          const isParticipant = session.hostUid === user.uid || session.guestUid === user.uid;

          if (!isParticipant) {
            ack?.({ success: false, code: 'NOT_A_PARTICIPANT', message: 'You are not a participant in this game.' });

            return;
          }

          const canJoinRoom = session.status === 'active' || (session.status === 'pending' && session.hostUid === user.uid);

          if (!canJoinRoom) {
            const code = session.status === 'finished' ? 'SESSION_NOT_ACTIVE' : 'SESSION_NOT_AVAILABLE';

            ack?.({ success: false, code, message: 'This game session is not available for joining.' });

            return;
          }

          await socket.join(sessionId);
          joinedRoom = true;

          const latestSession = await dependencies.getGameSession(sessionId, user.uid);
          const isStillParticipant = latestSession.hostUid === user.uid || latestSession.guestUid === user.uid;
          const canStayInRoom = latestSession.status === 'active' || (latestSession.status === 'pending' && latestSession.hostUid === user.uid);

          if (!isStillParticipant || !canStayInRoom) {
            await socket.leave(sessionId);

            const code = latestSession.status === 'finished' ? 'SESSION_NOT_ACTIVE' : 'SESSION_NOT_AVAILABLE';

            ack?.({ success: false, code, message: 'This game session is no longer available.' });

            return;
          }

          ack?.({ success: true, session: latestSession });
        } catch (error) {
          if (joinedRoom) {
            await socket.leave(sessionId);
          }

          ack?.({ success: false, code: 'SESSION_JOIN_FAILED', message: getErrorMessage(error) });
        }
      },
    );

    socket.on(
      'game:move',
      async (payload: unknown, ack?: GatewayAck) => {
        const move = getMovePayload(payload);

        if (!move) {
          ack?.({ success: false, code: 'INVALID_MOVE', message: 'Invalid game move.' });

          return;
        }

        if (!socket.rooms.has(move.sessionId)) {
          ack?.({ success: false, code: 'ROOM_ACCESS_DENIED',  message: 'Join the game session before making a move.' });

          return;
        }

        try {
          const session = await dependencies.makeGameMove(move.sessionId, user.uid, move.position);

          emitGameState(session);

          ack?.({ success: true, session });
        } catch (error) {
          ack?.({ success: false, code: 'MOVE_FAILED', message: getErrorMessage(error) });
        }
      },
    );

    socket.on(
      'session:leave',
      async (payload: unknown, ack?: GatewayAck) => {
        const sessionId = getSessionId(payload);

        if (!sessionId || !socket.rooms.has(sessionId)) {
          ack?.({ success: false, code: 'NOT_IN_SESSION', message: 'You are not in this game session.' });

          return;
        }

        await socket.leave(sessionId);

        ack?.({ success: true });
      },
    );

    socket.on('disconnect', (reason) => {
      console.log(`Socket disconnected: ${socket.id}, user: ${user.uid}, reason: ${reason}`);
    });
  });
}
