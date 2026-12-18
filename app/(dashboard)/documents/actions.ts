"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { dossierTypes, executorRoles } from "@/domain/documents/templates";
import { createDiskConsent, diskCallbackPath, diskConsentCookie, diskConsentSeconds } from "@/integrations/yandex-disk/oauth";
import { DiskError } from "@/integrations/yandex-disk/types";
import { requireSpecialistSession } from "@/lib/auth";
import { dashboardAccess } from "@/lib/dashboard-access";
import { diskSettings } from "@/lib/disk-config";

type State = { error?: string };
function field(data: FormData, key: string) {
  const value = data.get(key);
  return typeof value === "string" ? value.trim() : "";
}

function describe(error: unknown): State {
  if (error instanceof DiskError) {
    switch (error.code) {
      case "revoke_pending": return { error: "Яндекс ещё не подтвердил отключение. Повторите попытку." };
      case "unconfigured": return { error: "Настройте подключение Яндекс Диска." };
      case "unauthorized": return { error: "Доступ к Яндекс Диску истёк. Отключите Диск и подключите его заново." };
      case "not_found": return { error: "Эта папка или файл больше недоступны. Выберите другой." };
      case "invalid_input":
      case "path_conflict": return { error: "Проверьте путь на Яндекс Диске и повторите действие." };
      default: return { error: "Яндекс Диск недоступен. Попробуйте ещё раз." };
    }
  }
  return { error: "Проверьте даты, ссылку и остальные поля, затем повторите сохранение." };
}

function refresh() {
  revalidatePath("/documents");
  revalidatePath("/attention");
  revalidatePath("/tenders", "layout");
}

export async function connectDisk(): Promise<void> {
  const actor = await requireSpecialistSession();
  const { scope } = await dashboardAccess();
  const settings = diskSettings();
  if (!settings || await scope.yandexDisk(settings).status()) redirect("/documents");
  const consent = createDiskConsent(settings, actor);
  (await cookies()).set(diskConsentCookie, consent.cookie, {
    httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax",
    maxAge: diskConsentSeconds, path: diskCallbackPath,
  });
  redirect(consent.authorizationUrl);
}

export async function disconnectDisk(): Promise<void> {
  const { scope } = await dashboardAccess();
  let outcome = "disconnected";
  try {
    await scope.yandexDisk(diskSettings()).disconnect();
  } catch {
    outcome = "retry";
  }
  refresh();
  redirect(`/documents?disk=${outcome}`);
}

export async function setCorporateFolder(path: string): Promise<State> {
  const { scope } = await dashboardAccess();
  try {
    await scope.yandexDisk(diskSettings()).setBasePath(path);
  } catch (error) {
    return describe(error);
  }
  refresh();
  redirect("/documents?disk=base");
}

export async function saveDossier(type: string, id: string | null, selectedPath: string | null, _state: State, form: FormData): Promise<State> {
  const { scope } = await dashboardAccess();
  try {
    const kind = z.enum(dossierTypes).parse(type);
    const existing = id ? (await scope.listDossierDocuments()).find((row) => row.id === id && row.type === kind) : undefined;
    if (id && !existing) return { error: "Документ не найден. Обновите страницу." };
    const manualUrl = field(form, "externalUrl") || null;
    const selected = selectedPath ? await scope.yandexDisk(diskSettings()).reference(selectedPath) : null;
    const age = field(form, "maxAgeDays");
    const role = field(form, "ownerRole");
    await scope.upsertDossierDocument({
      id: id ?? undefined, type: kind, title: field(form, "title"),
      externalUrl: selected?.externalUrl ?? manualUrl, diskReference: selected?.diskReference ?? (manualUrl === existing?.externalUrl ? undefined : null),
      issuedOn: field(form, "issuedOn") || null, expiresOn: field(form, "expiresOn") || null,
      maxAgeDays: age ? z.coerce.number().int().min(0).max(3660).parse(age) : null,
      ownerRole: role ? z.enum(executorRoles).parse(role) : null,
      version: field(form, "version") || selected?.version || null, comment: field(form, "comment") || null,
    });
  } catch (error) {
    return describe(error);
  }
  refresh();
  redirect(`/documents#dossier-${type}`);
}

export async function linkLotDiskItem(lotId: string, documentId: string, path: string): Promise<State> {
  const { scope } = await dashboardAccess();
  try {
    const { diskReference, externalUrl } = await scope.yandexDisk(diskSettings()).reference(path);
    await scope.updateLotDocument(lotId, documentId, { diskReference, externalUrl });
  } catch (error) {
    return describe(error);
  }
  refresh();
  redirect(`/tenders/${lotId}#doc-${documentId}`);
}

export async function createLotDiskFolders(lotId: string): Promise<State> {
  const { scope } = await dashboardAccess();
  try {
    const lot = await scope.getLot(lotId);
    const notice = lot && await scope.getNotice(lot.noticeId);
    if (!lot || !notice || !lot.sourceListed) return { error: "Лот недоступен. Вернитесь к списку тендеров." };
    await scope.yandexDisk(diskSettings()).createTenderFolderStructure(notice.sourceReference ?? notice.id, lot.lotNumber ?? lot.id);
  } catch (error) {
    return describe(error);
  }
  redirect("/documents?disk=folders");
}
