import type { FastifyPluginAsync } from 'fastify';
import { authenticate } from '../../middleware/auth.middleware.js';
import { cancelGameSession, createGameSession, getGameSession, joinGameSession, makeGameMove, requestGameRematch, respondGameRematch, } from './sessions.service.js';
import type { GameType, GameSessionVisibility } from './sessions.types.js';
import { emitGameState, emitRematchRequested, emitRematchResponded, emitRematchStarted } from '../realtime/sessions.events.js';

interface RematchResponseBody { accept: boolean; }
interface SessionIdParams { sessionId: string; }
interface CreateSessionBody { gameType: GameType; visibility: GameSessionVisibility; invitedUid?: string; }
interface MoveBody { position: number; }
interface SessionsRoutesDependencies {
  authenticate: typeof authenticate;
  createGameSession: typeof createGameSession;
  getGameSession: typeof getGameSession;
  joinGameSession: typeof joinGameSession;
  cancelGameSession: typeof cancelGameSession;
  makeGameMove: typeof makeGameMove;
  emitGameState: typeof emitGameState;
  requestGameRematch: typeof requestGameRematch;
  respondGameRematch: typeof respondGameRematch;
}

function isCreateSessionBody(body: unknown): body is CreateSessionBody {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return false;
  }

  const value = body as Record<string, unknown>;
  const allowedKeys = ['gameType', 'visibility', 'invitedUid'];

  if (Object.keys(value).some((key) => !allowedKeys.includes(key))) {
    return false;
  }

  return (
    value.gameType === 'tic-tac-toe' &&
    (value.visibility === 'private' || value.visibility === 'public') &&
    (value.invitedUid === undefined || (typeof value.invitedUid === 'string' && value.invitedUid.trim().length > 0))
  );
}

function isMoveBody(body: unknown): body is MoveBody {
  if (typeof body !== 'object' || body === null) {
    return false;
  }

  const value = body as Record<string, unknown>;

  return (Number.isInteger(value.position) && typeof value.position === 'number' && value.position >= 0 && value.position <= 8);
}

function isRematchResponseBody(body: unknown): body is RematchResponseBody {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return false;
  }

  const value = body as Record<string, unknown>;

  return (Object.keys(value).length === 1 && typeof value.accept === 'boolean');
}

const defaultDependencies: SessionsRoutesDependencies = {
  authenticate,
  createGameSession,
  getGameSession,
  joinGameSession,
  cancelGameSession,
  makeGameMove,
  emitGameState,
  requestGameRematch,
  respondGameRematch,
};

export const sessionsRoutes: FastifyPluginAsync<{ dependencies?: Partial<SessionsRoutesDependencies> }> = async (app, options) => {
  const dependencies: SessionsRoutesDependencies = { ...defaultDependencies, ...options.dependencies };
  const {
    authenticate: authenticateUser,
    createGameSession: createSession,
    getGameSession: getSession,
    joinGameSession: joinSession,
    cancelGameSession: cancelSession,
    makeGameMove: makeMove,
    emitGameState: broadcastGameState,
    requestGameRematch: requestRematch,
    respondGameRematch: respondRematch,
  } = dependencies;

  app.post<{ Body: CreateSessionBody }>(
    '/',
    { preHandler: authenticateUser },
    async (request, reply) => {
      if (!isCreateSessionBody(request.body)) {
        return reply.code(400).send({ success: false, code: 'INVALID_SESSION_DATA', message: 'Invalid game session data.'});
      }

      try {
        const session = await createSession(request.firebaseUser!.uid, request.body);

        return reply.code(201).send({ success: true, session });
      } catch (error) {
        request.log.error(error);

        return reply.code(400).send({ success: false, code: 'SESSION_CREATE_FAILED', message: error instanceof Error ? error.message : 'Failed to create game session.' });
      }
    },
  );

  app.get<{ Params: SessionIdParams }>(
    '/:sessionId',
    { preHandler: authenticateUser },
    async (request, reply) => {
      try {
        const session = await getGameSession(request.params.sessionId, request.firebaseUser!.uid);

        return { success: true, session };
      } catch (error) {
        request.log.error(error);

        return reply.code(404).send({ success: false, code: 'SESSION_NOT_FOUND', message: error instanceof Error ? error.message : 'Failed to retrieve game session.' });
      }
    },
  );

  app.post<{ Params: SessionIdParams }>(
    '/:sessionId/join',
    { preHandler: authenticateUser },
    async (request, reply) => {
      try {
        const session = await joinGameSession(request.params.sessionId, request.firebaseUser!.uid);

        emitGameState(session);

        return { success: true, session };
      } catch (error) {
        request.log.error(error);

        return reply.code(400).send({ success: false, code: 'SESSION_JOIN_FAILED', message: error instanceof Error ? error.message : 'Failed to join game session.' });
      }
    },
  );

  app.post<{ Params: SessionIdParams }>(
    '/:sessionId/cancel',
    { preHandler: authenticateUser },
    async (request, reply) => {
      try {
        const session = await cancelGameSession(request.params.sessionId, request.firebaseUser!.uid);

        return { success: true, session };
      } catch (error) {
        request.log.error(error);

        return reply.code(400).send({ success: false, code: 'SESSION_CANCEL_FAILED', message: error instanceof Error ? error.message : 'Failed to cancel game session.' });
      }
    },
  );

  app.post<{Params: SessionIdParams; Body: MoveBody}>(
    '/:sessionId/moves',
    { preHandler: authenticateUser },
    async (request, reply) => {
      if (!isMoveBody(request.body)) {
        return reply.code(400).send({ success: false, code: 'INVALID_MOVE', message: 'Position must be an integer between 0 and 8.' });
      }

      try {
        const session = await makeGameMove(request.params.sessionId, request.firebaseUser!.uid, request.body.position);

        emitGameState(session);

        return { success: true, session };
      } catch (error) {
        request.log.error(error);

        return reply.code(400).send({ success: false, code: 'MOVE_FAILED', message: error instanceof Error ? error.message : 'Failed to make game move.' });
      }
    },
  );

  app.post<{ Params: SessionIdParams }>(
    '/:sessionId/rematch',
    { preHandler: authenticateUser },
    async (request, reply) => {
      try {
        const session = await requestRematch(request.params.sessionId, request.firebaseUser!.uid);

        emitRematchRequested(session);

        return { success: true, session };
      } catch (error) {
        request.log.error(error);

        return reply.code(400).send({ success: false, code: 'REMATCH_REQUEST_FAILED', message: error instanceof Error ? error.message : 'Failed to request a rematch.' });
      }
    },
  );

  app.post<{ Params: SessionIdParams; Body: RematchResponseBody }>(
    '/:sessionId/rematch/respond',
    { preHandler: authenticateUser },
    async (request, reply) => {
      if (!isRematchResponseBody(request.body)) {
        return reply.code(400).send({ success: false, code: 'INVALID_REMATCH_RESPONSE', message: 'The accept field must be a boolean.' });
      }

      try {
        const result = await respondRematch(request.params.sessionId, request.firebaseUser!.uid, request.body.accept);

        request.log.warn({
          event: 'rematch:respond:result',
          originalSessionId: result.session.id,
          rematchStatus: result.session.rematch?.status,
          newSessionId: result.rematchSession?.id ?? null,
          hasRematchSession: Boolean(result.rematchSession),
        }, '[Rematch Debug] Respond result');

        emitRematchResponded(result.session);

        if (result.rematchSession) {
          request.log.warn('[Rematch Debug] Calling emitRematchStarted()');

          emitRematchStarted(result.session, result.rematchSession);
          emitGameState(result.rematchSession);
        }

        if (result.rematchSession) {
          broadcastGameState(result.rematchSession);
        }

        return { success: true, session: result.session, rematchSession: result.rematchSession };
      } catch (error) {
        request.log.error(error);

        return reply.code(400).send({ success: false, code: 'REMATCH_RESPONSE_FAILED', message: error instanceof Error ? error.message : 'Failed to respond to rematch invitation.' });
      }
    },
  );
};
