import { pilot } from "@/db/pilot";
import { signIn } from "@/lib/auth";
import { safeReturnPath } from "@/lib/auth-config";
import { getEnv } from "@/lib/env";

export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  const { callbackUrl, error } = await searchParams;
  const { APP_URL, PILOT_ORGANIZATION_NAME, YANDEX_CLIENT_ID, YANDEX_CLIENT_SECRET } = getEnv();
  const redirectTo = safeReturnPath(typeof callbackUrl === "string" ? callbackUrl : undefined, new URL(APP_URL).origin);
  const configured = Boolean(YANDEX_CLIENT_ID && YANDEX_CLIENT_SECRET);

  async function login() {
    "use server";
    await signIn("yandex", { redirectTo });
  }

  return (
    <main className="mx-auto max-w-md px-6 py-16">
      <p className="mb-2 text-sm text-slate-600">Календарь тендеров</p>
      <h1 className="text-2xl font-semibold">{PILOT_ORGANIZATION_NAME ?? pilot.defaultOrganizationName}</h1>
      <p className="mt-3 text-sm text-slate-600">Войдите с аккаунтом, на который вы получили приглашение.</p>
      {error === "AccessDenied" && (
        <p className="mt-4 rounded-md bg-red-50 p-3 text-sm text-red-800" role="alert">
          Для этого аккаунта нет доступа. Проверьте приглашение и попробуйте снова.
        </p>
      )}
      {error && error !== "AccessDenied" && (
        <p className="mt-4 rounded-md bg-red-50 p-3 text-sm text-red-800" role="alert">
          Не удалось войти. Попробуйте ещё раз.
        </p>
      )}
      {!configured && <p className="mt-4 text-sm text-slate-600" role="status">Вход пока не настроен.</p>}
      <form action={login} className="mt-6">
        <button
          className="rounded-md bg-blue-700 px-4 py-2.5 text-sm font-semibold text-white enabled:hover:bg-blue-800 disabled:opacity-60"
          disabled={!configured}
          type="submit"
        >
          Войти через Яндекс ID
        </button>
      </form>
    </main>
  );
}
