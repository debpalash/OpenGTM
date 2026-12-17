import { useParams } from "react-router-dom"
import { TaskDetailCard } from "@/components/task-detail-card"
import { PageContent, PageHeader } from "@/design-system/patterns/workbench"

export default function TaskDetailPage() {
  const { jobId } = useParams<{ jobId: string }>()

  if (!jobId) {
    return (
      <div className="workbench-page">
        <PageHeader title="Task" back={{ label: "Tasks", to: "/agents" }} />
        <PageContent>
          <div className="py-12 text-center text-sm text-muted-foreground">Invalid task ID</div>
        </PageContent>
      </div>
    )
  }

  return (
    <div className="workbench-page">
      <TaskDetailCard jobId={jobId} compact={false} />
    </div>
  )
}
