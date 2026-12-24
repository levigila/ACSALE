import { z } from "zod";

const text = z.string().max(5000);
const id = z.string().min(1).max(128);
const cents = z.number().int().safe().min(-1000000000000).max(1000000000000);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const optionalDate = z.union([date, z.literal("")]);
const financialScope = z.enum(["personal", "partner", "shared"]);

const goalAllocation = z.object({
  destinationType: z.enum(["goal", "reserve"]),
  destinationId: id,
  amountCents: cents.positive()
}).strict();

const entry = z.object({
  id,
  date: optionalDate,
  paymentDate: optionalDate.optional(),
  kind: z.enum(["income", "expense"]),
  amountCents: cents.positive(),
  category: text,
  description: text,
  account: text,
  status: z.enum(["planned", "settled"]),
  confidence: z.enum(["confirmed", "estimated", "pending", "historical", "simulated"]),
  scope: z.enum(["personal", "shared", "partner"]),
  note: text,
  recurringBillId: id.optional(),
  installmentPlanId: id.optional(),
  goalAllocations: z.array(goalAllocation).max(20).optional()
}).strict().superRefine((value, context) => {
  if (value.goalAllocations?.length) {
    if (value.kind !== "income") {
      context.addIssue({ code: "custom", path: ["goalAllocations"], message: "Only income entries can allocate to goals." });
    }
    const total = value.goalAllocations.reduce((sum, allocation) => sum + allocation.amountCents, 0);
    if (total !== value.amountCents) {
      context.addIssue({ code: "custom", path: ["goalAllocations"], message: "Goal allocations must equal the income amount." });
    }
    if (new Set(value.goalAllocations.map((allocation) => allocation.destinationId)).size !== value.goalAllocations.length) {
      context.addIssue({ code: "custom", path: ["goalAllocations"], message: "Goal allocation destinations must be unique." });
    }
  }
});

const goal = z.object({
  id,
  scope: financialScope.optional(),
  name: text,
  targetCents: cents.nonnegative(),
  currentCents: cents.nonnegative(),
  targetDate: optionalDate,
  monthlyContributionCents: cents.nonnegative(),
  priority: z.enum(["high", "normal"])
}).strict();

const account = z.object({
  id,
  scope: financialScope.optional(),
  name: text,
  institution: text,
  type: text,
  openingBalanceCents: cents.nullable(),
  balanceDate: optionalDate,
  owner: text,
  isMealBenefit: z.boolean().optional(),
  isEmergencyReserve: z.boolean().optional(),
  notificationsEnabled: z.boolean().optional(),
  reminderDays: z.array(z.number().int().refine((value) => [0, 1, 3, 7].includes(value))).max(4).optional()
}).strict();

const recurringBill = z.object({
  id,
  scope: financialScope.optional(),
  name: text,
  amountCents: cents.positive().nullable(),
  category: text,
  account: text,
  dueDay: z.number().int().min(1).max(31).nullable(),
  endDate: optionalDate,
  essential: z.boolean(),
  automaticDebit: z.boolean(),
  notificationsEnabled: z.boolean(),
  reminderDays: z.array(z.number().int().refine((value) => [0, 1, 3, 7].includes(value))).max(4)
}).strict();

const card = z.object({
  id,
  scope: financialScope.optional(),
  name: text,
  institution: text,
  limitCents: cents.nonnegative().nullable(),
  usedLimitCents: cents.nonnegative().nullable().optional(),
  closingDay: z.number().int().min(1).max(31).nullable(),
  dueDay: z.number().int().min(1).max(31).nullable(),
  owner: text
}).strict();

const transfer = z.object({
  id,
  date,
  amountCents: cents.positive(),
  fromAccount: text.min(1),
  toAccount: text.min(1),
  status: z.enum(["planned", "settled"]),
  scope: z.enum(["personal", "shared", "partner"]),
  description: text.min(1)
}).strict().refine((value) => value.fromAccount !== value.toAccount, {
  path: ["toAccount"],
  message: "Transfer source and destination must differ."
});

const installmentPlan = z.object({
  id,
  name: text.min(1),
  category: text.min(1),
  account: text.min(1),
  scope: z.enum(["personal", "shared", "partner"]),
  totalCents: cents.positive(),
  entryIds: z.array(id).min(1).max(120)
}).strict();

const distributionValues = z.object({
  reserve: cents.nonnegative(),
  investments: cents.nonnegative(),
  goals: cents.nonnegative(),
  leisure: cents.nonnegative(),
  variable: cents.nonnegative(),
  individual: cents.nonnegative()
}).strict();

const couple = z.object({
  incomeOne: z.string().max(64),
  incomeTwo: z.string().max(64),
  essentials: z.string().max(64),
  saving: z.string().max(64),
  leisure: z.string().max(64),
  distribution: z.object({
    method: z.enum(["intelligent", "50-30-20", "60-20-20", "custom"]),
    essentialBase: z.string().max(64),
    percentages: distributionValues.refine((value) => Object.values(value).every((item) => item <= 100)),
    applied: z.object({ essentialCents: cents.nonnegative(), amounts: distributionValues }).strict().optional()
  }).strict().optional()
}).strict();

const categoryStyle = z.object({
  icon: z.enum(["📁", "💰", "✨", "🏠", "🛒", "🚗", "💊", "📚", "💳", "🔁", "💍", "📱", "🛡️", "🎁", "✈️", "🍽️", "🐾", "🎓", "💡", "🎯"]),
  color: z.string().regex(/^#[\da-fA-F]{6}$/)
}).strict();

export const documentSchema = z.object({
  entries: z.array(entry).max(10000),
  goals: z.array(goal).max(1000).refine((goals) => goals.some((item) => item.id === "wedding")),
  accounts: z.array(account).max(1000),
  cards: z.array(card).max(1000),
  categories: z.array(text).max(1000),
  categoryStyles: z.record(z.string().min(1).max(256), categoryStyle).optional(),
  weddingAmountConfirmed: z.boolean(),
  couple: couple.optional(),
  recurringBills: z.array(recurringBill).max(1000).optional(),
  reserveTargetCents: cents.nonnegative().optional(),
  transfers: z.array(transfer).max(10000).optional(),
  installmentPlans: z.array(installmentPlan).max(1000).optional()
}).strict().superRefine((value, context) => {
  const goalIds = new Set(value.goals.map((item) => item.id));
  const reserveIds = new Set(value.accounts.filter((item) => item.isEmergencyReserve).map((item) => item.id));
  const billIds = new Set((value.recurringBills ?? []).map((item) => item.id));
  const installmentPlanIds = new Set((value.installmentPlans ?? []).map((item) => item.id));
  const installmentEntryIds = new Set((value.installmentPlans ?? []).flatMap((plan) => plan.entryIds));
  const accountNames = new Set(value.accounts.map((item) => item.name));
  const accountOrCardNames = new Set([...value.accounts, ...value.cards].map((item) => item.name));
  for (const [index, item] of (value.transfers ?? []).entries()) {
    if (!accountNames.has(item.fromAccount) || !accountNames.has(item.toAccount)) {
      context.addIssue({ code: "custom", path: ["transfers", index], message: "Unknown transfer account." });
    }
  }
  for (const [index, plan] of (value.installmentPlans ?? []).entries()) {
    if (!accountOrCardNames.has(plan.account)) {
      context.addIssue({ code: "custom", path: ["installmentPlans", index, "account"], message: "Unknown installment account." });
    }
    if (new Set(plan.entryIds).size !== plan.entryIds.length) {
      context.addIssue({ code: "custom", path: ["installmentPlans", index, "entryIds"], message: "Installment entry IDs must be unique." });
    }
  }
  for (const [index, item] of value.entries.entries()) {
    if (item.recurringBillId && !billIds.has(item.recurringBillId)) {
      context.addIssue({ code: "custom", path: ["entries", index, "recurringBillId"], message: "Unknown recurring bill." });
    }
    if (item.installmentPlanId && (!installmentPlanIds.has(item.installmentPlanId) || !installmentEntryIds.has(item.id))) {
      context.addIssue({ code: "custom", path: ["entries", index, "installmentPlanId"], message: "Unknown installment plan or entry." });
    }
    for (const [allocationIndex, allocation] of (item.goalAllocations ?? []).entries()) {
      const exists = allocation.destinationType === "goal"
        ? goalIds.has(allocation.destinationId)
        : reserveIds.has(allocation.destinationId);
      if (!exists) {
        context.addIssue({ code: "custom", path: ["entries", index, "goalAllocations", allocationIndex], message: "Unknown allocation destination." });
      }
    }
  }
  const entriesById = new Map(value.entries.map((entry) => [entry.id, entry]));
  for (const [planIndex, plan] of (value.installmentPlans ?? []).entries()) {
    for (const entryId of plan.entryIds) {
      const installmentEntry = entriesById.get(entryId);
      if (!installmentEntry || installmentEntry.installmentPlanId !== plan.id ||
          installmentEntry.kind !== "expense" || installmentEntry.category !== plan.category ||
          installmentEntry.account !== plan.account || installmentEntry.scope !== plan.scope) {
        context.addIssue({ code: "custom", path: ["installmentPlans", planIndex, "entryIds"], message: "Installment entries must match their plan." });
      }
    }
  }
});

export const updateSchema = z.object({
  version: z.number().int().safe().nonnegative(),
  data: documentSchema
}).strict();

export const financialInsightsSchema = z.object({
  period: z.string().regex(/^\d{4}-\d{2}$/),
  settledIncomeCents: cents.nonnegative(),
  settledExpenseCents: cents.nonnegative(),
  plannedIncomeCents: cents.nonnegative(),
  plannedExpenseCents: cents.nonnegative(),
  goals: z.array(z.object({
    targetCents: cents.nonnegative(),
    currentCents: cents.nonnegative().nullable(),
    monthlyContributionCents: cents.nonnegative(),
    monthsRemaining: z.number().int().min(0).max(1200).nullable(),
    requiredMonthlyCents: cents.nonnegative().nullable()
  }).strict()).max(50)
}).strict();

export const assistantMessageSchema = z.object({
  message: z.string().trim().min(1).max(4000),
  scope: financialScope.default("personal"),
  attachmentText: z.string().max(8000).optional(),
  attachmentImages: z.array(z.object({
    mimeType: z.enum(["image/jpeg", "image/png", "image/webp"]),
    data: z.string().min(1).max(49_000_000)
  }).strict()).max(8).optional(),
  localDate: date
}).strict().superRefine((value, context) => {
  const imageSize = (value.attachmentImages ?? []).reduce((total, image) => total + image.data.length, 0);
  if (imageSize > 49_000_000) {
    context.addIssue({ code: "custom", path: ["attachmentImages"], message: "Image attachments exceed the request limit." });
  }
});

export const assistantEntryProposalSchema = z.object({
  type: z.literal("entry"),
  kind: z.enum(["income", "expense"]),
  amountCents: cents.positive(),
  category: text.min(1),
  description: text.min(1),
  account: text.min(1),
  date: optionalDate,
  paymentDate: optionalDate.optional(),
  status: z.enum(["planned", "settled"]),
  scope: z.enum(["personal", "shared", "partner"])
}).strict();

export const assistantEntryUpdateSchema = z.object({
  type: z.literal("entry_update"),
  entryId: id,
  changes: z.object({
    amountCents: cents.positive().optional(),
    category: text.min(1).optional(),
    description: text.min(1).optional(),
    account: text.min(1).optional(),
    date: optionalDate.optional(),
    paymentDate: optionalDate.optional(),
    status: z.enum(["planned", "settled"]).optional(),
    note: text.optional(),
    goalAllocations: z.array(goalAllocation).max(20).optional()
  }).strict().refine((value) => Object.keys(value).length > 0),
  before: entry.optional(),
  documentVersion: z.number().int().safe().nonnegative().optional(),
  effects: z.array(z.string().max(100000)).max(30000).optional()
}).strict();

export const assistantDeleteProposalSchema = z.object({
  type: z.literal("delete"),
  targetType: z.enum(["entries", "accounts", "cards", "goals", "transfers", "recurringBills", "categories", "installmentPlans"]),
  targetId: text.min(1),
  scope: financialScope.optional(),
  documentVersion: z.number().int().safe().nonnegative().optional(),
  effects: z.array(z.string().max(100000)).max(30000).optional()
}).strict();

export const assistantTransferProposalSchema = z.object({
  type: z.literal("transfer"),
  amountCents: cents.positive(),
  fromAccount: text.min(1),
  toAccount: text.min(1),
  date,
  status: z.enum(["planned", "settled"]),
  scope: z.enum(["personal", "shared", "partner"]),
  description: text.min(1)
}).strict().refine((value) => value.fromAccount !== value.toAccount, {
  path: ["toAccount"], message: "As contas de origem e destino devem ser diferentes."
});

const assistantAccountCreateRecord = z.object({
  collection: z.literal("accounts"),
  name: text.min(1),
  scope: financialScope,
  institution: text.default(""),
  type: text.min(1),
  openingBalanceCents: cents.nullable().default(null),
  balanceDate: optionalDate.default(""),
  isMealBenefit: z.boolean().default(false),
  isEmergencyReserve: z.boolean().default(false),
  notificationsEnabled: z.boolean().default(true),
  reminderDays: z.array(z.number().int().refine((value) => [0, 1, 3, 7].includes(value))).max(4).default([7, 3, 1, 0])
}).strict();

const assistantCardCreateRecord = z.object({
  collection: z.literal("cards"),
  name: text.min(1),
  scope: financialScope,
  institution: text.default(""),
  limitCents: cents.nonnegative().nullable().default(null),
  usedLimitCents: cents.nonnegative().nullable().default(null),
  closingDay: z.number().int().min(1).max(31).nullable().default(null),
  dueDay: z.number().int().min(1).max(31).nullable().default(null)
}).strict();

const assistantRecurringBillCreateRecord = z.object({
  collection: z.literal("recurringBills"),
  name: text.min(1),
  scope: financialScope,
  amountCents: cents.positive().nullable().default(null),
  category: text.min(1),
  account: text.default(""),
  dueDay: z.number().int().min(1).max(31).nullable().default(null),
  endDate: optionalDate.default(""),
  essential: z.boolean().default(false),
  automaticDebit: z.boolean().default(false),
  notificationsEnabled: z.boolean().default(true),
  reminderDays: z.array(z.number().int().refine((value) => [0, 1, 3, 7].includes(value))).max(4).default([7, 3, 1, 0])
}).strict();

export const assistantRecordCreateProposalSchema = z.object({
  type: z.literal("record_create"),
  record: z.discriminatedUnion("collection", [
    assistantAccountCreateRecord,
    assistantCardCreateRecord,
    assistantRecurringBillCreateRecord
  ]),
  documentVersion: z.number().int().safe().nonnegative().optional(),
  effects: z.array(z.string().max(100000)).max(30000).optional()
}).strict();

const assistantAccountChanges = z.object({
  name: text.min(1).optional(),
  scope: financialScope.optional(),
  institution: text.optional(),
  type: text.min(1).optional(),
  openingBalanceCents: cents.nullable().optional(),
  balanceDate: optionalDate.optional(),
  isMealBenefit: z.boolean().optional(),
  isEmergencyReserve: z.boolean().optional(),
  notificationsEnabled: z.boolean().optional(),
  reminderDays: z.array(z.number().int().refine((value) => [0, 1, 3, 7].includes(value))).max(4).optional()
}).strict().refine((value) => Object.keys(value).length > 0);

const assistantCardChanges = z.object({
  name: text.min(1).optional(),
  scope: financialScope.optional(),
  institution: text.optional(),
  limitCents: cents.nonnegative().nullable().optional(),
  usedLimitCents: cents.nonnegative().nullable().optional(),
  closingDay: z.number().int().min(1).max(31).nullable().optional(),
  dueDay: z.number().int().min(1).max(31).nullable().optional()
}).strict().refine((value) => Object.keys(value).length > 0);

const assistantRecurringBillChanges = z.object({
  name: text.min(1).optional(),
  scope: financialScope.optional(),
  amountCents: cents.positive().nullable().optional(),
  category: text.min(1).optional(),
  account: text.optional(),
  dueDay: z.number().int().min(1).max(31).nullable().optional(),
  endDate: optionalDate.optional(),
  essential: z.boolean().optional(),
  automaticDebit: z.boolean().optional(),
  notificationsEnabled: z.boolean().optional(),
  reminderDays: z.array(z.number().int().refine((value) => [0, 1, 3, 7].includes(value))).max(4).optional()
}).strict().refine((value) => Object.keys(value).length > 0);

const assistantTransferChanges = z.object({
  date: date.optional(),
  amountCents: cents.positive().optional(),
  fromAccount: text.min(1).optional(),
  toAccount: text.min(1).optional(),
  status: z.enum(["planned", "settled"]).optional(),
  scope: financialScope.optional(),
  description: text.min(1).optional()
}).strict().refine((value) => Object.keys(value).length > 0);

export const assistantRecordUpdateProposalSchema = z.object({
  type: z.literal("record_update"),
  recordId: id,
  update: z.discriminatedUnion("collection", [
    z.object({ collection: z.literal("accounts"), changes: assistantAccountChanges }).strict(),
    z.object({ collection: z.literal("cards"), changes: assistantCardChanges }).strict(),
    z.object({ collection: z.literal("recurringBills"), changes: assistantRecurringBillChanges }).strict(),
    z.object({ collection: z.literal("transfers"), changes: assistantTransferChanges }).strict()
  ]),
  before: z.record(z.string(), z.unknown()).optional(),
  documentVersion: z.number().int().safe().nonnegative().optional(),
  effects: z.array(z.string().max(100000)).max(30000).optional()
}).strict();

export const assistantGoalProposalSchema = z.object({
  type: z.literal("goal"),
  goalId: id,
  name: text.min(1).optional(),
  targetCents: cents.nonnegative().optional(),
  currentCents: cents.nonnegative().optional(),
  targetDate: optionalDate.optional(),
  monthlyContributionCents: cents.nonnegative().optional()
}).strict().refine((value) => Object.keys(value).some((key) => key !== "type" && key !== "goalId"), {
  message: "A proposta deve alterar ao menos um campo da meta."
});

export const assistantGoalCreateProposalSchema = z.object({
  type: z.literal("goal_create"),
  name: text.min(1),
  scope: financialScope,
  targetCents: cents.positive(),
  targetDate: optionalDate.default(""),
  monthlyContributionCents: cents.nonnegative().default(0)
}).strict();

export const assistantCategoryCreateProposalSchema = z.object({
  type: z.literal("category_create"),
  name: text.min(1).max(100),
  style: categoryStyle.optional(),
  documentVersion: z.number().int().safe().nonnegative().optional(),
  effects: z.array(z.string().max(100000)).max(30000).optional()
}).strict();

export const assistantCategoryUpdateProposalSchema = z.object({
  type: z.literal("category_update"),
  category: text.min(1),
  name: text.min(1).max(100).optional(),
  style: categoryStyle.optional(),
  before: text.optional(),
  documentVersion: z.number().int().safe().nonnegative().optional(),
  effects: z.array(z.string().max(100000)).max(30000).optional()
}).strict().refine((value) => value.name !== undefined || value.style !== undefined, {
  message: "A proposta deve alterar o nome ou o estilo da categoria."
});

export const assistantSettingsUpdateProposalSchema = z.object({
  type: z.literal("settings_update"),
  changes: z.object({
    reserveTargetCents: cents.nonnegative().optional(),
    couple: z.object({
      incomeOne: z.string().max(64).optional(),
      incomeTwo: z.string().max(64).optional(),
      essentials: z.string().max(64).optional(),
      saving: z.string().max(64).optional(),
      leisure: z.string().max(64).optional()
    }).strict().optional(),
    weddingAmountConfirmed: z.boolean().optional()
  }).strict().refine((value) => value.reserveTargetCents !== undefined ||
    value.weddingAmountConfirmed !== undefined ||
    (value.couple !== undefined && Object.keys(value.couple).length > 0)),
  documentVersion: z.number().int().safe().nonnegative().optional(),
  effects: z.array(z.string().max(100000)).max(30000).optional()
}).strict().refine((value) => Object.keys(value.changes).length > 0);

export const assistantCardProposalSchema = z.object({
  type: z.literal("card"),
  cardId: id,
  limitCents: cents.nonnegative().nullable().optional(),
  usedLimitCents: cents.nonnegative().nullable().optional()
}).strict().refine((value) => value.limitCents !== undefined || value.usedLimitCents !== undefined, {
  message: "A proposta deve alterar o limite ou o limite utilizado."
});

const assistantInstallment = z.object({
  amountCents: cents.positive(),
  date,
  status: z.enum(["planned", "settled"])
}).strict();

export const assistantInstallmentProposalSchema = z.object({
  type: z.literal("installment"),
  name: text.min(1),
  category: text.min(1),
  account: text.min(1),
  scope: z.enum(["personal", "shared", "partner"]),
  installments: z.array(assistantInstallment).min(2).max(120)
}).strict().superRefine((value, context) => {
  for (let index = 1; index < value.installments.length; index += 1) {
    if (value.installments[index].date <= value.installments[index - 1].date) {
      context.addIssue({ code: "custom", path: ["installments", index, "date"], message: "Installments must be ordered by date." });
    }
  }
});

export const assistantProposalSchema = z.discriminatedUnion("type", [
  assistantEntryProposalSchema,
  assistantEntryUpdateSchema,
  assistantDeleteProposalSchema,
  assistantTransferProposalSchema,
  assistantRecordCreateProposalSchema,
  assistantRecordUpdateProposalSchema,
  assistantGoalProposalSchema,
  assistantGoalCreateProposalSchema,
  assistantCategoryCreateProposalSchema,
  assistantCategoryUpdateProposalSchema,
  assistantSettingsUpdateProposalSchema,
  assistantCardProposalSchema,
  assistantInstallmentProposalSchema
]);

export const assistantProposalListSchema = z.array(assistantProposalSchema).max(50);

export const assistantProposalEditSchema = z.object({
  proposal: assistantProposalSchema
}).strict();

export const pushSubscriptionSchema = z.object({
  endpoint: z.string().url().startsWith("https://").max(2048),
  keys: z.object({
    p256dh: z.string().min(20).max(256),
    auth: z.string().min(16).max(128)
  }).strict()
}).strict();

export const pushSubscriptionRemovalSchema = z.object({
  endpoint: z.string().url().startsWith("https://").max(2048)
}).strict();
