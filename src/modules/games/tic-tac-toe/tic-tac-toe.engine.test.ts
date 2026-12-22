import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createTicTacToeState, getAvailableMoves, getPlayerSymbol, getWinner, makeTicTacToeMove, TicTacToeError } from './tic-tac-toe.engine.js';

const PLAYER_X = 'player_x';
const PLAYER_O = 'player_o';

function createGame() {
  return createTicTacToeState(PLAYER_X, PLAYER_O);
}

function play(state: ReturnType<typeof createGame>, uid: string, position: number) {
  return makeTicTacToeMove(state, uid, position).state;
}

describe('Tic Tac Toe Engine', () => {
  it('creates a new game with an empty board', () => {
    const state = createGame();

    assert.equal(state.board.length, 9);
    assert.ok(state.board.every((cell) => cell === null));
    assert.equal(state.currentTurn, 'X');
    assert.equal(state.status, 'active');
    assert.equal(state.result, null);
  });

  it('assigns symbols to players correctly', () => {
    const state = createGame();

    assert.equal(getPlayerSymbol(state, PLAYER_X), 'X');
    assert.equal(getPlayerSymbol(state, PLAYER_O), 'O');
    assert.equal(getPlayerSymbol(state, 'unknown'), null);
  });

  it('returns all available positions at the beginning', () => {
    const state = createGame();

    assert.deepEqual(getAvailableMoves(state), [0, 1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it('allows players to make alternating moves', () => {
    let state = createGame();

    state = play(state, PLAYER_X, 4);

    assert.equal(state.board[4], 'X');
    assert.equal(state.currentTurn, 'O');

    state = play(state, PLAYER_O, 0);

    assert.equal(state.board[0], 'O');
    assert.equal(state.currentTurn, 'X');
    assert.equal(state.moves.length, 2);
  });

  it('detects a horizontal win', () => {
    let state = createGame();

    state = play(state, PLAYER_X, 0);
    state = play(state, PLAYER_O, 3);
    state = play(state, PLAYER_X, 1);
    state = play(state, PLAYER_O, 4);
    state = play(state, PLAYER_X, 2);

    assert.equal(getWinner(state.board), 'X');
    assert.equal(state.status, 'finished');
    assert.equal(state.result, 'win');
    assert.equal(state.winnerUid, PLAYER_X);
  });

  it('detects a vertical win', () => {
    let state = createGame();

    state = play(state, PLAYER_X, 0);
    state = play(state, PLAYER_O, 1);
    state = play(state, PLAYER_X, 3);
    state = play(state, PLAYER_O, 2);
    state = play(state, PLAYER_X, 6);

    assert.equal(getWinner(state.board), 'X');
    assert.equal(state.winnerUid, PLAYER_X);
  });

  it('detects a diagonal win', () => {
    let state = createGame();

    state = play(state, PLAYER_X, 0);
    state = play(state, PLAYER_O, 1);
    state = play(state, PLAYER_X, 4);
    state = play(state, PLAYER_O, 2);
    state = play(state, PLAYER_X, 8);

    assert.equal(getWinner(state.board), 'X');
    assert.equal(state.result, 'win');
  });

  it('detects a draw', () => {
    let state = createGame();

    const moves: [string, number][] = [
      [PLAYER_X, 0],
      [PLAYER_O, 1],
      [PLAYER_X, 2],
      [PLAYER_O, 4],
      [PLAYER_X, 3],
      [PLAYER_O, 5],
      [PLAYER_X, 7],
      [PLAYER_O, 6],
      [PLAYER_X, 8],
    ];

    for (const [uid, position] of moves) {
      state = play(state, uid, position);
    }

    assert.equal(state.status, 'finished');
    assert.equal(state.result, 'draw');
    assert.equal(state.winnerUid, null);
    assert.equal(getAvailableMoves(state).length, 0);
  });

  it('rejects a move from a non-participant', () => {
    assert.throws(() => makeTicTacToeMove(createGame(), 'unknown', 0), (error: unknown) => error instanceof TicTacToeError && error.code === 'NOT_A_PLAYER');
  });

  it('rejects a move when it is not the player turn', () => {
    assert.throws(() => makeTicTacToeMove(createGame(), PLAYER_O, 0), (error: unknown) => error instanceof TicTacToeError && error.code === 'NOT_YOUR_TURN');
  });

  it('rejects an occupied position', () => {
    const state = play(createGame(), PLAYER_X, 4);

    assert.throws(() => makeTicTacToeMove(state, PLAYER_O, 4), (error: unknown) => error instanceof TicTacToeError && error.code === 'POSITION_OCCUPIED');
  });

  it('rejects an invalid position', () => {
    assert.throws(() => makeTicTacToeMove(createGame(), PLAYER_X, 9), (error: unknown) => error instanceof TicTacToeError && error.code === 'INVALID_POSITION');
  });

  it('rejects moves after the game has finished', () => {
    let state = createGame();

    state = play(state, PLAYER_X, 0);
    state = play(state, PLAYER_O, 3);
    state = play(state, PLAYER_X, 1);
    state = play(state, PLAYER_O, 4);
    state = play(state, PLAYER_X, 2);

    assert.throws(() => makeTicTacToeMove(state, PLAYER_O, 5), (error: unknown) => error instanceof TicTacToeError && error.code === 'GAME_FINISHED');
  });

  it('does not expose available moves after the game finishes', () => {
    let state = createGame();

    state = play(state, PLAYER_X, 0);
    state = play(state, PLAYER_O, 3);
    state = play(state, PLAYER_X, 1);
    state = play(state, PLAYER_O, 4);
    state = play(state, PLAYER_X, 2);

    assert.deepEqual(getAvailableMoves(state), []);
  });

  it('rejects creating a game with the same player twice', () => {
    assert.throws(() => createTicTacToeState(PLAYER_X, PLAYER_X), (error: unknown) => error instanceof TicTacToeError && error.code === 'SAME_PLAYER');
  });
});
