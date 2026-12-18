import Link from "next/link";
import { Temporal } from "@js-temporal/polyfill";
import { localDate } from "@/domain/tenders/dashboard";
import type { DashboardEvent } from "@/domain/tenders/dashboard";
import { eventLabels, timeLabel } from "@/components/tenders/labels";

export function CalendarList({ events, zone, now }: { events: DashboardEvent[]; zone: string; now: Date }) {
  const today = localDate(now, zone);
  const week = today.add({ days: 7 });
  const groups = [
    { label: "Сегодня", events: [] as DashboardEvent[] },
    { label: "Следующие 7 дней", events: [] as DashboardEvent[] },
    { label: "Позже", events: [] as DashboardEvent[] },
  ];
  for (const event of events) {
    const day = localDate(new Date(event.at), zone);
    const relative = Temporal.PlainDate.compare(day, today);
    if (relative < 0) continue;
    const index = relative === 0 ? 0 : Temporal.PlainDate.compare(day, week) <= 0 ? 1 : 2;
    groups[index].events.push(event);
  }
  return (
    <div className="calendar-list">
      {groups.map((group) => (
        <section className="panel calendar-day-list" key={group.label}>
          <h2>{group.label}</h2>
          {group.events.length ? <ul>
            {group.events.map((event) => (
              <li key={event.id}>
                <div><span className="subtle">{eventLabels[event.kind]}</span><Link href={`/tenders/${event.lotId}`}>{event.title}</Link><span className="subtle">{event.lotTitle}</span></div>
                <time dateTime={event.at}>{timeLabel(event.at, zone)}</time>
              </li>
            ))}
          </ul> : <p>Сроков нет</p>}
        </section>
      ))}
    </div>
  );
}
