export type TicTacToeSymbol = 'X' | 'O';
export type TicTacToeCell = TicTacToeSymbol | null;
export type TicTacToeStatus = 'active' | 'finished';
export type TicTacToeResult = 'win' | 'draw' | null;
export interface TicTacToePlayers { X: string; O: string; }

export interface TicTacToeMove {
  uid: string;
  symbol: TicTacToeSymbol;
  position: number;
  moveNumber: number;
  createdAt: string;
}

export interface TicTacToeState {
  board: TicTacToeCell[];
  players: TicTacToePlayers;
  currentTurn: TicTacToeSymbol;
  status: TicTacToeStatus;
  result: TicTacToeResult;
  winnerUid: string | null;
  moves: TicTacToeMove[];
}

export interface TicTacToeMoveResult { state: TicTacToeState; move: TicTacToeMove; }

export class TicTacToeError extends Error {
  constructor(message: string, public readonly code: string) {
    super(message);
    this.name = 'TicTacToeError';
  }
}

const WINNING_COMBINATIONS: readonly (readonly number[])[] = [
  [0, 1, 2],
  [3, 4, 5],
  [6, 7, 8],
  [0, 3, 6],
  [1, 4, 7],
  [2, 5, 8],
  [0, 4, 8],
  [2, 4, 6],
];

export function createTicTacToeState(playerXUid: string, playerOUid: string): TicTacToeState {
  if (!playerXUid.trim() || !playerOUid.trim()) {
    throw new TicTacToeError('Both player UIDs are required.', 'INVALID_PLAYERS');
  }

  if (playerXUid === playerOUid) {
    throw new TicTacToeError('Players must have different UIDs.', 'SAME_PLAYER');
  }

  return {
    board: Array<TicTacToeCell>(9).fill(null),
    players: { X: playerXUid, O: playerOUid },
    currentTurn: 'X',
    status: 'active',
    result: null,
    winnerUid: null,
    moves: [],
  };
}

export function getPlayerSymbol(state: TicTacToeState, uid: string): TicTacToeSymbol | null {
  if (state.players.X === uid) {
    return 'X';
  }

  if (state.players.O === uid) {
    return 'O';
  }

  return null;
}

export function getWinner(board: TicTacToeCell[]): TicTacToeSymbol | null {
  for (const combination of WINNING_COMBINATIONS) {
    const [a, b, c] = combination;
    const symbol = board[a];

    if (symbol !== null && symbol === board[b] && symbol === board[c]) {
      return symbol;
    }
  }

  return null;
}

export function getAvailableMoves(state: TicTacToeState): number[] {
  if (state.status !== 'active') {
    return [];
  }

  return state.board.reduce<number[]>((positions, cell, index) => {
    if (cell === null) {
      positions.push(index);
    }

    return positions;
  }, []);
}

export function makeTicTacToeMove(state: TicTacToeState, uid: string, position: number): TicTacToeMoveResult {
  if (state.status !== 'active') {
    throw new TicTacToeError('The game has already finished.', 'GAME_FINISHED');
  }

  if (!Number.isInteger(position) || position < 0 || position > 8) {
    throw new TicTacToeError('Position must be an integer between 0 and 8.', 'INVALID_POSITION');
  }

  const symbol = getPlayerSymbol(state, uid);

  if (!symbol) {
    throw new TicTacToeError('You are not a participant in this game.', 'NOT_A_PLAYER');
  }

  if (symbol !== state.currentTurn) {
    throw new TicTacToeError('It is not your turn.', 'NOT_YOUR_TURN');
  }

  if (state.board[position] !== null) {
    throw new TicTacToeError('This position is already occupied.', 'POSITION_OCCUPIED');
  }

  const board = [...state.board];

  board[position] = symbol;

  const move: TicTacToeMove = { uid, symbol, position, moveNumber: state.moves.length + 1, createdAt: new Date().toISOString() };
  const winner = getWinner(board);
  const isDraw = winner === null && board.every((cell) => cell !== null);

  const result: TicTacToeState = {
    ...state,
    board,
    currentTurn: winner || isDraw ? state.currentTurn : symbol === 'X' ? 'O' : 'X',
    status: winner || isDraw ? 'finished' : 'active',
    result: winner ? 'win' : isDraw ? 'draw' : null,
    winnerUid: winner ? state.players[winner] : null,
    moves: [...state.moves, move],
  };

  return { state: result, move };
}
