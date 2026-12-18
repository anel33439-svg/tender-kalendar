"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { CalendarDays, ClipboardList, Files, ListChecks } from "lucide-react";

const sections = [
  { href: "/attention", label: "Внимание", Icon: ListChecks },
  { href: "/tenders", label: "Тендеры", Icon: ClipboardList },
  { href: "/calendar", label: "Календарь", Icon: CalendarDays },
  { href: "/documents", label: "Документы", Icon: Files },
];
export function DashboardNav() {
  const pathname = usePathname();
  return (
    <nav className="work-nav" aria-label="Основная навигация">
      {sections.map(({ href, label, Icon }) => (
        <Link key={href} href={href} aria-current={pathname === href || pathname.startsWith(href + "/") ? "page" : undefined}>
          <Icon size={18} aria-hidden="true" />{label}
        </Link>
      ))}
    </nav>
  );
}
