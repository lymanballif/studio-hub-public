import type {
  BankAccountBalance,
  ExternalRecord,
} from "../shared/integrations.js";
import { ProviderError, recordLimit, type Fetch } from "./quickbooks.js";

const apiBase = "https://api.mercury.com/api/v1";
const pageSize = 1000;
/** Incoming payments older than this are rarely unreconciled; earlier receipts stay manual. */
export const mercuryHistoryDays = 180;

const cents = (value: unknown) => {
  const number = Number(value);
  if (!Number.isFinite(number))
    throw new ProviderError("Mercury returned an amount Helm could not read.");
  return Math.round(number * 100);
};
const text = (value: unknown, max = 500) =>
  typeof value === "string" ? value.slice(0, max) : "";

export function validMercuryToken(token: string) {
  return /^(secret-token:)?[A-Za-z0-9_\-:.]{16,400}$/.test(token);
}

export function createMercuryClient(
  token: string,
  fetchImpl: Fetch,
  now: () => Date,
  timezone: string,
) {
  const authorization = `Bearer ${token.startsWith("secret-token:") ? token : `secret-token:${token}`}`;
  const localDay = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  async function get(path: string, query: Record<string, string> = {}) {
    const url = new URL(apiBase + path);
    url.search = new URLSearchParams(query).toString();
    let response: Response;
    try {
      response = await fetchImpl(url, {
        headers: { Authorization: authorization, Accept: "application/json" },
        signal: AbortSignal.timeout(30000),
      });
    } catch {
      throw new ProviderError(
        "Mercury could not be reached. No records were changed.",
      );
    }
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 401 || response.status === 403)
        throw new ProviderError(
          "Mercury rejected the API token. Connect Mercury again with an active read-only token.",
          true,
        );
      if (response.status === 429)
        throw new ProviderError(
          "Mercury is limiting requests. Try again in a minute.",
        );
      throw new ProviderError(
        "Mercury could not complete the request. No records were changed.",
      );
    }
    const data = (await response.json().catch(() => null)) as Record<
      string,
      any
    > | null;
    if (!data)
      throw new ProviderError(
        "Mercury returned a response Helm could not read.",
      );
    return data;
  }
  async function accounts() {
    const rows: Record<string, any>[] = [];
    let after = "";
    for (;;) {
      const data = await get("/accounts", {
        limit: String(pageSize),
        ...(after ? { start_after: after } : {}),
      });
      if (!Array.isArray(data.accounts))
        throw new ProviderError(
          "Mercury returned a response Helm could not read.",
        );
      rows.push(...data.accounts);
      const next = text(data.page?.nextPage, 100);
      if (
        !next ||
        next === after ||
        !data.accounts.length ||
        rows.length > recordLimit
      )
        return rows;
      after = next;
    }
  }
  return {
    async verify() {
      const rows = await accounts();
      const names = rows
        .map((row) => text(row.legalBusinessName, 200))
        .filter(Boolean);
      return { name: names[0] || "Mercury", accounts: rows.length };
    },
    async sync(): Promise<{
      accountName: string;
      balances: BankAccountBalance[];
      records: ExternalRecord[];
    }> {
      const asOf = now().toISOString();
      const open = (await accounts()).filter(
        (row) =>
          row.status === "active" &&
          (row.type === undefined || row.type === "mercury"),
      );
      const start = new Date(now().getTime() - mercuryHistoryDays * 86400000)
        .toISOString()
        .slice(0, 10);
      const balances: BankAccountBalance[] = [];
      const records: ExternalRecord[] = [];
      for (const account of open) {
        const id = text(account.id, 100),
          name =
            text(account.nickname, 200) ||
            text(account.name, 200) ||
            "Mercury account";
        balances.push({
          id,
          name,
          kind: text(account.kind, 60),
          currentBalanceCents: cents(account.currentBalance),
          availableBalanceCents: cents(account.availableBalance),
          currency: "USD",
          asOf,
        });
        for (let offset = 0; ; offset += pageSize) {
          const data = await get(
            `/account/${encodeURIComponent(id)}/transactions`,
            {
              limit: String(pageSize),
              offset: String(offset),
              start,
              order: "asc",
            },
          );
          if (!Array.isArray(data.transactions))
            throw new ProviderError(
              "Mercury returned a response Helm could not read.",
            );
          for (const row of data.transactions) {
            const amount = cents(row.amount);
            // Only settled incoming money can be a customer receipt. Outgoing
            // payments and card spend are left in Mercury.
            if (amount <= 0 || row.status !== "sent") continue;
            const at = text(row.postedAt, 40) || text(row.createdAt, 40);
            const parsed = new Date(at);
            if (Number.isNaN(parsed.getTime())) continue;
            records.push({
              provider: "mercury",
              entity: "transaction",
              id: text(row.id, 100),
              version: `${row.status}:${at}:${amount}`,
              number:
                text(row.externalMemo, 200) || text(row.bankDescription, 200),
              counterparty: text(row.counterpartyName, 200),
              date: localDay.format(parsed),
              dueDate: null,
              amountCents: amount,
              balanceCents: null,
              currency: "USD",
              status: text(row.kind, 60),
              description: text(row.note, 500),
              account: name,
              allocations: [],
            });
          }
          if (records.length > recordLimit)
            throw new ProviderError(
              `Mercury returned more than ${recordLimit.toLocaleString("en-US")} incoming transactions. Helm does not import partial history.`,
            );
          if (data.transactions.length < pageSize) break;
        }
      }
      return {
        accountName: text(open[0]?.legalBusinessName, 200) || "Mercury",
        balances,
        records: records.filter((record) => record.id),
      };
    },
  };
}
