/** How big each board is, and how many in a row win. */
const RULES = {
  three: { width: 3, height: 3, need: 3, falls: false },
  four: { width: 7, height: 6, need: 4, falls: true },
} as const;

export const GAMES = ['three', 'four'] as const;
export type GameKind = (typeof GAMES)[number];
export const GAME_NAMES: Record<GameKind, string> = {
  three: 'tic-tac-toe',
  four: 'four in a row',
};
/** The columns of the widest board, or the fields of the small one. */
export const MOST_PLACES = 9;

/** 0 for the person who asked for the game, 1 for the one who took it on. */
export type Side = 0 | 1;
export type Board = (Side | null)[];

/** Whoever takes the game on makes the first move, and with that says yes. */
export const sideOfMove = (n: number): Side => (n % 2 ? 0 : 1);

/** Where a piece ends up. Null when the place does not exist or is taken. */
function landing(kind: GameKind, board: Board, place: number): number | null {
  const { width, height, falls } = RULES[kind];
  if (!falls) return board[place] === null ? place : null;
  if (place >= width) return null;
  for (let row = height - 1; row >= 0; row--) {
    const at = row * width + place;
    if (board[at] === null) return at;
  }
  return null;
}

/** The board after these moves: fields for the small game, columns for the other. */
export function boardAfter(kind: GameKind, moves: number[]): Board {
  const { width, height } = RULES[kind];
  const board: Board = Array.from({ length: width * height }, () => null);
  moves.forEach((place, n) => {
    const at = landing(kind, board, place);
    if (at !== null) board[at] = sideOfMove(n);
  });
  return board;
}

export const isPossible = (kind: GameKind, moves: number[], place: number) =>
  landing(kind, boardAfter(kind, moves), place) !== null;

/** The fields that win, or nothing. */
export function winningLine(kind: GameKind, board: Board): number[] {
  const { width, height, need } = RULES[kind];
  const steps = [
    [0, 1],
    [1, 0],
    [1, 1],
    [1, -1],
  ];
  for (let start = 0; start < board.length; start++) {
    if (board[start] === null) continue;
    const row = Math.floor(start / width);
    const column = start % width;
    for (const [down, right] of steps) {
      const line = Array.from({ length: need }, (_, n) => ({
        row: row + n * down,
        column: column + n * right,
      }));
      const fits = line.every(
        (at) => at.row < height && at.column >= 0 && at.column < width,
      );
      const fields = line.map((at) => at.row * width + at.column);
      if (fits && fields.every((at) => board[at] === board[start])) {
        return fields;
      }
    }
  }
  return [];
}
