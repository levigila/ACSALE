import { z } from "zod";

const text = z.string().max(5000);
const id = z.string().min(1).max(128);
const cents = z.number().int().safe().min(-1000000000000).max(1000000000000);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const optionalDate = z.union([date, z.literal("")]);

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
  note: text
}).strict();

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
  owner: text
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

export const documentSchema = z.object({
  entries: z.array(entry).max(10000),
  goals: z.array(goal).max(1000).refine((goals) => goals.some((item) => item.id === "wedding")),
  accounts: z.array(account).max(1000),
  cards: z.array(card).max(1000),
  categories: z.array(text).max(1000),
  weddingAmountConfirmed: z.boolean(),
  couple: couple.optional()
}).strict();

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
