import Lean

namespace LeanForge

open Lean Elab Command Meta

/--
`#drill_xray <ident>` emits a single JSON line prefixed with `LEAN_FORGE_XRAY:`
containing the declaration's pretty-printed type, elaborated value/proof term,
and transitive kernel axioms (`Lean.collectAxioms`).
-/
elab "#drill_xray " id:ident : command => do
  let name ← liftCoreM <| realizeGlobalConstNoOverloadWithInfo id
  let env ← getEnv
  let some info := env.find? name
    | throwError "declaration `{name}` not found"
  let (typeStr, valueStr, explicitStr) ← liftTermElabM do
    let tyFmt ← ppExpr info.type
    match info.value? (allowOpaque := true) with
    | some val =>
      let fmt ← ppExpr val
      let expFmt ← withOptions (fun o => o.setBool `pp.explicit true) (ppExpr val)
      pure (tyFmt.pretty, some fmt.pretty, some expFmt.pretty)
    | none =>
      pure (tyFmt.pretty, none, none)
  let axioms ← collectAxioms name
  let axiomJson := Json.arr (axioms.map (fun a => Json.str a.toString))
  let obj := Json.mkObj [
    ("name", Json.str name.toString),
    ("type", Json.str typeStr),
    ("value", match valueStr with | some s => Json.str s | none => Json.null),
    ("explicit_value", match explicitStr with | some s => Json.str s | none => Json.null),
    ("axioms", axiomJson)
  ]
  logInfo m!"LEAN_FORGE_XRAY:{obj.compress}"

end LeanForge
