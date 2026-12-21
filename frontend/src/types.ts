export type DrillMode = 'term_forge' | 'bridge' | 'build_core' | 'diagnose' | 'predict'

export type NodeStatus =
  | 'locked'
  | 'available'
  | 'learning'
  | 'mastered'
  | 'review_due'
  | 'decaying'

export type Rating = 'again' | 'hard' | 'good' | 'easy'

export type SessionSlotKind = 'prereq_warmup' | 'review' | 'frontier'

export interface StageMeta {
  id: string
  number: number
  title: string
  summary: string
}

export interface DrillSummary {
  id: string
  title: string
  mode: DrillMode
  capstone: boolean
  solved_count: number
  variant_count: number
}

export interface NodeView {
  id: string
  stage_id: string
  title: string
  prereqs: string[]
  primer: string
  example_code: string
  has_lesson: boolean
  lesson_read: boolean
  status: NodeStatus
  stability: number
  retrievability: number
  reps: number
  lapses: number
  due_at: string | null
  drills: DrillSummary[]
}

export interface NodeDetailResponse {
  node: ConceptNode
  stage: StageMeta
  lesson_read: boolean
  status: NodeStatus
  stability: number
  retrievability: number
  reps: number
  drills: DrillSummary[]
}

export interface ProgressSummary {
  total_nodes: number
  total_drills: number
  solved_drills: number
  mastered_nodes: number
  due_nodes: number
  available_nodes: number
}

export interface CurriculumResponse {
  stages: StageMeta[]
  nodes: NodeView[]
  summary: ProgressSummary
}

export interface SessionItem {
  drill_id: string
  node_id: string
  variant_index: number
  kind: SessionSlotKind
  reason: string
}

export interface AttemptRecord {
  id: number
  drill_id: string
  node_id: string
  variant_index: number
  passed: boolean
  hints_used: number
  elapsed_secs: number
  created_at: string
}

export interface SessionResponse {
  items: SessionItem[]
  recent_attempts: AttemptRecord[]
}

export interface ConceptNode {
  id: string
  stage_id: string
  title: string
  prereqs: string[]
  primer: string
  example_code: string
  lesson?: string | null
}

export interface Drill {
  id: string
  node_id: string
  title: string
  mode: DrillMode
  capstone: boolean
  prompt: string
  starter_code: string
  verify_decl: string | null
  expected_type: string | null
  forbid_tactics: boolean
  allowed_axioms: string[]
  hints: string[]
  reference_solution: string
  explanation: string | null
  predict_question: string | null
  predict_choices: string[]
}

export interface DrillDetailResponse {
  drill: Drill
  node: ConceptNode
  variant_index: number
  variant_label: string | null
  total_variants: number
}

export interface XRayInfo {
  name: string
  type: string
  value: string | null
  explicit_value: string | null
  axioms: string[]
}

export interface Diagnostic {
  line: number
  character: number
  severity: number
  message: string
}

export interface CheckApiResponse {
  ok: boolean
  passed: boolean
  status_message: string
  diagnostics: Diagnostic[]
  goal: string | null
  term_goal: string | null
  xray: XRayInfo | null
  rule_violations: string[]
  elapsed_ms: number
  suggested_rating: Rating | null
  explanation: string | null
}

export interface PredictResponse {
  correct: boolean
  correct_index: number
  explanation: string
  lean_output: Diagnostic[]
  suggested_rating: Rating
  elapsed_ms: number
}

export interface ReviewResponse {
  node_id: string
  next_due_in_hours: number
}
