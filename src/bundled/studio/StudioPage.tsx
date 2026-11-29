// biome-ignore-all lint/suspicious/noExplicitAny: Control-plane records are dynamically schema-validated domain projections.
import {
  type DragEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  clearStudioConfig,
  defaultStudioEndpoint,
  demoLogin,
  hours,
  money,
  readStudioConfig,
  shortDate,
  signInForStudioSession,
  StudioClient,
  type StudioConfig,
  type StudioSession,
  type StudioState,
  writeStudioConfig,
} from "./api";
import { Badge } from "../../shared/design-system/ui/Badge";
import { Button } from "../../shared/design-system/ui/Button";
import { Checkbox } from "../../shared/design-system/ui/Checkbox";
import { CountBadge } from "../../shared/design-system/ui/CountBadge";
import { EmptyState } from "../../shared/design-system/ui/EmptyState";
import { FullPageSurface } from "../../shared/design-system/ui/FullPageSurface";
import { Input } from "../../shared/design-system/ui/Input";
import { LoadingRegion } from "../../shared/design-system/ui/LoadingRegion";
import { NavigationItem } from "../../shared/design-system/ui/NavigationItem";
import { NavigationSection } from "../../shared/design-system/ui/NavigationSection";
import { SidebarNavigation } from "../../shared/design-system/ui/SidebarNavigation";
import {
  PanelHeader,
  PanelHeaderLabel,
} from "../../shared/design-system/ui/PanelHeader";
import { Select } from "../../shared/design-system/ui/Select";
import {
  ChartBarIcon,
  ClockIcon,
  FileSpreadsheetIcon,
  FolderOpenIcon,
  GaugeIcon,
  GearIcon,
  ListChecksIcon,
  RobotIcon,
  SettingsAiIcon,
  TimerIcon,
  UsersIcon,
} from "../../shared/design-system/icons";
import styles from "./StudioPage.module.css";

type View =
  | "home"
  | "work"
  | "projects"
  | "pipeline"
  | "time"
  | "finance"
  | "people"
  | "agents"
  | "settings";
const views: {
  id: View;
  label: string;
  group: "Operate" | "Manage" | "System";
  icon: React.ReactNode;
}[] = [
  {
    id: "home",
    label: "Home",
    group: "Operate",
    icon: <GaugeIcon size={16} />,
  },
  {
    id: "work",
    label: "Work",
    group: "Operate",
    icon: <ListChecksIcon size={16} />,
  },
  {
    id: "projects",
    label: "Projects",
    group: "Operate",
    icon: <FolderOpenIcon size={16} />,
  },
  {
    id: "pipeline",
    label: "Pipeline",
    group: "Operate",
    icon: <ChartBarIcon size={16} />,
  },
  { id: "time", label: "Time", group: "Manage", icon: <TimerIcon size={16} /> },
  {
    id: "finance",
    label: "Finance",
    group: "Manage",
    icon: <FileSpreadsheetIcon size={16} />,
  },
  {
    id: "people",
    label: "People",
    group: "Manage",
    icon: <UsersIcon size={16} />,
  },
  {
    id: "agents",
    label: "Agents",
    group: "System",
    icon: <RobotIcon size={16} />,
  },
  {
    id: "settings",
    label: "Settings",
    group: "System",
    icon: <GearIcon size={16} />,
  },
];
const navigationGroups = ["Operate", "Manage", "System"] as const;

type LoadState = {
  session?: StudioSession | undefined;
  state?: StudioState | undefined;
  runs?: any[] | undefined;
  workflows?: any[] | undefined;
  error?: string | undefined;
  loading: boolean;
};

const statuses = ["To do", "In progress", "In review", "Done"] as const;
const stages = [
  "Unknown",
  "Discovery",
  "Scoping",
  "Proposal out",
  "Agreement",
] as const;

function person(state: StudioState | undefined, id: string | null | undefined) {
  return state?.people.find((p) => p.id === id);
}
function project(
  state: StudioState | undefined,
  id: string | null | undefined,
) {
  return state?.projects.find((p) => p.id === id);
}
function organization(
  state: StudioState | undefined,
  id: string | null | undefined,
) {
  return state?.organizations.find((o) => o.id === id);
}
function cx(values: Array<string | false | undefined>) {
  return values.filter(Boolean).join(" ");
}

export function StudioPage({
  createClient,
}: {
  createClient?: (config: StudioConfig) => StudioClient;
}) {
  const [config, setConfig] = useState<StudioConfig>(() => readStudioConfig());
  const [view, setView] = useState<View>("home");
  const [load, setLoad] = useState<LoadState>({ loading: true });
  const [reload, setReload] = useState(0);
  const client = useMemo(
    () => (createClient ? createClient(config) : new StudioClient(config)),
    [config, createClient],
  );

  const refresh = useCallback(() => setReload((value) => value + 1), []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: reload deliberately retriggers the control-plane refresh.
  useEffect(() => {
    const controller = new AbortController();
    setLoad((current) => ({ ...current, loading: true, error: undefined }));
    (async () => {
      const session = await client.session();
      if (!session.authenticated) {
        return { session, loading: false } satisfies LoadState;
      }
      const [state, runs, workflows] = await Promise.all([
        client.state(),
        client.agentRuns().catch(() => []),
        client.agentWorkflows().catch(() => []),
      ]);
      return {
        session,
        state,
        runs,
        workflows,
        loading: false,
      } satisfies LoadState;
    })().then(
      (next) => {
        if (!controller.signal.aborted) setLoad(next);
      },
      (error) => {
        if (!controller.signal.aborted)
          setLoad({
            loading: false,
            error: error instanceof Error ? error.message : String(error),
          });
      },
    );
    return () => controller.abort();
  }, [client, reload]);

  const navigationCount = (item: View) => {
    const state = load.state;
    if (!state) return undefined;
    if (item === "work")
      return state.assignments.filter(
        (a) => a.status !== "Done" && !a.abandoned,
      ).length;
    if (item === "projects")
      return state.projects.filter((p) => p.status === "Active" && !p.removedAt)
        .length;
    if (item === "pipeline")
      return state.opportunities.filter(
        (o) => !o.convertedProjectId && !o.closedOn,
      ).length;
    if (item === "finance")
      return state.invoices.filter((invoice) => invoice.status === "Issued")
        .length;
    if (item === "agents")
      return (load.runs ?? []).filter((run) =>
        ["queued", "running", "waiting-review"].includes(run.status),
      ).length;
    return undefined;
  };

  const saveConfig = (next: StudioConfig) => {
    setConfig(next);
    writeStudioConfig(next);
  };
  const actionInFlight = useRef(false);
  const act = async (action: string, payload: Record<string, unknown>) => {
    if (!load.state || actionInFlight.current) return false;
    actionInFlight.current = true;
    try {
      await client.action(load.state, action, payload);
      refresh();
      return true;
    } catch (error) {
      setLoad((current) => ({
        ...current,
        error: error instanceof Error ? error.message : String(error),
      }));
      return false;
    } finally {
      actionInFlight.current = false;
    }
  };

  const connected = !!(load.session?.authenticated && load.state);
  const activeView = views.find((item) => item.id === view);
  return (
    <FullPageSurface aria-label="Studio Hub">
      <PanelHeader
        title={
          <PanelHeaderLabel title={load.state?.studio.name ?? "Studio Hub"}>
            {activeView && <Badge>{activeView.label}</Badge>}
            {load.state && <Badge>rev {load.state.revision}</Badge>}
          </PanelHeaderLabel>
        }
        actions={
          <>
            <Button
              size="sm"
              onClick={refresh}
              loading={load.loading}
              title="Refresh studio records"
            >
              Refresh
            </Button>
            <Button
              size="sm"
              variant={view === "settings" ? "prominent" : "subtle"}
              onClick={() => setView("settings")}
            >
              Connect
            </Button>
          </>
        }
      />
      <div className={styles.body}>
        <nav className={styles.nav} aria-label="Studio sections">
          <SidebarNavigation>
            {navigationGroups.map((group) => (
              <NavigationSection key={group} label={group}>
                {views
                  .filter((item) => item.group === group)
                  .map((item) => {
                    const count = navigationCount(item.id);
                    return (
                      <NavigationItem
                        key={item.id}
                        label={item.label}
                        icon={item.icon}
                        trailing={
                          count ? (
                            <CountBadge
                              count={count}
                              label={`${count} ${count === 1 ? "item" : "items"} in ${item.label}`}
                            />
                          ) : undefined
                        }
                        selected={view === item.id}
                        onClick={() => setView(item.id)}
                        variant="row"
                      />
                    );
                  })}
              </NavigationSection>
            ))}
          </SidebarNavigation>
        </nav>
        <main className={styles.content}>
          {load.error && <Notice tone="danger" text={load.error} />}
          {!connected ? (
            <Connect
              config={config}
              session={load.session}
              error={load.error}
              loading={load.loading}
              onConfig={saveConfig}
              onConnected={refresh}
            />
          ) : (
            <LoadingRegion
              pending={load.loading && !load.state}
              label="Loading studio records"
            >
              {load.state && load.session && (
                <StudioView
                  view={view}
                  state={load.state}
                  session={load.session}
                  runs={load.runs ?? []}
                  workflows={load.workflows ?? []}
                  client={client}
                  act={act}
                  refresh={refresh}
                />
              )}
            </LoadingRegion>
          )}
        </main>
      </div>
    </FullPageSurface>
  );
}

function Notice({
  text,
  tone = "neutral",
}: {
  text: string;
  tone?: "neutral" | "danger";
}) {
  return (
    <div className={cx([styles.notice, tone === "danger" && styles.danger])}>
      {text}
    </div>
  );
}

function Connect({
  config,
  session,
  error,
  loading,
  onConfig,
  onConnected,
}: {
  config: StudioConfig;
  session?: StudioSession | undefined;
  error?: string | undefined;
  loading: boolean;
  onConfig(config: StudioConfig): void;
  onConnected(): void;
}) {
  const [endpoint, setEndpoint] = useState(
    config.endpoint || defaultStudioEndpoint(),
  );
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [token, setToken] = useState(config.token ?? "");
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState<string>();
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setLocalError(undefined);
    try {
      await work();
    } catch (cause) {
      setLocalError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={styles.centered}>
      <EmptyState
        icon={<SettingsAiIcon size={28} />}
        title="Connect Studio Hub"
        description="Connect Buzz to the studio control plane. Use your studio account for browser-authoritative actions; saved agent tokens remain available for agent integrations."
      />
      <section className={styles.setupCard}>
        <label className={styles.field} htmlFor="studio-endpoint">
          <span>Control plane</span>
          <Input
            id="studio-endpoint"
            value={endpoint}
            onChange={(event) => setEndpoint(event.currentTarget.value)}
            placeholder="https://studio.example.com"
          />
        </label>
        <div className={styles.setupGrid}>
          <label className={styles.field} htmlFor="studio-email">
            <span>Email</span>
            <Input
              id="studio-email"
              value={email}
              onChange={(event) => setEmail(event.currentTarget.value)}
              autoComplete="username"
            />
          </label>
          <label className={styles.field} htmlFor="studio-password">
            <span>Password</span>
            <Input
              id="studio-password"
              type="password"
              value={password}
              onChange={(event) => setPassword(event.currentTarget.value)}
              autoComplete="current-password"
            />
          </label>
        </div>
        <div className={styles.actionsRow}>
          <Button
            variant="prominent"
            loading={busy}
            onClick={() =>
              run(async () => {
                const receipt = await signInForStudioSession(endpoint, {
                  email,
                  password,
                });
                onConfig({
                  endpoint,
                  sessionToken: receipt.token,
                  actorName: receipt.user.name,
                });
                onConnected();
              })
            }
          >
            Sign in and connect
          </Button>
          <Button
            loading={busy}
            onClick={() =>
              run(async () => {
                onConfig({
                  endpoint,
                  ...(token.trim() ? { token: token.trim() } : {}),
                });
                onConnected();
              })
            }
          >
            Use saved token
          </Button>
        </div>
        <label className={styles.field} htmlFor="studio-agent-token">
          <span>Agent token</span>
          <Input
            id="studio-agent-token"
            value={token}
            onChange={(event) => setToken(event.currentTarget.value)}
            placeholder="helm_…"
            type="password"
          />
        </label>
        {session?.demo && session.personas?.length ? (
          <div className={styles.demoBox}>
            <strong>Sample studio</strong>
            <div className={styles.personaGrid}>
              {session.personas.map((persona) => (
                <Button
                  key={persona.id}
                  size="sm"
                  loading={busy}
                  onClick={() =>
                    run(async () => {
                      await demoLogin(endpoint, persona.id);
                      onConfig({ endpoint, actorName: persona.name });
                      onConnected();
                    })
                  }
                >
                  {persona.name}
                </Button>
              ))}
            </div>
          </div>
        ) : null}
        {(localError || error) && (
          <Notice text={localError ?? error ?? ""} tone="danger" />
        )}
        {loading && <p className={styles.muted}>Checking the control plane…</p>}
      </section>
    </div>
  );
}

function StudioView(props: {
  view: View;
  state: StudioState;
  session: StudioSession;
  runs: any[];
  workflows: any[];
  client: StudioClient;
  act(action: string, payload: Record<string, unknown>): Promise<boolean>;
  refresh(): void;
}) {
  switch (props.view) {
    case "home":
      return <Home {...props} />;
    case "work":
      return <Work {...props} />;
    case "projects":
      return <Projects {...props} />;
    case "pipeline":
      return <Pipeline {...props} />;
    case "time":
      return <Time {...props} />;
    case "finance":
      return <Finance {...props} />;
    case "people":
      return <People {...props} />;
    case "agents":
      return <Agents {...props} />;
    case "settings":
      return <ConnectionSettings {...props} />;
  }
}

function Section({
  title,
  children,
  action,
}: {
  title: string;
  children: React.ReactNode;
  action?: React.ReactNode;
}) {
  return (
    <section className={styles.section}>
      <header className={styles.sectionHeader}>
        <h3>{title}</h3>
        {action}
      </header>
      {children}
    </section>
  );
}
function Stat({
  label,
  value,
  detail,
}: {
  label: string;
  value: React.ReactNode;
  detail?: string | undefined;
}) {
  return (
    <div className={styles.stat}>
      <span>{label}</span>
      <strong>{value}</strong>
      {detail && <small>{detail}</small>}
    </div>
  );
}

function Home({
  state,
  session,
  runs,
}: {
  state: StudioState;
  session: StudioSession;
  runs: any[];
}) {
  const me = session.person?.id ?? state.currentPersonId;
  const mine = state.assignments.filter(
    (a) => a.makerId === me && !a.abandoned && a.status !== "Done",
  );
  const reviews = state.reviews.filter(
    (r) => r.status === "Pending" && r.reviewerId === me,
  );
  const today = state.studio.today;
  const todayHours = state.timeEntries
    .filter((e) => e.personId === me && e.date === today)
    .reduce((sum, e) => sum + e.hours, 0);
  const activeProjects = state.projects.filter(
    (p) => p.status === "Active" && !p.removedAt,
  );
  const pipeline = state.opportunities.filter(
    (o) => !o.convertedProjectId && !o.closedOn,
  );
  return (
    <div className={styles.stack}>
      <div className={styles.hero}>
        <div>
          <p className={styles.kicker}>Today in {state.studio.name}</p>
          <h1>Good work starts with the truth.</h1>
          <p className={styles.muted}>
            People, projects, messages, money, and agents share one
            permission-checked operating picture.
          </p>
        </div>
        <div className={styles.heroCard}>
          <ClockIcon size={22} />
          <strong>{hours(todayHours)}</strong>
          <span>recorded today</span>
        </div>
      </div>
      <div className={styles.statsGrid}>
        <Stat
          label="Active projects"
          value={activeProjects.length}
          detail={`${state.deliverables.length} deliverables`}
        />
        <Stat
          label="Open work"
          value={
            state.assignments.filter((a) => a.status !== "Done" && !a.abandoned)
              .length
          }
          detail={`${mine.length} yours`}
        />
        <Stat
          label="Pipeline"
          value={pipeline.length}
          detail={money(
            pipeline.reduce((sum, o) => sum + (o.valueCents ?? 0), 0),
            state.studio.currency,
          )}
        />
        <Stat
          label="Agent runs"
          value={runs.length}
          detail={`${runs.filter((r) => ["queued", "running", "waiting-review"].includes(r.status)).length} active`}
        />
      </div>
      <div className={styles.twoColumn}>
        <Section title="Your work">
          {mine.length ? (
            mine
              .slice(0, 7)
              .map((assignment) => (
                <AssignmentRow
                  key={assignment.id}
                  state={state}
                  assignment={assignment}
                />
              ))
          ) : (
            <EmptyRow text="No open work is assigned to you." />
          )}
        </Section>
        <Section title="Decisions and review">
          {reviews.length ? (
            reviews.map((review) => {
              const assignment = state.assignments.find(
                (a) => a.id === review.assignmentId,
              );
              return (
                <div className={styles.row} key={review.id}>
                  <div>
                    <strong>{assignment?.title ?? "Review"}</strong>
                    <span>
                      v{review.version} ·{" "}
                      {project(state, review.projectId)?.name}
                    </span>
                  </div>
                  <Badge>Pending</Badge>
                </div>
              );
            })
          ) : (
            <EmptyRow text="No submitted versions await your decision." />
          )}
        </Section>
      </div>
      <Section title="Latest studio activity">
        {state.activities
          .slice(-8)
          .reverse()
          .map((activity) => (
            <div className={styles.row} key={activity.id}>
              <div>
                <strong>{activity.action}</strong>
                <span>{activity.text}</span>
              </div>
              <small>{shortDate(activity.createdAt)}</small>
            </div>
          ))}
      </Section>
    </div>
  );
}

function EmptyRow({ text }: { text: string }) {
  return <div className={styles.emptyRow}>{text}</div>;
}

function AssignmentRow({
  state,
  assignment,
  action,
}: {
  state: StudioState;
  assignment: any;
  action?: React.ReactNode;
}) {
  return (
    <div className={styles.row}>
      <div>
        <strong>
          {assignment.reference ? `${assignment.reference} · ` : ""}
          {assignment.title}
        </strong>
        <span>
          {project(state, assignment.projectId)?.name ?? "Unknown project"} ·{" "}
          {person(state, assignment.makerId)?.name ?? "Unassigned"} · due{" "}
          {shortDate(assignment.dueDate)}
        </span>
        {assignment.blocker && <em>Blocked: {assignment.blocker}</em>}
      </div>
      <div className={styles.rowActions}>
        <Badge tone={assignment.status === "Done" ? "success" : "neutral"}>
          {assignment.status}
        </Badge>
        {action}
      </div>
    </div>
  );
}

function assignmentOrderKey(assignment: any): string {
  if (assignment.boardOrder) return assignment.boardOrder;
  return `V${Array.from(String(assignment.id))
    .map((char) => (char.codePointAt(0) ?? 0).toString(16).padStart(6, "0"))
    .join("")}V`;
}

function compareAssignments(a: any, b: any) {
  const left = assignmentOrderKey(a);
  const right = assignmentOrderKey(b);
  return left < right
    ? -1
    : left > right
      ? 1
      : String(a.id).localeCompare(String(b.id));
}

function orderedAssignments(assignments: any[]) {
  return [...assignments].sort(compareAssignments);
}

function Work({
  state,
  act,
}: {
  state: StudioState;
  act(action: string, payload: Record<string, unknown>): Promise<boolean>;
}) {
  const [title, setTitle] = useState("");
  const [projectId, setProjectId] = useState(state.projects[0]?.id ?? "");
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropColumn, setDropColumn] = useState<string | null>(null);
  const [boardProjectId, setBoardProjectId] = useState("all");
  const [mineOnly, setMineOnly] = useState(false);
  const deliverables = state.deliverables.filter(
    (d) => d.projectId === projectId,
  );
  const [deliverableId, setDeliverableId] = useState(deliverables[0]?.id ?? "");
  const selectedDeliverableId = deliverables.some((d) => d.id === deliverableId)
    ? deliverableId
    : (deliverables[0]?.id ?? "");
  const me = state.currentPersonId;
  const visibleAssignments = state.assignments.filter(
    (assignment) =>
      !assignment.abandoned &&
      (boardProjectId === "all" || assignment.projectId === boardProjectId) &&
      (!mineOnly || assignment.makerId === me),
  );

  const canOrderCards = person(state, me)?.type !== "Contractor";
  const moveCard = (
    id: string,
    status: string,
    beforeId: string | null = null,
    afterId: string | null = null,
  ) =>
    act("assignment.move", {
      id,
      status,
      ...(canOrderCards && beforeId ? { beforeId } : {}),
      ...(canOrderCards && afterId ? { afterId } : {}),
    });

  const finishDrag = () => {
    setDraggingId(null);
    setDropColumn(null);
  };

  const destinationAnchors = (
    column: HTMLElement | null,
    items: any[],
    draggedId: string,
    clientY: number,
  ) => {
    const candidates = orderedAssignments(items).filter(
      (item) => item.id !== draggedId,
    );
    const elements = Array.from(
      column?.querySelectorAll<HTMLElement>("[data-assignment-id]") ?? [],
    ).filter((element) => element.dataset.assignmentId !== draggedId);
    let insertAt = candidates.length;
    for (const element of elements) {
      const rect = element.getBoundingClientRect();
      if (clientY < rect.top + rect.height / 2) {
        const index = candidates.findIndex(
          (item) => item.id === element.dataset.assignmentId,
        );
        if (index >= 0) insertAt = index;
        break;
      }
    }
    return {
      beforeId: candidates[insertAt]?.id ?? null,
      afterId: candidates[insertAt - 1]?.id ?? null,
    };
  };

  const dropOnColumn = (
    event: DragEvent<HTMLElement>,
    status: string,
    items: any[],
  ) => {
    event.preventDefault();
    const id = event.dataTransfer.getData("text/studio-assignment");
    if (!id) return finishDrag();
    const anchors = destinationAnchors(
      event.currentTarget,
      items,
      id,
      event.clientY,
    );
    void moveCard(id, status, anchors.beforeId, anchors.afterId).finally(
      finishDrag,
    );
  };

  const dropOnCard = (
    event: DragEvent<HTMLElement>,
    status: string,
    items: any[],
    target: any,
  ) => {
    event.preventDefault();
    event.stopPropagation();
    const id = event.dataTransfer.getData("text/studio-assignment");
    if (!id || id === target.id) return finishDrag();
    const anchors = destinationAnchors(
      event.currentTarget.closest("section"),
      items,
      id,
      event.clientY,
    );
    void moveCard(id, status, anchors.beforeId, anchors.afterId).finally(
      finishDrag,
    );
  };

  return (
    <div className={styles.stack}>
      <Section title="Capture work">
        <div className={styles.composerGrid}>
          <Input
            value={title}
            onChange={(e) => setTitle(e.currentTarget.value)}
            placeholder="Name the assignment"
          />
          <Select
            label="Project"
            variant="compact"
            size="sm"
            value={projectId}
            onValueChange={(value) => setProjectId(value)}
            groups={[
              {
                label: "Projects",
                options: state.projects.map((p) => ({
                  value: p.id,
                  label: p.name,
                })),
              },
            ]}
          />
          <Select
            label="Deliverable"
            variant="compact"
            size="sm"
            value={selectedDeliverableId}
            onValueChange={(value) => setDeliverableId(value)}
            groups={[
              {
                label: "Deliverables",
                options: deliverables.map((d) => ({
                  value: d.id,
                  label: d.title,
                })),
              },
            ]}
          />
          <Button
            variant="prominent"
            disabled={!title.trim() || !selectedDeliverableId}
            onClick={() =>
              void act("assignment.create", {
                projectId,
                deliverableId: selectedDeliverableId,
                title: title.trim(),
                makerId: me,
                reviewerId: null,
                dueDate: null,
                estimatedHours: null,
                remainingHours: null,
              }).then(() => setTitle(""))
            }
          >
            Add
          </Button>
        </div>
      </Section>
      <div className={styles.boardToolbar}>
        <div>
          <strong>Delivery board</strong>
          <span>
            {visibleAssignments.length} open or completed cards in this view
          </span>
        </div>
        <div className={styles.boardFilters}>
          <Select
            label="Project filter"
            variant="compact"
            size="sm"
            value={boardProjectId}
            onValueChange={(value) => setBoardProjectId(value)}
            groups={[
              {
                label: "Board",
                options: [
                  { value: "all", label: "All projects" },
                  ...state.projects.map((p) => ({
                    value: p.id,
                    label: p.name,
                  })),
                ],
              },
            ]}
          />
          <Button
            size="sm"
            variant={mineOnly ? "prominent" : "subtle"}
            onClick={() => setMineOnly((value) => !value)}
          >
            Mine only
          </Button>
        </div>
      </div>
      <Notice text="Drag cards within or across columns to reorder them. Back and Advance remain available for keyboard and precise lifecycle movement." />
      <div className={styles.board}>
        {statuses.map((status) => {
          const items = orderedAssignments(
            visibleAssignments.filter((a) => a.status === status),
          );
          return (
            <section
              className={cx([
                styles.boardColumn,
                dropColumn === status ? styles.boardColumnDrop : undefined,
              ])}
              key={status}
              onDragOver={(event) => {
                if (
                  event.dataTransfer.types.includes("text/studio-assignment")
                ) {
                  event.preventDefault();
                  event.dataTransfer.dropEffect = "move";
                  setDropColumn(status);
                }
              }}
              onDrop={(event) => dropOnColumn(event, status, items)}
              aria-label={`${status} assignments`}
            >
              <h3>
                {status}
                <Badge>{items.length}</Badge>
              </h3>
              {items.map((assignment) => {
                const index = statuses.indexOf(status);
                const previousStatus = index > 0 ? statuses[index - 1] : null;
                const nextStatus = index < 2 ? statuses[index + 1] : null;
                return (
                  <article
                    className={cx([
                      styles.card,
                      draggingId === assignment.id
                        ? styles.cardDragging
                        : undefined,
                    ])}
                    key={assignment.id}
                    data-assignment-id={assignment.id}
                    draggable
                    onDragStart={(event) => {
                      event.dataTransfer.setData(
                        "text/studio-assignment",
                        assignment.id,
                      );
                      event.dataTransfer.effectAllowed = "move";
                      setDraggingId(assignment.id);
                    }}
                    onDragEnd={finishDrag}
                    onDragOver={(event) => {
                      if (
                        event.dataTransfer.types.includes(
                          "text/studio-assignment",
                        )
                      ) {
                        event.preventDefault();
                        event.stopPropagation();
                        event.dataTransfer.dropEffect = "move";
                        setDropColumn(status);
                      }
                    }}
                    onDrop={(event) =>
                      dropOnCard(event, status, items, assignment)
                    }
                  >
                    <strong>{assignment.title}</strong>
                    <span>{project(state, assignment.projectId)?.name}</span>
                    <small>
                      {person(state, assignment.makerId)?.name} ·{" "}
                      {shortDate(assignment.dueDate)} ·{" "}
                      {hours(assignment.remainingHours)} left
                    </small>
                    {assignment.blocker && (
                      <p className={styles.blocker}>{assignment.blocker}</p>
                    )}
                    <div className={styles.cardActions}>
                      {index > 0 && (
                        <Button
                          size="sm"
                          onClick={() =>
                            previousStatus &&
                            void moveCard(assignment.id, previousStatus)
                          }
                        >
                          Back
                        </Button>
                      )}
                      {index < 2 && (
                        <Button
                          size="sm"
                          variant="prominent"
                          onClick={() =>
                            nextStatus &&
                            void moveCard(assignment.id, nextStatus)
                          }
                        >
                          Advance
                        </Button>
                      )}
                    </div>
                  </article>
                );
              })}
              {!items.length && <EmptyRow text="Drop cards here" />}
            </section>
          );
        })}
      </div>
    </div>
  );
}

function currencyInput(value: string) {
  const trimmed = value.trim();
  if (!trimmed) return { valid: true, cents: null };
  const amount = Number(trimmed);
  if (!Number.isFinite(amount) || amount < 0)
    return { valid: false, cents: null };
  return { valid: true, cents: Math.round(amount * 100) };
}

function organizationOptions(state: StudioState) {
  return state.organizations.map((organization) => ({
    value: organization.id,
    label: organization.name,
  }));
}

function Projects({
  state,
  act,
}: {
  state: StudioState;
  act(action: string, payload: Record<string, unknown>): Promise<boolean>;
}) {
  const me = state.currentPersonId;
  const requester = person(state, me);
  const canCreateProject =
    !!requester &&
    requester.active !== false &&
    requester.type === "Employee" &&
    requester?.role === "Partner" &&
    requester?.financeAccess === true;
  const canPlanProject = (project: any) =>
    !!requester &&
    requester.active !== false &&
    requester.type !== "Contractor" &&
    (requester.role === "Partner" ||
      requester.role === "Operations" ||
      project.deliveryOwnerId === me);
  const deliverableProjects = state.projects.filter(
    (project) =>
      !project.removedAt &&
      project.status !== "Completed" &&
      canPlanProject(project),
  );
  const canPlanDelivery = deliverableProjects.length > 0;
  const [name, setName] = useState("");
  const [clientId, setClientId] = useState(state.organizations[0]?.id ?? "");
  const [fee, setFee] = useState("");
  const [startDate, setStartDate] = useState("");
  const [forecastDate, setForecastDate] = useState("");
  const [deliverableTitle, setDeliverableTitle] = useState("");
  const [deliverableProjectId, setDeliverableProjectId] = useState(
    state.projects[0]?.id ?? "",
  );
  const [deliverableDueDate, setDeliverableDueDate] = useState("");
  const selectedClientId = state.organizations.some(
    (organization) => organization.id === clientId,
  )
    ? clientId
    : (state.organizations[0]?.id ?? "");
  const selectedDeliverableProjectId = deliverableProjects.some(
    (project) => project.id === deliverableProjectId,
  )
    ? deliverableProjectId
    : (deliverableProjects[0]?.id ?? "");
  const projectFee = currencyInput(fee);
  const createProject = async () => {
    const succeeded = await act("project.create", {
      billableByDefault: true,
      name: name.trim(),
      clientId: selectedClientId,
      description: "",
      purpose: "",
      direction: "",
      phase: "Kickoff",
      health: "On track",
      color: "#bccbab",
      commercialOwnerId: me,
      creativeOwnerId: me,
      deliveryOwnerId: me,
      memberIds: [me],
      startDate: startDate || null,
      agreedDate: null,
      forecastDate: forecastDate || null,
      feeCents: projectFee.cents,
      currency: state.studio.currency,
      brief: "",
      links: [],
    });
    if (succeeded) {
      setName("");
      setFee("");
      setStartDate("");
      setForecastDate("");
    }
  };
  const createDeliverable = async () => {
    const succeeded = await act("deliverable.create", {
      projectId: selectedDeliverableProjectId,
      title: deliverableTitle.trim(),
      description: "",
      dueDate: deliverableDueDate || null,
    });
    if (succeeded) {
      setDeliverableTitle("");
      setDeliverableDueDate("");
    }
  };
  return (
    <div className={styles.stack}>
      <Section title="Start a project">
        {!state.organizations.length ? (
          <EmptyRow text="Create a client in Pipeline before starting a project." />
        ) : !canCreateProject ? (
          <EmptyRow text="Project creation requires an active Partner with finance access." />
        ) : (
          <div className={styles.captureForm}>
            <Input
              aria-label="Project name"
              value={name}
              onChange={(event) => setName(event.currentTarget.value)}
              placeholder="Project name"
            />
            <Select
              label="Client"
              variant="compact"
              size="sm"
              value={selectedClientId}
              onValueChange={setClientId}
              groups={[
                { label: "Clients", options: organizationOptions(state) },
              ]}
            />
            <Input
              aria-label="Project fee"
              type="number"
              min="0"
              step="0.01"
              value={fee}
              onChange={(event) => setFee(event.currentTarget.value)}
              placeholder={`Fee in ${state.studio.currency} (optional)`}
            />
            <Input
              aria-label="Project start date"
              type="date"
              value={startDate}
              onChange={(event) => setStartDate(event.currentTarget.value)}
            />
            <Input
              aria-label="Project forecast date"
              type="date"
              value={forecastDate}
              onChange={(event) => setForecastDate(event.currentTarget.value)}
            />
            <Button
              variant="prominent"
              disabled={!name.trim() || !selectedClientId || !projectFee.valid}
              onClick={() => void createProject()}
            >
              Create project
            </Button>
          </div>
        )}
      </Section>
      <Section title="Plan a deliverable">
        {!state.projects.length ? (
          <EmptyRow text="Create a project before planning deliverables." />
        ) : !canPlanDelivery ? (
          <EmptyRow text="No active project is available for deliverable planning; it may be completed, removed, or read-only for you." />
        ) : (
          <div className={styles.captureForm}>
            <Select
              label="Project"
              variant="compact"
              size="sm"
              value={selectedDeliverableProjectId}
              onValueChange={setDeliverableProjectId}
              groups={[
                {
                  label: "Projects",
                  options: deliverableProjects.map((project) => ({
                    value: project.id,
                    label: project.name,
                  })),
                },
              ]}
            />
            <Input
              aria-label="Deliverable title"
              value={deliverableTitle}
              onChange={(event) =>
                setDeliverableTitle(event.currentTarget.value)
              }
              placeholder="Deliverable title"
            />
            <Input
              aria-label="Deliverable due date"
              type="date"
              value={deliverableDueDate}
              onChange={(event) =>
                setDeliverableDueDate(event.currentTarget.value)
              }
            />
            <Button
              variant="prominent"
              disabled={
                !deliverableTitle.trim() || !selectedDeliverableProjectId
              }
              onClick={() => void createDeliverable()}
            >
              Plan deliverable
            </Button>
          </div>
        )}
      </Section>
      <div className={styles.cardGrid}>
        {state.projects.map((p) => {
          const deliverables = state.deliverables.filter(
            (d) => d.projectId === p.id,
          );
          const open = state.assignments.filter(
            (a) => a.projectId === p.id && a.status !== "Done" && !a.abandoned,
          );
          return (
            <article className={styles.projectCard} key={p.id}>
              <div className={styles.projectTitle}>
                <span
                  className={styles.colorDot}
                  style={{ background: p.color }}
                />
                <h3>{p.name}</h3>
                <Badge tone={p.health === "On track" ? "success" : "neutral"}>
                  {p.health}
                </Badge>
              </div>
              <p>
                {p.description || p.purpose || "No project brief recorded yet."}
              </p>
              <div className={styles.metaGrid}>
                <span>
                  Client{" "}
                  <strong>
                    {organization(state, p.clientId)?.name ?? "Unknown"}
                  </strong>
                </span>
                <span>
                  Fee{" "}
                  <strong>
                    {money(p.feeCents ?? p.baselineFeeCents, p.currency)}
                  </strong>
                </span>
                <span>
                  Due{" "}
                  <strong>{shortDate(p.forecastDate ?? p.agreedDate)}</strong>
                </span>
                <span>
                  Open work <strong>{open.length}</strong>
                </span>
              </div>
              <div className={styles.progressList}>
                {deliverables.map((d) => (
                  <div key={d.id}>
                    <span>{d.title}</span>
                    <Badge
                      tone={d.status === "Delivered" ? "success" : "neutral"}
                    >
                      {d.status}
                    </Badge>
                  </div>
                ))}
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
}

function currencyAmountSummary<T>(
  items: T[],
  currencyFor: (item: T) => string | undefined,
  amountFor: (item: T) => number | null | undefined,
  fallbackCurrency: string,
) {
  const totals = new Map<string, number>();
  let unknown = 0;
  for (const item of items) {
    const amount = amountFor(item);
    if (amount == null) {
      unknown += 1;
      continue;
    }
    const currency = currencyFor(item) ?? fallbackCurrency;
    totals.set(currency, (totals.get(currency) ?? 0) + amount);
  }
  const rendered = [...totals.entries()].map(([currency, amount]) =>
    money(amount, currency),
  );
  const unknownDetail = unknown ? `${unknown} with unknown amounts` : undefined;
  if (!items.length) return { value: money(0, fallbackCurrency) };
  if (!totals.size)
    return { value: "Unknown", detail: unknownDetail ?? "No amounts" };
  if (totals.size === 1) return { value: rendered[0], detail: unknownDetail };
  return {
    value: `${totals.size} currencies`,
    detail: [rendered.join(" · "), unknownDetail].filter(Boolean).join(" · "),
  };
}

function Pipeline({
  state,
  act,
}: {
  state: StudioState;
  act(action: string, payload: Record<string, unknown>): Promise<boolean>;
}) {
  const [organizationName, setOrganizationName] = useState("");
  const [clientCode, setClientCode] = useState("");
  const [contactName, setContactName] = useState("");
  const [contactEmail, setContactEmail] = useState("");
  const [opportunityName, setOpportunityName] = useState("");
  const [organizationId, setOrganizationId] = useState(
    state.organizations[0]?.id ?? "",
  );
  const [value, setValue] = useState("");
  const [nextAction, setNextAction] = useState("");
  const [nextActionDate, setNextActionDate] = useState("");
  const selectedOrganizationId = state.organizations.some(
    (organization) => organization.id === organizationId,
  )
    ? organizationId
    : (state.organizations[0]?.id ?? "");
  const opportunityValue = currencyInput(value);
  const normalizedClientCode = clientCode.trim().toUpperCase();
  const validClientCode =
    !normalizedClientCode ||
    (/^[A-Z]{3,4}$/.test(normalizedClientCode) &&
      !["INT", "SYS"].includes(normalizedClientCode));
  const createOrganization = async () => {
    const succeeded = await act("organization.create", {
      name: organizationName.trim(),
      ...(normalizedClientCode ? { code: normalizedClientCode } : {}),
      contactName: contactName.trim(),
      email: contactEmail.trim(),
    });
    if (succeeded) {
      setOrganizationName("");
      setClientCode("");
      setContactName("");
      setContactEmail("");
    }
  };
  const createOpportunity = async () => {
    const succeeded = await act("opportunity.create", {
      name: opportunityName.trim(),
      organizationId: selectedOrganizationId,
      ownerId: state.currentPersonId,
      stage: "Discovery",
      lifecycle: "Active",
      ...(opportunityValue.cents === null
        ? {}
        : { valueCents: opportunityValue.cents }),
      currency: state.studio.currency,
      nextAction: nextAction.trim(),
      nextActionDate: nextActionDate || null,
      source: "",
      description: "",
    });
    if (succeeded) {
      setOpportunityName("");
      setValue("");
      setNextAction("");
      setNextActionDate("");
    }
  };
  const visible = state.opportunities.filter(
    (opportunity) => !opportunity.convertedProjectId && !opportunity.closedOn,
  );
  const active = visible.filter(
    (opportunity) => opportunity.lifecycle === "Active",
  );
  const requester = person(state, state.currentPersonId);
  if (requester?.type === "Contractor")
    return (
      <div className={styles.stack}>
        <Notice text="Pipeline records are restricted for contractors, so empty columns and zero values are not meaningful commercial totals." />
      </div>
    );
  const today = state.studio.today;
  const overdue = active.filter(
    (opportunity) =>
      opportunity.nextActionDate && opportunity.nextActionDate < today,
  );
  const agreement = active.filter(
    (opportunity) => opportunity.stage === "Agreement",
  );
  const activeValue = currencyAmountSummary(
    active,
    (opportunity) => opportunity.currency,
    (opportunity) => opportunity.valueCents,
    state.studio.currency,
  );
  return (
    <div className={styles.stack}>
      <div className={styles.twoColumn}>
        <Section title="Capture a client">
          <div className={styles.captureForm}>
            <Input
              aria-label="Client organization name"
              value={organizationName}
              onChange={(event) =>
                setOrganizationName(event.currentTarget.value)
              }
              placeholder="Client organization"
            />
            <Input
              aria-label="Client code"
              value={clientCode}
              onChange={(event) => setClientCode(event.currentTarget.value)}
              placeholder="Code (optional)"
            />
            <Input
              aria-label="Client contact name"
              value={contactName}
              onChange={(event) => setContactName(event.currentTarget.value)}
              placeholder="Contact name"
            />
            <Input
              aria-label="Client contact email"
              type="email"
              value={contactEmail}
              onChange={(event) => setContactEmail(event.currentTarget.value)}
              placeholder="Contact email"
            />
            <Button
              variant="prominent"
              disabled={!organizationName.trim() || !validClientCode}
              onClick={() => void createOrganization()}
            >
              Add client
            </Button>
          </div>
        </Section>
        <Section title="Capture an opportunity">
          {state.organizations.length ? (
            <div className={styles.captureForm}>
              <Input
                aria-label="Opportunity name"
                value={opportunityName}
                onChange={(event) =>
                  setOpportunityName(event.currentTarget.value)
                }
                placeholder="Opportunity name"
              />
              <Select
                label="Client"
                variant="compact"
                size="sm"
                value={selectedOrganizationId}
                onValueChange={setOrganizationId}
                groups={[
                  { label: "Clients", options: organizationOptions(state) },
                ]}
              />
              <Input
                aria-label="Opportunity value"
                type="number"
                min="0"
                step="0.01"
                value={value}
                onChange={(event) => setValue(event.currentTarget.value)}
                placeholder={`Value in ${state.studio.currency} (optional)`}
              />
              <Input
                aria-label="Next opportunity action"
                value={nextAction}
                onChange={(event) => setNextAction(event.currentTarget.value)}
                placeholder="Next action"
              />
              <Input
                aria-label="Next opportunity action date"
                type="date"
                value={nextActionDate}
                onChange={(event) =>
                  setNextActionDate(event.currentTarget.value)
                }
              />
              <Button
                variant="prominent"
                disabled={
                  !opportunityName.trim() ||
                  !selectedOrganizationId ||
                  !opportunityValue.valid
                }
                onClick={() => void createOpportunity()}
              >
                Add opportunity
              </Button>
            </div>
          ) : (
            <EmptyRow text="Add a client before capturing an opportunity." />
          )}
        </Section>
      </div>
      <div className={styles.statsGrid}>
        <Stat label="Active opportunities" value={active.length} />
        <Stat
          label="Pipeline value"
          value={activeValue.value}
          detail={activeValue.detail}
        />
        <Stat
          label="Needs action"
          value={overdue.length}
          detail="next action date passed"
        />
        <Stat label="In agreement" value={agreement.length} />
      </div>
      <div className={styles.board}>
        {stages.map((stage) => {
          const items = visible.filter((o) => o.stage === stage);
          return (
            <section className={styles.boardColumn} key={stage}>
              <h3>
                {stage}
                <Badge>{items.length}</Badge>
              </h3>
              {items.map((opportunity) => {
                const index = stages.indexOf(stage);
                const actionOverdue =
                  opportunity.lifecycle === "Active" &&
                  opportunity.nextActionDate &&
                  opportunity.nextActionDate < today;
                return (
                  <article className={styles.card} key={opportunity.id}>
                    <strong>{opportunity.name}</strong>
                    <span>
                      {organization(state, opportunity.organizationId)?.name ??
                        "Unknown organization"}
                    </span>
                    <small>
                      {money(opportunity.valueCents, opportunity.currency)} ·
                      next {shortDate(opportunity.nextActionDate)}
                    </small>
                    {actionOverdue && <em>Next action is overdue</em>}
                    <p>
                      {opportunity.nextAction ||
                        opportunity.description ||
                        "No next action recorded."}
                    </p>
                    <div className={styles.cardActions}>
                      {index > 0 && (
                        <Button
                          size="sm"
                          onClick={() =>
                            void act("opportunity.move", {
                              id: opportunity.id,
                              expectedOpportunityRevision: opportunity.revision,
                              stage: stages[index - 1],
                            })
                          }
                        >
                          Back
                        </Button>
                      )}
                      {index < stages.length - 1 && (
                        <Button
                          size="sm"
                          variant="prominent"
                          onClick={() =>
                            void act("opportunity.move", {
                              id: opportunity.id,
                              expectedOpportunityRevision: opportunity.revision,
                              stage: stages[index + 1],
                            })
                          }
                        >
                          Advance
                        </Button>
                      )}
                    </div>
                  </article>
                );
              })}
              {!items.length && <EmptyRow text="No opportunities" />}
            </section>
          );
        })}
      </div>
    </div>
  );
}

function Time({
  state,
  act,
}: {
  state: StudioState;
  act(action: string, payload: Record<string, unknown>): Promise<boolean>;
}) {
  const me = state.currentPersonId;
  const timer = state.timers.find((t) => t.personId === me);
  const [projectId, setProjectId] = useState(state.projects[0]?.id ?? "");
  const [note, setNote] = useState("");
  const initialManualProjectId = state.projects[0]?.id ?? "internal";
  const manualBillableDefault = (id: string) =>
    id !== "internal" && project(state, id)?.billableByDefault !== false;
  const [manualProjectId, setManualProjectId] = useState(
    initialManualProjectId,
  );
  const [manualDate, setManualDate] = useState(state.studio.today);
  const [manualHours, setManualHours] = useState("");
  const [manualNote, setManualNote] = useState("");
  const [manualBillable, setManualBillable] = useState(
    manualBillableDefault(initialManualProjectId),
  );
  const entries = state.timeEntries
    .filter((e) => e.personId === me)
    .slice(-12)
    .reverse();
  const today = new Date(`${state.studio.today}T00:00:00Z`);
  const weekStart = new Date(today);
  weekStart.setUTCDate(weekStart.getUTCDate() - 6);
  const inWeek = state.timeEntries.filter((entry) => {
    if (entry.personId !== me || typeof entry.date !== "string") return false;
    const date = new Date(`${entry.date}T00:00:00Z`);
    return date >= weekStart && date <= today;
  });
  const weekHours = inWeek.reduce((sum, entry) => sum + (entry.hours ?? 0), 0);
  const billableHours = inWeek.reduce(
    (sum, entry) => sum + (entry.billable === false ? 0 : (entry.hours ?? 0)),
    0,
  );
  const projectHours = new Map<string, number>();
  for (const entry of inWeek)
    projectHours.set(
      entry.projectId ?? "",
      (projectHours.get(entry.projectId ?? "") ?? 0) + (entry.hours ?? 0),
    );
  const projectBreakdown = [...projectHours.entries()].sort(
    (a, b) => b[1] - a[1],
  );
  const manualProjectOptions = [
    ...(person(state, me)?.type === "Contractor"
      ? []
      : [{ value: "internal", label: "Internal" }]),
    ...state.projects
      .filter((item) => !item.removedAt)
      .map((item) => ({ value: item.id, label: item.name })),
  ];
  const selectedManualProjectId = manualProjectOptions.some(
    (option) => option.value === manualProjectId,
  )
    ? manualProjectId
    : (manualProjectOptions[0]?.value ?? "");
  const manualHourCount = Number(manualHours);
  const validManualHours =
    Number.isFinite(manualHourCount) &&
    manualHourCount > 0 &&
    manualHourCount <= 24;
  const logTime = async () => {
    const succeeded = await act("time.create", {
      projectId:
        selectedManualProjectId === "internal" ? null : selectedManualProjectId,
      date: manualDate,
      hours: manualHourCount,
      note: manualNote.trim(),
      billable: selectedManualProjectId === "internal" ? false : manualBillable,
    });
    if (succeeded) {
      setManualHours("");
      setManualNote("");
    }
  };
  return (
    <div className={styles.stack}>
      <div className={styles.statsGrid}>
        <Stat
          label="Last 7 days"
          value={hours(weekHours)}
          detail="your recorded time"
        />
        <Stat
          label="Billable"
          value={hours(billableHours)}
          detail={
            weekHours
              ? `${Math.round((billableHours / weekHours) * 100)}% of recorded`
              : "No time yet"
          }
        />
        <Stat label="Entries" value={inWeek.length} detail="last 7 days" />
        <Stat
          label="Timer"
          value={timer ? "Running" : "Stopped"}
          detail={timer ? project(state, timer.projectId)?.name : undefined}
        />
      </div>
      <Section title="Live timer">
        {timer ? (
          <div className={styles.timerCard}>
            <div>
              <strong>
                {project(state, timer.projectId)?.name ?? "Unattributed"}
              </strong>
              <span>
                {timer.note || "No note"} · started{" "}
                {new Date(timer.startedAt).toLocaleTimeString([], {
                  hour: "numeric",
                  minute: "2-digit",
                })}
              </span>
            </div>
            <Button
              variant="prominent"
              onClick={() => void act("timer.stop", { id: timer.id })}
            >
              Stop and record
            </Button>
          </div>
        ) : (
          <div className={styles.composerGrid}>
            <Select
              label="Project"
              variant="compact"
              size="sm"
              value={projectId}
              onValueChange={(value) => setProjectId(value)}
              groups={[
                {
                  label: "Projects",
                  options: state.projects.map((p) => ({
                    value: p.id,
                    label: p.name,
                  })),
                },
              ]}
            />
            <Input
              value={note}
              onChange={(e) => setNote(e.currentTarget.value)}
              placeholder="What are you working on?"
            />
            <Button
              variant="prominent"
              disabled={!projectId}
              onClick={() =>
                void act("timer.start", {
                  projectId,
                  assignmentId: null,
                  phase: null,
                  deliverableId: null,
                  note,
                  billable:
                    project(state, projectId)?.billableByDefault !== false,
                  timezone: state.studio.timezone,
                })
              }
            >
              Start timer
            </Button>
          </div>
        )}
      </Section>
      <Section title="Log time">
        {manualProjectOptions.length ? (
          <div className={styles.captureForm}>
            <Select
              label="Project"
              variant="compact"
              size="sm"
              value={selectedManualProjectId}
              onValueChange={(value) => {
                setManualProjectId(value);
                setManualBillable(manualBillableDefault(value));
              }}
              groups={[{ label: "Time", options: manualProjectOptions }]}
            />
            <Input
              aria-label="Time entry date"
              type="date"
              value={manualDate}
              onChange={(event) => setManualDate(event.currentTarget.value)}
            />
            <Input
              aria-label="Hours worked"
              type="number"
              min="0"
              max="24"
              step="0.25"
              value={manualHours}
              onChange={(event) => setManualHours(event.currentTarget.value)}
              placeholder="Hours"
            />
            <Input
              aria-label="Time entry note"
              value={manualNote}
              onChange={(event) => setManualNote(event.currentTarget.value)}
              placeholder="Note"
            />
            <Checkbox
              size="sm"
              label="Billable"
              checked={manualBillable}
              onCheckedChange={(checked) => setManualBillable(checked === true)}
            />
            <Button
              variant="prominent"
              disabled={
                !selectedManualProjectId || !manualDate || !validManualHours
              }
              onClick={() => void logTime()}
            >
              Log time
            </Button>
          </div>
        ) : (
          <EmptyRow text="No project is available for time capture." />
        )}
      </Section>
      <Section title="Time by project">
        {projectBreakdown.map(([id, total]) => (
          <div className={styles.row} key={id || "internal"}>
            <div>
              <strong>{project(state, id)?.name ?? "Internal"}</strong>
              <span>
                {Math.round((total / Math.max(weekHours, 0.01)) * 100)}% of the
                week
              </span>
            </div>
            <strong>{hours(total)}</strong>
          </div>
        ))}
        {!projectBreakdown.length && (
          <EmptyRow text="No project time in the last seven days." />
        )}
      </Section>
      <Section title="Recent entries">
        {entries.map((entry) => (
          <div className={styles.row} key={entry.id}>
            <div>
              <strong>
                {hours(entry.hours)} ·{" "}
                {project(state, entry.projectId)?.name ?? "Internal"}
              </strong>
              <span>{entry.note || "No note"}</span>
            </div>
            <small>{shortDate(entry.date)}</small>
          </div>
        ))}
        {!entries.length && <EmptyRow text="No time recorded yet." />}
      </Section>
    </div>
  );
}

function Finance({
  state,
  act,
}: {
  state: StudioState;
  act(action: string, payload: Record<string, unknown>): Promise<boolean>;
}) {
  const invoices = state.invoices.filter(
    (invoice) => invoice.status !== "Void",
  );
  const issued = invoices.filter((invoice) => invoice.status === "Issued");
  const fallbackCurrency = state.studio.currency;
  const requester = person(state, state.currentPersonId);
  const financeAllowed =
    requester?.active !== false &&
    requester?.type === "Employee" &&
    requester?.role === "Partner" &&
    requester?.financeAccess === true;
  const [invoiceProjectId, setInvoiceProjectId] = useState(
    state.projects[0]?.id ?? "",
  );
  const [invoiceNumber, setInvoiceNumber] = useState("");
  const [invoiceAmount, setInvoiceAmount] = useState("");
  const [invoiceIssueDate, setInvoiceIssueDate] = useState(state.studio.today);
  const [invoiceDueDate, setInvoiceDueDate] = useState("");
  const [invoiceSource, setInvoiceSource] = useState("");
  const [issueInvoiceId, setIssueInvoiceId] = useState("");
  const [issueEvidence, setIssueEvidence] = useState("");
  const [paymentInvoiceId, setPaymentInvoiceId] = useState("");
  const [paymentAmount, setPaymentAmount] = useState("");
  const [paymentDate, setPaymentDate] = useState(state.studio.today);
  const [paymentReference, setPaymentReference] = useState("");
  const [paymentEvidence, setPaymentEvidence] = useState("");
  if (!financeAllowed)
    return (
      <div className={styles.stack}>
        <Notice text="Finance records are restricted by studio permissions, so monetary totals are intentionally hidden rather than shown as zero." />
      </div>
    );
  const invoiceCurrency = (invoice: any) =>
    invoice.currency ?? fallbackCurrency;
  const outstanding = currencyAmountSummary(
    issued,
    invoiceCurrency,
    (invoice) => Math.max(0, invoice.amountCents - invoice.paidCents),
    fallbackCurrency,
  );
  const billed = currencyAmountSummary(
    invoices.filter((invoice) => invoice.status !== "Draft"),
    invoiceCurrency,
    (invoice) => invoice.amountCents,
    fallbackCurrency,
  );
  const today = new Date(`${state.studio.today}T00:00:00Z`);
  const daysOverdue = (invoice: any) => {
    if (!invoice.dueDate) return 0;
    const due = new Date(`${invoice.dueDate}T00:00:00Z`);
    return Math.max(
      0,
      Math.floor((today.getTime() - due.getTime()) / 86_400_000),
    );
  };
  const overdueInvoices = issued.filter((invoice) => daysOverdue(invoice) > 0);
  const overdueAmount = currencyAmountSummary(
    overdueInvoices,
    invoiceCurrency,
    (invoice) => Math.max(0, invoice.amountCents - invoice.paidCents),
    fallbackCurrency,
  );
  const draftInvoices = invoices.filter(
    (invoice) => invoice.status === "Draft",
  );
  const draftAmount = currencyAmountSummary(
    draftInvoices,
    invoiceCurrency,
    (invoice) => invoice.amountCents,
    fallbackCurrency,
  );
  const payments = state.invoicePayments ?? [];
  const invoiceForPayment = (payment: any) =>
    invoices.find((item) => item.id === payment.invoiceId);
  const paymentCurrency = (payment: any) =>
    invoiceForPayment(payment)?.currency ?? fallbackCurrency;
  const activePayments = payments.filter((payment) => !payment.reversedAt);
  const paymentTotal = currencyAmountSummary(
    activePayments,
    paymentCurrency,
    (payment) => payment.amountCents,
    fallbackCurrency,
  );
  const reversedCount = payments.length - activePayments.length;
  const invoiceProjects = state.projects.filter((item) => !item.removedAt);
  const selectedInvoiceProjectId = invoiceProjects.some(
    (item) => item.id === invoiceProjectId,
  )
    ? invoiceProjectId
    : (invoiceProjects[0]?.id ?? "");
  const selectedInvoiceProject = invoiceProjects.find(
    (item) => item.id === selectedInvoiceProjectId,
  );
  const invoiceValue = currencyInput(invoiceAmount);
  const createInvoice = async () => {
    const succeeded = await act("invoice.create", {
      projectId: selectedInvoiceProjectId,
      number: invoiceNumber.trim(),
      amountCents: invoiceValue.cents,
      issueDate: invoiceIssueDate,
      dueDate: invoiceDueDate,
      source: invoiceSource.trim(),
    });
    if (succeeded) {
      setInvoiceNumber("");
      setInvoiceAmount("");
      setInvoiceDueDate("");
      setInvoiceSource("");
    }
  };
  const selectedIssueInvoiceId = draftInvoices.some(
    (invoice) => invoice.id === issueInvoiceId,
  )
    ? issueInvoiceId
    : (draftInvoices[0]?.id ?? "");
  const issueInvoice = async () => {
    const succeeded = await act("invoice.issue", {
      id: selectedIssueInvoiceId,
      evidence: issueEvidence.trim(),
    });
    if (succeeded) setIssueEvidence("");
  };
  const payableInvoices = issued.filter(
    (invoice) => invoice.amountCents - (invoice.paidCents ?? 0) > 0,
  );
  const selectedPaymentInvoiceId = payableInvoices.some(
    (invoice) => invoice.id === paymentInvoiceId,
  )
    ? paymentInvoiceId
    : (payableInvoices[0]?.id ?? "");
  const paymentValue = currencyInput(paymentAmount);
  const recordPayment = async () => {
    const succeeded = await act("invoice.payment", {
      id: selectedPaymentInvoiceId,
      amountCents: paymentValue.cents,
      date: paymentDate,
      reference: paymentReference.trim(),
      evidence: paymentEvidence.trim(),
    });
    if (succeeded) {
      setPaymentAmount("");
      setPaymentReference("");
      setPaymentEvidence("");
    }
  };
  return (
    <div className={styles.stack}>
      <div className={styles.statsGrid}>
        <Stat
          label="Outstanding"
          value={outstanding.value}
          detail={[
            `${issued.length} issued invoice${issued.length === 1 ? "" : "s"}`,
            outstanding.detail,
          ]
            .filter(Boolean)
            .join(" · ")}
        />
        <Stat
          label="Overdue"
          value={overdueAmount.value}
          detail={[`${overdueInvoices.length} past due`, overdueAmount.detail]
            .filter(Boolean)
            .join(" · ")}
        />
        <Stat
          label="Draft billing"
          value={draftAmount.value}
          detail={draftAmount.detail}
        />
        <Stat
          label="Payments"
          value={paymentTotal.value}
          detail={[
            `${activePayments.length} recorded`,
            reversedCount ? `${reversedCount} reversed` : undefined,
            paymentTotal.detail,
          ]
            .filter(Boolean)
            .join(" · ")}
        />
      </div>
      <div className={styles.twoColumn}>
        <Section title="Record invoice draft">
          {invoiceProjects.length ? (
            <div className={styles.captureForm}>
              <Select
                label="Project"
                variant="compact"
                size="sm"
                value={selectedInvoiceProjectId}
                onValueChange={setInvoiceProjectId}
                groups={[
                  {
                    label: "Projects",
                    options: invoiceProjects.map((item) => ({
                      value: item.id,
                      label: item.name,
                    })),
                  },
                ]}
              />
              <Input
                aria-label="Invoice number"
                value={invoiceNumber}
                onChange={(event) =>
                  setInvoiceNumber(event.currentTarget.value)
                }
                placeholder="Invoice number"
              />
              <Input
                aria-label="Invoice amount"
                type="number"
                min="0"
                step="0.01"
                value={invoiceAmount}
                onChange={(event) =>
                  setInvoiceAmount(event.currentTarget.value)
                }
                placeholder={`Amount in ${selectedInvoiceProject?.currency ?? state.studio.currency}`}
              />
              <Input
                aria-label="Invoice issue date"
                type="date"
                value={invoiceIssueDate}
                onChange={(event) =>
                  setInvoiceIssueDate(event.currentTarget.value)
                }
              />
              <Input
                aria-label="Invoice due date"
                type="date"
                value={invoiceDueDate}
                onChange={(event) =>
                  setInvoiceDueDate(event.currentTarget.value)
                }
              />
              <Input
                aria-label="Invoice source evidence"
                value={invoiceSource}
                onChange={(event) =>
                  setInvoiceSource(event.currentTarget.value)
                }
                placeholder="Accounting reference"
              />
              <Button
                variant="prominent"
                disabled={
                  !selectedInvoiceProjectId ||
                  !invoiceNumber.trim() ||
                  invoiceValue.cents === null ||
                  !invoiceValue.valid ||
                  invoiceValue.cents <= 0 ||
                  !invoiceIssueDate ||
                  !invoiceDueDate ||
                  !invoiceSource.trim()
                }
                onClick={() => void createInvoice()}
              >
                Record draft
              </Button>
            </div>
          ) : (
            <EmptyRow text="Create a project before recording invoices." />
          )}
        </Section>
        <Section title="Record external issue">
          {draftInvoices.length ? (
            <div className={styles.captureForm}>
              <Select
                label="Draft invoice"
                variant="compact"
                size="sm"
                value={selectedIssueInvoiceId}
                onValueChange={setIssueInvoiceId}
                groups={[
                  {
                    label: "Drafts",
                    options: draftInvoices.map((invoice) => ({
                      value: invoice.id,
                      label: `${invoice.number} · ${money(invoice.amountCents, invoiceCurrency(invoice), true)}`,
                    })),
                  },
                ]}
              />
              <Input
                aria-label="Invoice issue evidence"
                value={issueEvidence}
                onChange={(event) =>
                  setIssueEvidence(event.currentTarget.value)
                }
                placeholder="External invoice evidence"
              />
              <Button
                variant="prominent"
                disabled={!selectedIssueInvoiceId || !issueEvidence.trim()}
                onClick={() => void issueInvoice()}
              >
                Record issue
              </Button>
            </div>
          ) : (
            <EmptyRow text="No draft invoices waiting for external issue evidence." />
          )}
        </Section>
      </div>
      <Section title="Record payment">
        {payableInvoices.length ? (
          <div className={styles.captureForm}>
            <Select
              label="Issued invoice"
              variant="compact"
              size="sm"
              value={selectedPaymentInvoiceId}
              onValueChange={setPaymentInvoiceId}
              groups={[
                {
                  label: "Invoices",
                  options: payableInvoices.map((invoice) => ({
                    value: invoice.id,
                    label: `${invoice.number} · ${money(invoice.amountCents - (invoice.paidCents ?? 0), invoiceCurrency(invoice), true)} remaining`,
                  })),
                },
              ]}
            />
            <Input
              aria-label="Payment amount"
              type="number"
              min="0"
              step="0.01"
              value={paymentAmount}
              onChange={(event) => setPaymentAmount(event.currentTarget.value)}
              placeholder="Payment amount"
            />
            <Input
              aria-label="Payment date"
              type="date"
              value={paymentDate}
              onChange={(event) => setPaymentDate(event.currentTarget.value)}
            />
            <Input
              aria-label="Payment reference"
              value={paymentReference}
              onChange={(event) =>
                setPaymentReference(event.currentTarget.value)
              }
              placeholder="Payment reference"
            />
            <Input
              aria-label="Payment evidence"
              value={paymentEvidence}
              onChange={(event) =>
                setPaymentEvidence(event.currentTarget.value)
              }
              placeholder="Receipt evidence"
            />
            <Button
              variant="prominent"
              disabled={
                !selectedPaymentInvoiceId ||
                paymentValue.cents === null ||
                !paymentValue.valid ||
                paymentValue.cents <= 0 ||
                !paymentDate ||
                !paymentReference.trim() ||
                !paymentEvidence.trim()
              }
              onClick={() => void recordPayment()}
            >
              Record payment
            </Button>
          </div>
        ) : (
          <EmptyRow text="No issued invoice has an open balance." />
        )}
      </Section>
      <Section title="Invoices">
        {invoices.map((invoice) => {
          const remaining = Math.max(
            0,
            invoice.amountCents - (invoice.paidCents ?? 0),
          );
          const overdue =
            invoice.status === "Issued" ? daysOverdue(invoice) : 0;
          return (
            <div className={styles.row} key={invoice.id}>
              <div>
                <strong>
                  {invoice.number || invoice.id} ·{" "}
                  {money(invoice.amountCents, invoiceCurrency(invoice))}
                </strong>
                <span>
                  {project(state, invoice.projectId)?.name} · due{" "}
                  {shortDate(invoice.dueDate)}
                  {remaining > 0
                    ? ` · ${money(remaining, invoiceCurrency(invoice))} remaining`
                    : ""}
                </span>
              </div>
              <div className={styles.rowActions}>
                {overdue > 0 && <em>{overdue}d overdue</em>}
                <Badge tone={invoice.status === "Paid" ? "success" : "neutral"}>
                  {invoice.status}
                </Badge>
              </div>
            </div>
          );
        })}
        {!invoices.length && <EmptyRow text="No invoices recorded." />}
      </Section>
      <Section title="Recent payments">
        {payments
          .slice(-8)
          .reverse()
          .map((payment) => {
            const invoice = invoiceForPayment(payment);
            return (
              <div className={styles.row} key={payment.id}>
                <div>
                  <strong>
                    {money(payment.amountCents ?? 0, paymentCurrency(payment))}
                  </strong>
                  <span>
                    {invoice?.number ??
                      payment.invoiceId ??
                      "Unallocated payment"}
                  </span>
                </div>
                <div className={styles.rowActions}>
                  {payment.reversedAt && <em>Reversed</em>}
                  <small>
                    {shortDate(
                      payment.date ?? payment.receivedAt ?? payment.createdAt,
                    )}
                  </small>
                </div>
              </div>
            );
          })}
        {!payments.length && <EmptyRow text="No payments recorded." />}
      </Section>
      <div className={styles.statsGrid}>
        <Stat label="Billed" value={billed.value} detail={billed.detail} />
        <Stat label="Invoices" value={invoices.length} />
      </div>
      <Notice text="Finance remains permission-projected by the control plane. Contract value, earned revenue, invoices, receipts, and bank cash are never merged or invented. Mixed currencies are reported separately rather than converted." />
    </div>
  );
}

function People({ state }: { state: StudioState }) {
  return (
    <div className={styles.cardGrid}>
      {state.people.map((p) => (
        <article className={styles.personCard} key={p.id}>
          <div className={styles.avatar} style={{ background: p.color }}>
            {p.initials || p.name.slice(0, 2)}
          </div>
          <div>
            <h3>{p.name}</h3>
            <p>{p.title || p.role}</p>
            <div className={styles.badges}>
              <Badge>{p.role}</Badge>
              <Badge>{p.type}</Badge>
              {p.financeAccess && <Badge tone="success">Finance</Badge>}
            </div>
          </div>
          <small>
            {p.weeklyCapacity == null
              ? "Capacity unknown"
              : `${p.weeklyCapacity}h/week`}{" "}
            · {p.projectIds.length} project
            {p.projectIds.length === 1 ? "" : "s"}
          </small>
        </article>
      ))}
    </div>
  );
}

const riskGrantTemplate = {
  id: "risk",
  label: "Read-only risk reviews",
  description: "Permission-filtered project context; no provider calls.",
  workflows: ["project-risk"],
  allowedActions: [] as string[],
  provider: false,
};
const grantTemplates = [
  riskGrantTemplate,
  {
    id: "analysis",
    label: "Provider project analysis",
    description: "One bounded OpenRouter analysis per run; no studio changes.",
    workflows: ["project-agent"],
    allowedActions: [] as string[],
    provider: true,
  },
  {
    id: "planning",
    label: "Human-reviewed planning",
    description:
      "Provider planning that can prepare exact delivery changes for approval.",
    workflows: ["project-plan-agent"],
    allowedActions: [
      "project.update",
      "deliverable.create",
      "deliverable.update",
      "assignment.create",
      "assignment.update",
      "assignment.move",
    ],
    provider: true,
  },
];

function workflowLabel(workflow: string) {
  return workflow
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function runTone(run: any): "neutral" | "success" {
  return run.status === "succeeded" ? "success" : "neutral";
}

function Agents({
  state,
  runs,
  workflows,
  client,
  refresh,
}: {
  state: StudioState;
  runs: any[];
  workflows: any[];
  client: StudioClient;
  refresh(): void;
}) {
  const projects = state.projects.filter(
    (project) => project.status === "Active" && !project.removedAt,
  );
  const [catalog, setCatalog] = useState<{
    workflows: any[];
    grants: any[];
    provider: any;
  } | null>(null);
  const [catalogError, setCatalogError] = useState<string>();
  const [grantProjectId, setGrantProjectId] = useState(projects[0]?.id ?? "");
  const [grantTemplate, setGrantTemplate] = useState("risk");
  const [grantName, setGrantName] = useState("Studio agent delegation");
  const [createdToken, setCreatedToken] = useState("");
  const [selectedGrantId, setSelectedGrantId] = useState("");
  const [runWorkflow, setRunWorkflow] = useState("");
  const [task, setTask] = useState(
    "Assess the next most useful project action and prepare a concise recommendation.",
  );
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string>();
  const [selectedRunId, setSelectedRunId] = useState("");
  const [runDetail, setRunDetail] = useState<any>();
  const [runPlan, setRunPlan] = useState<any>();
  const [runReport, setRunReport] = useState<any>();
  const [runContext, setRunContext] = useState<any>();
  const [confirmApproval, setConfirmApproval] = useState(false);
  const inspectGeneration = useRef(0);

  const loadCatalog = useCallback(async () => {
    try {
      const workflowCatalog = await client.agentWorkflowCatalog();
      try {
        workflowCatalog.grants = await client.agentGrants();
      } catch {
        // Workflow discovery still exposes active delegations when full history is unavailable.
      }
      setCatalog(workflowCatalog);
      setCatalogError(undefined);
    } catch (error) {
      setCatalogError(error instanceof Error ? error.message : String(error));
    }
  }, [client]);

  useEffect(() => {
    void loadCatalog();
  }, [loadCatalog]);

  const provider = catalog?.provider;
  const catalogWorkflows = catalog?.workflows ?? workflows;
  const grants = catalog?.grants ?? [];
  const now = Date.now();
  const activeGrants = grants.filter(
    (grant) => !grant.revokedAt && Date.parse(grant.expiresAt ?? "") > now,
  );
  const selectedGrant =
    activeGrants.find((grant) => grant.id === selectedGrantId) ??
    activeGrants[0];
  const effectiveGrantId = selectedGrant?.id ?? "";
  const grantWorkflows = (selectedGrant?.workflows ?? []).filter(
    (workflow: string) =>
      ["project-risk", "project-agent", "project-plan-agent"].includes(
        workflow,
      ),
  );
  const effectiveRunWorkflow =
    runWorkflow && grantWorkflows.includes(runWorkflow)
      ? runWorkflow
      : (grantWorkflows[0] ?? "");
  const template =
    grantTemplates.find((item) => item.id === grantTemplate) ??
    riskGrantTemplate;
  const providerReady = provider?.enabled === true;
  const providerModel = provider?.models?.[0] ?? "";
  const waitingReview = runs.filter(
    (run) => run.status === "waiting-review",
  ).length;
  const activeRuns = runs.filter((run) =>
    ["queued", "running"].includes(run.status),
  ).length;

  const createGrant = async () => {
    setBusy(true);
    setActionError(undefined);
    try {
      const needsProvider = template.provider;
      const result = await client.createAgentGrant({
        name: grantName.trim() || template.label,
        projectIds: [grantProjectId],
        workflows: template.workflows,
        allowedActions: template.allowedActions,
        expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
        maxRuns: template.id === "risk" ? 20 : 5,
        maxSteps: template.id === "planning" ? 200 : 40,
        maxDepth: 0,
        ...(needsProvider
          ? {
              providerPolicy: {
                provider: "openrouter",
                models: [providerModel],
                maxCalls: template.id === "planning" ? 12 : 5,
                maxInputBytes: template.id === "planning" ? 786_432 : 327_680,
                maxOutputTokens: template.id === "planning" ? 18_000 : 7_500,
              },
            }
          : {}),
      });
      setCreatedToken(result.token ?? "");
      setSelectedGrantId(result.grant?.id ?? "");
      await loadCatalog();
      refresh();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const revokeGrant = async (id: string) => {
    setBusy(true);
    setActionError(undefined);
    try {
      await client.revokeAgentGrant(id);
      if (selectedGrantId === id) setSelectedGrantId("");
      await loadCatalog();
      refresh();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const startRun = async () => {
    if (!selectedGrant || !effectiveRunWorkflow) return;
    const projectId = selectedGrant.projectIds?.[0] ?? grantProjectId;
    const input =
      effectiveRunWorkflow === "project-risk"
        ? { projectId }
        : {
            projectId,
            task: task.trim(),
            model: selectedGrant.providerPolicy?.models?.[0] ?? providerModel,
            maxOutputTokens: 1_500,
          };
    setBusy(true);
    setActionError(undefined);
    try {
      await client.startAgentRun({
        grantId: selectedGrant.id,
        workflow: effectiveRunWorkflow,
        input,
        requestKey: `studio-ui:${crypto.randomUUID()}`,
      });
      refresh();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const inspectRun = async (run: any) => {
    const generation = ++inspectGeneration.current;
    setSelectedRunId(run.id);
    setRunDetail(undefined);
    setRunPlan(undefined);
    setRunReport(undefined);
    setRunContext(undefined);
    setConfirmApproval(false);
    setActionError(undefined);
    try {
      const detail = await client.agentRun(run.id);
      if (generation !== inspectGeneration.current) return;
      setRunDetail(detail);
      if (detail?.outcome?.planId) {
        try {
          const plan = await client.agentRunPlan(run.id);
          if (generation === inspectGeneration.current) setRunPlan(plan);
        } catch {
          setRunPlan(null);
        }
      }
      if (detail?.workflow === "project-agent") {
        try {
          const report = await client.agentRunReport(run.id);
          if (generation === inspectGeneration.current) setRunReport(report);
        } catch {
          setRunReport(null);
        }
      }
      if (detail?.workflow === "project-risk") {
        try {
          const context = await client.agentRunContext(run.id);
          if (generation === inspectGeneration.current) setRunContext(context);
        } catch {
          setRunContext(null);
        }
      }
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    }
  };

  const controlRun = async (action: "approve" | "cancel" | "retry") => {
    if (!runDetail?.id) return;
    setBusy(true);
    setActionError(undefined);
    try {
      if (action === "approve") {
        if (!confirmApproval) {
          setConfirmApproval(true);
          return;
        }
        await client.approveAgentRun(runDetail.id, {
          planId: runDetail.outcome?.planId,
          digest: runDetail.outcome?.digest,
          idempotencyKey: `studio-review:${crypto.randomUUID()}`,
        });
      } else if (action === "cancel") await client.cancelAgentRun(runDetail.id);
      else await client.retryAgentRun(runDetail.id);
      await inspectRun(runDetail);
      refresh();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={styles.stack}>
      <div className={styles.hero}>
        <div>
          <p className={styles.kicker}>Cloud-ready autonomy</p>
          <h1>Agents act inside scoped studio authority.</h1>
          <p className={styles.muted}>
            Delegations bound projects, workflows, budgets, expiry, and provider
            access. Prepared studio changes remain human-reviewed.
          </p>
        </div>
        <RobotIcon size={48} />
      </div>
      {catalogError && <Notice tone="danger" text={catalogError} />}
      {actionError && <Notice tone="danger" text={actionError} />}
      <div className={styles.statsGrid}>
        <Stat
          label="Provider"
          value={providerReady ? "Ready" : "Unavailable"}
          detail={
            providerReady
              ? (provider.models ?? []).join(", ")
              : (provider?.reason ?? "Catalog loading")
          }
        />
        <Stat
          label="Delegations"
          value={activeGrants.length}
          detail={`${grants.length} total`}
        />
        <Stat label="Active runs" value={activeRuns} />
        <Stat label="Awaiting review" value={waitingReview} />
      </div>

      <div className={styles.twoColumn}>
        <Section title="Create bounded delegation">
          <div className={styles.stack}>
            <Input
              value={grantName}
              onChange={(event) => setGrantName(event.currentTarget.value)}
              placeholder="Delegation name"
            />
            <Select
              label="Project"
              variant="compact"
              size="sm"
              value={grantProjectId}
              onValueChange={setGrantProjectId}
              groups={[
                {
                  label: "Projects",
                  options: projects.map((project) => ({
                    value: project.id,
                    label: project.name,
                  })),
                },
              ]}
            />
            <Select
              label="Authority template"
              variant="compact"
              size="sm"
              value={grantTemplate}
              onValueChange={setGrantTemplate}
              groups={[
                {
                  label: "Templates",
                  options: grantTemplates.map((item) => ({
                    value: item.id,
                    label: item.label,
                    description: item.description,
                    disabled: item.provider && !providerReady,
                  })),
                },
              ]}
            />
            <p className={styles.muted}>
              Seven-day expiry, project-scoped, budgeted, and revocable.
              Provider templates use the server’s enabled OpenRouter model
              allowlist.
            </p>
            <Button
              variant="prominent"
              loading={busy}
              disabled={
                !grantProjectId ||
                (template.provider && (!providerReady || !providerModel))
              }
              onClick={() => void createGrant()}
            >
              Create delegation
            </Button>
            {createdToken && (
              <div className={styles.cloudBox}>
                <strong>Copy this delegation credential now.</strong>
                <p>
                  It is shown once for connecting an external runner.
                  Browser-started workflows use the delegation metadata without
                  this secret.
                </p>
                <Input type="password" readOnly value={createdToken} />
                <div className={styles.actionsRow}>
                  <Button
                    size="sm"
                    onClick={() =>
                      void navigator.clipboard
                        ?.writeText(createdToken)
                        .catch(() => undefined)
                    }
                  >
                    Copy credential
                  </Button>
                  <Button
                    size="sm"
                    variant="subtle"
                    onClick={() => setCreatedToken("")}
                  >
                    I copied it
                  </Button>
                </div>
              </div>
            )}
          </div>
        </Section>

        <Section title="Delegations">
          {grants.map((grant) => {
            const active =
              !grant.revokedAt && Date.parse(grant.expiresAt ?? "") > now;
            return (
              <div className={styles.row} key={grant.id}>
                <div>
                  <strong>{grant.name}</strong>
                  <span>
                    {(grant.workflows ?? []).map(workflowLabel).join(", ")} ·{" "}
                    {(grant.projectIds ?? []).length} project
                    {(grant.projectIds ?? []).length === 1 ? "" : "s"} ·{" "}
                    {grant.usedRuns ?? 0}/{grant.maxRuns ?? 0} runs · expires{" "}
                    {shortDate(grant.expiresAt)}
                  </span>
                  {grant.revokedAt && (
                    <em>Revoked {shortDate(grant.revokedAt)}</em>
                  )}
                </div>
                <div className={styles.rowActions}>
                  <Badge tone={active ? "success" : "neutral"}>
                    {active
                      ? "Active"
                      : grant.revokedAt
                        ? "Revoked"
                        : "Expired"}
                  </Badge>
                  {active && (
                    <Button
                      size="sm"
                      variant="destructive"
                      onClick={() => void revokeGrant(grant.id)}
                    >
                      Revoke
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
          {!grants.length && <EmptyRow text="No delegations yet." />}
        </Section>
      </div>

      <Section title="Start a bounded run">
        <div className={styles.composerGrid}>
          <Select
            label="Delegation"
            variant="compact"
            size="sm"
            value={effectiveGrantId}
            onValueChange={setSelectedGrantId}
            groups={[
              {
                label: "Delegations",
                options: activeGrants.map((grant) => ({
                  value: grant.id,
                  label: `${grant.name} — ${state.projects.find((project) => project.id === grant.projectIds?.[0])?.name ?? "Unknown project"}`,
                })),
              },
            ]}
          />
          <Select
            label="Workflow"
            variant="compact"
            size="sm"
            value={effectiveRunWorkflow}
            onValueChange={setRunWorkflow}
            groups={[
              {
                label: "Workflows",
                options: grantWorkflows.map((workflow: string) => ({
                  value: workflow,
                  label: workflowLabel(workflow),
                })),
              },
            ]}
          />
          <Input
            value={task}
            onChange={(event) => setTask(event.currentTarget.value)}
            placeholder="Task for provider workflows"
          />
          <Button
            variant="prominent"
            loading={busy}
            disabled={
              !selectedGrant ||
              !effectiveRunWorkflow ||
              (effectiveRunWorkflow !== "project-risk" && !task.trim())
            }
            onClick={() => void startRun()}
          >
            Run agent
          </Button>
        </div>
      </Section>

      <div className={styles.twoColumn}>
        <Section title="Durable runs">
          {runs
            .slice()
            .reverse()
            .map((run) => (
              <div className={styles.row} key={run.id}>
                <div>
                  <strong>{workflowLabel(run.workflow ?? "agent-run")}</strong>
                  <span>
                    {run.outcome?.summary ?? run.error?.message ?? run.id}
                  </span>
                  {run.toolProgress && (
                    <small>
                      {run.toolProgress.turns}/{run.toolProgress.maxTurns} turns
                      · {run.toolProgress.toolCalls}/
                      {run.toolProgress.maxToolCalls} tools
                    </small>
                  )}
                </div>
                <div className={styles.rowActions}>
                  <Badge tone={runTone(run)}>{run.status ?? "unknown"}</Badge>
                  <Button size="sm" onClick={() => void inspectRun(run)}>
                    Inspect
                  </Button>
                </div>
              </div>
            ))}
          {!runs.length && <EmptyRow text="No durable agent runs yet." />}
        </Section>
        <Section title="Workflow catalog">
          {catalogWorkflows.map((workflow) => (
            <div
              className={styles.row}
              key={`${workflow.name}:${workflow.version}`}
            >
              <div>
                <strong>{workflowLabel(workflow.name)}</strong>
                <span>{workflow.description}</span>
                <small>{workflow.effect}</small>
              </div>
              <Badge>v{workflow.version ?? 1}</Badge>
            </div>
          ))}
          {!catalogWorkflows.length && (
            <EmptyRow text="Workflow catalog unavailable." />
          )}
        </Section>
      </div>

      {selectedRunId && (
        <Section title="Run detail">
          {!runDetail ? (
            <LoadingRegion pending label="Loading run detail">
              <div />
            </LoadingRegion>
          ) : (
            <div className={styles.stack}>
              <div className={styles.row}>
                <div>
                  <strong>{workflowLabel(runDetail.workflow)}</strong>
                  <span>
                    Created {shortDate(runDetail.createdAt)} ·{" "}
                    {runDetail.attempts}/{runDetail.maxAttempts} attempts
                  </span>
                  {runDetail.error && <em>{runDetail.error.message}</em>}
                </div>
                <Badge tone={runTone(runDetail)}>{runDetail.status}</Badge>
              </div>
              {!!runDetail.steps?.length && (
                <div>
                  <strong>Execution steps</strong>
                  {runDetail.steps.map((step: any) => (
                    <div className={styles.row} key={step.id}>
                      <div>
                        <strong>{step.key}</strong>
                        <span>
                          {step.error?.message ?? `Step ${step.index + 1}`}
                        </span>
                      </div>
                      <Badge
                        tone={
                          step.status === "succeeded" ? "success" : "neutral"
                        }
                      >
                        {step.status}
                      </Badge>
                    </div>
                  ))}
                </div>
              )}
              {runReport?.report && (
                <div>
                  <strong>Provider report</strong>
                  <p>{runReport.report.summary}</p>
                  {(runReport.report.findings ?? []).map((finding: any) => (
                    <div className={styles.row} key={finding.title}>
                      <div>
                        <strong>{finding.title}</strong>
                        <span>{finding.detail}</span>
                      </div>
                    </div>
                  ))}
                  {!!runReport.report.recommendations?.length && (
                    <p className={styles.muted}>
                      Recommendations:{" "}
                      {runReport.report.recommendations.join(" · ")}
                    </p>
                  )}
                  {!!runReport.report.limitations?.length && (
                    <p className={styles.muted}>
                      Limitations: {runReport.report.limitations.join(" · ")}
                    </p>
                  )}
                </div>
              )}
              {runContext?.readiness && (
                <div>
                  <strong>Project signals</strong>
                  <div className={styles.statsGrid}>
                    <Stat
                      label="Open"
                      value={runContext.readiness.openAssignments}
                    />
                    <Stat
                      label="Blocked"
                      value={runContext.readiness.blockedAssignments}
                    />
                    <Stat
                      label="Overdue"
                      value={runContext.readiness.overdueAssignments}
                    />
                    <Stat
                      label="Unmet obligations"
                      value={runContext.readiness.unmetObligations}
                    />
                  </div>
                  <p className={styles.muted}>
                    Remaining effort:{" "}
                    {runContext.remainingEffort?.complete
                      ? `${runContext.remainingEffort.totalHours}h known`
                      : `${runContext.remainingEffort?.knownHours ?? 0}h known, incomplete estimate`}
                    . {runContext.readiness.basis}
                  </p>
                </div>
              )}
              {runPlan?.steps?.length > 0 && (
                <div>
                  <strong>Prepared exact changes</strong>
                  <Notice text="Approval applies only the steps shown here, after the control plane rechecks digest, scope, revision, and permissions." />
                  {runPlan.steps.map((step: any, index: number) => (
                    <div className={styles.row} key={step.key ?? index}>
                      <div>
                        <strong>{step.action}</strong>
                        <span>{step.key}</span>
                        <code className={styles.codeBlock}>
                          {JSON.stringify(step.payload ?? {}, null, 2)}
                        </code>
                      </div>
                    </div>
                  ))}
                </div>
              )}
              {!!runDetail.events?.length && (
                <div>
                  <strong>Latest events</strong>
                  {runDetail.events
                    .slice(-5)
                    .reverse()
                    .map((event: any) => (
                      <div className={styles.row} key={event.id}>
                        <div>
                          <strong>{event.type}</strong>
                          <span>{event.message}</span>
                        </div>
                        <small>{shortDate(event.createdAt)}</small>
                      </div>
                    ))}
                </div>
              )}
              {confirmApproval && (
                <Notice
                  tone="danger"
                  text="Confirming applies the exact prepared changes shown above to studio records. Review the payloads before continuing."
                />
              )}
              <div className={styles.actionsRow}>
                {runDetail.status === "waiting-review" &&
                  runDetail.outcome?.planId &&
                  runPlan?.steps?.length > 0 && (
                    <Button
                      variant="prominent"
                      loading={busy}
                      onClick={() => void controlRun("approve")}
                    >
                      {confirmApproval
                        ? "Confirm apply exact changes"
                        : "Approve exact plan"}
                    </Button>
                  )}
                {!["succeeded", "cancelled"].includes(runDetail.status) && (
                  <Button
                    variant="destructive"
                    loading={busy}
                    onClick={() => void controlRun("cancel")}
                  >
                    Cancel
                  </Button>
                )}
                {["failed", "blocked", "paused"].includes(runDetail.status) && (
                  <Button
                    loading={busy}
                    onClick={() => void controlRun("retry")}
                  >
                    Retry
                  </Button>
                )}
              </div>
            </div>
          )}
        </Section>
      )}
    </div>
  );
}

function ConnectionSettings({
  client,
  refresh,
}: {
  client: StudioClient;
  refresh(): void;
}) {
  return (
    <div className={styles.stack}>
      <Section title="Current connection">
        <div className={styles.row}>
          <div>
            <strong>{client.config.endpoint}</strong>
            <span>
              {client.config.actorName ??
                (client.config.token
                  ? "Token-connected"
                  : client.config.sessionToken
                    ? "Session-connected"
                    : "Cookie-connected")}
            </span>
          </div>
          <Badge tone="success">Connected</Badge>
        </div>
        <div className={styles.actionsRow}>
          <Button onClick={() => refresh()}>Refresh</Button>
          <Button
            variant="destructive"
            onClick={() => {
              void (async () => {
                await client.signOut().catch(() => undefined);
                clearStudioConfig();
                window.location.reload();
              })();
            }}
          >
            Disconnect
          </Button>
        </div>
      </Section>
      <Section title="Agent-native access">
        <p className={styles.muted}>
          Buzz agents also receive studio tools from this plugin: read the
          state/schema, validate or submit exact domain commands, and inspect
          durable workflow runs. Writes inherit the connected person's role,
          finance grant, contractor scope, revision checks, and audit trail.
        </p>
      </Section>
    </div>
  );
}
