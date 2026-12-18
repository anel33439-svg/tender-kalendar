import { CalendarDesktop } from "@/components/calendar/calendar-desktop";
import { CalendarList } from "@/components/calendar/calendar-list";
import { calendarEvents } from "@/domain/tenders/dashboard";
import { dashboardAccess } from "@/lib/dashboard-access";

export default async function CalendarPage() {
  const { scope, organization } = await dashboardAccess();
  const events = calendarEvents(await scope.getDashboardData());
  const now = new Date();
  const zone = organization.timezone;
  return (
    <>
      <header className="page-head"><div><h1>Календарь</h1><p>Официальные сроки, ручные даты и задачи · {zone}</p></div></header>
      <div className="panel calendar-desktop" role="region" aria-label="Сетка календаря">
        <CalendarDesktop events={events} zone={zone} now={now.toISOString()} />
      </div>
      <CalendarList events={events} zone={zone} now={now} />
    </>
  );
}
