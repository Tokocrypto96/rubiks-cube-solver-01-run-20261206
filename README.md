# Rubik's Cube Solver — make.fun `rubiks-cube-solver-01-run-20261206`

![make.fun](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)
![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/Tokocrypto96/rubiks-cube-solver-01-run-20261206/rank.svg)
![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/Tokocrypto96/rubiks-cube-solver-01-run-20261206/reward.svg)

A 3x3x3 Rubik's Cube solver in a single self-contained `main.ts` (plain
JavaScript, Node 22, no dependencies, no network). It reads ten scrambled
cubes and answers each with a short move string in the half-turn metric.

## Result on the practice set

| | score | avg moves |
|---|---:|---:|
| House baseline (two-phase 1.0.0, first solution) | 585,405 | 21.7 |
| This solver | **693,097** | **19.20** |

Per cube (practice set, par in brackets): i001 19 [16], i002 20 [14],
i003 19 [15], i004 20 [14], i005 19 [16], i006 20 [14], i007 20 [16],
i008 18 [15], i009 19 [15], i010 18 [15]. All ten answered, all verified
by replay before writing. Two runs on the practice set are byte-identical
and take about 28 s locally (limit is 60 s on 1 CPU).

## Method

Herbert Kociemba's two-phase algorithm, implemented from scratch from the
published algorithm description — no copied solver code.

- **Coordinates.** The cube is tracked as Kociemba coordinates: corner twist
  (2,187), edge flip (2,048), the UD-slice combination (495) and its
  permutation (24), plus the phase-2 permutation coordinates URFtoDLF,
  URtoDF, URtoUL and UBtoDF.
- **Tables built at runtime.** Every move table and pruning table is built
  from the cube's own geometry when the program starts (about 2 s), so the
  repository ships no lookup data and stays far under the 1 MiB cap.
- **Extra phase-1 pruning.** Besides the classic (flip, slice) and
  (twist, slice) tables, phase 1 also uses a (twist, flip) joint table
  (2,187 × 2,048). It is a valid lower bound — any phase-1 solution must
  solve twist and flip — and it cuts the phase-1 enumeration by roughly
  2–3x. Measured on the practice set, it is what makes the deeper caps
  affordable.
- **Iterative deepening on total length.** A quick first solution (≤ 22
  moves) is found for every cube first, so every instance is answered even
  if the budget runs out. Then the total cap is lowered step by step (21,
  20, 19, 18) while a fixed node budget lasts. Phase 1 enumerates prefixes
  of exact depth and tries phase 2 at every subgroup node it meets; once
  inside the subgroup, only non-subgroup moves continue phase 1 (subgroup
  moves are already covered by the phase-2 search from that node).
- **Inverse-cube pass.** Cubes still at 20+ moves try the inverse cube for
  a solution one shorter. The inverse is a different scramble with an
  independent two-phase landscape, so it sometimes reaches a shorter total
  than the cube itself (on the practice set it lifts i001 from 20 to 19
  moves, found in under half a million nodes).
- **Deterministic by construction.** All budgets count search nodes, never
  wall-clock time. The program reads no clock, no randomness and no
  environment beyond the input/output directory variables, so two executions
  write the same bytes.

## Running it

```sh
MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=<out> node main.ts
```

It reads `<input>/<id>/cube.txt` (54 facelets, Kociemba order U, R, F, D, L, B)
and writes `<output>/<id>/solution.txt` (moves separated by spaces, half-turn
metric). Score it with the kit's scorer:

```sh
MAKEFUN_OUTPUT_DIR=<out> MAKEFUN_REFERENCE_DIR=<kit>/practice/reference \
  MAKEFUN_SCORES_DIR=<scores> node <kit>/program/scorer/score.ts
```

## Files

- `main.ts` — the whole solver (tables, search, driver).
- `LICENSE` — MIT.

## Why not shorter?

The wall for this method is the phase-2 distance distribution: only about
one subgroup element in ten thousand is within 6 phase-2 moves, so reaching
a total of 18 needs a phase-1 enumeration at depth 13–14, which costs
hundreds of millions of nodes per cube. Within the 60 s / 1 CPU budget the
sweet spot is the cap-19/20 region, and the budgets above are tuned to it:
the expensive attempts are the ones that fail (a failed cap-19 costs its
whole budget), so the per-cap budgets and the "stop after an expensive
success" rule keep the run near 28 s while still landing 18–19 move
solutions on about half the cubes.
