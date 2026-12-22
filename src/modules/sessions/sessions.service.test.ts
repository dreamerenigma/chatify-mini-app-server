import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { firestore } from '../../config/firebase.js';
import { cancelGameSession, createGameSession, finishGameSession, getGameSession, joinGameSession, makeGameMove } from './sessions.service.js';
import type { GameSession } from './sessions.types.js';

const emulatorHost = process.env.FIRESTORE_EMULATOR_HOST;

if (emulatorHost !== '127.0.0.1:8080') {
  throw new Error(`Tests require Firestore Emulator at 127.0.0.1:8080. Current value: ${emulatorHost ?? 'not set'}`);
}

const sessionsCollection = 'miniAppInstances';

async function createTrackedSession(t: TestContext, hostUid = 'test-host', invitedUid?: string): Promise<GameSession> {
  const session = await createGameSession(hostUid, {
    gameType: 'tic-tac-toe',
    visibility: invitedUid ? 'private' : 'public',
    ...(invitedUid ? { invitedUid } : {}),
  });

  t.after(async () => {
    await firestore.collection(sessionsCollection).doc(session.id).delete();
  });

  return session;
}

async function createActiveSession(t: TestContext): Promise<GameSession> {
  const session = await createTrackedSession(t);
  return joinGameSession(session.id, 'test-guest');
}

test('Sessions Service: creates a private game session', async (t) => {
  const session = await createTrackedSession(t, 'host-private', 'guest-private');

  assert.equal(session.status, 'pending');
  assert.equal(session.gameType, 'tic-tac-toe');
  assert.equal(session.visibility, 'private');
  assert.equal(session.hostUid, 'host-private');
  assert.equal(session.guestUid, null);
  assert.equal(session.invitation?.invitedUid, 'guest-private');
  assert.equal(session.gameState, null);
  assert.equal(session.participants.length, 1);
  assert.ok(session.expiresAt);
});

test('Sessions Service: validates session creation input', async () => {
  await assert.rejects(createGameSession(' ', { gameType: 'tic-tac-toe', visibility: 'public' }), /Host UID is required/);

  await assert.rejects(createGameSession('same-user', { gameType: 'tic-tac-toe', visibility: 'private', invitedUid: 'same-user' }), /cannot invite yourself/);

  await assert.rejects(createGameSession('host', { gameType: 'tic-tac-toe', visibility: 'private' }), /invited player is required/);
});

test('Sessions Service: joins a public game and initializes its state', async (t) => {
  const session = await createTrackedSession(t);
  const joined = await joinGameSession(session.id, 'test-guest');

  assert.equal(joined.status, 'active');
  assert.equal(joined.hostUid, 'test-host');
  assert.equal(joined.guestUid, 'test-guest');
  assert.equal(joined.participants.length, 2);
  assert.equal(joined.gameState?.status, 'active');
  assert.equal(joined.gameState?.currentTurn, 'X');
  assert.equal(joined.gameState?.moves.length, 0);
  assert.ok(joined.startedAt);

  const stored = await firestore.collection(sessionsCollection).doc(session.id).get();

  assert.equal(stored.data()?.status, 'active');
  assert.equal(stored.data()?.guestUid, 'test-guest');
});

test('Sessions Service: rejects an unauthorized player and the host', async (t) => {
  const session = await createTrackedSession(t, 'private-host', 'private-guest');

  await assert.rejects(joinGameSession(session.id, 'unauthorized-player'), /not invited/);

  await assert.rejects(joinGameSession(session.id, 'private-host'), /Host cannot join/);

  const joined = await joinGameSession(session.id, 'private-guest');

  assert.equal(joined.status, 'active');
  assert.equal(joined.guestUid, 'private-guest');
});

test('Sessions Service: prevents joining an already active session', async (t) => {
  const session = await createTrackedSession(t);

  await joinGameSession(session.id, 'first-guest');

  await assert.rejects(joinGameSession(session.id, 'second-guest'), /not available/);
});

test('Sessions Service: controls access to a game session', async (t) => {
  const session = await createActiveSession(t);
  const hostView = await getGameSession(session.id, 'test-host');
  const guestView = await getGameSession(session.id, 'test-guest');

  assert.equal(hostView.id, session.id);
  assert.equal(guestView.id, session.id);

  await assert.rejects(getGameSession(session.id, 'outsider'), /do not have access/);
});

test('Sessions Service: cancels a pending session', async (t) => {
  const session = await createTrackedSession(t);
  const cancelled = await cancelGameSession(session.id, 'test-host');

  assert.equal(cancelled.status, 'cancelled');

  const stored = await firestore.collection(sessionsCollection).doc(session.id).get();

  assert.equal(stored.data()?.status, 'cancelled');

  await assert.rejects(cancelGameSession(session.id, 'outsider'), /Only the host/);
});

test('Sessions Service: rejects cancellation after the game starts', async (t) => {
  const session = await createActiveSession(t);

  await assert.rejects(cancelGameSession(session.id, 'test-host'), /Only pending/);
});

test('Sessions Service: validates moves and player turns', async (t) => {
  const session = await createActiveSession(t);

  await assert.rejects(makeGameMove(session.id, 'test-host', 9), /Position must be an integer/);

  await assert.rejects(makeGameMove(session.id, 'test-guest', 0), /It is not your turn/);

  await assert.rejects(makeGameMove(session.id, 'outsider', 0), /not a participant/);

  const moved = await makeGameMove(session.id, 'test-host', 0);

  assert.equal(moved.gameState?.board[0], 'X');
  assert.equal(moved.gameState?.moves.length, 1);
});

test('Sessions Service: completes a game and identifies its winner', async (t) => {
  const session = await createActiveSession(t);

  const moves = [
    { uid: 'test-host', position: 0 },
    { uid: 'test-guest', position: 3 },
    { uid: 'test-host', position: 1 },
    { uid: 'test-guest', position: 4 },
    { uid: 'test-host', position: 2 },
  ];

  let result: GameSession | null = null;

  for (const move of moves) {
    result = await makeGameMove(session.id, move.uid, move.position);
  }

  assert.ok(result);
  assert.equal(result.status, 'finished');
  assert.equal(result.gameState?.status, 'finished');
  assert.equal(result.gameState?.result, 'win');
  assert.equal(result.gameState?.winnerUid, 'test-host');
  assert.ok(result.finishedAt);

  const finished = await finishGameSession(session.id, 'test-host');

  assert.equal(finished.status, 'finished');
  assert.equal(finished.gameState?.winnerUid, 'test-host');

  const repeatedFinish = await finishGameSession(session.id, 'test-guest');

  assert.equal(repeatedFinish.status, 'finished');
});

test('Sessions Service: detects a draw', async (t) => {
  const session = await createActiveSession(t);

  const moves = [
    { uid: 'test-host', position: 0 },
    { uid: 'test-guest', position: 1 },
    { uid: 'test-host', position: 2 },
    { uid: 'test-guest', position: 4 },
    { uid: 'test-host', position: 3 },
    { uid: 'test-guest', position: 5 },
    { uid: 'test-host', position: 7 },
    { uid: 'test-guest', position: 6 },
    { uid: 'test-host', position: 8 },
  ];

  let result: GameSession | null = null;

  for (const move of moves) {
    result = await makeGameMove(session.id, move.uid, move.position);
  }

  assert.ok(result);
  assert.equal(result.status, 'finished');
  assert.equal(result.gameState?.status, 'finished');
  assert.equal(result.gameState?.result, 'draw');
  assert.equal(result.gameState?.winnerUid, null);
});

test('Sessions Service: persists an expired invitation', async (t) => {
  const session = await createTrackedSession(t);

  await firestore.collection(sessionsCollection).doc(session.id).update({ expiresAt: new Date(Date.now() - 60_000).toISOString() });
  await assert.rejects(joinGameSession(session.id, 'test-guest'), /invitation has expired/);

  const stored = await firestore.collection(sessionsCollection).doc(session.id).get();

  assert.equal(stored.data()?.status, 'expired');
});

test('Sessions Service: allows only one concurrent guest to join', async (t) => {
  const session = await createTrackedSession(t);
  const results = await Promise.allSettled([joinGameSession(session.id, 'guest-a'), joinGameSession(session.id, 'guest-b')]);
  const fulfilled = results.filter((result) => result.status === 'fulfilled');
  const rejected = results.filter((result) => result.status === 'rejected');

  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);

  const stored = await firestore.collection(sessionsCollection).doc(session.id).get();

  assert.equal(stored.data()?.status, 'active');
  assert.ok(['guest-a', 'guest-b'].includes(stored.data()?.guestUid));
});
