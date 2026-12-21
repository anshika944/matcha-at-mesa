import type { Edition } from "@/types/newsletter";
import { EmptyState, SectionShell } from "../section-shell";
import { StudentProfile } from "./student-profile";

export function StudentSection({ data }: { data: Edition["sections"]["students"] }) {
  return (
    <SectionShell sectionKey="students" theme="white" aside={data.heading ? <p className="text-sm font-semibold uppercase tracking-[0.14em] text-muted-teal">{data.heading}</p> : null}>
      {data.students.length === 0 ? <EmptyState>No student has been featured in this edition yet.</EmptyState> : <div className="space-y-20">{data.students.map((s) => <StudentProfile key={s.id} student={s} />)}</div>}
    </SectionShell>
  );
}
