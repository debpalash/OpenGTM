import { ListRow } from "@/design-system/patterns/workbench"
import { audienceSubject, type AudienceSubject } from "./audience-subject"

export function AudienceMemberItem({ member }: { member: AudienceSubject }) {
  const subject = audienceSubject(member)
  const score =
    typeof member.snapshot.score === "number" ||
    typeof member.snapshot.score === "string"
      ? String(member.snapshot.score)
      : null
  return (
    <ListRow
      to={subject.href ?? undefined}
      title={
        <>
          {subject.name}
          <span className="sr-only"> {subject.kind}</span>
        </>
      }
      detail={subject.detail || undefined}
      meta={
        score !== null ? (
          <span>
            <span className="sr-only">Score </span>
            {score}
          </span>
        ) : undefined
      }
    />
  )
}
