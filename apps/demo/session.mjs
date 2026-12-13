export function sessionSeconds(value) {
  // Local expiry tests can shorten a session, never extend the one-hour cap.
  const seconds = Number(value)
  return Number.isInteger(seconds) && seconds > 0 && seconds < 3600 ? seconds : 3600
}

export function authorize(headers, workspaceId) {
  // The secret is the HttpOnly cookie. Bind the UI to its original workspace
  // too: a tab left open across a session change must not edit the new one.
  return headers.get('Authorization') === `Bearer ${workspaceId}` && headers.get('X-Workspace-Id') === workspaceId
}

export function failure(status, detail) {
  return Response.json({ detail }, { status })
}

export async function readBody(request) {
  if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') return failure(415, 'JSON required.')
  let data
  try { data = await request.json() } catch { return failure(400, 'Invalid JSON.') }
  if (!data || Array.isArray(data) || typeof data !== 'object') return failure(400, 'Expected a JSON object.')
  return data
}
