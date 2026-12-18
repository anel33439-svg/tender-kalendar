import type { ReactNode } from "react";
import { dashboardAccess } from "@/lib/dashboard-access";
import { DashboardNav } from "@/components/tenders/dashboard-nav";
import "./workspace.css";

export default async function DashboardLayout({ children }: { children: ReactNode }) {
  const { organization } = await dashboardAccess();
  return (
    <div className="workspace">
      <a className="skip-link" href="#main">К содержимому</a>
      <aside className="sidebar">
        <div className="workspace-brand">
          <div><span className="brand-name">Календарь тендеров</span><span className="org-name">{organization.name}</span></div>
        </div>
        <DashboardNav />
      </aside>
      <main id="main" className="work-content">{children}</main>
    </div>
  );
}
