import { createHash } from "node:crypto";
import type {
  CrmCaptureRecord,
  CrmCaptureSelection,
} from "../shared/crm-capture.js";
export class CaptureProviderError extends Error {
  constructor(
    message: string,
    public status = 502,
    public retryAfterSeconds = 0,
    public reconnect = false,
  ) {
    super(message);
  }
}
export interface GoogleCaptureConfiguration {
  clientId: string;
  clientSecret: string;
  redirectURI: string;
}
export interface GoogleCaptureTokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  scope: string;
}
export interface CaptureCursor {
  scanId?: string;
  mailPage?: string;
  calendarPage?: string;
  mailDone?: boolean;
  calendarDone?: boolean;
  windowStart?: string;
}
type Json = Record<string, any>;
const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me";
const CALENDAR = "https://www.googleapis.com/calendar/v3";
export function googleCaptureConfiguration(
  env: NodeJS.ProcessEnv,
  baseURL: string,
): GoogleCaptureConfiguration | null {
  if (!env.HELM_CRM_GOOGLE_CLIENT_ID || !env.HELM_CRM_GOOGLE_CLIENT_SECRET)
    return null;
  return {
    clientId: env.HELM_CRM_GOOGLE_CLIENT_ID,
    clientSecret: env.HELM_CRM_GOOGLE_CLIENT_SECRET,
    redirectURI: `${baseURL.replace(/\/$/, "")}/api/crm/capture/google/callback`,
  };
}
export function captureScopes(selection: CrmCaptureSelection) {
  return [
    `https://www.googleapis.com/auth/gmail.${selection.visibility === "body" ? "readonly" : "metadata"}`,
    ...(selection.includeCalendar
      ? [
          "https://www.googleapis.com/auth/calendar.events.readonly",
          "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
        ]
      : []),
  ];
}
export function googleCaptureAuthorization(
  config: GoogleCaptureConfiguration,
  state: string,
  verifier: string,
  selection: CrmCaptureSelection,
) {
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectURI,
    response_type: "code",
    scope: captureScopes(selection).join(" "),
    access_type: "offline",
    prompt: "consent",
    state,
    login_hint: selection.mailbox,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
  }).toString();
  return url.toString();
}
export async function captureJson(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit = {},
): Promise<Json> {
  const signal = init.signal
    ? AbortSignal.any([init.signal, AbortSignal.timeout(20_000)])
    : AbortSignal.timeout(20_000);
  signal.throwIfAborted();
  const response = await fetchImpl(url, { ...init, signal, redirect: "error" });
  if (signal.aborted) {
    void response.body?.cancel();
    signal.throwIfAborted();
  }
  if (!response.ok) {
    void response.body?.cancel();
    const retry = Number(response.headers.get("retry-after"));
    throw new CaptureProviderError(
      response.status === 429
        ? "Google is limiting requests. Wait before syncing again."
        : response.status === 401 || response.status === 403
          ? "Google access is unavailable. Reconnect with the required read-only permissions."
          : "Google could not complete this request. Try again later.",
      response.status === 429 ? 429 : 502,
      Number.isFinite(retry) ? Math.min(3600, Math.max(30, retry)) : 60,
      response.status === 401 || response.status === 403,
    );
  }
  if (Number(response.headers.get("content-length") ?? 0) > 2_000_000) {
    void response.body?.cancel();
    throw new CaptureProviderError(
      "Google returned more data than this pilot can safely process.",
    );
  }
  const reader = response.body?.getReader();
  if (!reader)
    throw new CaptureProviderError("Google returned an empty response.");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 2_000_000) {
        await reader.cancel();
        throw new CaptureProviderError(
          "Google returned more data than this pilot can safely process.",
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new CaptureProviderError("Google returned an unreadable response.");
  }
}
export async function exchangeCaptureCode(
  config: GoogleCaptureConfiguration,
  code: string,
  verifier: string,
  fetchImpl: typeof fetch,
  now: number,
  signal: AbortSignal,
): Promise<GoogleCaptureTokens> {
  const data = await captureJson(
    fetchImpl,
    "https://oauth2.googleapis.com/token",
    {
      method: "POST",
      signal,
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        code,
        code_verifier: verifier,
        redirect_uri: config.redirectURI,
        grant_type: "authorization_code",
      }),
    },
  );
  if (
    typeof data.access_token !== "string" ||
    typeof data.refresh_token !== "string"
  )
    throw new CaptureProviderError(
      "Google did not grant offline access. Reconnect and allow the requested permissions.",
    );
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresAt: now + Math.min(Number(data.expires_in) || 3600, 86400) * 1000,
    scope: String(data.scope ?? ""),
  };
}
export async function refreshCaptureTokens(
  config: GoogleCaptureConfiguration,
  tokens: GoogleCaptureTokens,
  fetchImpl: typeof fetch,
  now: number,
  signal: AbortSignal,
): Promise<GoogleCaptureTokens> {
  if (tokens.expiresAt > now + 60_000) return tokens;
  const data = await captureJson(
    fetchImpl,
    "https://oauth2.googleapis.com/token",
    {
      method: "POST",
      signal,
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        refresh_token: tokens.refreshToken,
        grant_type: "refresh_token",
      }),
    },
  );
  if (typeof data.access_token !== "string")
    throw new CaptureProviderError(
      "Google access expired. Reconnect this mailbox.",
    );
  return {
    ...tokens,
    accessToken: data.access_token,
    refreshToken: data.refresh_token ?? tokens.refreshToken,
    expiresAt: now + Math.min(Number(data.expires_in) || 3600, 86400) * 1000,
  };
}
const clean = (value: unknown, max = 500) =>
  typeof value === "string" ? value.replace(/\u0000/g, "").slice(0, max) : "";
export function captureEmails(value: unknown): string[] {
  const found =
    clean(value, 12000).match(
      /[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9](?:[A-Z0-9.-]*[A-Z0-9])?\.[A-Z]{2,}/gi,
    ) ?? [];
  return [...new Set(found.map((email) => email.toLowerCase()))].slice(0, 50);
}
const isInternal = (email: string, selection: CrmCaptureSelection) =>
  email === selection.mailbox ||
  selection.internalDomains.includes(email.split("@")[1] ?? "");
function recordBase(
  provider: "gmail" | "google-calendar",
  externalId: string,
  now: Date,
): CrmCaptureRecord {
  return {
    id: `capture-${createHash("sha256")
      .update(provider + ":" + externalId)
      .digest("hex")}`,
    revision: 1,
    provider,
    externalId,
    sourceEventId: externalId,
    kind: provider === "gmail" ? "email" : "meeting",
    subject: "",
    content: "",
    email: "",
    name: "",
    company: "",
    participants: [],
    occurredAt: now.toISOString(),
    receivedAt: now.toISOString(),
    direction: "unknown",
    meetingStatus: null,
    meetingStartsAt: null,
    meetingEndsAt: null,
    sourceUrl: "",
    referrer: "",
    campaign: {},
    ownerId: null,
    responseDueAt: null,
    visibility: "metadata",
    suppressed: false,
    suppressionReason: "",
  };
}
const bodyText = (part: Json): string => {
  if (part.filename) return "";
  if (part.mimeType === "text/plain" && typeof part.body?.data === "string")
    return Buffer.from(part.body.data.slice(0, 24000), "base64url")
      .toString("utf8")
      .slice(0, 12000);
  return Array.isArray(part.parts)
    ? part.parts.slice(0, 20).map(bodyText).join("\n").slice(0, 12000)
    : "";
};
export function normalizeCaptureMessage(
  message: Json,
  selection: CrmCaptureSelection,
  now: Date,
): CrmCaptureRecord | null {
  if (typeof message.id !== "string") return null;
  const labels = Array.isArray(message.labelIds) ? message.labelIds : [];
  if (
    labels.some((label) => ["TRASH", "SPAM", "DRAFT"].includes(label)) ||
    !selection.labelIds.some((label) => labels.includes(label))
  )
    return null;
  const headers = Array.isArray(message.payload?.headers)
    ? message.payload.headers
    : [];
  const header = (name: string) =>
    clean(
      headers.find(
        (item: Json) => String(item.name).toLowerCase() === name.toLowerCase(),
      )?.value,
      12000,
    );
  if (
    /private|confidential|personal/i.test(header("Sensitivity")) ||
    (header("Auto-Submitted") &&
      header("Auto-Submitted").toLowerCase() !== "no") ||
    /bulk|list|junk/i.test(header("Precedence")) ||
    header("List-Id")
  )
    return null;
  const from = captureEmails(header("From")),
    recipients = captureEmails([header("To"), header("Cc")].join(","));
  const participants = [...new Set([...from, ...recipients])];
  if (participants.some((email) => selection.excludedEmails.includes(email)))
    return null;
  const external = participants.filter(
    (email) => !isInternal(email, selection),
  );
  if (!external.length) return null;
  const timestamp = Number(message.internalDate);
  if (
    !Number.isFinite(timestamp) ||
    timestamp < now.getTime() - selection.historyDays * 86400000 ||
    timestamp > now.getTime() + 86400000
  )
    return null;
  const outbound =
    labels.includes("SENT") ||
    from.some((email) => isInternal(email, selection));
  const record = recordBase("gmail", `${selection.mailbox}:${message.id}`, now);
  return {
    ...record,
    subject: header("Subject").slice(0, 500),
    content:
      selection.visibility === "body" ? bodyText(message.payload ?? {}) : "",
    email:
      (outbound
        ? external[0]
        : from.find((email) => !isInternal(email, selection))) ??
      external[0] ??
      "",
    participants: external,
    direction: outbound ? "outbound" : from.length ? "inbound" : "unknown",
    occurredAt: new Date(timestamp).toISOString(),
    visibility: selection.visibility,
    sourceUrl: `https://mail.google.com/mail/u/${encodeURIComponent(selection.mailbox)}/#all/${encodeURIComponent(message.threadId ?? message.id)}`,
  };
}
export function normalizeCaptureMeeting(
  event: Json,
  selection: CrmCaptureSelection,
  now: Date,
): CrmCaptureRecord | null {
  if (
    typeof event.id !== "string" ||
    ["private", "confidential"].includes(event.visibility) ||
    (event.eventType && event.eventType !== "default")
  )
    return null;
  const attendees = Array.isArray(event.attendees) ? event.attendees : [];
  if (
    attendees.some(
      (person: Json) => person.self && person.responseStatus === "declined",
    )
  )
    return null;
  const participants = [
    ...new Set([
      ...attendees.flatMap((person: Json) => captureEmails(person.email)),
      ...captureEmails(event.organizer?.email),
    ]),
  ];
  if (participants.some((email) => selection.excludedEmails.includes(email)))
    return null;
  const external = participants.filter(
    (email) => !isInternal(email, selection),
  );
  if (!external.length) return null;
  const starts =
      event.start?.dateTime ??
      (event.start?.date ? `${event.start.date}T00:00:00.000Z` : null),
    ends =
      event.end?.dateTime ??
      (event.end?.date ? `${event.end.date}T00:00:00.000Z` : null);
  if (!starts || !Number.isFinite(Date.parse(starts))) return null;
  const record = recordBase(
    "google-calendar",
    `${selection.mailbox}:${selection.calendarId}:${event.id}`,
    now,
  );
  // An elapsed scheduled event is not evidence that a meeting happened.
  return {
    ...record,
    subject: clean(event.summary),
    content:
      selection.visibility === "body" ? clean(event.description, 12000) : "",
    email: external[0] ?? "",
    participants: external,
    occurredAt: clean(event.updated) || now.toISOString(),
    visibility: selection.visibility,
    meetingStartsAt: starts,
    meetingEndsAt: ends,
    meetingStatus: event.status === "cancelled" ? "cancelled" : "scheduled",
    sourceUrl: "",
  };
}
export function createGoogleCaptureClient(
  fetchImpl: typeof fetch,
  tokens: GoogleCaptureTokens,
  signal: AbortSignal,
) {
  const get = (url: string) =>
    captureJson(fetchImpl, url, {
      headers: { Authorization: `Bearer ${tokens.accessToken}` },
      signal,
    });
  return {
    async identity(includeCalendar: boolean) {
      const profile = await get(`${GMAIL}/profile`),
        labels = await get(`${GMAIL}/labels`);
      const calendars = includeCalendar
        ? await get(`${CALENDAR}/users/me/calendarList?maxResults=100`)
        : { items: [] };
      return {
        email: clean(profile.emailAddress).toLowerCase(),
        labels: (labels.labels ?? []).map((item: Json) => ({
          id: clean(item.id),
          name: clean(item.name),
        })),
        calendars: (calendars.items ?? [])
          .filter((item: Json) => item.accessRole !== "freeBusyReader")
          .map((item: Json) => ({
            id: clean(item.id),
            name: clean(item.summary),
          })),
      };
    },
    async scan(
      selection: CrmCaptureSelection,
      cursor: CaptureCursor,
      now: Date,
    ) {
      const records: CrmCaptureRecord[] = [],
        removed: {
          provider: "gmail" | "google-calendar";
          externalId: string;
          cancelledAt?: string;
        }[] = [];
      const next = {
        ...cursor,
        windowStart:
          cursor.windowStart ??
          new Date(
            now.getTime() - selection.historyDays * 86400000,
          ).toISOString(),
      };
      if (!next.mailDone) {
        const url = new URL(`${GMAIL}/messages`);
        url.searchParams.set("maxResults", "50");
        url.searchParams.set("includeSpamTrash", "false");
        for (const label of selection.labelIds)
          url.searchParams.append("labelIds", label);
        if (next.mailPage) url.searchParams.set("pageToken", next.mailPage);
        if (selection.visibility === "body")
          url.searchParams.set(
            "q",
            `after:${Math.floor(Date.parse(next.windowStart!) / 1000)}`,
          );
        const page = await get(url.toString());
        for (const item of (page.messages ?? []).slice(0, 50)) {
          if (typeof item.id !== "string") continue;
          const message = await get(
            `${GMAIL}/messages/${encodeURIComponent(item.id)}?format=${selection.visibility === "body" ? "full" : "metadata"}`,
          );
          const record = normalizeCaptureMessage(message, selection, now);
          if (record) records.push(record);
          else
            removed.push({
              provider: "gmail",
              externalId: `${selection.mailbox}:${item.id}`,
            });
        }
        next.mailPage = clean(page.nextPageToken, 4000) || undefined;
        next.mailDone = !next.mailPage;
      }
      if (selection.includeCalendar && !next.calendarDone) {
        const url = new URL(
          `${CALENDAR}/calendars/${encodeURIComponent(selection.calendarId)}/events`,
        );
        url.search = new URLSearchParams({
          maxResults: "100",
          singleEvents: "true",
          showDeleted: "true",
          timeMin: next.windowStart!,
          timeMax: new Date(now.getTime() + 90 * 86400000).toISOString(),
          ...(next.calendarPage ? { pageToken: next.calendarPage } : {}),
        }).toString();
        const page = await get(url.toString());
        for (const event of (page.items ?? []).slice(0, 100)) {
          const record = normalizeCaptureMeeting(event, selection, now);
          if (record) records.push(record);
          else if (typeof event.id === "string")
            removed.push({
              provider: "google-calendar",
              externalId: `${selection.mailbox}:${selection.calendarId}:${event.id}`,
              ...(event.status === "cancelled" &&
              !["private", "confidential"].includes(event.visibility)
                ? { cancelledAt: clean(event.updated) || now.toISOString() }
                : {}),
            });
        }
        next.calendarPage = clean(page.nextPageToken, 4000) || undefined;
        next.calendarDone = !next.calendarPage;
      }
      const hasMore =
        !next.mailDone || (selection.includeCalendar && !next.calendarDone);
      return { records, removed, cursor: hasMore ? next : {}, hasMore };
    },
  };
}
