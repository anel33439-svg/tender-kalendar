import Link from "next/link";
import { Folder, FileText } from "lucide-react";
import { z } from "zod";
import { ActionForm } from "@/components/tenders/action-form";
import { Dossier, DossierForm } from "@/components/documents/dossier";
import { dossierTypes, dossierTitles } from "@/domain/documents/templates";
import { diskParent, diskPath, diskRoot, DiskError } from "@/integrations/yandex-disk/types";
import { dashboardAccess } from "@/lib/dashboard-access";
import { diskSettings } from "@/lib/disk-config";
import { connectDisk, disconnectDisk, linkLotDiskItem, setCorporateFolder } from "./actions";

const outcomes: Record<string, string> = {
  denied: "Доступ не подключён. Нажмите «Подключить Яндекс Диск» и подтвердите доступ.",
  connected: "Диск подключён. Выберите корпоративную папку.",
  disconnected: "Доступ отключён. Сохранённые ссылки доступны в досье.",
  retry: "Отключение не подтверждено. Повторите попытку.",
  base: "Корпоративная папка сохранена.",
  folders: "Структура папок создана в корпоративной папке на Яндекс Диске.",
};

export default async function DocumentsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { scope, organization } = await dashboardAccess();
  const settings = diskSettings();
  const disk = scope.yandexDisk(settings);
  const [entries, status, query] = await Promise.all([scope.listDossierDocuments(), disk.status(), searchParams]);
  const connected = Boolean(status && !status.disconnectPending && settings);
  const kind = z.enum(dossierTypes).safeParse(query.type).data;
  const entry = typeof query.entry === "string" ? entries.find((item) => item.id === query.entry && item.type === kind) : undefined;
  const lotId = z.uuid().safeParse(query.lot).data;
  const documentId = z.uuid().safeParse(query.document).data;
  const lotPlan = connected && lotId && documentId ? await scope.getParticipationPlan(lotId).catch(() => null) : null;
  const lotDocument = lotPlan?.documents.find(({ id }) => id === documentId);
  const path = diskPath.safeParse(query.path).data ?? status?.basePath ?? diskRoot;
  const requestedSelection = diskPath.safeParse(query.selected).data;
  const offset = typeof query.offset === "string" && /^\d{1,5}$/.test(query.offset) ? Number(query.offset) : 0;
  const browse = connected && query.browse === "1";
  let items: Awaited<ReturnType<typeof disk.list>> | null = null;
  let browseError: string | null = null;
  if (browse) {
    try {
      items = await disk.list(path, offset);
    } catch (error) {
      browseError = error instanceof DiskError && error.code === "unauthorized"
        ? "Доступ к Яндекс Диску истёк. Отключите Диск и подключите его заново."
        : "Не получилось открыть папку. Вернитесь в корневую папку или повторите попытку.";
    }
  }
  const selected = items?.items.find((item) => item.type === "file" && item.path === requestedSelection)?.path;
  const publishedOutcome = typeof query.disk === "string" && Object.hasOwn(outcomes, query.disk) ? outcomes[query.disk] : null;
  function pickerHref(current: string, page = 0, selectedItem?: string) {
    const params = new URLSearchParams({ browse: "1", path: current, offset: String(page) });
    if (kind) params.set("type", kind);
    if (entry) params.set("entry", entry.id);
    if (lotId && lotDocument) { params.set("lot", lotId); params.set("document", lotDocument.id); }
    if (selectedItem) params.set("selected", selectedItem);
    return `/documents?${params}#disk-picker`;
  }
  return <>
    <header className="page-head"><div><h1>Документы</h1><p>Корпоративное досье и сроки действия</p></div>
      {!status && settings && <form action={connectDisk}><button className="button primary">Подключить Яндекс Диск</button></form>}
    </header>
    {publishedOutcome && <p className="information" role="status">{publishedOutcome}</p>}
    <section className="panel lot-section" aria-labelledby="disk-title">
      <div className="section-head">
        <div><h2 id="disk-title">Яндекс Диск</h2>
          <p>{status?.disconnectPending ? "Отключение ожидает подтверждения" : connected ? "Подключён" : settings ? "Не подключён" : "Подключение не настроено"}</p></div>
        {status && <form action={disconnectDisk}><button className="button">{status.disconnectPending ? "Повторить отключение" : "Отключить"}</button></form>}
      </div>
      {connected && <p className="section-note">Корпоративная папка: {status?.basePath === diskRoot ? "Весь Диск" : status?.basePath?.slice(6) || "Не выбрана"}.{" "}
        <Link href="/documents?browse=1#disk-picker">Открыть папки</Link></p>}
    </section>
    {browse && <section className="panel lot-section" id="disk-picker" aria-labelledby="disk-picker-title">
      <div className="section-head"><div><h2 id="disk-picker-title">Файлы и папки</h2>
        <p className="document-path">{path === diskRoot ? "Весь Диск" : path.slice(6)}</p></div><Link href="/documents">Закрыть</Link></div>
      <div className="dossier-actions section-note">
        {path !== diskRoot && <Link href={pickerHref(diskParent(path))}>На уровень выше</Link>}
        {path !== diskRoot && <Link href={pickerHref(diskRoot)}>Весь Диск</Link>}
        {items && !kind && !lotDocument && <ActionForm action={setCorporateFolder.bind(null, path)}>
          <button className="button">Выбрать корпоративную папку</button></ActionForm>}
      </div>
      {browseError && <p className="section-note" role="alert">{browseError}</p>}
      {items && <ul className="plain-list">{items.items.map((item) =>
        <li className="task-item disk-file" key={item.path}>
          {item.type === "dir"
            ? <><Folder size={17} aria-hidden="true" /><Link href={pickerHref(item.path)}>{item.name}</Link></>
            : <><FileText size={17} aria-hidden="true" /><span>{item.name}</span></>}
          {item.type === "file" && (kind || lotDocument) && <Link href={pickerHref(path, offset, item.path)} aria-label={`Выбрать ${item.name}`}>Выбрать</Link>}
        </li>)}</ul>}
      {items && items.items.length === 0 && <p className="section-note">Папка пуста.</p>}
      <div className="dossier-actions section-note">
        {offset > 0 && <Link href={pickerHref(path, Math.max(0, offset - 50))}>Предыдущие</Link>}
        {items?.nextOffset != null && <Link href={pickerHref(path, items.nextOffset)}>Следующие</Link>}
      </div>
      {selected && (kind || (lotId && lotDocument)) && <div className="section-note">
        {kind ? <><h3>{dossierTitles[dossierTypes.indexOf(kind)]}</h3><DossierForm kind={kind} entry={entry} selectedPath={selected} /></>
          : lotId && lotDocument && <ActionForm action={linkLotDiskItem.bind(null, lotId, lotDocument.id, selected)}>
            <p className="document-path">{selected.slice(6)}</p>
            <button className="button">Привязать к документу «{lotDocument.title}»</button>
          </ActionForm>}
      </div>}
    </section>}
    <Dossier entries={entries} connected={connected} timezone={organization.timezone} now={new Date()} />
  </>;
}
