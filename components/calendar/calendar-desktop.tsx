"use client";

import FullCalendar from "@fullcalendar/react";
import dayGrid from "@fullcalendar/daygrid";
import timeGrid from "@fullcalendar/timegrid";
import luxon from "@fullcalendar/luxon3";
import ru from "@fullcalendar/core/locales/ru";
import type { DashboardEvent } from "@/domain/tenders/dashboard";
import { eventLabels } from "@/components/tenders/labels";

export function CalendarDesktop({ events, zone, now }: { events: DashboardEvent[]; zone: string; now: string }) {
  return (
    <FullCalendar plugins={[dayGrid, timeGrid, luxon]} initialView="dayGridMonth" initialDate={now} locale={ru}
      timeZone={zone} height="auto" showNonCurrentDates={false} weekNumbers={false} allDaySlot={false}
      headerToolbar={{ left: "prev,next today", center: "title", right: "dayGridMonth,timeGridWeek" }}
      buttonIcons={false} buttonText={{ prev: "Назад", next: "Вперёд", month: "Месяц", week: "Неделя", today: "Сегодня" }}
      dayCellDidMount={({ el }) => {
        // Include event text in the gridcell name alongside the day number.
        el.removeAttribute("aria-labelledby");
      }}
      events={events.map((event) => ({
        id: event.id, start: event.at, title: `${event.title} / ${event.lotTitle}`, url: `/tenders/${event.lotId}`,
        classNames: ["calendar-event", "event-" + event.kind], extendedProps: { kind: event.kind },
      }))}
      eventContent={({ event, timeText }) => (
        <span className="calendar-event-copy">
          <span className="calendar-event-type">{eventLabels[event.extendedProps.kind as DashboardEvent["kind"]]} {timeText}</span>
          <span>{event.title}</span>
        </span>
      )}
    />
  );
}
