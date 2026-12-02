export interface Expense {
  id: string;
  vendor: string | null;
  category: string | null;
  description: string | null;
  expense_date: string;
  amount: number;
  tax_id: string | null;
  tax_rate: number;
  tax_amount: number;
  total: number;
  currency: string;
  /** Base-currency units per 1 unit of `currency`, frozen at entry. 1 = same as base. */
  exchange_rate: number;
  receipt_reference: string | null;
  /** External download link for the invoice (Google Drive, Dropbox…). */
  attachment_url: string | null;
  /** How the supplier invoiced VAT. Decides the 303 boxes the expense feeds. */
  vat_regime: ExpenseVatRegime;
  /** Supplier's VAT / NIF number, required to file 349 (EU) and 347 (non-EU). */
  vendor_tax_id: string | null;
  customer_id: string | null;
  is_billable: number;
  billed_invoice_id: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

/**
 * VAT treatment of a supplier invoice:
 *  - nacional: Spanish invoice with IVA (deductible 28/29)
 *  - intracom: EU supplier, invoice without IVA → reverse charge (10/11 + 36/37, 349 "I")
 *  - isp_extracom: non-EU supplier of services → reverse charge (12/13 + 28/29, 347 "A")
 *  - importacion: goods imported with a customs declaration (32/33, base from the DUA)
 *  - iva_extranjero: foreign supplier that charged its own VAT (e.g. NL 21 %, CN 6 %).
 *    That VAT is a cost: it is neither Spanish input VAT nor reverse charge, so
 *    it adds to purchases but never to the deductible side of the 303.
 */
export type ExpenseVatRegime =
  | "nacional"
  | "intracom"
  | "isp_extracom"
  | "importacion"
  | "iva_extranjero";

export const EXPENSE_VAT_REGIMES: readonly ExpenseVatRegime[] = [
  "nacional",
  "intracom",
  "isp_extracom",
  "importacion",
  "iva_extranjero",
] as const;

export function isExpenseVatRegime(value: unknown): value is ExpenseVatRegime {
  return typeof value === "string" && (EXPENSE_VAT_REGIMES as readonly string[]).includes(value);
}
