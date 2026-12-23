import Link from "next/link";
import { CalendarClock, CircleAlert, Clock3, FileClock, Split, UserRound } from "lucide-react";
import { riskLabels } from "@/domain/tenders/dashboard";
import type { AttentionItem } from "@/domain/tenders/dashboard";
import { timeLabel } from "@/components/tenders/labels";

const icons = { critical: CircleAlert, source: Split, due: Clock3, expiring: FileClock, owner: UserRound, upcoming: CalendarClock };

export function AttentionQueue({ rows, zone }: { rows: AttentionItem[]; zone: string }) {
  if (!rows.length) {
    return <section className="panel empty-state"><h2>Срочных действий нет</h2><p>Откройте календарь, чтобы проверить будущие сроки.</p><Link href="/calendar">Открыть календарь</Link></section>;
  }
  return (
    <ol className="attention-queue panel" aria-label="Очередь действий" role="list">
      {rows.map((row, index) => {
        const Icon = icons[row.risk];
        return (
          <li key={row.id} data-risk={row.risk} className="queue-item" data-first={rows[index - 1]?.risk !== row.risk}>
            <div className="risk-glyph" aria-hidden="true"><Icon size={18} /></div>
            <div className="queue-copy">
              <span className="risk-label">{row.risk === "owner" && row.title.startsWith("Указать дату:") ? "Не задан срок" :
                row.risk === "owner" && row.title.startsWith("Назначить") ? "Нет ответственного" : riskLabels[row.risk]}</span>
              <Link href={row.href}>{row.title}</Link>
              <span className="subtle">{row.lotTitle}</span>
            </div>
            {row.date && <time className="queue-time" dateTime={row.date.toISOString()}>{timeLabel(row.date, zone)}</time>}
          </li>
        );
      })}
    </ol>
  );
}
