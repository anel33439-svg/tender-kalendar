import Link from "next/link";

export default function LotNotFound() {
  return <section className="panel empty-state">
    <h1>Лот недоступен</h1><p>Проверьте ссылку или откройте лот из списка тендеров.</p>
    <Link href="/tenders">Все тендеры</Link>
  </section>;
}
