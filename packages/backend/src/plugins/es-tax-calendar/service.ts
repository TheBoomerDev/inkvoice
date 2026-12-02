// Spanish fiscal calendar. Computes, from this install's own data only:
//   - the quarterly VAT self-assessment (modelo 303 régimen común, 420 Canarias)
//   - the annual VAT summary deadlines (390 / 425)
//   - the informative return deadlines that depend on the year's operations
//     (347 per customer, 349 intra-community)
//   - an estimate of the IRPF instalment (modelo 130, estimación directa)
//   - per-quarter "cierre" state: whether the period has unissued drafts.
//
// Nothing here talks to the AEAT. Figures are the business's own bookkeeping,
// converted to the base currency with each row's frozen exchange_rate, so they
// are the numbers an accountant would start from — not a filed declaration.

import { getDb } from "../../database/connection";
import { getSetting, updateSettings } from "../../services/settings.service";

export type EsTaxRegime = "comun" | "canarias" | "foral";

export const REGIMES: readonly EsTaxRegime[] = ["comun", "canarias", "foral"] as const;

export function isRegime(value: unknown): value is EsTaxRegime {
  return typeof value === "string" && (REGIMES as readonly string[]).includes(value);
}

/**
 * Legal form of the business, which decides the profit tax calendar: an
 * autónomo files modelo 130 quarterly, a sociedad files modelo 200 once a year.
 * `null` = not chosen yet, reported as 130 (the pre-existing behaviour) with a
 * note asking for the choice rather than silently assuming one.
 */
export type EsTaxForm = "autonomo" | "sociedad";

export const FORMS: readonly EsTaxForm[] = ["autonomo", "sociedad"] as const;

export function isForm(value: unknown): value is EsTaxForm {
  return typeof value === "string" && (FORMS as readonly string[]).includes(value);
}

const SETTING_REGIME = "es_tax_regime";
const SETTING_FORM = "es_tax_form";
/** Filings marked by a human (or by the automation) as reminded/presented. */
const SETTING_FILED = "es_tax_filed";

export type FiledStatus = "reminder" | "filed";

/** What we know about one filing: a reminder went out, or it was presented. */
export interface FiledRecord {
  status: FiledStatus;
  /** ISO timestamp of the last reminder email (null when there was none). */
  reminder_at: string | null;
  /** ISO timestamp of the "presented to the AEAT" mark (null while pending). */
  filed_at: string | null;
  note: string | null;
}

/** `2026-T3` for a quarter, `2026` for an annual return. */
export function filingPeriod(periodFrom: string | null, periodTo: string | null): string {
  if (!periodFrom || !periodTo) return "anual";
  const wholeYear = periodFrom.endsWith("-01-01") && periodTo.endsWith("-12-31");
  if (wholeYear) return periodFrom.slice(0, 4);
  const month = Number(periodFrom.slice(5, 7));
  return `${periodFrom.slice(0, 4)}-T${Math.floor((month - 1) / 3) + 1}`;
}

export function filingKey(model: string, period: string): string {
  return `${model}:${period}`;
}

export function readFiledState(): Record<string, FiledRecord> {
  const raw = getSetting(SETTING_FILED);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, FiledRecord>;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function writeFiledState(state: Record<string, FiledRecord>): void {
  updateSettings({ [SETTING_FILED]: JSON.stringify(state) });
}

/**
 * Records that a filing has been reminded (pipeline) or presented (human).
 * Keeps both timestamps: a reminder does not replace a previous `filed_at`.
 */
export function markFiled(
  model: string,
  period: string,
  status: FiledStatus,
  note: string | null = null,
  at: string = new Date().toISOString(),
): FiledRecord {
  const state = readFiledState();
  const key = filingKey(model, period);
  const previous = state[key] ?? { status, reminder_at: null, filed_at: null, note: null };
  const next: FiledRecord = {
    status,
    reminder_at: status === "reminder" ? at : previous.reminder_at,
    filed_at: status === "filed" ? at : previous.filed_at,
    note: note ?? previous.note,
  };
  state[key] = next;
  writeFiledState(state);
  return next;
}

/** Removes the mark entirely (a filed declaration was wrong, or a false alarm). */
export function clearFiled(model: string, period: string): boolean {
  const state = readFiledState();
  const key = filingKey(model, period);
  if (!(key in state)) return false;
  delete state[key];
  writeFiledState(state);
  return true;
}

// Invoice states that represent a real, issued operation. Drafts are excluded
// (nothing has accrued yet) and voided rows are excluded (they never existed
// fiscally). Credit notes are included: their amounts are negative, so they
// subtract from the period naturally.
const COUNTED_STATUSES = "('sent','paid','partially_paid','overdue','complete')";

/** Modelo 347 reporting threshold for a single counterparty over the year. */
export const MODEL_347_THRESHOLD = 3005.06;
/** Modelo 130 rate on the cumulative profit under estimación directa. */
const IRPF_RATE = 0.2;

const VAT_MODEL: Record<EsTaxRegime, string | null> = {
  comun: "303",
  canarias: "420",
  foral: null,
};

const ANNUAL_VAT_MODEL: Record<EsTaxRegime, string | null> = {
  comun: "390",
  canarias: "425",
  foral: null,
};

// --- Dates ------------------------------------------------------------------

const pad = (n: number) => String(n).padStart(2, "0");

function isoDate(year: number, month: number, day: number): string {
  return `${year}-${pad(month)}-${pad(day)}`;
}

function lastDayOfMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function todayIso(today: Date): string {
  return `${today.getUTCFullYear()}-${pad(today.getUTCMonth() + 1)}-${pad(today.getUTCDate())}`;
}

/** Whole days from `from` to `to` (positive = to is in the future). */
function daysBetween(from: string, to: string): number {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  return Math.round((b - a) / 86_400_000);
}

/**
 * Modelo 130 instalment deadline for a quarter: the 20th of the month after the
 * quarter ends, so the fourth quarter falls on 20 January of the next year —
 * the same dates as the 303/420 VAT self-assessment.
 */
export function quarterIrpfDeadline(year: number, quarter: number): string {
  return quarter === 4 ? isoDate(year + 1, 1, 20) : isoDate(year, quarter * 3 + 1, 20);
}

export interface QuarterBounds {
  from: string;
  to: string;
  /** Filing deadline of the quarterly VAT return, null where there is none. */
  deadline: string | null;
}

/**
 * Quarter bounds and the VAT filing deadline. The régimen común and the Canary
 * IGIC share the same calendar shape: 20 April, 20 July, 20 October and
 * 30 January for the fourth quarter. Foral territories (Navarra, Álava,
 * Bizkaia, Gipuzkoa) file on their own calendar, which is not modelled here and
 * is reported as null rather than guessed.
 */
export function quarterBounds(year: number, quarter: number, regime: EsTaxRegime): QuarterBounds {
  const startMonth = (quarter - 1) * 3 + 1;
  const endMonth = startMonth + 2;
  const from = isoDate(year, startMonth, 1);
  const to = isoDate(year, endMonth, lastDayOfMonth(year, endMonth));

  let deadline: string | null = null;
  if (regime !== "foral") {
    deadline = quarter === 4 ? isoDate(year + 1, 1, 30) : isoDate(year, endMonth + 1, 20);
  }
  return { from, to, deadline };
}

// --- Config -----------------------------------------------------------------

export interface EsTaxConfig {
  regime: EsTaxRegime;
  fiscal_form: EsTaxForm | null;
  /** company_country setting, so the UI can explain why it is (not) relevant. */
  company_country: string | null;
  currency: string;
}

export function getConfig(): EsTaxConfig {
  const stored = getSetting(SETTING_REGIME);
  const country = getSetting("company_country");
  const storedForm = getSetting(SETTING_FORM);
  return {
    regime: isRegime(stored) ? stored : "comun",
    fiscal_form: isForm(storedForm) ? storedForm : null,
    company_country: country || null,
    currency: getSetting("currency") || getSetting("base_currency") || "EUR",
  };
}

export function setRegime(regime: EsTaxRegime): EsTaxConfig {
  updateSettings({ [SETTING_REGIME]: regime });
  return getConfig();
}

export function setFiscalForm(form: EsTaxForm): EsTaxConfig {
  updateSettings({ [SETTING_FORM]: form });
  return getConfig();
}

// --- Aggregation ------------------------------------------------------------

export interface TaxRateRow {
  rate: number;
  taxable: number;
  tax: number;
}

export interface QuarterRow {
  quarter: number;
  from: string;
  to: string;
  /** Filing model for the period, null in foral territory. */
  model: string | null;
  deadline: string | null;
  /** Days until the deadline; negative once it has passed; null with no deadline. */
  days_left: number | null;
  /**
   * open = period not over · due = period over, deadline ahead · overdue ·
   * closed · no_activity = period with no recorded invoices or expenses (there
   * is nothing to declare, so a passed deadline is not a missed filing).
   */
  state: "open" | "due" | "overdue" | "closed" | "no_activity";
  /** Base imponible of issued invoices (net of credit notes). */
  sales_taxable: number;
  /** IVA repercutido. */
  output_vat: number;
  /** Base imponible of recorded expenses. */
  purchases_taxable: number;
  /** IVA soportado. */
  input_vat: number;
  /** Base de servicios con inversión del sujeto pasivo (EU + fuera de la UE). */
  isp_taxable: number;
  /** IVA autorrepercutido por ISP: suma al devengado y al deducible (efecto neto 0). */
  isp_vat: number;
  /** IVA de importaciones de bienes (DUA), deducible en 32/33. */
  import_vat: number;
  /** IVA extranjero (NL/DE/CN…) soportado como coste: nunca deducible en el 303. */
  foreign_vat: number;
  /** output_vat - input_vat; positive = a ingresar, negative = a compensar. */
  result: number;
  rates: TaxRateRow[];
  invoices: number;
  credit_notes: number;
  expenses: number;
  /** Drafts dated in the period: the quarter cannot be closed while these exist. */
  draft_invoices: number;
}

/**
 * One dated obligation in the year: the deadline, the model, the period it
 * covers and the amount this install's own books produce for it. This is what
 * the calendar view renders, so the UI never has to re-derive dates.
 */
export interface FilingRow {
  /** ISO deadline. */
  date: string;
  /** 303 | 420 | 130 | 200 | 390 | 425 | 347 | 349 */
  model: string;
  kind: "iva" | "irpf" | "is" | "info" | "intracom";
  /** Period the return covers, when it covers one. */
  period_from: string | null;
  period_to: string | null;
  state: "open" | "due" | "overdue" | "no_activity" | "closed";
  /** Amount to enter, when it is computed from the books; null = informational. */
  amount: number | null;
  /** `modelo:periodo`, the key used to mark this filing as reminded/presented. */
  filed_key: string;
  /** Reminder/presented mark, null while the filing has no state of its own. */
  filed: FiledRecord | null;
  /** Extra i18n note key, e.g. "estimate". */
  note: string | null;
}

export interface Customer347Row {
  customer_id: string;
  name: string;
  tax_id: string | null;
  total: number;
  over_threshold: boolean;
}

export interface EsTaxReport {
  year: number;
  today: string;
  regime: EsTaxRegime;
  currency: string;
  company_country: string | null;
  notes: string[];
  quarters: QuarterRow[];
  /** Every dated obligation of the year, sorted by deadline. */
  filings: FilingRow[];
  year_totals: {
    sales_taxable: number;
    output_vat: number;
    purchases_taxable: number;
    input_vat: number;
    /** Base of services under reverse charge (EU + non-EU) for the whole year. */
    isp_taxable: number;
    /** Self-assessed VAT on those services: appears on both sides of the 303. */
    isp_vat: number;
    /** Deductible VAT on imported goods (customs declaration). */
    import_vat: number;
    /** Foreign VAT (NL/DE/CN…) borne as cost: never deductible on the 303. */
    foreign_vat: number;
    result: number;
    draft_invoices: number;
  };
  annual: {
    vat_model: string | null;
    vat_deadline: string | null;
    info_model: string | null;
    info_deadline: string | null;
    info_threshold: number;
    customers_347: Customer347Row[];
    intracom_model: string | null;
    intracom_deadline: string | null;
    irpf_model: string | null;
    irpf_deadline: string | null;
    irpf_estimate: number;
    /** Sociedad: modelo 200, once a year. null for an autónomo. */
    is_model: string | null;
    is_deadline: string | null;
  };
}

interface InvoiceRow {
  id: string;
  issue_date: string;
  type: string | null;
  status: string;
  subtotal: number;
  tax_total: number;
  exchange_rate: number;
  split_rows: number;
  split_taxable: number;
  split_tax: number;
}

interface ExpenseRow {
  expense_date: string;
  taxable: number;
  tax: number;
  /** nacional | intracom | isp_extracom | importacion (see types/expense.ts) */
  vat_regime: string | null;
}

interface RateRow {
  issue_date: string;
  rate: number;
  taxable: number;
  tax: number;
}

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

function quarterOf(isoDateValue: string): number {
  const month = Number(isoDateValue.slice(5, 7));
  return Math.floor((month - 1) / 3) + 1;
}

/**
 * Builds the fiscal calendar for `year`. `today` is injectable so the period
 * states are testable without freezing the clock.
 */
export function buildReport(year: number, today: Date = new Date()): EsTaxReport {
  const db = getDb();
  const config = getConfig();
  const { regime } = config;
  const todayStr = todayIso(today);

  const yearFrom = isoDate(year, 1, 1);
  const yearTo = isoDate(year, 12, 31);

  const invoices = db
    .query(
      `SELECT i.id, i.issue_date, i.type, i.status, i.subtotal, i.tax_total,
              COALESCE(i.exchange_rate, 1) AS exchange_rate,
              (SELECT COUNT(*) FROM invoice_taxes t WHERE t.invoice_id = i.id) AS split_rows,
              (SELECT COALESCE(SUM(t.taxable_amount), 0) FROM invoice_taxes t
                 WHERE t.invoice_id = i.id) AS split_taxable,
              (SELECT COALESCE(SUM(t.tax_amount), 0) FROM invoice_taxes t
                 WHERE t.invoice_id = i.id) AS split_tax
         FROM invoices i
        WHERE i.deleted_at IS NULL
          AND i.status IN ${COUNTED_STATUSES}
          AND i.issue_date >= ?
          AND i.issue_date <= ?`,
    )
    .all(yearFrom, yearTo) as InvoiceRow[];

  const rateRows = db
    .query(
      // Per-rate split comes from the line items: every invoice has them, while
      // the invoice_taxes summary rows only exist for invoices written by
      // releases that materialised them.
      `SELECT i.issue_date, t.tax_rate AS rate,
              SUM(t.line_total * COALESCE(i.exchange_rate, 1)) AS taxable,
              SUM(t.tax_amount * COALESCE(i.exchange_rate, 1)) AS tax
         FROM invoice_items t
         JOIN invoices i ON i.id = t.invoice_id
        WHERE i.deleted_at IS NULL
          AND i.status IN ${COUNTED_STATUSES}
          AND i.issue_date >= ?
          AND i.issue_date <= ?
        GROUP BY i.issue_date, t.tax_rate`,
    )
    .all(yearFrom, yearTo) as RateRow[];

  const expenses = db
    .query(
      `SELECT expense_date,
              amount * COALESCE(exchange_rate, 1) AS taxable,
              tax_amount * COALESCE(exchange_rate, 1) AS tax,
              COALESCE(vat_regime, 'nacional') AS vat_regime
         FROM expenses
        WHERE expense_date >= ? AND expense_date <= ?`,
    )
    .all(yearFrom, yearTo) as ExpenseRow[];

  const drafts = db
    .query(
      `SELECT issue_date, COUNT(*) AS n
         FROM invoices
        WHERE deleted_at IS NULL AND status = 'draft'
          AND issue_date >= ? AND issue_date <= ?
        GROUP BY issue_date`,
    )
    .all(yearFrom, yearTo) as { issue_date: string; n: number }[];

  const quarters: QuarterRow[] = [];

  for (let q = 1; q <= 4; q++) {
    const bounds = quarterBounds(year, q, regime);
    const rates = new Map<number, TaxRateRow>();
    let salesTaxable = 0;
    let outputVat = 0;
    let invoicesCount = 0;
    let creditNotes = 0;

    for (const inv of invoices) {
      if (quarterOf(inv.issue_date) !== q) continue;
      const rate = inv.exchange_rate || 1;
      // Prefer the itemised tax rows; fall back to the invoice totals for
      // invoices written before per-rate tax rows existed.
      const taxable = (inv.split_rows > 0 ? inv.split_taxable : inv.subtotal) * rate;
      const tax = (inv.split_rows > 0 ? inv.split_tax : inv.tax_total) * rate;
      salesTaxable += taxable;
      outputVat += tax;
      if (inv.type === "credit_note") creditNotes++;
      else invoicesCount++;
    }

    for (const row of rateRows) {
      if (quarterOf(row.issue_date) !== q) continue;
      const key = round2(row.rate);
      const acc = rates.get(key) ?? { rate: key, taxable: 0, tax: 0 };
      acc.taxable += row.taxable;
      acc.tax += row.tax;
      rates.set(key, acc);
    }

    let purchasesTaxable = 0;
    let inputVat = 0;
    let expensesCount = 0;
    let ispTaxable = 0;
    let ispVat = 0;
    let importVat = 0;
    let foreignVat = 0;
    for (const exp of expenses) {
      if (quarterOf(exp.expense_date) !== q) continue;
      purchasesTaxable += exp.taxable;
      const regime = exp.vat_regime ?? "nacional";
      if (regime === "intracom" || regime === "isp_extracom") {
        // Invoice without Spanish VAT: the recipient self-assesses at 21 %.
        // The same amount is devengado (10/11 or 12/13) and deducible
        // (36/37 or 28/29), so the result is unchanged but the boxes add up.
        ispTaxable += exp.taxable;
        ispVat += round2((exp.taxable * 21) / 100);
      } else if (regime === "importacion") {
        // Import VAT comes from the customs declaration; fall back to the tax
        // the expense itself carries.
        importVat += exp.tax || round2((exp.taxable * 21) / 100);
      } else if (regime === "iva_extranjero") {
        // The supplier charged its own country's VAT. It can never be deducted
        // on a Spanish 303 (it would need a refund claim in that country), so it
        // stays out of both the reverse-charge lines and the deductible side.
        foreignVat += exp.tax;
      } else {
        inputVat += exp.tax;
      }
      expensesCount++;
    }
    if (ispVat || importVat) {
      outputVat += ispVat + importVat;
      inputVat += ispVat + importVat;
    }

    const draftCount = drafts
      .filter((d) => quarterOf(d.issue_date) === q)
      .reduce((sum, d) => sum + d.n, 0);

    const daysLeft = bounds.deadline ? daysBetween(todayStr, bounds.deadline) : null;
    let state: QuarterRow["state"];
    if (invoicesCount === 0 && expensesCount === 0) state = "no_activity";
    else if (todayStr <= bounds.to) state = "open";
    else if (daysLeft === null) state = "due";
    else if (daysLeft < 0) state = "overdue";
    else state = "due";

    quarters.push({
      quarter: q,
      from: bounds.from,
      to: bounds.to,
      model: VAT_MODEL[regime],
      deadline: bounds.deadline,
      days_left: daysLeft,
      state,
      sales_taxable: round2(salesTaxable),
      output_vat: round2(outputVat),
      purchases_taxable: round2(purchasesTaxable),
      input_vat: round2(inputVat),
      isp_taxable: round2(ispTaxable),
      isp_vat: round2(ispVat),
      import_vat: round2(importVat),
      foreign_vat: round2(foreignVat),
      result: round2(outputVat - inputVat),
      rates: [...rates.values()]
        .map((r) => ({ rate: r.rate, taxable: round2(r.taxable), tax: round2(r.tax) }))
        .sort((a, b) => b.rate - a.rate),
      invoices: invoicesCount,
      credit_notes: creditNotes,
      expenses: expensesCount,
      draft_invoices: draftCount,
    });
  }

  // --- Modelo 347: per-customer yearly volume -------------------------------
  const customers347 = db
    .query(
      `SELECT i.customer_id AS customer_id, c.name AS name, c.tax_id AS tax_id,
              SUM(i.total * COALESCE(i.exchange_rate, 1)) AS total
         FROM invoices i
         LEFT JOIN customers c ON c.id = i.customer_id
        WHERE i.deleted_at IS NULL
          AND i.status IN ${COUNTED_STATUSES}
          AND i.issue_date >= ? AND i.issue_date <= ?
        GROUP BY i.customer_id, c.name, c.tax_id
        HAVING SUM(i.total * COALESCE(i.exchange_rate, 1)) <> 0
        ORDER BY ABS(SUM(i.total * COALESCE(i.exchange_rate, 1))) DESC`,
    )
    .all(yearFrom, yearTo) as {
    customer_id: string;
    name: string | null;
    tax_id: string | null;
    total: number;
  }[];

  const reports347: Customer347Row[] = customers347.map((row) => ({
    customer_id: row.customer_id,
    name: row.name ?? row.customer_id,
    tax_id: row.tax_id ?? null,
    total: round2(row.total),
    over_threshold: Math.abs(row.total) >= MODEL_347_THRESHOLD,
  }));

  const totals = quarters.reduce(
    (acc, q) => ({
      sales_taxable: acc.sales_taxable + q.sales_taxable,
      output_vat: acc.output_vat + q.output_vat,
      purchases_taxable: acc.purchases_taxable + q.purchases_taxable,
      input_vat: acc.input_vat + q.input_vat,
      isp_taxable: acc.isp_taxable + q.isp_taxable,
      isp_vat: acc.isp_vat + q.isp_vat,
      import_vat: acc.import_vat + q.import_vat,
      foreign_vat: acc.foreign_vat + q.foreign_vat,
      draft_invoices: acc.draft_invoices + q.draft_invoices,
    }),
    {
      sales_taxable: 0,
      output_vat: 0,
      purchases_taxable: 0,
      input_vat: 0,
      isp_taxable: 0,
      isp_vat: 0,
      import_vat: 0,
      foreign_vat: 0,
      draft_invoices: 0,
    },
  );

  const notes: string[] = [];
  if (regime === "foral") {
    notes.push("foral_calendar");
  }
  if (regime === "canarias") {
    notes.push("igic_instead_of_iva");
  }
  if (!config.company_country) {
    notes.push("no_company_country");
  }
  if (!config.fiscal_form) {
    notes.push("choose_form");
  }

  // --- Dated obligations of the year ---------------------------------------
  // `null` fiscal_form behaves as "autonomo" (modelo 130) so an install that
  // never chose keeps the figures it had; the note above asks for the choice.
  const sociedad = config.fiscal_form === "sociedad" && regime !== "foral";

  const datedState = (deadline: string): FilingRow["state"] =>
    todayStr <= deadline ? "due" : "overdue";

  const filings: Omit<FilingRow, "filed_key" | "filed">[] = [];
  for (const q of quarters) {
    if (!q.deadline || !q.model) continue;
    filings.push({
      date: q.deadline,
      model: q.model,
      kind: "iva",
      period_from: q.from,
      period_to: q.to,
      state: q.state,
      amount: q.result,
      note: q.state === "no_activity" ? "no_activity" : null,
    });
    if (!sociedad) {
      // Modelo 130 is quarterly too, on the same 20th-of-next-month dates.
      filings.push({
        date: quarterIrpfDeadline(year, q.quarter),
        model: "130",
        kind: "irpf",
        period_from: q.from,
        period_to: q.to,
        state: q.state,
        amount: round2(Math.max(0, q.sales_taxable - q.purchases_taxable) * IRPF_RATE),
        note: "estimate",
      });
    }
  }

  if (regime !== "foral") {
    const annualVatModel = ANNUAL_VAT_MODEL[regime]!;
    filings.push({
      date: isoDate(year + 1, 1, 30),
      model: annualVatModel,
      kind: "iva",
      period_from: yearFrom,
      period_to: yearTo,
      state: datedState(isoDate(year + 1, 1, 30)),
      amount: round2(totals.output_vat - totals.input_vat),
      note: "annual",
    });
    filings.push({
      date: isoDate(year + 1, 2, lastDayOfMonth(year + 1, 2)),
      model: "347",
      kind: "info",
      period_from: yearFrom,
      period_to: yearTo,
      state: datedState(isoDate(year + 1, 2, lastDayOfMonth(year + 1, 2))),
      amount: round2(
        reports347.filter((c) => c.over_threshold).reduce((sum, c) => sum + c.total, 0),
      ),
      note: null,
    });
    filings.push({
      date: isoDate(year + 1, 1, 20),
      model: "349",
      kind: "intracom",
      period_from: yearFrom,
      period_to: yearTo,
      state: datedState(isoDate(year + 1, 1, 20)),
      amount: null,
      note: null,
    });
    if (sociedad) {
      filings.push({
        date: isoDate(year + 1, 7, 25),
        model: "200",
        kind: "is",
        period_from: yearFrom,
        period_to: yearTo,
        state: datedState(isoDate(year + 1, 7, 25)),
        amount: null,
        note: "is_not_computed",
      });
    }
  }

  filings.sort((a, b) =>
    a.date < b.date ? -1 : a.date > b.date ? 1 : a.model.localeCompare(b.model),
  );

  // Attach the reminder/presented mark to every dated obligation so the UI and
  // the reminder automation read one source of truth.
  const filedState = readFiledState();
  const filingsWithMarks: FilingRow[] = filings.map((filing) => {
    const key = filingKey(filing.model, filingPeriod(filing.period_from, filing.period_to));
    return { ...filing, filed_key: key, filed: filedState[key] ?? null };
  });

  return {
    year,
    today: todayStr,
    regime,
    currency: config.currency,
    company_country: config.company_country,
    notes,
    quarters,
    filings: filingsWithMarks,
    year_totals: {
      sales_taxable: round2(totals.sales_taxable),
      output_vat: round2(totals.output_vat),
      purchases_taxable: round2(totals.purchases_taxable),
      input_vat: round2(totals.input_vat),
      isp_taxable: round2(totals.isp_taxable),
      isp_vat: round2(totals.isp_vat),
      import_vat: round2(totals.import_vat),
      foreign_vat: round2(totals.foreign_vat),
      result: round2(totals.output_vat - totals.input_vat),
      draft_invoices: totals.draft_invoices,
    },
    annual: {
      vat_model: ANNUAL_VAT_MODEL[regime],
      vat_deadline: regime === "foral" ? null : isoDate(year + 1, 1, 30),
      info_model: regime === "foral" ? null : "347",
      info_deadline: regime === "foral" ? null : isoDate(year + 1, 2, lastDayOfMonth(year + 1, 2)),
      info_threshold: MODEL_347_THRESHOLD,
      customers_347: reports347,
      intracom_model: regime === "foral" ? null : "349",
      intracom_deadline: regime === "foral" ? null : isoDate(year + 1, 1, 20),
      // An autónomo files 130 quarterly; a sociedad files 200 once a year.
      irpf_model: regime === "foral" || sociedad ? null : "130",
      irpf_deadline: regime === "foral" || sociedad ? null : isoDate(year + 1, 1, 20),
      // Cumulative for the year under estimación directa: 20% of profit.
      irpf_estimate: round2(
        Math.max(0, totals.sales_taxable - totals.purchases_taxable) * IRPF_RATE,
      ),
      is_model: sociedad ? "200" : null,
      is_deadline: sociedad ? isoDate(year + 1, 7, 25) : null,
    },
  };
}
