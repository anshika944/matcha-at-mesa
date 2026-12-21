import type { Edition } from "@/types/newsletter";
import { EmptyState, SectionShell } from "../section-shell";
import { MentorProfile } from "./mentor-profile";

export function MentorSection({ data }: { data: Edition["sections"]["mentors"] }) {
  return (
    <SectionShell sectionKey="mentors" theme="dark">
      {data.mentors.length === 0 ? <EmptyState dark>No mentor has been featured in this edition yet.</EmptyState> : <div className="space-y-8">{data.mentors.map((m) => <MentorProfile key={m.id} mentor={m} />)}</div>}
    </SectionShell>
  );
}
