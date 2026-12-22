import type { Server as SocketIOServer } from 'socket.io';
import type { GameSession, GameSessionRematch } from '../sessions/sessions.types.js';

let io: SocketIOServer | null = null;

function getUserRoom(uid: string): string {
  return `user:${uid}`;
}

export function setSessionsSocketServer(socketServer: SocketIOServer): void {
  io = socketServer;
}

export function emitGameState(session: GameSession): void {
  if (!io) {
    return;
  }

  io.to(session.id).emit('game:state', { session });
}

export function emitRematchRequested(session: GameSession): void {
  if (!io || !session.rematch) {
    return;
  }

  io.to(getUserRoom(session.rematch.targetUid)).emit('rematch:requested', {
    sessionId: session.id,
    rematch: session.rematch,
  });
}

export function emitRematchResponded(session: GameSession): void {
  if (!io || !session.rematch) {
    return;
  }

  const payload = { sessionId: session.id, rematch: session.rematch };

  io.to(getUserRoom(session.hostUid)).emit('rematch:responded', payload);
  io.to(getUserRoom(session.guestUid!)).emit('rematch:responded', payload);
}

export function emitRematchStarted(originalSession: GameSession, newSession: GameSession): void {
  if (!io || !originalSession.guestUid) {
    return;
  }

  const server = io;
  const participantUids = [originalSession.hostUid, originalSession.guestUid];
  const userRooms = participantUids.map(getUserRoom);
  server.in(originalSession.id).socketsJoin(newSession.id);

  for (const room of userRooms) {
    server.in(room).socketsJoin(newSession.id);
  }

  server.to(originalSession.id).to(userRooms[0]).to(userRooms[1]).emit('rematch:started', { originalSessionId: originalSession.id, session: newSession });
}
