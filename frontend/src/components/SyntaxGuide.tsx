import { FormattedText } from './FormattedText'

interface SyntaxRow {
  token: string
  role: string
  example: string
}

const CORE_TOKENS: SyntaxRow[] = [
  {
    token: '`:`',
    role: 'Type annotation ("has type"). Ends at `)`, `}`, `:=`, `where`, `,`, or dedent.',
    example: '`def n : Nat := 5`',
  },
  {
    token: '`:=`',
    role: 'Starts the definition or proof body in `def`, `theorem`, or `let`.',
    example: '`def double (n : Nat) : Nat := n + n`',
  },
  {
    token: '`=>`',
    role: 'Separates parameters/patterns from body inside `fun` or `match`.',
    example: '`fun x => x + 1`',
  },
  {
    token: '`where`',
    role: 'Opens an indented block of fields (`structure`) or constructors (`inductive`).',
    example: '`structure And (a b : Prop) : Prop where`',
  },
  {
    token: '`name ::`',
    role: 'Inside `structure ... where`: renames the default `mk` constructor. Outside: `x :: xs` is `List.cons`.',
    example: '`intro ::` → creates `And.intro`',
  },
  {
    token: '`|`',
    role: 'Starts a constructor in `inductive`, a case arm in `match`, or a pattern clause on a `def`.',
    example: '`| Or.inl hp => ...`',
  },
  {
    token: '`(x : T)`',
    role: 'Explicit parameter passed by the caller.',
    example: '`def add (x y : Nat) : Nat := x + y`',
  },
  {
    token: '`{α : Type}`',
    role: 'Implicit parameter inferred automatically by Lean at call sites.',
    example: '`def id {α : Type} (x : α) : α := x`',
  },
  {
    token: '`@name`',
    role: 'Disables implicit arguments so every `{...}` parameter becomes explicit.',
    example: '`@id Nat 42`',
  },
  {
    token: '`⟨a, b⟩`',
    role: 'Anonymous constructor for any single-constructor type (like `And.intro`, `Exists.intro`). Type `\\<` / `\\>`.',
    example: '`⟨hp, hq⟩ : P ∧ Q`',
  },
  {
    token: '`_`',
    role: 'Wildcard pattern (ignore value) or placeholder asking Lean to infer a term.',
    example: '`| Result.err _ => 0`',
  },
]

const COLON_BOUNDARIES: Array<{ context: string; example: string; endsAt: string }> = [
  { context: 'Parameter binder', example: '`(x : Nat)` / `{α : Type}`', endsAt: 'Closing `)` or `}`' },
  { context: '`def` / `theorem` header', example: '`def f (x : Nat) : Nat → Nat := ...`', endsAt: '`:=`, `where`, or first `|`' },
  { context: '`structure` / `inductive` header', example: '`structure And (a b : Prop) : Prop where`', endsAt: '`where`' },
  { context: 'Quantifiers `∀` / `∃` / `Σ`', example: '`∀ x : α, P x`', endsAt: 'Comma `,`' },
  { context: 'Field / constructor under `where`', example: '`left : a` / `| inl (h : a) : Or a b`', endsAt: 'Next item at same/lesser indent (or next `|`)' },
  { context: 'Inline annotation', example: '`(42 : Nat)`', endsAt: 'Closing `)`' },
]

const LOGIC_SYMBOLS: SyntaxRow[] = [
  { token: '`→` (`\\to`)', role: 'Function type / implication (right-associative: `A → B → C` = `A → (B → C)`).', example: '`P → Q`' },
  { token: '`∧` (`\\and`)', role: 'Conjunction (`And`). Intro: `And.intro hp hq` / `⟨hp, hq⟩`. Elim: `h.left` / `h.right` / `h.1` / `h.2`.', example: '`P ∧ Q`' },
  { token: '`∨` (`\\or`)', role: 'Disjunction (`Or`). Intro: `Or.inl hp`, `Or.inr hq`. Elim: `match h with ...` or `Or.elim`.', example: '`P ∨ Q`' },
  { token: '`¬` (`\\not`)', role: 'Negation, defined as `P → False`.', example: '`¬P` = `P → False`' },
  { token: '`↔` (`\\iff`)', role: 'Equivalence (`Iff`). Intro: `⟨fwd, bwd⟩`. Elim: `h.mp` / `h.mpr`.', example: '`P ↔ Q`' },
  { token: '`∀` (`\\forall`)', role: 'Dependent function in `Prop`: `(x : α) → P x`. Intro: `fun x => ...`. Elim: `h a`.', example: '`∀ x : Nat, x = x`' },
  { token: '`∃` (`\\exists`)', role: 'Existential in `Prop` (`Exists`). Intro: `⟨w, hw⟩`. Elim: `fun ⟨x, hx⟩ => ...` (into `Prop` only).', example: '`∃ n : Nat, n + n = 4`' },
  { token: '`Σ` (`\\Sigma`)', role: 'Dependent pair in `Type` (`Sigma`). Computable projections `s.1`, `s.2`.', example: '`Σ n : Nat, Fin (n + 1)`' },
  { token: '`Γ ⊢ e : T`', role: 'Natural Deduction judgment / Infoview goal: given assumptions `Γ` (above `⊢`), `e` has type `T`.', example: '`hp : P ⊢ P`' },
]

export function SyntaxGuide() {
  return (
    <div className="lesson-shell">
      <section className="sheet lesson-article">
        <h2 className="lesson-h2">Lean 4 Syntax & Symbol Guide</h2>
        <p className="lesson-p">
          Quick reference for every keyword, delimiter, and logical symbol used in Lean Forge.
          Lean is indentation-sensitive: continuation lines indented further than a header belong
          to that declaration.
        </p>

        <h3 className="lesson-h3">
          <FormattedText text="1. Where does the type after `:` end?" />
        </h3>
        <div className="lesson-table-wrap">
          <table className="lesson-table">
            <thead>
              <tr>
                <th>Context</th>
                <th>Example</th>
                <th>Type ends at</th>
              </tr>
            </thead>
            <tbody>
              {COLON_BOUNDARIES.map((row) => (
                <tr key={row.context}>
                  <td data-label="Context">
                    <FormattedText text={row.context} />
                  </td>
                  <td data-label="Example">
                    <FormattedText text={row.example} />
                  </td>
                  <td data-label="Type ends at">
                    <FormattedText text={row.endsAt} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <h3 className="lesson-h3">2. Core syntax tokens &amp; keywords</h3>
        <div className="lesson-table-wrap">
          <table className="lesson-table">
            <thead>
              <tr>
                <th>Token</th>
                <th>Meaning</th>
                <th>Example</th>
              </tr>
            </thead>
            <tbody>
              {CORE_TOKENS.map((row) => (
                <tr key={row.token}>
                  <td data-label="Token">
                    <FormattedText text={row.token} />
                  </td>
                  <td data-label="Meaning">
                    <FormattedText text={row.role} />
                  </td>
                  <td data-label="Example">
                    <FormattedText text={row.example} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <h3 className="lesson-h3">3. Logic, dependent types &amp; Natural Deduction symbols</h3>
        <div className="lesson-table-wrap">
          <table className="lesson-table">
            <thead>
              <tr>
                <th>Symbol (VS Code input)</th>
                <th>Meaning &amp; rules</th>
                <th>Example</th>
              </tr>
            </thead>
            <tbody>
              {LOGIC_SYMBOLS.map((row) => (
                <tr key={row.token}>
                  <td data-label="Symbol">
                    <FormattedText text={row.token} />
                  </td>
                  <td data-label="Meaning & rules">
                    <FormattedText text={row.role} />
                  </td>
                  <td data-label="Example">
                    <FormattedText text={row.example} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  )
}
