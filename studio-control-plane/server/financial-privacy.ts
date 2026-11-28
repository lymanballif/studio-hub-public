/** Narrative checks supplement explicit finance audiences and private fields. */
export function financialNarrative(value: unknown): boolean {
  if (typeof value !== "string" || !value) return false;
  return /[$€£]\s*\d|\b(?:USD|EUR|GBP|CAD|AUD)\s*\d|\b\d[\d,.]*\s*(?:dollars|euros|per\s+hour|\/\s*h(?:our)?)\b|\b(?:salary|salaries|compensation|rate\s*cards?|hourly\s+(?:cost\s+|billing\s+)?rates?|pay\s+rates?|billing\s+rates?|cost\s+rates?|receivables?|payroll|bank\s+(?:balance|account)|invoice|invoices|pricing|project\s+fees?|agreed\s+fees?|contract\s+(?:amount|value)|payment\s+(?:terms|amount)|profit|margin|budget)\b/i.test(
    value,
  );
}

export function financialArtifact(value: unknown): boolean {
  return (
    typeof value === "string" &&
    /\b(?:signed\s+(?:contract|agreement)|executed\s+(?:contract|agreement)|statement\s+of\s+work|SOW|contract|rate\s*card|invoice|pricing|financial|bank\s+statement)\b/i.test(
      value,
    )
  );
}

export function privateFinancialRecord(record: {
  audience?: string;
  title?: string;
  content?: string;
  text?: string;
  context?: string;
  url?: string;
}): boolean {
  return (
    record.audience === "finance" ||
    financialArtifact(record.title) ||
    financialArtifact(record.url) ||
    financialNarrative(record.content) ||
    financialNarrative(record.text) ||
    financialNarrative(record.context) ||
    financialNarrative(record.title)
  );
}

const privateKey = (key: string) =>
  /^(?:.*financial|partneronly|financial|finance|contract|amount|price|ratecard|rate$|fee$|cost$|costrate|hourlyrate|billingrate|payrate|ratecards?|rates|salary|salaries|compensation|payroll|feecents|baselinefeecents|valuecents|probability|amountcents|paidcents|balancecents|currentbalance|availablebalance|bankaccount|revenue|profit|margin|taxcents|budget|contractamount|contractvalue|paymentterms|pricing)/i.test(
    key.replace(/[_-]/g, ""),
  );

/** Also closes passthrough-field extensions, nested rate cards and own rates. */
export function scrubFinancialExtensions(value: unknown): void {
  if (!value || typeof value !== "object") return;
  if (Array.isArray(value)) {
    value.forEach(scrubFinancialExtensions);
    return;
  }
  for (const key of Object.keys(value)) {
    const record = value as Record<string, unknown>;
    // Identifiers and machine-generated values are not narratives. In particular,
    // currency-like UUID segments such as "-cad2-" must survive projection.
    if (
      /^(?:id|ids|date|hash)$/i.test(key) ||
      /(?:Id|Ids|Hash|Date|At|Timestamp)$/.test(key) ||
      /_(?:id|ids|hash|date|at|timestamp)$/i.test(key)
    )
      continue;
    if (key !== "financeAccess" && privateKey(key)) {
      delete record[key];
      continue;
    }
    if (
      typeof record[key] === "string" &&
      (financialNarrative(record[key]) || financialArtifact(record[key]))
    )
      record[key] = "";
    else scrubFinancialExtensions(record[key]);
  }
}

export function redactFinancialText(value: string): string {
  return financialNarrative(value) || financialArtifact(value) ? "" : value;
}
