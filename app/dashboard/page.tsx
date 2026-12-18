import { requireSpecialistSession } from "@/lib/auth";

export default async function DashboardPage() {
  await requireSpecialistSession();
  return (
    <main className="mx-auto max-w-3xl px-6 py-12">
      <h1 className="text-3xl font-semibold">Календарь тендеров</h1>
    </main>
  );
}
