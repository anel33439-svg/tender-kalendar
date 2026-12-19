import { z } from "zod";
import { defaultLeadTimes, maximumDuration } from "../calendar/schedule";

export const lotDocumentTypes = [
  "application", "technical_proposal", "price_proposal", "participant_questionnaire",
  "compliance_declaration", "bid_security", "contract_security",
] as const;
export const dossierTypes = [
  "registry_extract", "tax_clearance", "charter_documents", "director_appointment",
  "power_of_attorney", "licenses_sro", "financial_statements", "wage_clearance",
] as const;
export const executorRoles = ["specialist", "director", "engineer", "accountant"] as const;
export const documentStatuses = ["not_started", "in_progress", "in_review", "ready", "needs_correction", "not_applicable"] as const;
export const taskStatuses = ["not_started", "in_progress", "in_review", "done", "needs_correction", "not_participating"] as const;
export const scheduleStates = [
  "normal", "due", "critical_insufficient_time", "awaiting_date", "unconfigured", "satisfied_by_dossier",
] as const;
export const taskAnchors = ["submission", "bid_security", "procedure", "contract_security", "contract_signing"] as const;
export const durationUnits = ["business_days", "calendar_days", "hours"] as const;
export const durationBases = ["work", "anchor_offset"] as const;
export const documentStages = ["submission", "contract"] as const;

export const boundedText = (max: number) => z.string().trim().min(1).max(max).refine((text) => !text.includes("\0"));
export const externalUrl = boundedText(2048).refine((value) => {
  const url = URL.parse(value);
  return url && ["https:", "http:"].includes(url.protocol) && !url.username && !url.password;
});
export const documentUrl = externalUrl.refine((value) => {
  const url = URL.parse(value);
  return url && !/[?#]/.test(value) && !/(^|\.)(downloader|uploader)\.disk\.yandex\./i.test(url.hostname);
});
const key = z.string().regex(/^[a-z][a-z0-9_]{0,63}$/);
const duration = z.object({ unit: z.enum(durationUnits), amount: z.int().min(0) })
  .refine(({ unit, amount }) => amount <= maximumDuration[unit]);
const documentFields = {
  title: boundedText(250),
  stage: z.enum(documentStages),
  required: z.boolean(),
};
const documentRule = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("lot"), key: z.enum(lotDocumentTypes), ...documentFields, maxAgeDays: z.null().optional() }),
  z.object({
    kind: z.literal("dossier"), key: z.enum(dossierTypes), ...documentFields,
    maxAgeDays: z.int().min(0).max(3660).nullish(),
  }),
]);
const taskRule = z.object({
  key,
  title: boundedText(250),
  anchor: z.enum(taskAnchors),
  duration: duration.nullable(),
  durationBasis: z.enum(durationBases).optional(),
  executorRole: z.enum(executorRoles),
  prerequisites: z.array(key).max(30),
  preliminary: z.boolean().optional(),
  dossierType: z.enum(dossierTypes).optional(),
});

export const procedureTemplateInput = z.object({
  documents: z.array(documentRule).max(30),
  tasks: z.array(taskRule).min(1).max(50),
}).refine(({ documents, tasks }) => {
  const knownDocuments = new Set(documents.map((item) => item.key));
  const byKey = new Map(tasks.map((item) => [item.key, item]));
  if (knownDocuments.size !== documents.length || byKey.size !== tasks.length) return false;
  if (tasks.some(({ key, prerequisites }) =>
    prerequisites.includes(key) || new Set(prerequisites).size !== prerequisites.length ||
    prerequisites.some((prerequisite) => !byKey.has(prerequisite)))) return false;
  const resolved = new Set<string>();
  while (resolved.size < tasks.length) {
    const prior = resolved.size;
    for (const task of tasks) {
      if (task.prerequisites.every((dependency) => resolved.has(dependency))) resolved.add(task.key);
    }
    if (prior === resolved.size) return false;
  }
  return true;
});

export type ProcedureTemplateInput = z.input<typeof procedureTemplateInput>;
export type DocumentRule = z.output<typeof documentRule>;
export type TaskRule = z.output<typeof taskRule>;
export type DossierType = (typeof dossierTypes)[number];

const lotTitles = [
  "Заявка на участие", "Техническое предложение", "Ценовое предложение", "Анкета участника",
  "Декларация соответствия", "Обеспечение заявки", "Обеспечение контракта",
];
export const dossierTitles = [
  "Выписка из ЕГРЮЛ / ЕГРИП", "Справка об отсутствии задолженности по налогам",
  "Учредительные и регистрационные документы", "Решение или приказ о назначении руководителя",
  "Доверенность", "Сертификаты, лицензии и СРО", "Бухгалтерская отчётность",
  "Справка об отсутствии задолженности по заработной плате",
];
const documents: DocumentRule[] = [
  ...lotDocumentTypes.map((key, index): DocumentRule => ({
    key, title: lotTitles[index], kind: "lot", stage: key === "contract_security" ? "contract" : "submission",
    required: true,
  })),
  ...dossierTypes.map((key, index): DocumentRule => ({
    key, title: dossierTitles[index], kind: "dossier", stage: "submission", required: true,
  })),
];
const lotTask = (
  key: (typeof lotDocumentTypes)[number], overrides: Partial<TaskRule> = {},
): TaskRule => ({
  key, title: lotTitles[lotDocumentTypes.indexOf(key)], anchor: "submission", duration: null,
  executorRole: "specialist", prerequisites: [], ...overrides,
});

export const defaultProcedureRules: ProcedureTemplateInput = {
  documents,
  tasks: [
    lotTask("technical_proposal", {
      executorRole: "engineer", duration: defaultLeadTimes.technicalProposal.start, durationBasis: "anchor_offset",
    }),
    { ...lotTask("technical_proposal"), key: "technical_proposal_check", title: "Проверить техническое предложение",
      duration: defaultLeadTimes.technicalProposal.check, durationBasis: "anchor_offset", prerequisites: ["technical_proposal"] },
    lotTask("price_proposal", { duration: defaultLeadTimes.priceProposal.start, durationBasis: "anchor_offset" }),
    { ...lotTask("price_proposal"), key: "price_proposal_check", title: "Подтвердить ценовое предложение",
      duration: defaultLeadTimes.priceProposal.check, durationBasis: "anchor_offset",
      prerequisites: ["price_proposal"], executorRole: "director" },
    lotTask("participant_questionnaire"),
    lotTask("compliance_declaration"),
    lotTask("bid_security", { anchor: "bid_security", duration: defaultLeadTimes.bidSecurity.start, durationBasis: "anchor_offset" }),
    lotTask("contract_security", { anchor: "contract_security" }),
    { key: "tax_certificate", title: dossierTitles[1], anchor: "submission", duration: defaultLeadTimes.taxCertificate.start,
      executorRole: "accountant", prerequisites: [], preliminary: true, dossierType: "tax_clearance" },
    { key: "director_signature", title: "Подпись директора", anchor: "submission", duration: defaultLeadTimes.directorSignature.start,
      durationBasis: "anchor_offset", executorRole: "director", prerequisites: [] },
    lotTask("application", { prerequisites: ["technical_proposal_check", "price_proposal_check", "participant_questionnaire",
      "compliance_declaration", "bid_security", "director_signature"] }),
    { key: "procedure", title: "Участие в процедуре", anchor: "procedure", duration: null,
      executorRole: "specialist", prerequisites: ["application"] },
    { key: "contract_signing", title: "Подписать контракт", anchor: "contract_signing", duration: null,
      executorRole: "director", prerequisites: ["contract_security"] },
  ],
};
