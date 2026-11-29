export const OPEN_QUICK_CHAT = "opengtm:quick-chat"

export interface CompanyChatContext {
  kind: "company"
  recordId: string
  workspaceId: string
  name: string
}

export interface QuickChatRequest {
  draft?: string
  record?: CompanyChatContext
}

export function isCompanyChatContext(value: unknown, workspaceId: string | null): value is CompanyChatContext {
  if (!value || typeof value !== "object" || !workspaceId) return false
  const record = value as Partial<CompanyChatContext>
  return record.kind === "company" && record.workspaceId === workspaceId &&
    typeof record.recordId === "string" && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,254}$/.test(record.recordId) &&
    typeof record.name === "string" && record.name.length > 0 && record.name.length <= 100
}
