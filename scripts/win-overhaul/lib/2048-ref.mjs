// Pure deterministic 2048 reference engine (mirrors the logic in 2048-harness.html).
// Seeded PRNG (mulberry32) so the runner can compute the expected board for the exact same
// seed + move sequence. Zero dependencies, zero DOM access.
export const SIZE = 4;
export const DIRS = ["up", "down", "left", "right"];

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function emptyBoard() { return new Array(SIZE * SIZE).fill(0); }

function rowsOf(dir, board) {
  // Each return value is a 4-length line [index0..index3] that slides toward index0.
  const out = [];
  for (let i = 0; i < SIZE; i++) {
    const line = [];
    for (let j = 0; j < SIZE; j++) {
      let r, c;
      if (dir === "left") { r = i; c = j; }
      else if (dir === "right") { r = i; c = SIZE - 1 - j; }
      else if (dir === "up") { r = j; c = i; }
      else { r = SIZE - 1 - j; c = i; }
      line.push(board[r * SIZE + c]);
    }
    out.push(line);
  }
  return out;
}

function reassemble(dir, lines, board) {
  const next = emptyBoard();
  for (let i = 0; i < SIZE; i++) {
    for (let j = 0; j < SIZE; j++) {
      let r, c;
      if (dir === "left") { r = i; c = j; }
      else if (dir === "right") { r = i; c = SIZE - 1 - j; }
      else if (dir === "up") { r = j; c = i; }
      else { r = SIZE - 1 - j; c = i; }
      next[r * SIZE + c] = lines[i][j];
    }
  }
  return next;
}

function slideLine(line) {
  const tiles = line.filter((v) => v !== 0);
  const out = [];
  let merged = 0;
  for (let i = 0; i < tiles.length; i++) {
    if (i + 1 < tiles.length && tiles[i] === tiles[i + 1]) {
      const v = tiles[i] * 2;
      out.push(v); merged += v; i++;
    } else out.push(tiles[i]);
  }
  while (out.length < SIZE) out.push(0);
  return { line: out, merged };
}

// Apply one move. Returns { board, moved, score, merged }.
export function applyMoveOnce(board, dir) {
  const lines = rowsOf(dir, board);
  let score = 0; let merged = 0;
  const nextLines = lines.map((l) => {
    const r = slideLine(l); score += r.merged; merged += r.merged;
    return r.line;
  });
  const next = reassemble(dir, nextLines, board);
  const moved = next.some((v, i) => v !== board[i]);
  return { board: next, moved, score, merged };
}

export function empties(board) {
  const idx = [];
  board.forEach((v, i) => { if (v === 0) idx.push(i); });
  return idx;
}

// Spawn one tile at a random empty cell. Returns true if a tile was placed.
export function spawnTile(board, rng) {
  const e = empties(board);
  if (e.length === 0) return false;
  const idx = e[Math.floor(rng() * e.length)];
  board[idx] = rng() < 0.9 ? 2 : 4;
  return true;
}

export function canMove(board) {
  if (empties(board).length > 0) return true;
  for (let r = 0; r < SIZE; r++) for (let c = 0; c < SIZE - 1; c++) {
    if (board[r * SIZE + c] === board[r * SIZE + c + 1]) return true;
    if (board[c * SIZE + r] === board[(c + 1) * SIZE + r]) return true;
  }
  return false;
}

export function maxTile(board) { return board.reduce((a, b) => Math.max(a, b), 0); }

export function createGame(seed) {
  const rng = mulberry32(seed);
  const board = emptyBoard();
  spawnTile(board, rng);
  spawnTile(board, rng);
  const history = [];
  let score = 0;
  let over = false;

  function snapshot() { history.push({ board: board.slice(), score }); }

  return {
    board, score,
    get gameOver() { return over; },
    get rngState() { return rng(); },
    applyMove(dir) {
      if (over) return { moved: false, score: 0, merged: 0 };
      const { board: nb, moved, score: mScore, merged } = applyMoveOnce(board, dir);
      if (!moved) return { moved: false, score: 0, merged: 0 };
      snapshot();
      for (let i = 0; i < board.length; i++) board[i] = nb[i];
      score += mScore;
      spawnTile(board, rng);
      over = !canMove(board);
      return { moved: true, score: mScore, merged };
    },
    undo() {
      const prev = history.pop();
      if (!prev) return false;
      for (let i = 0; i < board.length; i++) board[i] = prev.board[i];
      score = prev.score; over = false;
      return true;
    },
    serialize() { return board.slice(); },
  };
}

// Greedy monotonic/corner heuristic. Returns the best legal direction, or null if none.
// Pure: evaluates from a snapshot, does not mutate.
export function greedyMove(board) {
  let best = null; let bestScore = -Infinity;
  for (const dir of DIRS) {
    const { board: nb, moved } = applyMoveOnce(board, dir);
    if (!moved) continue;
    const e = empties(nb).length;
    const largest = maxTile(nb);
    // Corner bias: reward largest tile staying in top-left.
    const corner = nb[0] === largest ? largest : 0;
    // Monotonicity: penalize rows/cols that decrease then rise.
    let mono = 0;
    for (let r = 0; r < SIZE; r++) for (let c = 1; c < SIZE; c++) mono += Math.abs(nb[r * SIZE + c] - nb[r * SIZE + c - 1]);
    for (let c = 0; c < SIZE; c++) for (let r = 1; r < SIZE; r++) mono += Math.abs(nb[r * SIZE + c] - nb[(r - 1) * SIZE + c]);
    const score = e * 120 + corner + largest - mono * 2;
    if (score > bestScore) { bestScore = score; best = dir; }
  }
  return best;
}
