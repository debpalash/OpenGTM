import { Link } from "react-router-dom"
import { audienceSubject, type AudienceSubject } from "./audience-subject"

export function AudienceMemberItem({ member }: { member: AudienceSubject }) {
  const subject = audienceSubject(member)
  const score =
    typeof member.snapshot.score === "number" ||
    typeof member.snapshot.score === "string"
      ? String(member.snapshot.score)
      : null
  const content = (
    <>
      <span className="min-w-0">
        <strong className="block truncate font-medium">{subject.name}</strong>
        <span className="sr-only">{subject.kind}</span>
        {subject.detail && <span className="block truncate text-xs text-muted-foreground">{subject.detail}</span>}
      </span>
      {score !== null && <span className="ml-3 shrink-0 text-xs text-muted-foreground">Score {score}</span>}
    </>
  )
  const className =
    "flex items-center justify-between rounded-md px-3 py-3 text-sm hover:bg-muted/60"
  return subject.href ? (
    <Link className={className} to={subject.href}>
      {content}
    </Link>
  ) : (
    <div className={className}>{content}</div>
  )
}
