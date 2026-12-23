import type { FastifyReply, FastifyRequest } from 'fastify';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { firebaseAuth } from '../config/firebase.js';

declare module 'fastify' {
  interface FastifyRequest {
    firebaseUser: DecodedIdToken | null;
  }
}

export const authenticate = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
  const authorization = request.headers.authorization;

  if (!authorization?.startsWith('Bearer ')) {
    await reply.code(401).send({success: false, message: 'Authorization token is required'});
    return;
  }

  const token = authorization.slice(7).trim();

  if (!token) {
    await reply.code(401).send({success: false, message: 'Authorization token is empty'});
    return;
  }

  try {
    const decodedToken = await firebaseAuth.verifyIdToken(token);

    request.firebaseUser = decodedToken;
  } catch (error: unknown) {
    const firebaseError = error as { code?: string; message?: string; };

    request.log.error({ code: firebaseError.code, message: firebaseError.message}, 'Firebase ID token verification failed');
    request.firebaseUser = null;

    await reply.code(401).send({ success: false, message: 'Invalid or expired authorization token' });

    return;
  }
};
