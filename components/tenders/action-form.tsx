"use client";

import { startTransition, useActionState } from "react";
import type { FormEvent, ReactNode } from "react";

export type FormAction = (previous: { error?: string }, form: FormData) => Promise<{ error?: string }>;

export function ActionForm({ action, children, className, preserveFields = false }: {
  action: FormAction; children: ReactNode; className?: string; preserveFields?: boolean;
}) {
  const [state, formAction, pending] = useActionState(action, {});
  function submitWithoutReset(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    startTransition(() => formAction(fields));
  }

  return (
    <form action={formAction} onSubmit={preserveFields ? submitWithoutReset : undefined}
      className={className} aria-busy={pending}>
      <fieldset className="form-body" disabled={pending}>
        {children}
      </fieldset>
      {state.error && <p className="form-error" role="alert">{state.error}</p>}
    </form>
  );
}
