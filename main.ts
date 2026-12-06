// Rubik's Cube solver (3x3x3), written from scratch for make.fun's
// rubiks-cube-solver-01-run-20261206.
//
// Method: Herbert Kociemba's two-phase algorithm, implemented from the
// published algorithm description (coordinates, move tables and pruning
// tables built at runtime, deterministically, from the cube's own geometry).
//
// Phase 1 drives the cube into the subgroup <U, D, R2, F2, L2, B2> (solved
// corner/edge orientation and the four middle-slice edges in place); phase 2
// solves inside that subgroup. The search is iterative deepening on the
// TOTAL length: a quick first solution (<=22 moves) for every cube, then the
// total cap is lowered step by step (21, 20, 19, 18) while a fixed node
// budget lasts. Finally, cubes still at 20+ moves try the inverse cube -- a
// different scramble with an independent two-phase landscape -- for a
// solution one shorter. Budgets count search nodes, never wall-clock time,
// so two runs write byte-identical output.
//
// Extra pruning: besides the classic (flip,slice) and (twist,slice) tables,
// phase 1 also uses a (twist,flip) joint table, which cuts the phase-1
// enumeration by roughly 2-3x. All tables are built at runtime (about 2 s);
// nothing is shipped as data, so the repository stays far under 1 MiB.
//
// Usage (local practice run):
//   MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=<out> node main.ts
// The program reads <input>/<id>/cube.txt (54 facelets, Kociemba order
// U,R,F,D,L,B) and writes <output>/<id>/solution.txt (moves separated by
// spaces, half-turn metric). Node 22, no dependencies, no network.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ------------------------------------------------------------------ constants
const FACES = 'URFDLB';
const MOVE_NAMES = [];
for (let f = 0; f < 6; f++) for (let p = 0; p < 3; p++) MOVE_NAMES.push(FACES[f] + ['', '2', "'"][p]);

// Corner order: URF UFL ULB UBR DFR DLF DBL DRB (0..7).
// Edge order:   UR UF UL UB DR DF DL DB FR FL BL BR (0..11).
// A face turn m: newCubie[to] = oldCubie[m.cp[to]] with orientation delta
// m.co[to] (corners, mod 3); likewise edges (mod 2). Standard Kociemba
// face-turn definitions.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

const N_TWIST = 2187, N_FLIP = 2048, N_FRTOBR = 11880, N_SLICE = 495, N_SLICE2 = 24;
const N_URFTODLF = 20160, N_URTODF = 20160, N_URTOUL = 1320, N_UBTODF = 1320;
const ALL18 = Array.from({ length: 18 }, (_, m) => m);
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16]; // U U2 U' R2 F2 D D2 D' L2 B2
const PARITY_MOVE = [
  [1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1],
  [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0],
];

// Moves allowed after a move of face f: no face twice running, and opposite
// faces only in the order U D, R L, F B (commuting pairs, canonical order).
const NEXT1 = [];
const NEXT2 = [];
for (let last = 0; last < 7; last++) {
  const a = [], b = [];
  for (let f = 0; f < 6; f++) {
    if (last === 6 || (f !== last && f !== last - 3)) {
      for (let p = 0; p < 3; p++) a.push(f * 3 + p);
    }
  }
  for (const m of MOVES2) {
    const f = (m / 3) | 0;
    if (last === 6 || (f !== last && f !== last - 3)) b.push(m);
  }
  NEXT1.push(a);
  NEXT2.push(b);
}
const IN2 = new Uint8Array(18);
for (const m of MOVES2) IN2[m] = 1;

// ------------------------------------------------------------------ cubie model
function applyFace(cp, co, ep, eo, face, s) {
  const m = BASIC[face];
  const scp = s.cp, sco = s.co, sep = s.ep, seo = s.eo;
  for (let i = 0; i < 8; i++) { scp[i] = cp[m.cp[i]]; sco[i] = (co[m.cp[i]] + m.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { sep[i] = ep[m.ep[i]]; seo[i] = (eo[m.ep[i]] + m.eo[i]) % 2; }
  for (let i = 0; i < 8; i++) { cp[i] = scp[i]; co[i] = sco[i]; }
  for (let i = 0; i < 12; i++) { ep[i] = sep[i]; eo[i] = seo[i]; }
}

function applyMove(cp, co, ep, eo, m, s) {
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) applyFace(cp, co, ep, eo, (m / 3) | 0, s);
}

// ------------------------------------------------------------------ combinatorics
function Cnk(n, k) {
  if (n < k || k < 0) return 0;
  if (k > n / 2) k = n - k;
  let s = 1;
  for (let i = n, j = 1; i !== n - k; i--, j++) { s *= i; s /= j; }
  return s;
}
const fact = (n) => { let r = 1; for (let i = 2; i <= n; i++) r *= i; return r; };
function rotL(a, l, r) { const t = a[l]; for (let i = l; i < r; i++) a[i] = a[i + 1]; a[r] = t; }
function rotR(a, l, r) { const t = a[r]; for (let i = r; i > l; i--) a[i] = a[i - 1]; a[l] = t; }

// Permutation index of the cubies start..end within perm (8 corners / 12 edges).
// fromEnd counts combinations from the end (used for FRtoBR).
function permGet(perm, start, end, fromEnd) {
  const n = end - start;
  const maxB = fact(n + 1);
  const maxAll = perm.length - 1;
  const our = new Array(n + 1).fill(-1);
  let a = 0, b = 0, x = 0;
  if (fromEnd) {
    for (let j = maxAll; j >= 0; j--) {
      if (start <= perm[j] && perm[j] <= end) { a += Cnk(maxAll - j, x + 1); our[n - x] = perm[j]; x++; }
    }
  } else {
    for (let j = 0; j <= maxAll; j++) {
      if (start <= perm[j] && perm[j] <= end) { a += Cnk(j, x + 1); our[x] = perm[j]; x++; }
    }
  }
  for (let j = n; j >= 0; j--) {
    let k = 0;
    while (our[j] !== start + j) { rotL(our, 0, j); k++; }
    b = (j + 1) * b + k;
  }
  return a * maxB + b;
}

function permSet(perm, start, end, fromEnd, index) {
  const n = end - start;
  const maxB = fact(n + 1);
  const maxAll = perm.length - 1;
  const our = [];
  for (let i = 0; i <= n; i++) our[i] = i + start;
  let b = index % maxB;
  let a = (index / maxB) | 0;
  for (let i = 0; i <= maxAll; i++) perm[i] = -1;
  for (let j = 1; j <= n; j++) {
    let k = b % (j + 1);
    b = (b / (j + 1)) | 0;
    while (k > 0) { rotR(our, 0, j); k--; }
  }
  let x = n;
  if (fromEnd) {
    for (let j = 0; j <= maxAll; j++) {
      const c = Cnk(maxAll - j, x + 1);
      if (a - c >= 0) { perm[j] = our[n - x]; a -= c; x--; }
    }
  } else {
    for (let j = maxAll; j >= 0; j--) {
      const c = Cnk(j, x + 1);
      if (a - c >= 0) { perm[j] = our[x]; a -= c; x--; }
    }
  }
}

function twistGet(co) { let v = 0; for (let i = 0; i <= 6; i++) v = 3 * v + co[i]; return v; }
function twistSet(co, t) {
  let parity = 0;
  for (let i = 6; i >= 0; i--) { co[i] = t % 3; t = (t / 3) | 0; parity += co[i]; }
  co[7] = (3 - (parity % 3)) % 3;
}
function flipGet(eo) { let v = 0; for (let i = 0; i <= 10; i++) v = 2 * v + eo[i]; return v; }
function flipSet(eo, f) {
  let parity = 0;
  for (let i = 10; i >= 0; i--) { eo[i] = f % 2; f = (f / 2) | 0; parity += eo[i]; }
  eo[11] = (2 - (parity % 2)) % 2;
}

// ------------------------------------------------------------------ facelets
// Corner facelet positions (indices into the 54-string) for URF UFL ULB UBR
// DFR DLF DBL DRB; edge positions for UR UF UL UB DR DF DL DB FR FL BL BR.
const CF = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EF = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const CC = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EC = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  const seenC = new Set(), seenE = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CF[i][ori]] !== 'U' && s[CF[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const c1 = s[CF[i][(ori + 1) % 3]], c2 = s[CF[i][(ori + 2) % 3]];
    const j = CC.findIndex((cc) => cc[0] === s[CF[i][ori]] && cc[1] === c1 && cc[2] === c2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j); cp[i] = j; co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EF[i][0]], b = s[EF[i][1]];
    let j = EC.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EC.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j); ep[i] = j; eo[i] = o;
  }
  return { cp, co, ep, eo };
}

function isSolved(cp, co, ep, eo) {
  for (let i = 0; i < 8; i++) if (cp[i] !== i || co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (ep[i] !== i || eo[i] !== 0) return false;
  return true;
}

// Replay a move list on the cube named by facelets; returns its length when it
// solves the cube, -1 otherwise. Safety net before writing an answer.
function verifySolution(facelets, moves) {
  const c = fromFacelets(facelets);
  if (!c || !moves) return -1;
  const s = { cp: new Array(8), co: new Array(8), ep: new Array(12), eo: new Array(12) };
  for (const m of moves) applyMove(c.cp, c.co, c.ep, c.eo, m, s);
  return isSolved(c.cp, c.co, c.ep, c.eo) ? moves.length : -1;
}

// Inverse of a move list: reverse order, invert each move (power p -> 2-p).
function invertMoves(moves) {
  const out = new Array(moves.length);
  for (let i = 0; i < moves.length; i++) {
    const m = moves[moves.length - 1 - i];
    out[i] = ((m / 3) | 0) * 3 + (2 - (m % 3));
  }
  return out;
}

// Coordinates of the inverse cube (the cube that undoes this one). Solving
// the inverse and inverting the move list solves the original in the same
// length; the inverse is a different scramble, so its two-phase landscape is
// an independent draw -- sometimes it reaches a shorter total than the cube
// itself (on the practice set it lifts one cube from 20 to 19 moves).
function inverseCoordsOf(facelets) {
  const c = fromFacelets(facelets);
  if (!c) return null;
  const icp = new Array(8), ico = new Array(8), iep = new Array(12), ieo = new Array(12);
  for (let i = 0; i < 8; i++) { icp[c.cp[i]] = i; ico[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { iep[c.ep[i]] = i; ieo[c.ep[i]] = c.eo[i]; }
  const frtobr = permGet(iep, 8, 11, true);
  let parity = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (icp[j] > icp[i]) parity++;
  return {
    flip: flipGet(ieo), twist: twistGet(ico), slice: (frtobr / 24) | 0, frtobr,
    urftodlf: permGet(icp, 0, 5, false), urtoul: permGet(iep, 0, 2, false), ubtodf: permGet(iep, 3, 5, false),
    parity: parity % 2,
  };
}

// ------------------------------------------------------------------ tables
function buildMoveTable(coord, size) {
  const table = new Int32Array(size * 18);
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  const s = { cp: new Array(8), co: new Array(8), ep: new Array(12), eo: new Array(12) };
  const setCoord = (v) => {
    for (let i = 0; i < 8; i++) { cp[i] = i; co[i] = 0; }
    for (let i = 0; i < 12; i++) { ep[i] = i; eo[i] = 0; }
    if (coord === 'twist') twistSet(co, v);
    else if (coord === 'flip') flipSet(eo, v);
    else if (coord === 'FRtoBR') permSet(ep, 8, 11, true, v);
    else if (coord === 'URFtoDLF') permSet(cp, 0, 5, false, v);
    else if (coord === 'URtoDF') permSet(ep, 0, 5, false, v);
    else if (coord === 'URtoUL') permSet(ep, 0, 2, false, v);
    else if (coord === 'UBtoDF') permSet(ep, 3, 5, false, v);
  };
  const getCoord = () => {
    if (coord === 'twist') return twistGet(co);
    if (coord === 'flip') return flipGet(eo);
    if (coord === 'FRtoBR') return permGet(ep, 8, 11, true);
    if (coord === 'URFtoDLF') return permGet(cp, 0, 5, false);
    if (coord === 'URtoDF') return permGet(ep, 0, 5, false);
    if (coord === 'URtoUL') return permGet(ep, 0, 2, false);
    return permGet(ep, 3, 5, false);
  };
  for (let i = 0; i < size; i++) {
    setCoord(i);
    for (let f = 0; f < 6; f++) {
      for (let k = 0; k < 3; k++) {
        applyFace(cp, co, ep, eo, f, s);
        table[i * 18 + f * 3 + k] = getCoord();
      }
      applyFace(cp, co, ep, eo, f, s); // 4th turn restores the cube
    }
  }
  return table;
}

function buildTables() {
  const T = {};
  T.twist = buildMoveTable('twist', N_TWIST);
  T.flip = buildMoveTable('flip', N_FLIP);
  T.frtobr = buildMoveTable('FRtoBR', N_FRTOBR);
  T.urftodlf = buildMoveTable('URFtoDLF', N_URFTODLF);
  T.urtodf = buildMoveTable('URtoDF', N_URTODF);
  T.urtoul = buildMoveTable('URtoUL', N_URTOUL);
  T.ubtodf = buildMoveTable('UBtoDF', N_UBTODF);
  // Slice (0..494) move table: slice' = (frtobr[slice*24][m] / 24)|0.
  // Valid because a move sends the set of slice-edge positions through a fixed
  // permutation, so the new combination depends only on the old combination.
  T.slice = new Int32Array(N_SLICE * 18);
  for (let s = 0; s < N_SLICE; s++) for (let m = 0; m < 18; m++) T.slice[s * 18 + m] = (T.frtobr[s * 24 * 18 + m] / 24) | 0;
  // Merge URtoUL x UBtoDF -> URtoDF. Valid only inside the phase-2 subgroup,
  // where both coordinates are < 336 (the six UD edges sit in eight places).
  T.merge = new Int32Array(336 * 336);
  const a = { cp: new Array(8), co: new Array(8), ep: new Array(12), eo: new Array(12) };
  const b = { cp: new Array(8), co: new Array(8), ep: new Array(12), eo: new Array(12) };
  for (let x = 0; x < 336; x++) {
    for (let y = 0; y < 336; y++) {
      for (let i = 0; i < 8; i++) { a.cp[i] = i; a.co[i] = 0; b.cp[i] = i; b.co[i] = 0; }
      for (let i = 0; i < 12; i++) { a.ep[i] = i; a.eo[i] = 0; b.ep[i] = i; b.eo[i] = 0; }
      permSet(a.ep, 0, 2, false, x);
      permSet(b.ep, 3, 5, false, y);
      let v = 0;
      for (let i = 0; i < 12; i++) {
        if (a.ep[i] !== -1) {
          if (b.ep[i] !== -1) { v = -1; break; }
          b.ep[i] = a.ep[i];
        }
      }
      T.merge[x * 336 + y] = v === -1 ? -1 : permGet(b.ep, 0, 5, false);
    }
  }
  // Pruning tables: BFS from the solved coordinate over the move set.
  // Fully inline loops (no per-transition closures) for build speed.
  {
    const size = N_FLIP * N_SLICE;
    const table = new Int8Array(size).fill(-1);
    table[0] = 0;
    const queue = new Int32Array(size);
    let qh = 0, qt = 1;
    queue[0] = 0;
    while (qh < qt) {
      const i = queue[qh++];
      const flip = (i / N_SLICE) | 0, slice = i % N_SLICE;
      const d = table[i] + 1;
      const fb = flip * 18, sb = slice * 18;
      for (let m = 0; m < 18; m++) {
        const j = T.flip[fb + m] * N_SLICE + T.slice[sb + m];
        if (table[j] < 0) { table[j] = d; queue[qt++] = j; }
      }
    }
    T.sliceFlip = table;
  }
  {
    const size = N_TWIST * N_SLICE;
    const table = new Int8Array(size).fill(-1);
    table[0] = 0;
    const queue = new Int32Array(size);
    let qh = 0, qt = 1;
    queue[0] = 0;
    while (qh < qt) {
      const i = queue[qh++];
      const twist = (i / N_SLICE) | 0, slice = i % N_SLICE;
      const d = table[i] + 1;
      const tb = twist * 18, sb = slice * 18;
      for (let m = 0; m < 18; m++) {
        const j = T.twist[tb + m] * N_SLICE + T.slice[sb + m];
        if (table[j] < 0) { table[j] = d; queue[qt++] = j; }
      }
    }
    T.sliceTwist = table;
  }
  {
    // (twist,flip) joint table: index twist*2048+flip. A valid phase-1 bound:
    // any phase-1 solution solves twist and flip, so it takes at least this
    // many moves. Cuts phase-1 enumeration ~2-3x versus the two classic tables.
    const size = N_TWIST * N_FLIP;
    const table = new Int8Array(size).fill(-1);
    table[0] = 0;
    const queue = new Int32Array(size);
    let qh = 0, qt = 1;
    queue[0] = 0;
    while (qh < qt) {
      const i = queue[qh++];
      const twist = (i / N_FLIP) | 0, flip = i % N_FLIP;
      const d = table[i] + 1;
      const tb = twist * 18, fb = flip * 18;
      for (let m = 0; m < 18; m++) {
        const j = T.twist[tb + m] * N_FLIP + T.flip[fb + m];
        if (table[j] < 0) { table[j] = d; queue[qt++] = j; }
      }
    }
    T.twistFlip = table;
  }
  {
    const size = N_SLICE2 * N_URFTODLF * 2;
    const table = new Int8Array(size).fill(-1);
    table[0] = 0;
    const queue = new Int32Array(size);
    let qh = 0, qt = 1;
    queue[0] = 0;
    while (qh < qt) {
      const i = queue[qh++];
      const parity = i % 2, slice2 = ((i / 2) | 0) % N_SLICE2, c = ((i / 2 / N_SLICE2) | 0);
      const d = table[i] + 1;
      const cb = c * 18, sb = slice2 * 18;
      for (let k = 0; k < MOVES2.length; k++) {
        const m = MOVES2[k];
        const j = (T.urftodlf[cb + m] * N_SLICE2 + T.frtobr[sb + m]) * 2 + PARITY_MOVE[parity][m];
        if (table[j] < 0) { table[j] = d; queue[qt++] = j; }
      }
    }
    T.p2c = table;
  }
  {
    const size = N_SLICE2 * N_URTODF * 2;
    const table = new Int8Array(size).fill(-1);
    table[0] = 0;
    const queue = new Int32Array(size);
    let qh = 0, qt = 1;
    queue[0] = 0;
    while (qh < qt) {
      const i = queue[qh++];
      const parity = i % 2, slice2 = ((i / 2) | 0) % N_SLICE2, c = ((i / 2 / N_SLICE2) | 0);
      const d = table[i] + 1;
      const cb = c * 18, sb = slice2 * 18;
      for (let k = 0; k < MOVES2.length; k++) {
        const m = MOVES2[k];
        const j = (T.urtodf[cb + m] * N_SLICE2 + T.frtobr[sb + m]) * 2 + PARITY_MOVE[parity][m];
        if (table[j] < 0) { table[j] = d; queue[qt++] = j; }
      }
    }
    T.p2e = table;
  }
  return T;
}

// ------------------------------------------------------------------ search
function makeSolver(T) {
  const path = new Int8Array(32);
  let nodes = 0, budget = 0, stop = false, foundLen = 0;
  let c0 = null;

  const dist1 = (flip, twist, slice) => {
    let d = T.sliceFlip[flip * 495 + slice];
    const b = T.sliceTwist[twist * 495 + slice];
    if (b > d) d = b;
    const c = T.twistFlip[twist * 2048 + flip];
    if (c > d) d = c;
    return d;
  };
  const dist2 = (urtodf, urftodlf, slice2, parity) => {
    const a = T.p2e[(urtodf * 24 + slice2) * 2 + parity];
    const b = T.p2c[(urftodlf * 24 + slice2) * 2 + parity];
    return a > b ? a : b;
  };

  function p2(depth, rem, urtodf, urftodlf, slice2, parity, lastFace) {
    if (stop) return false;
    if (++nodes > budget) { stop = true; return false; }
    const d2 = dist2(urtodf, urftodlf, slice2, parity);
    if (d2 === 0) { foundLen = depth; return true; }
    if (rem === 0 || d2 > rem) return false;
    const next = NEXT2[lastFace];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (p2(depth + 1, rem - 1, T.urtodf[urtodf * 18 + m], T.urftodlf[urftodlf * 18 + m], T.frtobr[slice2 * 18 + m], PARITY_MOVE[parity][m], (m / 3) | 0)) return true;
      if (stop) return false;
    }
    return false;
  }

  // Phase-2 attempt from a subgroup node reached at phase-1 depth d.
  function tryP2(d, rem) {
    let urftodlf = c0.urftodlf, frtobr = c0.frtobr, parity = c0.parity, urtoul = c0.urtoul, ubtodf = c0.ubtodf;
    for (let i = 0; i < d; i++) {
      const m = path[i];
      urftodlf = T.urftodlf[urftodlf * 18 + m];
      frtobr = T.frtobr[frtobr * 18 + m];
      parity = PARITY_MOVE[parity][m];
      urtoul = T.urtoul[urtoul * 18 + m];
      ubtodf = T.ubtodf[ubtodf * 18 + m];
    }
    const urtodf = T.merge[urtoul * 336 + ubtodf];
    if (urtodf < 0) return false;
    const lastFace = d === 0 ? 6 : (path[d - 1] / 3) | 0;
    return p2(d, rem, urtodf, urftodlf, frtobr % 24, parity, lastFace);
  }

  // Enumerate phase-1 prefixes of exact length d1 (dist1-pruned). At every
  // subgroup node (any depth <= d1) try phase 2 with the remaining total
  // budget. Returns true on success.
  function enumP1(depth, d1, cap, flip, twist, slice, lastFace) {
    if (stop) return false;
    if (++nodes > budget) { stop = true; return false; }
    const d1v = dist1(flip, twist, slice);
    if (d1v === 0) {
      if (tryP2(depth, cap - depth)) return true;
      if (stop) return false;
      if (depth === d1) return false;
      // In the subgroup, subgroup moves are covered by phase 2: continue
      // phase 1 only with non-subgroup moves.
      const next = NEXT1[lastFace];
      for (let k = 0; k < next.length; k++) {
        const m = next[k];
        if (IN2[m]) continue;
        path[depth] = m;
        if (enumP1(depth + 1, d1, cap, T.flip[flip * 18 + m], T.twist[twist * 18 + m], T.slice[slice * 18 + m], (m / 3) | 0)) return true;
        if (stop) return false;
      }
      return false;
    }
    if (depth === d1 || d1v > d1 - depth) return false;
    const next = NEXT1[lastFace];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (enumP1(depth + 1, d1, cap, T.flip[flip * 18 + m], T.twist[twist * 18 + m], T.slice[slice * 18 + m], (m / 3) | 0)) return true;
      if (stop) return false;
    }
    return false;
  }

  // Search for any solution of total length <= cap, within nodeBudget.
  // Returns {moves, nodes} or null (none found within the budget, or the
  // space up to cap is exhausted).
  function searchTotalLE(coords, cap, nodeBudget) {
    c0 = coords;
    nodes = 0; budget = nodeBudget; stop = false; foundLen = 0;
    for (let d1 = 0; d1 <= cap; d1++) {
      if (enumP1(0, d1, cap, coords.flip, coords.twist, coords.slice, 6)) {
        const out = [];
        for (let i = 0; i < foundLen; i++) out.push(path[i]);
        return { moves: out, nodes };
      }
      if (stop) return null;
    }
    return null;
  }

  function coordsOf(facelets) {
    const c = fromFacelets(facelets);
    if (!c) return null;
    const frtobr = permGet(c.ep, 8, 11, true);
    let parity = 0;
    for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (c.cp[j] > c.cp[i]) parity++;
    return {
      flip: flipGet(c.eo), twist: twistGet(c.co), slice: (frtobr / 24) | 0, frtobr,
      urftodlf: permGet(c.cp, 0, 5, false), urtoul: permGet(c.ep, 0, 2, false), ubtodf: permGet(c.ep, 3, 5, false),
      parity: parity % 2,
    };
  }

  return { searchTotalLE, coordsOf };
}

// ------------------------------------------------------------------ driver
// Node budgets (search nodes, never wall-clock time): the whole run is
// deterministic, so two executions write the same bytes.
const POOL = 600000000;          // total improvement nodes for the whole set
const QUICK_BUDGET = 2000000;    // nodes for the first solution (<=22)
const QUICK_FALLBACK = 40000000; // ...and its fallback, almost never used
const CAP_BUDGET = { 21: 10000000, 20: 55000000, 19: 55000000, 18: 5000000 };
const STOP_AFTER_EXPENSIVE = 30000000; // stop a cube after a costly success
const INV_BUDGET = 12000000; // nodes for one inverse-cube attempt (pass 3)
const MIN_CAP = 18;

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const T = buildTables();
const solver = makeSolver(T);

const ids = readdirSync(INPUT_DIR).sort();
const cubes = [];
for (const id of ids) {
  const facelets = readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim();
  cubes.push({ id, facelets, coords: solver.coordsOf(facelets), best: null });
}

// Pass 1: a first solution (<=22 moves) for every cube, so every instance is
// answered even if the improvement budget runs out later.
for (const c of cubes) {
  if (!c.coords) continue;
  let r = solver.searchTotalLE(c.coords, 22, QUICK_BUDGET);
  if (!r) r = solver.searchTotalLE(c.coords, 22, QUICK_FALLBACK);
  if (!r) r = solver.searchTotalLE(c.coords, 22, 200000000);
  if (r && verifySolution(c.facelets, r.moves) > 0) c.best = r.moves;
}

// Pass 2: lower the total cap step by step, sharing one node pool across the set.
let pool = POOL;
for (const c of cubes) {
  if (!c.best) continue;
  let cap = c.best.length - 1;
  while (cap >= MIN_CAP && pool > 5000000) {
    const b = Math.min(CAP_BUDGET[cap] || 5000000, pool);
    const r = solver.searchTotalLE(c.coords, cap, b);
    pool -= r ? r.nodes : b;
    if (!r) break;
    if (verifySolution(c.facelets, r.moves) <= 0) break;
    c.best = r.moves;
    if (r.nodes > STOP_AFTER_EXPENSIVE) break;
    cap = r.moves.length - 1;
  }
}

// Pass 3: cubes still at 20+ moves try the inverse cube for a solution one
// shorter. A small budget suffices because a friendly inverse answers early
// (its good solutions sit at small phase-1 depth); an unfriendly one just
// spends the capped budget and the cube keeps its pass-2 answer.
for (const c of cubes) {
  if (!c.best || c.best.length < 20 || pool < INV_BUDGET) continue;
  const ic = inverseCoordsOf(c.facelets);
  if (!ic) continue;
  const r = solver.searchTotalLE(ic, c.best.length - 1, Math.min(INV_BUDGET, pool));
  pool -= r ? r.nodes : Math.min(INV_BUDGET, pool);
  if (!r) continue;
  const orig = invertMoves(r.moves);
  if (orig.length < c.best.length && verifySolution(c.facelets, orig) > 0) c.best = orig;
}

for (const c of cubes) {
  mkdirSync(join(OUTPUT_DIR, c.id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, c.id, 'solution.txt'), c.best ? c.best.map((m) => MOVE_NAMES[m]).join(' ') + '\n' : '\n');
}
