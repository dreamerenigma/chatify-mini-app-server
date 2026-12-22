import Fastify from 'fastify';
import cors from '@fastify/cors';
import { authenticate } from './middleware/auth.middleware.js';
import { appsRoutes } from './modules/apps/apps.routes.js';
import { sessionsRoutes } from './modules/sessions/sessions.routes.js';

export async function buildApp() {
  const app = Fastify({
    logger: true,
  });

  const allowedOrigins = (process.env.CORS_ORIGIN ?? 'http://localhost:5173').split(',').map((origin) => origin.trim()).filter(Boolean);

  await app.register(cors, {
    origin: allowedOrigins,
    credentials: true,
  });

  app.decorateRequest('firebaseUser', null);

  await app.register(appsRoutes, {
    prefix: '/api/v1/apps',
  });

  await app.register(sessionsRoutes, {
    prefix: '/api/v1/sessions',
  });

  app.get('/health', async () => {
    return {
      success: true,
      service: 'chatify-mini-app-server',
      status: 'running',
      timestamp: new Date().toISOString(),
    };
  });

  app.get(
    '/api/v1/auth/me',
    {preHandler: authenticate},
    async (request) => {
      return {
        success: true,
        user: {
          uid: request.firebaseUser!.uid,
          email: request.firebaseUser!.email ?? null,
          emailVerified: request.firebaseUser!.email_verified,
        },
      };
    },
  );

  return app;
}
