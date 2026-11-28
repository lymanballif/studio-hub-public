import type { ExternalRecord } from "../shared/integrations.js";

export type Fetch = typeof fetch;
export interface QuickBooksConfig {
  clientId: string;
  clientSecret: string;
  environment: "sandbox" | "production";
  redirectURI: string;
}
export interface QuickBooksCredentials {
  realmId: string;
  accessToken: string;
  refreshToken: string;
  accessExpiresAt: number;
  refreshExpiresAt: number;
}

const authorizeURL = "https://appcenter.intuit.com/connect/oauth2";
const tokenURL = "https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer";
const revokeURL = "https://developer.api.intuit.com/v2/oauth2/tokens/revoke";
const minorVersion = "75";
const pageSize = 1000;
export const recordLimit = 20_000;

/** Provider failures carry only fixed text; response bodies can hold tokens or customer data. */
export class ProviderError extends Error {
  constructor(
    message: string,
    public reconnect = false,
  ) {
    super(message);
    this.name = "ProviderError";
  }
}

export function quickBooksConfiguration(
  env: NodeJS.ProcessEnv,
  baseURL: string,
): QuickBooksConfig | null {
  const clientId = env.HELM_QUICKBOOKS_CLIENT_ID?.trim(),
    clientSecret = env.HELM_QUICKBOOKS_CLIENT_SECRET?.trim();
  if (!clientId && !clientSecret) return null;
  if (!clientId || !clientSecret)
    throw new Error(
      "Set both HELM_QUICKBOOKS_CLIENT_ID and HELM_QUICKBOOKS_CLIENT_SECRET",
    );
  const environment = env.HELM_QUICKBOOKS_ENVIRONMENT?.trim() || "sandbox";
  if (environment !== "sandbox" && environment !== "production")
    throw new Error(
      "HELM_QUICKBOOKS_ENVIRONMENT must be sandbox or production",
    );
  return {
    clientId,
    clientSecret,
    environment,
    redirectURI: `${baseURL}/api/integrations/quickbooks/callback`,
  };
}

export function quickBooksAuthorizeURL(
  config: QuickBooksConfig,
  state: string,
) {
  const url = new URL(authorizeURL);
  url.search = new URLSearchParams({
    client_id: config.clientId,
    response_type: "code",
    scope: "com.intuit.quickbooks.accounting",
    redirect_uri: config.redirectURI,
    state,
  }).toString();
  return url.href;
}

const cents = (value: unknown) => {
  const number = Number(value);
  if (!Number.isFinite(number))
    throw new ProviderError(
      "QuickBooks returned an amount Helm could not read.",
    );
  return Math.round(number * 100);
};
const text = (value: unknown, max = 500) =>
  typeof value === "string" ? value.slice(0, max) : "";
const day = (value: unknown) =>
  typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;

export function createQuickBooksClient(
  config: QuickBooksConfig,
  fetchImpl: Fetch,
  now: () => Date,
) {
  const basic =
    "Basic " +
    Buffer.from(`${config.clientId}:${config.clientSecret}`).toString("base64");
  const apiBase =
    config.environment === "production"
      ? "https://quickbooks.api.intuit.com"
      : "https://sandbox-quickbooks.api.intuit.com";
  async function token(
    body: Record<string, string>,
    realmId: string,
  ): Promise<QuickBooksCredentials> {
    let response: Response;
    try {
      response = await fetchImpl(tokenURL, {
        method: "POST",
        headers: {
          Authorization: basic,
          Accept: "application/json",
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams(body).toString(),
        signal: AbortSignal.timeout(20000),
      });
    } catch {
      throw new ProviderError(
        "QuickBooks could not be reached. Try again shortly.",
      );
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new ProviderError(
        response.status === 400 || response.status === 401
          ? "QuickBooks authorization expired or was revoked. Reconnect QuickBooks."
          : "QuickBooks did not accept the authorization request.",
        response.status === 400 || response.status === 401,
      );
    }
    const data = (await response.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    if (
      !data ||
      typeof data.access_token !== "string" ||
      typeof data.refresh_token !== "string"
    )
      throw new ProviderError(
        "QuickBooks returned an incomplete authorization.",
      );
    const at = now().getTime();
    return {
      realmId,
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      accessExpiresAt:
        at + Math.max(60, Number(data.expires_in) || 3600) * 1000,
      refreshExpiresAt:
        at +
        Math.max(3600, Number(data.x_refresh_token_expires_in) || 8640000) *
          1000,
    };
  }
  async function get(
    credentials: QuickBooksCredentials,
    path: string,
    query: Record<string, string> = {},
  ) {
    const url = new URL(
      `${apiBase}/v3/company/${encodeURIComponent(credentials.realmId)}/${path}`,
    );
    url.search = new URLSearchParams({
      ...query,
      minorversion: minorVersion,
    }).toString();
    let response: Response;
    try {
      response = await fetchImpl(url, {
        headers: {
          Authorization: `Bearer ${credentials.accessToken}`,
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(30000),
      });
    } catch {
      throw new ProviderError(
        "QuickBooks could not be reached. No records were changed.",
      );
    }
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 401 || response.status === 403)
        throw new ProviderError(
          "QuickBooks refused access. Reconnect QuickBooks.",
          true,
        );
      if (response.status === 429)
        throw new ProviderError(
          "QuickBooks is limiting requests. Try again in a minute.",
        );
      throw new ProviderError(
        "QuickBooks could not complete the request. No records were changed.",
      );
    }
    const data = (await response.json().catch(() => null)) as Record<
      string,
      any
    > | null;
    if (!data)
      throw new ProviderError(
        "QuickBooks returned a response Helm could not read.",
      );
    return data;
  }
  async function query(
    credentials: QuickBooksCredentials,
    entity: "Invoice" | "Payment",
  ) {
    const rows: Record<string, any>[] = [];
    for (let start = 1; ; start += pageSize) {
      const data = await get(credentials, "query", {
        query: `SELECT * FROM ${entity} STARTPOSITION ${start} MAXRESULTS ${pageSize}`,
      });
      const page = data.QueryResponse?.[entity];
      if (page !== undefined && !Array.isArray(page))
        throw new ProviderError(
          "QuickBooks returned a response Helm could not read.",
        );
      rows.push(...(page ?? []));
      if (rows.length > recordLimit)
        throw new ProviderError(
          `QuickBooks has more than ${recordLimit.toLocaleString("en-US")} ${entity.toLowerCase()} records. Helm does not import partial history.`,
        );
      if (!page || page.length < pageSize) return rows;
    }
  }
  return {
    exchange: (code: string, realmId: string) =>
      token(
        {
          grant_type: "authorization_code",
          code,
          redirect_uri: config.redirectURI,
        },
        realmId,
      ),
    refresh: (credentials: QuickBooksCredentials) =>
      token(
        {
          grant_type: "refresh_token",
          refresh_token: credentials.refreshToken,
        },
        credentials.realmId,
      ),
    async revoke(credentials: QuickBooksCredentials) {
      try {
        const response = await fetchImpl(revokeURL, {
          method: "POST",
          headers: {
            Authorization: basic,
            Accept: "application/json",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ token: credentials.refreshToken }),
          signal: AbortSignal.timeout(15000),
        });
        await response.body?.cancel();
        return response.ok;
      } catch {
        return false;
      }
    },
    async company(credentials: QuickBooksCredentials) {
      const data = await get(
        credentials,
        `companyinfo/${encodeURIComponent(credentials.realmId)}`,
      );
      return {
        name: text(data.CompanyInfo?.CompanyName, 200) || "QuickBooks company",
      };
    },
    async records(
      credentials: QuickBooksCredentials,
    ): Promise<ExternalRecord[]> {
      const preferences = await get(credentials, "preferences");
      const home = text(
        preferences.Preferences?.CurrencyPrefs?.HomeCurrency?.value,
        3,
      );
      const currency = (row: Record<string, any>) =>
        text(row.CurrencyRef?.value, 3) || home || "Unknown";
      const version = (row: Record<string, any>) =>
        `${text(row.SyncToken, 40)}:${text(row.MetaData?.LastUpdatedTime, 40)}`;
      const invoices = (await query(credentials, "Invoice")).map(
        (row): ExternalRecord => ({
          provider: "quickbooks",
          entity: "invoice",
          id: String(row.Id),
          version: version(row),
          number: text(row.DocNumber, 200),
          counterparty: text(row.CustomerRef?.name, 200),
          date: day(row.TxnDate) ?? "",
          dueDate: day(row.DueDate),
          amountCents: cents(row.TotalAmt),
          balanceCents: cents(row.Balance ?? 0),
          currency: currency(row),
          status: text(row.EmailStatus, 40),
          description: text(row.PrivateNote),
          account: "",
          allocations: [],
        }),
      );
      const payments = (await query(credentials, "Payment")).map(
        (row): ExternalRecord => ({
          provider: "quickbooks",
          entity: "payment",
          id: String(row.Id),
          version: version(row),
          number: text(row.PaymentRefNum, 200),
          counterparty: text(row.CustomerRef?.name, 200),
          date: day(row.TxnDate) ?? "",
          dueDate: null,
          amountCents: cents(row.TotalAmt),
          balanceCents: cents(row.UnappliedAmt ?? 0),
          currency: currency(row),
          status: "",
          description: text(row.PrivateNote),
          account: text(row.DepositToAccountRef?.name, 200),
          allocations: (Array.isArray(row.Line) ? row.Line : []).flatMap(
            (line: Record<string, any>) => {
              const linked = (
                Array.isArray(line.LinkedTxn) ? line.LinkedTxn : []
              ).find((item: Record<string, any>) => item.TxnType === "Invoice");
              return linked
                ? [
                    {
                      externalInvoiceId: String(linked.TxnId),
                      amountCents: cents(line.Amount),
                    },
                  ]
                : [];
            },
          ),
        }),
      );
      return [...invoices, ...payments].filter(
        (record) => record.id && record.date,
      );
    },
  };
}
