// biome-ignore-all lint/suspicious/noExplicitAny: Control-plane records are dynamically schema-validated domain projections.
export type StudioConfig = {
  endpoint: string;
  token?: string | undefined;
  sessionToken?: string | undefined;
  actorName?: string | undefined;
};

export type StudioSession = {
  authenticated: boolean;
  demo: boolean;
  mode?: string;
  setupRequired?: boolean;
  person?: {
    id: string;
    name: string;
    title?: string;
    role: string;
    type: string;
    financeAccess: boolean;
  };
  personas?: {
    id: string;
    name: string;
    title?: string;
    role: string;
    type: string;
    financeAccess: boolean;
  }[];
};

export type StudioState = {
  revision: number;
  currentPersonId: string;
  serverTime?: string;
  studio: {
    name: string;
    timezone: string;
    currency: string;
    today: string;
    timeLockedThrough?: string | null;
  };
  people: any[];
  organizations: any[];
  opportunities: any[];
  projects: any[];
  deliverables: any[];
  assignments: any[];
  reviews: any[];
  sources: any[];
  timeEntries: any[];
  timers: any[];
  weekReviews: any[];
  changes: any[];
  offers: any[];
  invoices: any[];
  invoicePayments?: any[];
  events: any[];
  activities: any[];
  proposals?: any[];
  contacts?: any[];
  interactions?: any[];
  timeOff?: any[];
};

const KEY = "studio-hub.connection";

export function readStudioConfig(): StudioConfig {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return { endpoint: defaultStudioEndpoint(), ...JSON.parse(raw) };
  } catch {}
  return { endpoint: defaultStudioEndpoint() };
}

export function writeStudioConfig(config: StudioConfig) {
  localStorage.setItem(KEY, JSON.stringify(config));
}

export function clearStudioConfig() {
  localStorage.removeItem(KEY);
}

export function defaultStudioEndpoint() {
  if (
    typeof window !== "undefined" &&
    /^https?:$/.test(window.location.protocol)
  ) {
    const host = window.location.hostname;
    if (
      ["localhost", "127.0.0.1"].includes(host) ||
      host.endsWith(".localhost")
    )
      return "/studio-api";
  }
  return "http://127.0.0.1:4181";
}

function join(endpoint: string, path: string) {
  if (endpoint.startsWith("/")) return `${endpoint}${path}`;
  return `${endpoint.replace(/\/$/, "")}${path}`;
}

export class StudioError extends Error {
  status: number;
  code?: string;
  recovery?: string;
  constructor(message: string, status: number, body?: any) {
    super(message);
    this.status = status;
    this.code = body?.code;
    this.recovery = body?.recovery;
  }
}

export type StudioAuth = (input: {
  url: string;
  method: string;
  body?: string | undefined;
}) => Promise<Record<string, string>>;

export class StudioClient {
  constructor(
    readonly config: StudioConfig,
    readonly auth?: StudioAuth,
  ) {}

  async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const headers = new Headers(init.headers);
    if (!headers.has("Content-Type") && init.body)
      headers.set("Content-Type", "application/json");
    if (this.config.token)
      headers.set("Authorization", `Bearer ${this.config.token}`);
    if (this.config.sessionToken)
      headers.set("X-Studio-Session", this.config.sessionToken);
    if (this.auth) {
      const url = join(this.config.endpoint, path);
      const method = (init.method ?? "GET").toUpperCase();
      const body = typeof init.body === "string" ? init.body : undefined;
      for (const [key, value] of Object.entries(
        await this.auth({ url, method, body }),
      ))
        headers.set(key, value);
    }
    let response: Response;
    try {
      response = await fetch(join(this.config.endpoint, path), {
        ...init,
        headers,
        credentials: "include",
      });
    } catch {
      throw new StudioError(
        `Could not reach the studio control plane at ${this.config.endpoint}.`,
        0,
      );
    }
    if (!response.ok) {
      const body = await response.json().catch(() => undefined);
      throw new StudioError(
        body?.error ?? `Studio request failed (${response.status}).`,
        response.status,
        body,
      );
    }
    return response.json() as Promise<T>;
  }

  session() {
    return this.request<StudioSession>("/api/session");
  }
  async signOut() {
    try {
      return await this.request<{ status?: boolean }>(
        "/api/auth/session/sign-out",
        {
          method: "POST",
          body: JSON.stringify({}),
        },
      );
    } catch (error) {
      // Control planes before the portable-session route authenticate password
      // users with the Better Auth cookie instead. Revoke that cookie session
      // when falling back so Disconnect cannot be resurrected by a reload.
      const response = await fetch(
        join(this.config.endpoint, "/api/auth/sign-out"),
        {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        },
      );
      if (!response.ok) throw error;
      return { status: true };
    }
  }
  state() {
    return this.request<StudioState>("/api/state");
  }
  schema() {
    return this.request<any>("/api/agent/schema");
  }
  async agentRuns() {
    const body = await this.request<{ runs?: any[] } | any[]>(
      "/api/agent-runs",
    );
    return Array.isArray(body) ? body : (body.runs ?? []);
  }
  async agentWorkflowCatalog() {
    const body = await this.request<
      { workflows?: any[]; grants?: any[]; provider?: any } | any[]
    >("/api/agent-runs/workflows");
    if (Array.isArray(body))
      return { workflows: body, grants: [], provider: null };
    return {
      workflows: body.workflows ?? [],
      grants: body.grants ?? [],
      provider: body.provider ?? null,
    };
  }
  async agentWorkflows() {
    return (await this.agentWorkflowCatalog()).workflows;
  }
  async agentGrants() {
    const body = await this.request<{ grants?: any[] } | any[]>(
      "/api/agent-grants",
    );
    return Array.isArray(body) ? body : (body.grants ?? []);
  }
  createAgentGrant(input: unknown) {
    return this.request<any>("/api/agent-grants", {
      method: "POST",
      body: JSON.stringify(input),
    });
  }
  revokeAgentGrant(id: string) {
    return this.request<any>(`/api/agent-grants/${id}/revoke`, {
      method: "POST",
      body: JSON.stringify({}),
    });
  }
  agentRun(id: string) {
    return this.request<any>(`/api/agent-runs/${id}`);
  }
  agentRunPlan(id: string) {
    return this.request<any>(`/api/agent-runs/${id}/plan`);
  }
  agentRunReport(id: string) {
    return this.request<any>(`/api/agent-runs/${id}/report`);
  }
  agentRunContext(id: string) {
    return this.request<any>(`/api/agent-runs/${id}/context`);
  }
  approveAgentRun(id: string, input: unknown) {
    return this.request<any>(`/api/agent-runs/${id}/approve`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }
  cancelAgentRun(id: string) {
    return this.request<any>(`/api/agent-runs/${id}/cancel`, {
      method: "POST",
      body: JSON.stringify({}),
    });
  }
  retryAgentRun(id: string) {
    return this.request<any>(`/api/agent-runs/${id}/retry`, {
      method: "POST",
      body: JSON.stringify({}),
    });
  }
  startAgentRun(input: unknown) {
    return this.request<any>("/api/agent-runs", {
      method: "POST",
      body: JSON.stringify(input),
    });
  }
  action(state: StudioState, action: string, payload: Record<string, unknown>) {
    return this.request<StudioState>("/api/actions", {
      method: "POST",
      body: JSON.stringify({
        action,
        payload,
        expectedRevision: state.revision,
        idempotencyKey: `studio-hub-${crypto.randomUUID()}`,
      }),
    });
  }
}

export async function signInForStudioSession(
  endpoint: string,
  input: {
    email: string;
    password: string;
  },
) {
  const response = await fetch(join(endpoint, "/api/auth/sign-in/email"), {
    method: "POST",
    // Keep cookie delivery enabled for compatibility with older control
    // planes. Current servers honor the explicit portable session below;
    // older servers can still use the cookie when the browser is able to send
    // it, and sign-out explicitly revokes that fallback session.
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email: input.email.trim().toLowerCase(),
      password: input.password,
    }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok)
    throw new StudioError(
      body.error ?? body.message ?? "Studio sign-in failed.",
      response.status,
      body,
    );
  return body as {
    token: string;
    user: { name: string; email: string };
  };
}

export async function demoLogin(endpoint: string, personId: string) {
  const response = await fetch(join(endpoint, "/api/demo-login"), {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ personId }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok)
    throw new StudioError(
      body.error ?? "Demo sign-in failed.",
      response.status,
      body,
    );
  return body;
}

export const money = (
  cents: number | null | undefined,
  currency = "USD",
  exact = false,
) =>
  cents == null
    ? "Unknown"
    : new Intl.NumberFormat("en-US", {
        style: "currency",
        currency,
        maximumFractionDigits: exact ? 2 : 0,
        minimumFractionDigits: exact ? 2 : 0,
      }).format(cents / 100);

export const shortDate = (value?: string | null) => {
  if (!value) return "Undated";
  const date = new Date(value.includes("T") ? value : `${value}T12:00:00`);
  return Number.isNaN(date.getTime())
    ? value
    : new Intl.DateTimeFormat("en-US", {
        month: "short",
        day: "numeric",
      }).format(date);
};

export const hours = (value: number | null | undefined) =>
  value == null ? "Unknown" : `${Number(value.toFixed(1))}h`;
