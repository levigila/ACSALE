import { z } from "zod";

const text = z.string().max(5000);
const id = z.string().min(1).max(128);
const cents = z.number().int().safe().min(-1000000000000).max(1000000000000);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const optionalDate = z.union([date, z.literal("")]);

const goalAllocation = z.object({
  destinationType: z.enum(["goal", "reserve"]),
  destinationId: id,
  amountCents: cents.positive()
}).strict();

const entry = z.object({
  id,
  date,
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
  name: text,
  targetCents: cents.nonnegative(),
  currentCents: cents.nonnegative(),
  targetDate: optionalDate,
  monthlyContributionCents: cents.nonnegative(),
  priority: z.enum(["high", "normal"])
}).strict();

const account = z.object({
  id,
  name: text,
  institution: text,
  type: text,
  openingBalanceCents: cents.nullable(),
  balanceDate: optionalDate,
  owner: text,
  isEmergencyReserve: z.boolean().optional(),
  notificationsEnabled: z.boolean().optional(),
  reminderDays: z.array(z.number().int().refine((value) => [0, 1, 3, 7].includes(value))).max(4).optional()
}).strict();

const recurringBill = z.object({
  id,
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
  name: text,
  institution: text,
  limitCents: cents.nonnegative().nullable(),
  usedLimitCents: cents.nonnegative().nullable().optional(),
  closingDay: z.number().int().min(1).max(31).nullable(),
  dueDay: z.number().int().min(1).max(31).nullable(),
  owner: text
}).strict();

const couple = z.object({
  incomeOne: z.string().max(64),
  incomeTwo: z.string().max(64),
  essentials: z.string().max(64),
  saving: z.string().max(64),
  leisure: z.string().max(64)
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
  reserveTargetCents: cents.nonnegative().optional()
}).strict().superRefine((value, context) => {
  if (value.accounts.filter((item) => item.isEmergencyReserve).length > 1) {
    context.addIssue({ code: "custom", path: ["accounts"], message: "Only one emergency reserve account is allowed." });
  }
  const goalIds = new Set(value.goals.map((item) => item.id));
  const reserveIds = new Set(value.accounts.filter((item) => item.isEmergencyReserve).map((item) => item.id));
  const billIds = new Set((value.recurringBills ?? []).map((item) => item.id));
  for (const [index, item] of value.entries.entries()) {
    if (item.recurringBillId && !billIds.has(item.recurringBillId)) {
      context.addIssue({ code: "custom", path: ["entries", index, "recurringBillId"], message: "Unknown recurring bill." });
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
