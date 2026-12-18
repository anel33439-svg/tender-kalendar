"use client";

import Link from "next/link";

export default function WorkspaceError({ reset }: { reset: () => void }) {
  return (
    <section className="panel empty-state">
      <h1>Не удалось загрузить данные</h1>
      <p>Повторите загрузку или откройте список тендеров.</p>
      <div className="button-row">
        <button className="button primary" onClick={reset}>Повторить загрузку</button>
        <Link className="button" href="/tenders">Все тендеры</Link>
      </div>
    </section>
  );
}
