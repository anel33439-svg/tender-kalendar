import { requireSpecialistSession } from "@/lib/auth";
import { redirect } from "next/navigation";

export default async function DashboardPage() {
  await requireSpecialistSession();
  redirect("/attention");
}
