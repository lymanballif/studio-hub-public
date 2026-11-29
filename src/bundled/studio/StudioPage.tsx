// biome-ignore-all lint/suspicious/noExplicitAny: Control-plane records are dynamically schema-validated domain projections.
import {
  type DragEvent,
  useCallback,
  useEffect,
  useMemo,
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
  signInForAgentToken,
  StudioClient,
  type StudioConfig,
  type StudioSession,
  type StudioState,
  writeStudioConfig,
} from "./api";
import { Badge } from "../../shared/design-system/ui/Badge";
import { Button } from "../../shared/design-system/ui/Button";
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
  const act = async (action: string, payload: Record<string, unknown>) => {
    if (!load.state) return;
    try {
      await client.action(load.state, action, payload);
      refresh();
    } catch (error) {
      setLoad((current) => ({
        ...current,
        error: error instanceof Error ? error.message : String(error),
      }));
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
        description="Connect Buzz to the studio control plane. Use a write-capable agent token so people and agents share the same permission-checked command engine."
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
                const receipt = await signInForAgentToken(endpoint, {
                  email,
                  password,
                  scope: "write",
                });
                onConfig({
                  endpoint,
                  token: receipt.token,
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
  act(action: string, payload: Record<string, unknown>): Promise<void>;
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
  act(action: string, payload: Record<string, unknown>): Promise<void>;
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

function Projects({ state }: { state: StudioState }) {
  return (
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
                Due <strong>{shortDate(p.forecastDate ?? p.agreedDate)}</strong>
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
  act(action: string, payload: Record<string, unknown>): Promise<void>;
}) {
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
  act(action: string, payload: Record<string, unknown>): Promise<void>;
}) {
  const me = state.currentPersonId;
  const timer = state.timers.find((t) => t.personId === me);
  const [projectId, setProjectId] = useState(state.projects[0]?.id ?? "");
  const [note, setNote] = useState("");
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
                  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
                })
              }
            >
              Start timer
            </Button>
          </div>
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

function Finance({ state }: { state: StudioState }) {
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
  const [projectId, setProjectId] = useState(state.projects[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const start = async () => {
    setBusy(true);
    try {
      await client.startAgentRun({
        workflow: "project-risk",
        input: { projectId },
      });
      refresh();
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
            Durable runs survive restarts, use permission-filtered state,
            prepare exact changes, and keep human approval where required.
          </p>
        </div>
        <RobotIcon size={48} />
      </div>
      <Section title="Start a project risk review">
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
          <Button
            variant="prominent"
            loading={busy}
            disabled={!projectId}
            onClick={() => void start()}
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
                  <strong>
                    {run.workflow ?? run.kind ?? run.name ?? "Agent run"}
                  </strong>
                  <span>{run.summary ?? run.projectId ?? run.id}</span>
                </div>
                <Badge
                  tone={run.status === "succeeded" ? "success" : "neutral"}
                >
                  {run.status ?? "unknown"}
                </Badge>
              </div>
            ))}
          {!runs.length && <EmptyRow text="No durable agent runs yet." />}
        </Section>
        <Section title="Available workflows">
          {workflows.map((workflow) => (
            <div className={styles.row} key={workflow.name}>
              <div>
                <strong>{workflow.name}</strong>
                <span>{workflow.description}</span>
              </div>
              <Badge>v{workflow.version ?? 1}</Badge>
            </div>
          ))}
          {!workflows.length && (
            <EmptyRow text="Workflow catalog unavailable." />
          )}
        </Section>
      </div>
      <Section title="Hetzner cloud runner">
        <div className={styles.cloudBox}>
          <strong>Deployment is included.</strong>
          <p>
            Use <code>deploy/hetzner</code> to run the Buzz relay, this control
            plane, and remote agent substrate on one Hetzner server. Buzz agents
            can then be launched remotely with the documented provider contract
            while remaining signed, scoped members of conversations.
          </p>
        </div>
      </Section>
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
                (client.config.token ? "Token-connected" : "Cookie-connected")}
            </span>
          </div>
          <Badge tone="success">Connected</Badge>
        </div>
        <div className={styles.actionsRow}>
          <Button onClick={() => refresh()}>Refresh</Button>
          <Button
            variant="destructive"
            onClick={() => {
              clearStudioConfig();
              window.location.reload();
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
