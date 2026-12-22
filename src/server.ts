import 'dotenv/config';
import { Server as SocketIOServer } from 'socket.io';
import { buildApp } from './app.js';
import { firebaseAuth } from './config/firebase.js';
import { registerSessionsGateway } from './modules/realtime/sessions.gateway.js';

async function bootstrap(): Promise<void> {
  const app = await buildApp();
  const port = Number(process.env.PORT ?? 3007);
  const host = process.env.HOST ?? '0.0.0.0';
  const allowedOrigins = (process.env.CORS_ORIGIN ?? 'http://localhost:3000').split(',').map((origin) => origin.trim());
  const io = new SocketIOServer(app.server, { cors: { origin: allowedOrigins, credentials: true }});

  io.use(async (socket, next) => {
    try {
      const token = socket.handshake.auth?.token;

      if (typeof token !== 'string' || !token.trim()) {
        return next(new Error('Authentication required'));
      }

      const decodedToken = await firebaseAuth.verifyIdToken(token);

      socket.data.user = { uid: decodedToken.uid, email: decodedToken.email ?? null };

      next();
    } catch (error) {
      app.log.warn({ err: error, socketId: socket.id }, 'Socket authentication failed');

      next(new Error('Invalid or expired authentication token'));
    }
  });

  registerSessionsGateway(io);

  try {
    await app.listen({ port, host });

    app.log.info(`Mini Apps Server running on ${host}:${port}`);
  } catch (error) {
    app.log.error(error);
    io.close();
    await app.close();
    process.exit(1);
  }
}

bootstrap().catch((error: unknown) => {
  console.error('Failed to start Mini Apps Server:', error);
  process.exit(1);
});
