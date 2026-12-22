import type { FastifyPluginAsync } from 'fastify';
import { firestore } from '../../config/firebase.js';
import { authenticate } from '../../middleware/auth.middleware.js';
import type { QuerySnapshot, DocumentData } from 'firebase-admin/firestore';
import { FieldValue } from 'firebase-admin/firestore';

interface AppsQuery { botId?: string; }
interface AppParams { appId: string; }
interface CreateAppBody {
  slug: string;
  name: string;
  description: string;
  shortDescription: string;
  category: string;
  developerName: string;
  icon: string;
  cover: string;
  preview: string;
  entrypoint: string;
  version: string;
  launchMode: 'fullscreen' | 'embedded' | 'chatCard';
  scope: 'global' | 'bot';
  botId: string | null;
  sortOrder: number;
}
interface UpdateAppBody {
  name?: string;
  description?: string;
  shortDescription?: string;
  category?: string;
  developerName?: string;
  icon?: string;
  cover?: string;
  preview?: string;
  entrypoint?: string;
  version?: string;
  launchMode?: 'fullscreen' | 'embedded' | 'chatCard';
  sortOrder?: number;
}

export const appsRoutes: FastifyPluginAsync = async (app) => {
  app.post<{ Body: CreateAppBody }>(
    '/',
    {
      preHandler: authenticate,
      schema: {
        body: {
          type: 'object',
          required: [
            'slug',
            'name',
            'description',
            'shortDescription',
            'category',
            'developerName',
            'icon',
            'cover',
            'preview',
            'entrypoint',
            'version',
            'launchMode',
            'scope',
            'botId',
            'sortOrder',
          ],
          properties: {
            slug: { type: 'string', minLength: 1, maxLength: 64, pattern: '^[a-z0-9]+(?:-[a-z0-9]+)*$' },
            name: {type: 'string', minLength: 1, maxLength: 100},
            description: {type: 'string', minLength: 1, maxLength: 1000},
            shortDescription: {type: 'string', minLength: 1, maxLength: 200},
            category: {type: 'string', minLength: 1, maxLength: 64},
            developerName: {type: 'string', minLength: 1, maxLength: 100},
            icon: {type: 'string', minLength: 1},
            cover: {type: 'string', minLength: 1},
            preview: {type: 'string', minLength: 1},
            entrypoint: {type: 'string', minLength: 1},
            version: { type: 'string', pattern: '^\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z.-]+)?$' },
            launchMode: { type: 'string', enum: ['fullscreen', 'embedded', 'chatCard']},
            scope: { type: 'string', enum: ['global', 'bot'] },
            botId: { anyOf: [{type: 'string', minLength: 1}, {type: 'null'}]},
            sortOrder: { type: 'integer', minimum: 0 },
          },
          additionalProperties: false,
        },
      },
    },
    
    async (request, reply) => {
      const user = request.firebaseUser;

      if (!user) {
        return reply.code(401).send({success: false, message: 'Authentication required'});
      }

      const body = request.body;
      const slug = body.slug.trim();
      const botId = body.botId?.trim() || null;
      const name = body.name.trim();
      const description = body.description.trim();
      const shortDescription = body.shortDescription.trim();
      const category = body.category.trim();
      const developerName = body.developerName.trim();

      if (body.scope === 'global' && botId !== null) {
        return reply.code(400).send({ success: false, message: 'Global apps must have botId: null' });
      }

      if (body.scope === 'bot' && !botId) {
        return reply.code(400).send({ success: false, message: 'Bot-scoped apps must specify botId' });
      }

      if (!name || !description || !shortDescription || !category || !developerName) {
        return reply.code(400).send({success: false, message: 'Text fields cannot contain only whitespace'});
      }

      if (body.scope === 'bot') {
        const botSnapshot = await firestore.collection('Bots').doc(botId!).get();

        if (!botSnapshot.exists) {
          return reply.code(404).send({ success: false, message: 'Bot not found' });
        }

        const bot = botSnapshot.data()!;

        if (bot.isActive !== true) {
          return reply.code(403).send({ success: false, message: 'Bot is inactive' });
        }

        if (bot.isSystem === true || bot.ownerType === 'system') {
          return reply.code(403).send({ success: false, message: 'Creating apps for system bots is not allowed' });
        }

        if (bot.ownerType !== 'user' || bot.ownerId !== user.uid) {
          return reply.code(403).send({ success: false, message: 'You do not have permission to create apps for this bot' });
        }
      }

      const appsCollection = firestore.collection('MiniApps');
      const slugQuery = body.scope === 'global'
        ? appsCollection.where('scope', '==', 'global').where('slug', '==', slug)
        : appsCollection.where('scope', '==', 'bot').where('botId', '==', botId).where('slug', '==', slug);

      const appRef = appsCollection.doc();

      try {
        await firestore.runTransaction(async (transaction) => {
          const existingApps = await transaction.get(slugQuery);

          if (!existingApps.empty) {
            throw new Error('APP_SLUG_ALREADY_EXISTS');
          }

          transaction.create(appRef, {
            scope: body.scope,
            botId,
            slug,
            name,
            description,
            shortDescription,
            category,
            developerName,
            icon: body.icon.trim(),
            cover: body.cover.trim(),
            preview: body.preview.trim(),
            iconUrl: null,
            coverUrl: null,
            previewUrl: null,
            appUrl: null,
            entrypoint: body.entrypoint.trim(),
            version: body.version.trim(),
            launchMode: body.launchMode,
            sortOrder: body.sortOrder,
            status: 'draft',
            ownerUid: user.uid,
            createdAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp(),
          });
        });
      } catch (error: unknown) {
        if (error instanceof Error && error.message === 'APP_SLUG_ALREADY_EXISTS') {
          return reply.code(409).send({ success: false, message: 'An app with this slug already exists in this scope' });
        }

        throw error;
      }

      return reply.code(201).send({
        success: true,
        message: 'Mini App draft created successfully',
        app: { id: appRef.id, slug, name, scope: body.scope, botId, status: 'draft', ownerUid: user.uid },
      });
    },
  );

  app.patch<{ Params: AppParams; Body: UpdateAppBody }>(
    '/:appId',
    {
      preHandler: authenticate,
      preValidation: async (request, reply) => {
        const allowedFields = new Set([
          'name',
          'description',
          'shortDescription',
          'category',
          'developerName',
          'icon',
          'cover',
          'preview',
          'entrypoint',
          'version',
          'launchMode',
          'sortOrder',
        ]);

        const body = request.body as Record<string, unknown>;
        const forbiddenFields = Object.keys(body ?? {}).filter((field) => !allowedFields.has(field));

        if (forbiddenFields.length > 0) {
          return reply.code(400).send({ success: false, message: 'Request contains fields that cannot be updated', fields: forbiddenFields });
        }
      },
      schema: {
        params: {
          type: 'object',
          required: ['appId'],
          properties: { appId: { type: 'string', minLength: 1 } },
          additionalProperties: false,
        },
        body: {
          type: 'object',
          minProperties: 1,
          properties: {
            name: { type: 'string', minLength: 1, maxLength: 100 },
            description: { type: 'string', minLength: 1, maxLength: 1000 },
            shortDescription: { type: 'string', minLength: 1, maxLength: 200 },
            category: { type: 'string', minLength: 1, maxLength: 64 },
            developerName: { type: 'string', minLength: 1, maxLength: 100 },
            icon: { type: 'string', minLength: 1 },
            cover: { type: 'string', minLength: 1 },
            preview: { type: 'string', minLength: 1 },
            entrypoint: { type: 'string', minLength: 1 },
            version: { type: 'string', pattern: '^\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z.-]+)?$' },
            launchMode: { type: 'string', enum: ['fullscreen', 'embedded', 'chatCard']},
            sortOrder: { type: 'integer', minimum: 0 },
          },
          additionalProperties: false,
        },
      },
    },
    async (request, reply) => {
      const user = request.firebaseUser;

      if (!user) {
        return reply.code(401).send({ success: false, message: 'Authentication required' });
      }

      const { appId } = request.params;
      const body = request.body;
      const appRef = firestore.collection('MiniApps').doc(appId);
      const appSnapshot = await appRef.get();

      if (!appSnapshot.exists) {
        return reply.code(404).send({ success: false, message: 'Mini App not found' });
      }

      const appData = appSnapshot.data()!;

      if (appData.ownerUid !== user.uid) {
        return reply.code(404).send({ success: false, message: 'Mini App not found' });
      }

      const updates: Record<string, unknown> = {};
      const stringFields = [
        'name',
        'description',
        'shortDescription',
        'category',
        'developerName',
        'icon',
        'cover',
        'preview',
        'entrypoint',
        'version',
      ] as const;

      for (const field of stringFields) {
        const value = body[field];

        if (value !== undefined) {
          const normalizedValue = value.trim();

          if (!normalizedValue) {
            return reply.code(400).send({ success: false, message: `${field} cannot contain only whitespace` });
          }

          updates[field] = normalizedValue;
        }
      }

      if (body.launchMode !== undefined) {
        updates.launchMode = body.launchMode;
      }

      if (body.sortOrder !== undefined) {
        updates.sortOrder = body.sortOrder;
      }

      if (Object.keys(updates).length === 0) {
        return reply.code(400).send({ success: false, message: 'No valid fields provided for update' });
      }

      updates.updatedAt = FieldValue.serverTimestamp();

      await appRef.update(updates);

      const updatedSnapshot = await appRef.get();
      const updatedData = updatedSnapshot.data()!;

      return reply.send({
        success: true,
        message: 'Mini App updated successfully',
        app: {
          id: updatedSnapshot.id,
          scope: updatedData.scope ?? null,
          botId: updatedData.botId ?? null,
          slug: updatedData.slug ?? null,
          name: updatedData.name ?? null,
          description: updatedData.description ?? null,
          shortDescription: updatedData.shortDescription ?? null,
          category: updatedData.category ?? null,
          developerName: updatedData.developerName ?? null,
          icon: updatedData.icon ?? null,
          cover: updatedData.cover ?? null,
          preview: updatedData.preview ?? null,
          iconUrl: updatedData.iconUrl ?? null,
          coverUrl: updatedData.coverUrl ?? null,
          previewUrl: updatedData.previewUrl ?? null,
          appUrl: updatedData.appUrl ?? null,
          entrypoint: updatedData.entrypoint ?? null,
          version: updatedData.version ?? null,
          launchMode: updatedData.launchMode ?? null,
          sortOrder: updatedData.sortOrder ?? 0,
          status: updatedData.status ?? null,
          ownerUid: updatedData.ownerUid,
          createdAt: updatedData.createdAt?.toDate?.().toISOString() ?? null,
          updatedAt: updatedData.updatedAt?.toDate?.().toISOString() ?? null,
        },
      });
    },
  );

  app.get<{ Params: AppParams }>(
    '/:appId',
    {
      preHandler: authenticate,
      schema: {params: { type: 'object', required: ['appId'], properties: { appId: { type: 'string', minLength: 1 }}, additionalProperties: false }},
    },
    async (request, reply) => {
      const user = request.firebaseUser;

      if (!user) {
        return reply.code(401).send({ success: false, message: 'Authentication required' });
      }

      const { appId } = request.params;
      const appSnapshot = await firestore.collection('MiniApps').doc(appId).get();

      if (!appSnapshot.exists) {
        return reply.code(404).send({ success: false, message: 'Mini App not found' });
      }

      const data = appSnapshot.data()!;
      const isOwner = data.ownerUid === user.uid;
      const isPublished = data.status === 'published';

      if (!isOwner && !isPublished) {
        return reply.code(404).send({ success: false, message: 'Mini App not found' });
      }

      return reply.send({
        success: true,
        app: {
          id: appSnapshot.id,
          scope: data.scope ?? null,
          botId: data.botId ?? null,
          slug: data.slug ?? null,
          name: data.name ?? null,
          description: data.description ?? null,
          shortDescription: data.shortDescription ?? null,
          category: data.category ?? null,
          developerName: data.developerName ?? null,
          icon: data.icon ?? null,
          cover: data.cover ?? null,
          preview: data.preview ?? null,
          iconUrl: data.iconUrl ?? null,
          coverUrl: data.coverUrl ?? null,
          previewUrl: data.previewUrl ?? null,
          appUrl: data.appUrl ?? null,
          entrypoint: data.entrypoint ?? null,
          version: data.version ?? null,
          launchMode: data.launchMode ?? null,
          sortOrder: data.sortOrder ?? 0,
          status: data.status ?? null,
          ...(isOwner ? { ownerUid: data.ownerUid } : {}),
          createdAt: data.createdAt?.toDate?.().toISOString() ?? null,
          updatedAt: data.updatedAt?.toDate?.().toISOString() ?? null,
        },
      });
    },
  );

  app.get<{ Querystring: AppsQuery }>(
    '/',
    {preHandler: authenticate, schema: { querystring: { type: 'object', properties: {botId: {type: 'string', minLength: 1}}, additionalProperties: false }}},
    async (request, reply) => {
      const botId = request.query.botId?.trim();

      if (request.query.botId !== undefined && !botId) {
        return reply.code(400).send({success: false, message: 'botId cannot be empty'});
      }

      const globalAppsPromise = firestore.collection('MiniApps').where('scope', '==', 'global').where('status', '==', 'published').get();

      let botAppsPromise: Promise<QuerySnapshot<DocumentData> | null> = Promise.resolve(null);

      if (botId) {
        const botSnapshot = await firestore.collection('Bots').doc(botId).get();

        if (!botSnapshot.exists || botSnapshot.data()?.isActive !== true) {
          return reply.code(404).send({ success: false, message: 'Bot not found or inactive' });
        }

        botAppsPromise = firestore.collection('MiniApps').where('scope', '==', 'bot').where('botId', '==', botId).where('status', '==', 'published').get();
      }

      const [globalSnapshot, botSnapshot] = await Promise.all([globalAppsPromise, botAppsPromise]);
      console.log('[APPS API] Requested botId:', botId);
      console.log('[APPS API] Global apps:', globalSnapshot.size);
      console.log('[APPS API] Bot apps:', botSnapshot?.size ?? 0);
      console.log('[APPS API] Bot app IDs:', botSnapshot?.docs.map((doc) => doc.id) ?? []);
      const snapshots = botSnapshot ? [globalSnapshot, botSnapshot] : [globalSnapshot];

      const apps = snapshots.flatMap((snapshot) => snapshot!.docs.map((doc) => {
        const data = doc.data();

        return {
          id: doc.id,
          scope: data.scope ?? null,
          botId: data.botId ?? null,
          slug: data.slug ?? null,
          name: data.name ?? null,
          description: data.description ?? null,
          shortDescription: data.shortDescription ?? null,
          iconUrl: data.iconUrl ?? null,
          coverUrl: data.coverUrl ?? null,
          previewUrl: data.previewUrl ?? null,
          developerName: data.developerName ?? null,
          appUrl: data.appUrl ?? null,
          entrypoint: data.entrypoint ?? null,
          version: data.version ?? null,
          launchMode: data.launchMode ?? null,
          status: data.status ?? null,
        };
      }));

      apps.sort((a, b) => (a.name ?? '').localeCompare(b.name ?? ''));

      return reply.send({success: true, count: apps.length, apps});
    },
  );
};
