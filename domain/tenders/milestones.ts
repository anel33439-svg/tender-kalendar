export const lotMilestones = [
  { label: "Окончание подачи", calendarLabel: "Подача заявки", fieldLabel: "Ручной срок подачи заявки", official: "sourceSubmissionAt", manual: "manualSubmissionAt" },
  { label: "Дата процедуры", calendarLabel: "Процедура", fieldLabel: "Ручная дата процедуры", official: "sourceProcedureAt", manual: "manualProcedureAt" },
  { label: "Обеспечение заявки", calendarLabel: "Обеспечение заявки", fieldLabel: "Ручной срок обеспечения заявки", official: "sourceBidSecurityAt", manual: "manualBidSecurityAt" },
  { label: "Обеспечение контракта", calendarLabel: "Обеспечение контракта", fieldLabel: "Ручной срок обеспечения контракта", official: "sourceContractSecurityAt", manual: "manualContractSecurityAt" },
  { label: "Срок подписания", calendarLabel: "Подписание контракта", fieldLabel: "Ручной срок подписания контракта", official: "sourceContractSigningAt", manual: "manualContractSigningAt" },
] as const;
