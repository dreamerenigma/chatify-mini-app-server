import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { Server as SocketIOServer } from 'socket.io';
import { io as createClient, type Socket as ClientSocket } from 'socket.io-client';
import { createTicTacToeState, makeTicTacToeMove } from '../games/tic-tac-toe/tic-tac-toe.engine.js';
import type { GameSession } from '../sessions/sessions.types.js';
import { registerSessionsGateway } from './sessions.gateway.js';

interface GatewayResponse { success: boolean; code?: string; message?: string; session?: GameSession; }
interface GameStateEvent { session: GameSession; }

function emitWithAck<T>(socket: ClientSocket, event: string, payload: unknown): Promise<T> {
  return new Promise((resolve) => {
    socket.emit(event, payload, (response: T) => resolve(response));
  });
}

function waitForGameState(socket: ClientSocket): Promise<GameStateEvent> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.off('game:state', handler);
      reject(new Error('Timed out waiting for game:state event.'));
    }, 5000);

    const handler = (event: GameStateEvent) => {
      clearTimeout(timeout);
      resolve(event);
    };

    socket.once('game:state', handler);
  });
}

function connectClient(url: string, uid: string): Promise<ClientSocket> {
  return new Promise((resolve, reject) => {
    const socket = createClient(url, { auth: { uid }, transports: ['websocket'], reconnection: false, autoConnect: false });

    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', reject);
    socket.connect();
  });
}

test('Socket.IO: two players can join a session and exchange game state', async (t) => {
  const sessionId = 'test-session-001';
  const hostUid = 'player-a';
  const guestUid = 'player-b';
  const outsiderUid = 'player-outsider';
  const now = new Date().toISOString();

  let session: GameSession = {
    id: sessionId,
    gameType: 'tic-tac-toe',
    status: 'active',
    visibility: 'public',
    hostUid,
    guestUid,
    participants: [{ uid: hostUid, role: 'host', joinedAt: now }, { uid: guestUid, role: 'guest', joinedAt: now }],
    invitation: null,
    gameState: createTicTacToeState(hostUid, guestUid),
    createdAt: now,
    updatedAt: now,
    startedAt: now,
    finishedAt: null,
    expiresAt: null,
    rematch: null,
  };

  const dependencies = {
    async getGameSession(id: string, _uid: string): Promise<GameSession> {
      if (id !== sessionId) {
        throw new Error('Game session not found.');
      }

      return session;
    },

    async makeGameMove(id: string, uid: string, position: number): Promise<GameSession> {
      if (id !== sessionId) {
        throw new Error('Game session not found.');
      }

      if (!session.gameState) {
        throw new Error('Game state is missing.');
      }

      const result = makeTicTacToeMove(session.gameState, uid, position);
      const updatedAt = new Date().toISOString();

      session = { ...session, gameState: result.state, updatedAt, ...(result.state.status === 'finished' ? { status: 'finished', finishedAt: updatedAt } : {}) };

      return session;
    },
  };

  const httpServer = createServer();
  const io = new SocketIOServer(httpServer);

  io.use((socket, next) => {
    const uid = socket.handshake.auth?.uid;

    if (typeof uid !== 'string' || !uid.trim()) {
      next(new Error('Authentication required.'));
      return;
    }

    socket.data.user = { uid, email: null };
    next();
  });

  registerSessionsGateway(io, dependencies);

  await new Promise<void>((resolve) => {
    httpServer.listen(0, '127.0.0.1', resolve);
  });

  const address = httpServer.address();
  assert.ok(address && typeof address !== 'string');

  const url = `http://127.0.0.1:${address.port}`;
  const clients: ClientSocket[] = [];

  t.after(async () => {
    for (const client of clients) {
      client.disconnect();
    }

    await new Promise<void>((resolve) => {
      io.close(() => resolve());
    });
  });

  const playerA = await connectClient(url, hostUid);
  clients.push(playerA);

  const playerB = await connectClient(url, guestUid);
  clients.push(playerB);

  const outsider = await connectClient(url, outsiderUid);
  clients.push(outsider);

  assert.equal(playerA.connected, true);
  assert.equal(playerB.connected, true);
  assert.equal(outsider.connected, true);

  const outsiderJoin = await emitWithAck<GatewayResponse>(outsider, 'session:join', { sessionId });

  assert.equal(outsiderJoin.success, false);
  assert.equal(outsiderJoin.code, 'NOT_A_PARTICIPANT');

  const moveWithoutJoin = await emitWithAck<GatewayResponse>(playerA, 'game:move', { sessionId, position: 0 });

  assert.equal(moveWithoutJoin.success, false);
  assert.equal(moveWithoutJoin.code, 'ROOM_ACCESS_DENIED');

  const joinA = await emitWithAck<GatewayResponse>(playerA, 'session:join', { sessionId });
  const joinB = await emitWithAck<GatewayResponse>(playerB, 'session:join', { sessionId });

  assert.equal(joinA.success, true);
  assert.equal(joinB.success, true);
  assert.equal(joinA.session?.id, sessionId);
  assert.equal(joinB.session?.id, sessionId);

  const invalidMove = await emitWithAck<GatewayResponse>(playerA, 'game:move', { sessionId, position: 9 });

  assert.equal(invalidMove.success, false);
  assert.equal(invalidMove.code, 'INVALID_MOVE');

  const outOfTurnMove = await emitWithAck<GatewayResponse>(playerB, 'game:move', { sessionId, position: 1 });

  assert.equal(outOfTurnMove.success, false);
  assert.equal(outOfTurnMove.code, 'MOVE_FAILED');

  const eventA = waitForGameState(playerA);
  const eventB = waitForGameState(playerB);
  const moveResponse = await emitWithAck<GatewayResponse>(playerA, 'game:move', { sessionId, position: 0 });

  assert.equal(moveResponse.success, true);

  const [stateA, stateB] = await Promise.all([eventA, eventB]);

  assert.deepEqual(stateA.session.gameState, stateB.session.gameState);
  assert.deepEqual(stateA.session.gameState, session.gameState);
  assert.equal(stateA.session.gameState?.moves.length, 1);

  playerB.disconnect();

  const reconnectedPlayerB = await connectClient(url, guestUid);
  clients.push(reconnectedPlayerB);

  const rejoinB = await emitWithAck<GatewayResponse>(reconnectedPlayerB, 'session:join', { sessionId });

  assert.equal(rejoinB.success, true);
  assert.equal(rejoinB.session?.gameState?.moves.length, 1);

  const leaveA = await emitWithAck<GatewayResponse>(playerA, 'session:leave', { sessionId });

  assert.equal(leaveA.success, true);

  const moveAfterLeave = await emitWithAck<GatewayResponse>(playerA, 'game:move', { sessionId, position: 1 });

  assert.equal(moveAfterLeave.success, false);
  assert.equal(moveAfterLeave.code, 'ROOM_ACCESS_DENIED');

  const rejoinA = await emitWithAck<GatewayResponse>(playerA, 'session:join', { sessionId });

  assert.equal(rejoinA.success, true);

  const moves = [{ socket: reconnectedPlayerB, position: 3 }, { socket: playerA, position: 1 }, { socket: reconnectedPlayerB, position: 4 }, { socket: playerA, position: 2 }];

  for (const move of moves) {
    const response = await emitWithAck<GatewayResponse>(move.socket, 'game:move', { sessionId, position: move.position });

    assert.equal(response.success, true);
  }

  assert.equal(session.status, 'finished');
  assert.equal(session.gameState?.status, 'finished');
  assert.equal(session.gameState?.result, 'win');
  assert.equal(session.gameState?.winnerUid, hostUid);
  assert.equal(session.gameState?.board[0], 'X');
  assert.equal(session.gameState?.board[1], 'X');
  assert.equal(session.gameState?.board[2], 'X');

  const leaveFinishedSession = await emitWithAck<GatewayResponse>(playerA, 'session:leave', { sessionId });

  assert.equal(leaveFinishedSession.success, true);

  const joinFinishedSession = await emitWithAck<GatewayResponse>(playerA, 'session:join', { sessionId });

  assert.equal(joinFinishedSession.success, false);
  assert.equal(joinFinishedSession.code, 'SESSION_NOT_ACTIVE');
});
