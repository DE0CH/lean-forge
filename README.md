# Lean Forge

An interactive **Lean 4 & Dependent Type Theory** trainer backed by a persistent warm `lean --server` (LSP) pool, **Term X-Ray** kernel inspection, and **FSRS-5** spaced repetition over a 41-node Concept DAG.

## Features

- **Live Infoview & Term X-Ray (`#drill_xray`):** Every drill checks live against Lean 4 (`v4.37.1`, pure core with zero Mathlib overhead, ~50–150 ms per check). On verification, inspect both the clean elaborated proof term and the explicit kernel term (`pp.explicit`), plus a full kernel axiom audit.
- **FSRS-5 Spaced Repetition over a Concept DAG:** 10 stages (`S0`–`S9`), 41 concept nodes, 129 drills (145 verified targets with parameterized review variants). Daily sessions automatically mix ~60% due reviews, prerequisite decay warm-ups (`R < 0.85`), and unlocked frontier drills (`S ≥ 2.0 days`).
- **5 Compiler-Verified Drill Modes:**
  1. **Term Forge** — raw proof terms only (`by` tactic mode enforced off).
  2. **Term ↔ Tactic Bridge** — translate between tactics and raw proof terms with live Term X-Ray.
  3. **Build-the-Core** — construct `MyAnd`, `MyOr`, `MyFalse`, `MyEq`, `MyNat`, `MyVec`, `MyMonoid`, `Decidable`, `Quot`, and macros inside `namespace Sandbox`.
  4. **Break & Diagnose** — fix real type-theory traps (definitional vs. propositional equality, universe bumps, large elimination, induction generalization, termination).
  5. **Type & Reduction Predict** — rapid recall verified live against Lean.
- **Browser Editor with VS Code Unicode Input:** Type `\to`, `\forall`, `\exists`, `\and`, `\or`, `\not`, `\<`, `\>` + Tab/Space or use the quick-symbol bar.

## Quick Start (Docker)

```bash
docker compose up --build
```

Open `http://localhost:3000`. Progress persists in the `lean-forge-data` volume.

## Local Development

Requires Rust, Node 22 + pnpm, and [elan](https://github.com/leanprover/elan) (Lean 4).

```bash
# 1. Build Lean 4 harness
(cd lean-env && lake build)

# 2. Build frontend
(cd frontend && pnpm install && pnpm build)

# 3. Verify all 126 drills (+ variants) against Lean 4
(cd backend && cargo run -- verify-bank --drills-dir ../drills --lean-env ../lean-env --workers 4)

# 4. Run the server
(cd backend && cargo run -- serve --port 3000 --data-dir ../data --drills-dir ../drills --lean-env ../lean-env --static-dir ../frontend/dist)
```
