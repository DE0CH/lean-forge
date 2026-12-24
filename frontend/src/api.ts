import type {
  CheckApiResponse,
  CurriculumResponse,
  DrillDetailResponse,
  NodeDetailResponse,
  PredictResponse,
  Rating,
  ReviewResponse,
  SessionResponse,
} from './types'

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...init,
  })
  if (!res.ok) {
    let msg = `HTTP ${res.status}`
    try {
      const body = await res.json()
      if (body && typeof body.error === 'string') msg = body.error
    } catch {
      // keep status message
    }
    throw new Error(msg)
  }
  return res.json() as Promise<T>
}

export function fetchCurriculum(): Promise<CurriculumResponse> {
  return requestJson('/api/curriculum')
}

export function fetchSession(limit = 8): Promise<SessionResponse> {
  return requestJson(`/api/session?limit=${limit}`)
}

export function fetchNode(id: string): Promise<NodeDetailResponse> {
  return requestJson(`/api/nodes/${encodeURIComponent(id)}`)
}

export function markLessonRead(id: string): Promise<{ ok: boolean; node_id: string }> {
  return requestJson(`/api/lessons/${encodeURIComponent(id)}/read`, {
    method: 'POST',
  })
}

export function unmarkLessonRead(id: string): Promise<{ ok: boolean; node_id: string }> {
  return requestJson(`/api/lessons/${encodeURIComponent(id)}/read`, {
    method: 'DELETE',
  })
}

export function fetchDrill(id: string, variant = 0): Promise<DrillDetailResponse> {
  return requestJson(`/api/drills/${encodeURIComponent(id)}?variant=${variant}`)
}

export function checkCode(payload: {
  drill_id: string
  variant_index: number
  code: string
  cursor_line?: number
  cursor_col?: number
  verify: boolean
  hints_used: number
  elapsed_secs: number
}): Promise<CheckApiResponse> {
  return requestJson('/api/check', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

export function submitPredict(payload: {
  drill_id: string
  variant_index: number
  choice_index: number
  elapsed_secs: number
}): Promise<PredictResponse> {
  return requestJson('/api/predict', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

export function submitReview(node_id: string, rating: Rating): Promise<ReviewResponse> {
  return requestJson('/api/review', {
    method: 'POST',
    body: JSON.stringify({ node_id, rating }),
  })
}

export function checkPlayground(payload: {
  code: string
  cursor_line?: number
  cursor_col?: number
}): Promise<CheckApiResponse> {
  return requestJson('/api/playground', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}
