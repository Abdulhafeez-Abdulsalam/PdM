/**
 * The fake backend. Answers every endpoint in @pdm/contracts, streams live messages, and
 * exposes the demo controls (speed, chaos, storyline, role).
 *
 * It has no idea it is running in a Web Worker — worker.ts adapts it. That keeps it
 * testable in plain Node.
 */
import {
  BusinessLine,
  ENTERPRISE_SCOPE,
  aiToolsFor,
  type Alarm,
  changesThings,
  checkPlantDefinition,
  summarisePlant,
  type PlantDefinition,
  type PlantInfo,
  type PlantPreview,
  isAudited,
  type NotificationList,
  type NotificationListParams,
  mayUseTool,
  type AiProvider,
  type AiToolbox,
  type Briefing,
  endpoints,
  pickIntervalSeconds,
  type AuditEntry,
  type ClientMessage,
  type EndpointDef,
  type EndpointInput,
  type EndpointName,
  type EndpointOutput,
  type Endpoints,
  type Prediction,
  type PredictionSort,
  type RiskItem,
  type RoleId,
  type ServerMessage,
  type SimulationControl,
  type SimulationStatus,
  type SetLimitsRequest,
  type SetUserRoleRequest,
  type SimSpeed,
  type Tag,
  type TagLimits,
  type TimelineEvent,
  type User,
} from "@pdm/contracts";
import { z } from "zod";
import { ScriptedAiProvider } from "./ai-provider";
import { AlarmEngine } from "./alarms";
import { ROLE_TITLES } from "./catalog/people";
import { DETECTION_PROGRESS, rawProgress } from "./faults";
import { CommentStore, documentsFor, relatedFor } from "./asset-info";
import { assetCategories } from "./categories";
import { fleetCompare } from "./comparison";
import { assetPerformance, powerOperations, turbineTrend } from "./operations";
import { oilGasOperations } from "./oil-gas";
import { allFailures, assetFailures, reliabilitySummary } from "./reliability";
import { RcaStore, fmea } from "./rca";
import { riskMatrix, weibullAnalysis } from "./weibull";
import { solarOperations } from "./solar";
import { vibration } from "./vibration";
import { twinArea } from "./twin";
import { generatePm, pmCompliance, pmOverview, pmPlan } from "./pm";
import { InventoryStore } from "./inventory";
import { HseStore } from "./hse";
import { NotificationStore } from "./notifications";
import { ReportSchedules } from "./report-schedules";
import { esgOverview } from "./esg";
import { financialsOverview } from "./financials";
import { dataQuality, dataSources, listTags } from "./data";
import { HandoverStore } from "./handover";
import { ModelRegistry, RuleStore } from "./predictive-tools";
import { ANOMALY_THRESHOLD, anomalyHistory, anomalySummary } from "./anomaly";
import { scriptedBriefing } from "./briefing";
import { STORYLINE_ASSET_ID } from "./catalog/sites";
import { SimClock, iso } from "./clock";
import { ApiFailure } from "./errors";
import { listEvents } from "./events";
import { feedbackSummary } from "./feedback";
import { computeKpis } from "./kpis";
import { LiveHub } from "./live";
import { plantExport } from "./plant-export";
import type { AssetRecord } from "./model";
import { ChaosWindows, tagHistory, tagValue } from "./signals";
import { buildSnapshot, emptyCounts, toAsset, type PredictionOverlay, type Snapshot } from "./snapshot";
import { Storyline } from "./storyline";
import { WorkOrderStore } from "./work-orders";
import { buildImportedWorld, buildWorld, matchTemplate, type World } from "./world";

/** What the built-in simulated plant is called. */
export const DEMO_PLANT_NAME = "Demo plant (simulated)";

export interface MockBackendOptions {
  /** Same seed → same world. Default 20261010. */
  seed?: number;
  /** Simulated start time (ms). Default: the real current time. */
  startTime?: number;
  /** Real-time source. Tests pass a fake to move time forward instantly. */
  realNow?: () => number;
  /** Check every response against the contract. Default true (cheap, catches bugs early). */
  validateOutput?: boolean;
  role?: RoleId;
  /** Where the copilot and briefing come from (ADR-0016). Default: the scripted provider. */
  ai?: AiProvider;
}

/**
 * One change, as the server keeps it in its command log (ADR-0015): a request that changes
 * something, made by a known person, or a simulation control (speed, chaos, the storyline).
 */
export type Command =
  { kind: "request"; name: EndpointName; input: unknown; userId: string } | { kind: "control"; control: SimulationControl };

export interface LoggedCommand {
  command: Command;
  /** The simulated time it happened. */
  at: number;
  /** The simulated time of the last tick before it, so a replay moves the plant on exactly as far first. */
  tickedAt: number;
}

type Handlers = { [N in EndpointName]: (input: z.output<Endpoints[N]["input"]>) => EndpointOutput<N> };

export class MockBackend {
  // Everything that belongs to one plant is (re)made by load(): at start, and when a plant is
  // imported or the demo plant is brought back.
  world!: World;
  readonly clock: SimClock;
  readonly chaos = new ChaosWindows();
  alarms!: AlarmEngine;
  workOrders!: WorkOrderStore;
  storyline!: Storyline;
  comments!: CommentStore;
  rcas!: RcaStore;
  inventory!: InventoryStore;
  hse!: HseStore;
  handover!: HandoverStore;
  models!: ModelRegistry;
  rules!: RuleStore;
  private overlays = new Map<string, PredictionOverlay>();
  private log: TimelineEvent[] = [];
  private readonly seed: number;
  /** Which plant this is, for data.plant. */
  private plant: {
    source: "demo" | "imported";
    name: string;
    loadedAt: string | null;
    loadedBy: string | null;
    definition: PlantDefinition | null;
  } = {
    source: "demo",
    name: DEMO_PLANT_NAME,
    loadedAt: null,
    loadedBy: null,
    definition: null,
  };
  /** Every change made through the API, oldest first. */
  private readonly audit: AuditEntry[] = [];
  private readonly notifications = new NotificationStore();
  private readonly reportSchedules = new ReportSchedules();
  /** Set by a handler that wants to spell out what it changed; read (once) when the change is logged. */
  private auditDetail: string | null = null;
  private readonly hubs = new Set<LiveHub>();
  private readonly validateOutput: boolean;
  private role: RoleId;
  /** Set only while answering a request for a known person (see request). */
  private actingUserId: string | null = null;
  private cached: Snapshot | null = null;
  private logNumber = 1;
  private lastTickAt: number;
  readonly ai: AiProvider;
  /** Told about every change as it happens (the server stores them, ADR-0015). Quiet during a replay. */
  onCommand: ((entry: LoggedCommand) => void) | null = null;

  constructor(options: MockBackendOptions = {}) {
    const realNow = options.realNow ?? (() => Date.now());
    const start = options.startTime ?? realNow();
    this.clock = new SimClock(realNow, start);
    this.seed = options.seed ?? 20261010;
    this.load(buildWorld(this.seed, start), start);
    this.validateOutput = options.validateOutput ?? true;
    this.role = options.role ?? "executive";
    this.lastTickAt = start;
    this.ai = options.ai ?? new ScriptedAiProvider(this);
  }

  /** Makes everything that belongs to a plant afresh for this world, as of `start`. */
  private load(world: World, start: number): void {
    this.world = world;
    this.overlays = new Map();
    this.log = [];
    this.cached = null;
    this.inventory = new InventoryStore();
    this.workOrders = new WorkOrderStore(this.world, start, this.overlays);
    // Permits follow the work orders from here on, so this comes straight after them.
    this.hse = new HseStore(this.world, this.workOrders, start);
    this.handover = new HandoverStore(this.world);
    this.models = new ModelRegistry(this.world);
    this.rules = new RuleStore(this.world);
    this.alarms = new AlarmEngine(
      this.world,
      this.chaos,
      start,
      (alarm, title, t) =>
        this.addLog({ kind: "operator_action", t: iso(t), assetId: alarm.assetId, title, detail: null, severity: null, refId: alarm.id }),
      (alarm, t) => this.logEscalation(alarm, t),
    );
    this.storyline = new Storyline(this.world, this.workOrders, this.overlays, (e) => this.addLog({ ...e, assetId: STORYLINE_ASSET_ID }));
    // A short discussion on assets with a well-developed fault (only those: the comments talk
    // about readings creeping up, which would be odd on a healthy asset).
    const discussed = this.world.faults.filter((f) => rawProgress(f, start) >= DETECTION_PROGRESS).map((f) => f.asset.data.id);
    this.comments = new CommentStore(this.world, start, [...new Set(discussed)].slice(0, 12));
    this.rcas = new RcaStore(
      this.world,
      this.workOrders,
      () => allFailures(this.world, this.workOrders),
      () => this.snapshot().predictions,
    );
    for (const hub of this.hubs) hub.retarget(this.world, this.alarms);
  }

  /**
   * Swaps the running plant (import, or back to the demo plant). People keep their accounts and
   * roles; the audit log, the clock and the simulation settings carry on. Everything that
   * belonged to the old plant (work orders, alarms, notes…) starts afresh with the new one.
   */
  private replacePlant(world: World, info: { source: "demo" | "imported"; name: string; definition: PlantDefinition | null }): PlantInfo {
    const now = this.now();
    const roles = new Map(this.world.users.map((u) => [u.id, u.role]));
    for (const u of world.users) u.role = roles.get(u.id) ?? u.role;
    const loadedBy = this.actingUserId ? (this.world.users.find((u) => u.id === this.actingUserId)?.name ?? null) : this.me().name;
    this.load(world, now);
    this.plant = { ...info, loadedAt: iso(now), loadedBy };
    this.lastTickAt = now;
    return this.plantInfo();
  }

  private plantInfo(): PlantInfo {
    const sites = [...this.world.sites.values()];
    const assets = [...this.world.assets.values()];
    const areas = [...this.world.nodes.values()].filter((n) => n.node.level === "area").length;
    return {
      source: this.plant.source,
      name: this.plant.name,
      loadedAt: this.plant.loadedAt,
      loadedBy: this.plant.loadedBy,
      summary: {
        sites: sites.length,
        areas,
        assets: assets.length,
        sensors: this.world.tags.size,
        byCategory: BusinessLine.options.map((category) => ({
          category,
          sites: sites.filter((s) => s.def.businessLine === category).length,
          assets: assets.filter((a) => a.data.businessLine === category).length,
        })),
      },
    };
  }

  /** Checks a plant as the simulation would load it, and counts what its signals would be. */
  private previewPlant(plant: PlantDefinition): PlantPreview {
    const { issues } = checkPlantDefinition(plant);
    const classOf = new Map(plant.assets.map((a) => [a.assetId, a.assetClass]));
    let modelled = 0;
    for (const s of plant.sensors) {
      const assetClass = classOf.get(s.assetId);
      if (assetClass && matchTemplate(assetClass, s.signal, s.quantity)) modelled++;
    }
    return {
      ok: !issues.some((i) => i.severity === "error"),
      issues,
      summary: summarisePlant(plant),
      modelledSensors: modelled,
      steadySensors: plant.sensors.length - modelled,
    };
  }

  private importPlant(plant: PlantDefinition): PlantInfo {
    const { issues, errorCount } = checkPlantDefinition(plant);
    if (errorCount > 0)
      throw new ApiFailure("bad_request", `The plant has ${errorCount} problem${errorCount === 1 ? "" : "s"}; check it first`, { issues });
    return this.replacePlant(buildImportedWorld(plant, this.seed, this.now()), { source: "imported", name: plant.name, definition: plant });
  }

  /**
   * Like request, and also answers the two AI endpoints (copilot.ask, briefing.daily), which come
   * from the AI provider. Those are asynchronous because a real model is: it's a call over the
   * network (ADR-0016). The worker and the server answer every request through here.
   */
  async requestAsync<N extends EndpointName>(name: N, input: EndpointInput<N>, asUserId?: string): Promise<EndpointOutput<N>> {
    if (name !== "copilot.ask" && name !== "briefing.daily") return this.request(name, input, asUserId);
    const def: EndpointDef = endpoints[name];
    const parsed = def.input.safeParse(input ?? {});
    if (!parsed.success) throw new ApiFailure("bad_request", "Invalid request", z.treeifyError(parsed.error));
    const user = asUserId === undefined ? this.me() : this.world.users.find((u) => u.id === asUserId);
    if (!user) throw new ApiFailure("internal", `No user ${asUserId}`);
    const toolbox = this.toolboxFor(user);
    const output: unknown =
      name === "copilot.ask"
        ? await this.ai.ask(parsed.data as EndpointInput<"copilot.ask">, toolbox)
        : await this.ai.dailyBriefing(parsed.data as EndpointInput<"briefing.daily">, toolbox);
    // Never trust what a provider (a model, one day) sends back: check it like any answer.
    const check = def.output.safeParse(output);
    if (!check.success) throw new ApiFailure("internal", `The AI provider's ${name} answer doesn't match the contract`);
    return check.data as EndpointOutput<N>;
  }

  /** The tools a provider may use for this person: reads of what their role can see, made as them. */
  toolboxFor(user: User): AiToolbox {
    return {
      tools: aiToolsFor(user.role),
      call: async (name, input) => {
        if (!mayUseTool(user.role, name)) throw new ApiFailure("forbidden", `The ${name} tool isn't available to a ${user.title}`);
        return this.request(name, input, user.id);
      },
    };
  }

  /** On the timeline always; in the audit log here when it moved by itself (a request is audited anyway). */
  private logEscalation(alarm: Alarm, t: number): void {
    const name = alarm.escalation?.toName ?? "";
    this.addLog({
      kind: "operator_action",
      t: iso(t),
      assetId: alarm.assetId,
      title: `Alarm escalated to ${name}`,
      detail: alarm.message,
      severity: null,
      refId: alarm.id,
    });
    if (alarm.escalation?.by !== null) return;
    this.audit.push({
      id: `AU-${String(this.audit.length + 1).padStart(5, "0")}`,
      at: iso(t),
      userId: "system",
      action: "alarms.escalate",
      description: "Nobody answered in time, so the alarm moved up the on-call chain",
      targetId: alarm.id,
      detail: `To ${name}`,
    });
  }

  private myNotifications(params: NotificationListParams): NotificationList {
    const sources = {
      alarms: this.alarms.all(),
      workOrders: this.workOrders.all(),
      predictions: this.snapshot().predictions,
      schedules: this.reportSchedules.mine(this.me().id),
      siteOf: (assetId: string) => this.world.assets.get(assetId)?.data.siteId,
    };
    return this.notifications.list(this.me(), params, sources, this.now());
  }

  /** The scripted daily briefing (see ai-provider.ts). */
  scriptedBriefing(scopeId: string | undefined): Briefing {
    return scriptedBriefing({
      world: this.world,
      scopeId: scopeId ?? ENTERPRISE_SCOPE,
      assets: this.scope(scopeId),
      snapshot: this.snapshot(),
      overlays: this.overlays,
      alarms: this.alarms,
      now: this.now(),
    });
  }

  private emit(command: Command): void {
    this.onCommand?.({ command, at: this.now(), tickedAt: this.lastTickAt });
  }

  /**
   * Make one logged change again, at the simulated moment it first happened: move the plant on
   * to the tick before it, then make the change at its own time. Replaying the whole log in order
   * on a fresh simulation with the same seed and start rebuilds exactly the same state.
   */
  replay({ command, at, tickedAt }: LoggedCommand): void {
    const listener = this.onCommand;
    this.onCommand = null;
    try {
      this.clock.jumpTo(tickedAt);
      this.tick();
      this.clock.jumpTo(at);
      if (command.kind === "request") this.request(command.name, command.input as never, command.userId);
      else this.control(command.control);
    } finally {
      this.onCommand = listener;
    }
  }

  private addLog(event: Omit<TimelineEvent, "id">): void {
    this.log.push({ ...event, id: `ev-log-${this.logNumber++}` });
  }

  now(): number {
    return this.clock.now();
  }

  /** Derived state for the current simulated second (cached). */
  snapshot(): Snapshot {
    const now = this.now();
    if (!this.cached || Math.floor(this.cached.t / 1000) !== Math.floor(now / 1000)) {
      this.cached = buildSnapshot(this.world, now, this.overlays);
      // Each prediction carries its model's version in production (the registry can change it).
      for (const p of this.cached.predictions) p.modelVersion = this.models.productionVersion(p.modelId) ?? p.modelVersion;
    }
    return this.cached;
  }

  private invalidate(): void {
    this.cached = null;
  }

  // ─── Requests ──────────────────────────────────────────────────────────────

  /**
   * Answer one API request. Input is checked against the contract first (bad input → bad_request),
   * and in development the output is checked too, so a bug in the mock can't leak bad data into the UI.
   *
   * `asUserId`: who is asking, when the server knows (a signed-in person). Without it, as in demo
   * mode, "me" is the first person with the role chosen in the simulation panel.
   */
  request<N extends EndpointName>(name: N, input: EndpointInput<N>, asUserId?: string): EndpointOutput<N> {
    if (asUserId === undefined) return this.answer(name, input);
    const before = this.actingUserId;
    this.actingUserId = asUserId;
    try {
      return this.answer(name, input);
    } finally {
      this.actingUserId = before;
    }
  }

  private answer<N extends EndpointName>(name: N, input: EndpointInput<N>): EndpointOutput<N> {
    const def: EndpointDef | undefined = endpoints[name];
    if (!def) throw new ApiFailure("not_found", `Unknown endpoint ${String(name)}`);
    const parsed = def.input.safeParse(input ?? {});
    if (!parsed.success) throw new ApiFailure("bad_request", "Invalid request", z.treeifyError(parsed.error));

    const handler = this.handlers[name] as (input: unknown) => EndpointOutput<N>;
    // Who is asking, taken before the change (changing roles can change who "me" is).
    const actor = changesThings(name) ? this.me().id : null;
    this.auditDetail = null;
    const output = handler(parsed.data);
    if (this.validateOutput) {
      const check = def.output.safeParse(output);
      if (!check.success) throw new ApiFailure("internal", `Mock produced invalid ${String(name)} response`, z.treeifyError(check.error));
    }
    if (actor) {
      if (isAudited(name)) this.recordChange(String(name), def.description, actor, parsed.data, output);
      this.emit({ kind: "request", name, input, userId: actor });
    }
    return output;
  }

  /** Every successful change goes in the audit log, so no new action can be left out of it. */
  private recordChange(action: string, description: string, userId: string, input: unknown, output: unknown): void {
    const pick = (o: unknown) => {
      if (!o || typeof o !== "object") return null;
      const r = o as Record<string, unknown>;
      for (const key of TARGET_KEYS) if (typeof r[key] === "string") return r[key];
      return null;
    };
    this.audit.push({
      id: `AU-${String(this.audit.length + 1).padStart(5, "0")}`,
      at: iso(this.now()),
      userId,
      action,
      description,
      targetId: pick(input) ?? pick(output),
      detail: this.auditDetail,
    });
  }

  private setLimits({ tagId, limits }: SetLimitsRequest): Tag {
    const tag = this.world.tags.get(tagId);
    if (!tag) throw new ApiFailure("not_found", `Tag ${tagId} not found`);
    const set = LIMIT_ORDER.filter((k) => limits[k] !== undefined);
    for (let i = 1; i < set.length; i++)
      if (limits[set[i]!]! <= limits[set[i - 1]!]!)
        throw new ApiFailure("bad_request", "Limits must rise from low trip to high trip, each above the one before");
    const show = (v: number | undefined) => (v === undefined ? "none" : String(Number(v.toPrecision(6))));
    const before = tag.tag.limits;
    const changes = LIMIT_ORDER.filter((k) => before[k] !== limits[k]).map(
      (k) => `${LIMIT_LABEL[k]} ${show(before[k])} → ${show(limits[k])}`,
    );
    tag.tag.limits = Object.fromEntries(set.map((k) => [k, limits[k]])) as TagLimits;
    this.auditDetail = changes.length ? changes.join("; ") : "No change";
    return tag.tag;
  }

  private setUserRole({ userId, role }: SetUserRoleRequest): User {
    const user = this.world.users.find((u) => u.id === userId);
    if (!user) throw new ApiFailure("not_found", `User ${userId} not found`);
    if (user.role === role) return user;
    if (this.world.usersWithRole(user.role).length <= 1)
      throw new ApiFailure("conflict", `${user.name} is the only ${ROLE_TITLES[user.role]}; give someone else that role first`);
    this.auditDetail = `${user.role} → ${role}`;
    user.role = role;
    user.title = ROLE_TITLES[role];
    return user;
  }

  private me(): User {
    if (this.actingUserId !== null) {
      const user = this.world.users.find((u) => u.id === this.actingUserId);
      if (!user) throw new ApiFailure("internal", `No user ${this.actingUserId}`);
      return user;
    }
    const user = this.world.usersWithRole(this.role)[0];
    if (!user) throw new ApiFailure("internal", `No user with role ${this.role}`);
    return user;
  }

  private prediction(id: string): Prediction {
    const prediction = this.snapshot().predictionById.get(id);
    if (!prediction) throw new ApiFailure("not_found", `Prediction ${id} not found`);
    return prediction;
  }

  private ruleContext() {
    return { world: this.world, chaos: this.chaos, now: this.now() };
  }

  private dataContext(scopeId: string | undefined) {
    return { world: this.world, chaos: this.chaos, now: this.now(), assets: this.scope(scopeId), scopeKey: scopeId ?? "" };
  }

  private handoverContext(scopeId: string | undefined) {
    const sites = scopeId ? new Set(this.scope(scopeId).map((a) => a.data.siteId)) : null;
    return {
      alarms: this.alarms,
      workOrders: this.workOrders,
      snapshot: this.snapshot(),
      log: this.log,
      inScope: this.inScope(scopeId),
      siteInScope: (siteId: string | null) => !sites || siteId === null || sites.has(siteId),
      now: this.now(),
    };
  }

  private financials(scopeId: string | undefined) {
    const ctx = this.inventoryContext(scopeId);
    const catalog = this.inventory.parts(ctx);
    return financialsOverview({ ...ctx, priceOf: (partNumber) => catalog.get(partNumber)?.unitCost ?? 0 });
  }

  private pmContext(scopeId: string | undefined) {
    return {
      world: this.world,
      workOrders: this.workOrders,
      failures: () => allFailures(this.world, this.workOrders),
      now: this.now(),
      inScope: this.inScope(scopeId),
      scopeKey: scopeId ?? "",
    };
  }

  private inventoryContext(scopeId: string | undefined) {
    return { ...this.pmContext(scopeId), snapshot: () => this.snapshot() };
  }

  private asset(id: string): AssetRecord {
    const asset = this.world.assets.get(id);
    if (!asset) throw new ApiFailure("not_found", `Asset ${id} not found`);
    return asset;
  }

  private scope(scopeId: string | undefined): AssetRecord[] {
    const id = scopeId ?? ENTERPRISE_SCOPE;
    if (!this.world.nodes.has(id)) throw new ApiFailure("not_found", `Hierarchy node ${id} not found`);
    return this.world.scopeAssets(id);
  }

  private inScope(scopeId: string | undefined): (assetId: string) => boolean {
    if (!scopeId) return () => true;
    this.scope(scopeId);
    return (assetId) => this.world.assets.get(assetId)?.scopeIds.has(scopeId) ?? false;
  }

  private node(id: string) {
    const record = this.world.nodes.get(id);
    if (!record) throw new ApiFailure("not_found", `Hierarchy node ${id} not found`);
    const snap = this.snapshot();
    return { ...record.node, health: snap.nodeHealth.get(id) ?? "healthy", healthCounts: snap.nodeCounts.get(id) ?? emptyCounts() };
  }

  private readonly handlers: Handlers = {
    "me.get": () => this.me(),

    "users.list": ({ role, search, offset, limit }) => {
      const q = search?.toLowerCase();
      const items = this.world.users.filter((u) => (!role || u.role === role) && (!q || u.name.toLowerCase().includes(q)));
      return paginate(items, offset, limit);
    },

    "hierarchy.node": ({ nodeId }) => this.node(nodeId),
    "hierarchy.children": ({ nodeId }) => {
      const record = this.world.nodes.get(nodeId);
      if (!record) throw new ApiFailure("not_found", `Hierarchy node ${nodeId} not found`);
      return { items: record.childIds.map((id) => this.node(id)) };
    },
    "hierarchy.path": ({ nodeId }) => {
      const path = [];
      let current: string | null = nodeId;
      while (current) {
        const n = this.node(current);
        path.unshift(n);
        current = n.parentId;
      }
      return { items: path };
    },

    "sites.list": () => ({
      items: [...this.world.sites.values()].map((s) => ({
        ...s.site,
        health: this.snapshot().nodeHealth.get(s.site.id) ?? "healthy",
        healthCounts: this.snapshot().nodeCounts.get(s.site.id) ?? emptyCounts(),
      })),
    }),

    "assets.list": (p) => {
      const snap = this.snapshot();
      const q = p.search?.toLowerCase();
      const items = this.scope(p.scopeId)
        .filter((a) => !p.businessLine || a.data.businessLine === p.businessLine)
        .filter((a) => !p.assetClass || p.assetClass.includes(a.data.assetClass))
        .filter((a) => !p.healthState || p.healthState.includes(snap.conditions.get(a.data.id)?.health.state ?? "healthy"))
        .filter((a) => !q || [a.data.id, a.data.name, a.data.manufacturer, a.data.model].some((f) => f.toLowerCase().includes(q)))
        .map((a) => toAsset(a, condition(snap, a)));
      const sorters = {
        risk_desc: (x: (typeof items)[number], y: (typeof items)[number]) =>
          (snap.conditions.get(y.id)?.riskScore ?? 0) - (snap.conditions.get(x.id)?.riskScore ?? 0),
        health_asc: (x: (typeof items)[number], y: (typeof items)[number]) => x.health.score - y.health.score,
        criticality_desc: (x: (typeof items)[number], y: (typeof items)[number]) => y.criticality - x.criticality,
        name_asc: (x: (typeof items)[number], y: (typeof items)[number]) => x.id.localeCompare(y.id),
      };
      items.sort(sorters[p.sort]);
      return paginate(items, p.offset, p.limit);
    },
    "assets.categories": ({ scopeId }) => assetCategories({ world: this.world, snapshot: this.snapshot(), assets: this.scope(scopeId) }),
    "assets.get": ({ assetId }) => {
      const asset = this.asset(assetId);
      return toAsset(asset, condition(this.snapshot(), asset));
    },
    "assets.compare": ({ assetClass, scopeId, measure }) => {
      if (scopeId) this.scope(scopeId);
      return fleetCompare({
        world: this.world,
        chaos: this.chaos,
        snapshot: this.snapshot(),
        now: this.now(),
        assetClass,
        measure,
        inScope: this.inScope(scopeId),
      });
    },
    "assets.performance": ({ assetId }) =>
      assetPerformance({ world: this.world, chaos: this.chaos, now: this.now() }, this.snapshot(), this.asset(assetId)),
    "assets.vibration": ({ assetId, point }) =>
      vibration({ world: this.world, chaos: this.chaos, now: this.now() }, this.asset(assetId), point),
    "twin.area": ({ areaId, hoursAgo }) => twinArea({ world: this.world, chaos: this.chaos, now: this.now() }, areaId, hoursAgo),
    "pm.overview": ({ scopeId, assetClass }) => pmOverview(this.pmContext(scopeId), assetClass),
    "pm.plan": ({ planId, scopeId }) => pmPlan(this.pmContext(scopeId), planId),
    "pm.generate": ({ planId, scopeId }) => generatePm(this.pmContext(scopeId), planId, this.me().id),
    "inventory.overview": (request) => this.inventory.overview(this.inventoryContext(request.scopeId), request),
    "inventory.part": ({ partNumber, scopeId }) => this.inventory.part(this.inventoryContext(scopeId), partNumber),
    "inventory.order": (request) => this.inventory.order(this.inventoryContext(undefined), request, this.me().id),
    "hse.overview": ({ scopeId }) => this.hse.overview({ ...this.inventoryContext(scopeId), alarms: () => this.alarms.all() }),
    "hse.permits": (request) => ({ items: this.hse.listPermits(request, this.inScope(request.scopeId), this.workOrders) }),
    "hse.issuePermit": ({ permitId }) => this.hse.issue(permitId, this.me().id, this.now()),
    "hse.incidents": ({ scopeId }) => ({
      items: this.hse.listIncidents(allFailures(this.world, this.workOrders), this.now(), this.inScope(scopeId)),
    }),
    "hse.reportIncident": (request) => this.hse.report(request, allFailures(this.world, this.workOrders), this.me().id, this.now()),
    "hse.mocs": ({ scopeId }) => ({ items: this.hse.listMocs(this.now(), this.inScope(scopeId)) }),
    "hse.createMoc": (request) => this.hse.createMoc(request, this.me().id, this.now()),
    "hse.mocTransition": (request) => this.hse.transitionMoc(request, this.me().id, this.now()),
    "financials.overview": ({ scopeId }) => this.financials(scopeId),
    "copilot.ask": () => aiOnly("copilot.ask"),
    "models.list": () => ({ items: this.models.list({ workOrders: this.workOrders, snapshot: this.snapshot(), now: this.now() }) }),
    "models.approve": ({ modelId, version }) => {
      const entry = this.models.approve(modelId, version, this.me().id, this.now(), {
        workOrders: this.workOrders,
        snapshot: this.snapshot(),
      });
      this.invalidate(); // new predictions carry the new version from now on
      this.auditDetail = `${version} into production`;
      return entry;
    },
    "models.reject": ({ modelId, version }) => {
      this.auditDetail = `${version} rejected`;
      return this.models.reject(modelId, version, this.now(), { workOrders: this.workOrders, snapshot: this.snapshot() });
    },
    "rules.overview": () => this.rules.overview(this.ruleContext()),
    "rules.test": (cond) => this.rules.test(cond, this.ruleContext()),
    "rules.create": (request) => this.rules.create(request, this.me().id, this.ruleContext()),
    "rules.setEnabled": ({ ruleId, enabled }) => {
      this.auditDetail = enabled ? "Switched on" : "Switched off";
      return this.rules.setEnabled(ruleId, enabled);
    },
    "admin.audit": ({ userId, action, offset, limit }) =>
      paginate(
        this.audit.filter((e) => (!userId || e.userId === userId) && (!action || e.action.startsWith(action))).reverse(),
        offset,
        limit,
      ),
    "admin.setLimits": (request) => this.setLimits(request),
    "admin.setUserRole": (request) => this.setUserRole(request),
    "data.sources": () => ({ items: dataSources(this.dataContext(undefined), this.workOrders) }),
    "data.quality": ({ scopeId }) => dataQuality(this.dataContext(scopeId)),
    "data.tags": (params) => listTags(this.dataContext(params.scopeId), params),
    "data.plant": () => this.plantInfo(),
    "data.previewPlant": ({ plant }) => this.previewPlant(plant),
    "data.importPlant": ({ plant }) => this.importPlant(plant),
    "data.resetPlant": () =>
      this.replacePlant(buildWorld(this.seed, this.now()), { source: "demo", name: DEMO_PLANT_NAME, definition: null }),
    "data.export": ({ scopeId }) => {
      const snap = this.snapshot();
      return plantExport({
        world: this.world,
        now: this.now(),
        scopeId,
        assets: this.scope(scopeId),
        assetNow: (a) => toAsset(a, condition(snap, a)),
        alarms: this.alarms.all(),
        users: this.world.users,
      });
    },
    "handover.get": ({ scopeId }) => this.handover.summary(this.handoverContext(scopeId)),
    "handover.addNote": (request) => this.handover.add(request, this.me().id, this.handoverContext(undefined)),
    "esg.overview": ({ scopeId }) =>
      esgOverview({
        world: this.world,
        chaos: this.chaos,
        now: this.now(),
        snapshot: () => this.snapshot(),
        inScope: this.inScope(scopeId),
        scopeKey: scopeId ?? "",
      }),
    "inventory.workOrderParts": ({ workOrderId }) =>
      this.inventory.workOrderParts(this.inventoryContext(undefined), this.workOrders.get(workOrderId)),
    "operations.power": ({ scopeId, siteId }) =>
      powerOperations({
        world: this.world,
        chaos: this.chaos,
        snapshot: this.snapshot(),
        now: this.now(),
        siteId,
        inScope: this.inScope(scopeId),
      }),
    "operations.solar": ({ scopeId, siteId }) =>
      solarOperations({
        world: this.world,
        chaos: this.chaos,
        snapshot: this.snapshot(),
        now: this.now(),
        siteId,
        inScope: this.inScope(scopeId),
      }),
    "operations.oilGas": ({ scopeId, segment }) =>
      oilGasOperations({
        world: this.world,
        chaos: this.chaos,
        snapshot: this.snapshot(),
        now: this.now(),
        segment,
        inScope: this.inScope(scopeId),
      }),
    "reliability.summary": (request) => {
      if (request.scopeId) this.scope(request.scopeId);
      return reliabilitySummary({
        world: this.world,
        workOrders: this.workOrders,
        now: this.now(),
        request,
        inScope: this.inScope(request.scopeId),
      });
    },
    "reliability.weibull": (request) =>
      weibullAnalysis({
        world: this.world,
        failures: allFailures(this.world, this.workOrders),
        now: this.now(),
        request,
        inScope: this.inScope(request.scopeId),
      }),
    "reliability.risk": (request) =>
      riskMatrix({
        world: this.world,
        failures: allFailures(this.world, this.workOrders),
        predictions: this.snapshot().predictions,
        now: this.now(),
        request,
        inScope: this.inScope(request.scopeId),
      }),
    "reliability.fmea": ({ assetClass }) =>
      fmea({
        world: this.world,
        failures: allFailures(this.world, this.workOrders),
        workOrders: this.workOrders,
        now: this.now(),
        assetClass,
      }),
    "rca.list": ({ assetId }) => ({ items: this.rcas.list(assetId) }),
    "rca.get": ({ rcaId }) => this.rcas.get(rcaId),
    "rca.create": (request) => {
      this.asset(request.assetId);
      return this.rcas.create(request, this.now());
    },
    "rca.update": (request) => this.rcas.update(request, this.now()),
    "rca.addAction": (request) => this.rcas.addAction(request, this.me().id, this.now()),
    "assets.failures": ({ assetId }) => assetFailures(this.world, this.workOrders, this.asset(assetId), this.now()),
    "operations.turbineTrend": ({ assetId, days }) =>
      turbineTrend({ world: this.world, chaos: this.chaos, now: this.now() }, this.asset(assetId), days),
    "assets.documents": ({ assetId }) => ({ items: documentsFor(this.asset(assetId), this.now()) }),
    "assets.related": ({ assetId }) => relatedFor(this.world, this.snapshot(), this.asset(assetId)),
    "assets.comments": ({ assetId }) => {
      this.asset(assetId);
      return { items: this.comments.list(assetId) };
    },
    "assets.addComment": (request) => this.comments.add(request, this.me().id, this.now()),
    "assets.tags": ({ assetId }) => ({ items: this.asset(assetId).tags.map((t) => t.tag) }),

    "timeseries.history": ({ tagIds, from, to, maxPoints }) => {
      const fromMs = Date.parse(from);
      const toMs = Date.parse(to);
      const intervalSeconds = pickIntervalSeconds((toMs - fromMs) / 1000, maxPoints);
      const now = this.now();
      return {
        from,
        to,
        intervalSeconds,
        series: tagIds.map((id) => {
          const tag = this.world.tags.get(id);
          if (!tag) throw new ApiFailure("not_found", `Tag ${id} not found`);
          return { tagId: id, points: tagHistory(this.world, this.chaos, tag, fromMs, toMs, intervalSeconds, now) };
        }),
      };
    },
    "timeseries.latest": ({ tagIds }) => {
      const now = this.now();
      const values = [];
      for (const id of tagIds) {
        const tag = this.world.tags.get(id);
        if (!tag) throw new ApiFailure("not_found", `Tag ${id} not found`);
        const reading = tagValue(this.world, this.chaos, tag, now);
        if (reading) values.push({ tagId: id, t: iso(now), ...reading });
      }
      return { values };
    },

    "risks.top": ({ scopeId, limit }) => {
      const snap = this.snapshot();
      const ranked = this.scope(scopeId)
        .map((a) => ({ a, c: condition(snap, a) }))
        .filter(({ c }) => c.health.state !== "offline" && c.health.state !== "maintenance")
        .sort((x, y) => y.c.riskScore - x.c.riskScore)
        .slice(0, limit);
      return {
        items: ranked.map(({ a, c }, i): RiskItem => ({
          rank: i + 1,
          assetId: a.data.id,
          assetName: a.data.name,
          assetClass: a.data.assetClass,
          siteId: a.data.siteId,
          health: c.health,
          probability: c.probability,
          consequence: a.data.criticality,
          riskScore: c.riskScore,
          predictionId: c.topPrediction?.id ?? null,
          failureModeLabel: c.topPrediction?.failureMode.label ?? null,
          horizonDays: c.topPrediction?.horizonDays ?? null,
        })),
      };
    },
    "predictions.list": (p) => {
      const inScope = this.inScope(p.scopeId);
      const items = this.snapshot()
        .predictions.filter(
          (x) => inScope(x.assetId) && (!p.assetId || x.assetId === p.assetId) && (!p.status || p.status.includes(x.status)),
        )
        .filter((x) => !p.assetClass || p.assetClass.includes(this.asset(x.assetId).data.assetClass))
        .filter((x) => p.minProbability === undefined || x.probability >= p.minProbability)
        .filter((x) => p.maxRulDays === undefined || (x.rul?.p50Days ?? Infinity) <= p.maxRulDays);
      const exposure = (x: Prediction) => x.probability * x.recommendedAction.failureCost.amount;
      const sorters: Record<PredictionSort, (a: Prediction, b: Prediction) => number> = {
        exposure: (a, b) => exposure(b) - exposure(a),
        probability: (a, b) => b.probability - a.probability,
        soonest: (a, b) => (a.rul?.p50Days ?? Infinity) - (b.rul?.p50Days ?? Infinity),
        newest: (a, b) => b.detectedAt.localeCompare(a.detectedAt),
      };
      return paginate([...items].sort(sorters[p.sort]), p.offset, p.limit);
    },
    "predictions.get": ({ predictionId }) => this.prediction(predictionId),
    "predictions.feedback": ({ predictionId, feedback, comment }) => {
      const before = this.prediction(predictionId);
      this.overlays.set(predictionId, { ...this.overlays.get(predictionId), feedback });
      this.addLog({
        kind: "operator_action",
        t: iso(this.now()),
        assetId: before.assetId,
        title: `Prediction feedback: ${feedback.replace(/_/g, " ")}`,
        detail: comment ?? null,
        severity: null,
        refId: predictionId,
      });
      this.invalidate();
      return this.prediction(predictionId);
    },
    "predictions.triage": ({ predictionId, action, reason }) => {
      const before = this.prediction(predictionId);
      if (before.status === "closed") throw new ApiFailure("conflict", "A closed prediction can't be changed");
      const status =
        action === "acknowledge" ? "acknowledged" : action === "dismiss" ? "dismissed" : before.workOrderId ? "actioned" : "open";
      if (action === "acknowledge" && before.status !== "open")
        throw new ApiFailure("conflict", `Can't acknowledge a prediction that is ${before.status}`);
      if (action === "reopen" && before.status !== "dismissed" && before.status !== "acknowledged") {
        throw new ApiFailure("conflict", `Can't reopen a prediction that is ${before.status}`);
      }
      this.overlays.set(predictionId, { ...this.overlays.get(predictionId), status });
      this.addLog({
        kind: "operator_action",
        t: iso(this.now()),
        assetId: before.assetId,
        title: `Prediction ${action === "dismiss" ? "dismissed" : action === "acknowledge" ? "acknowledged" : "reopened"}: ${before.failureMode.label}`,
        detail: reason ?? null,
        severity: null,
        refId: predictionId,
      });
      this.invalidate();
      return this.prediction(predictionId);
    },
    "predictions.feedbackSummary": ({ scopeId }) => feedbackSummary(scopeId ?? ENTERPRISE_SCOPE, this.scope(scopeId), this.snapshot()),
    "anomalies.fleet": ({ scopeId, state, search, sort, offset, limit }) => {
      const now = this.now();
      const inScope = this.inScope(scopeId);
      const predictions = this.snapshot().predictions;
      const all = [...this.world.assets.values()]
        .filter((a) => inScope(a.data.id))
        .map((a) => anomalySummary(this.world, a, now, predictions));
      const counts = { anomalous: 0, rising: 0, normal: 0, no_data: 0 };
      for (const row of all) counts[row.state]++;
      const needle = search?.toLowerCase();
      const rise = (r: (typeof all)[number]) => (r.score ?? 0) - (r.scoreDayAgo ?? r.score ?? 0);
      const rows = all
        .filter((r) => !state || state.includes(r.state))
        .filter((r) => !needle || r.assetId.toLowerCase().includes(needle) || r.assetName.toLowerCase().includes(needle))
        .sort((a, b) => (sort === "rise" ? rise(b) - rise(a) : (b.score ?? -1) - (a.score ?? -1)) || a.assetId.localeCompare(b.assetId));
      return { ...paginate(rows, offset, limit), counts };
    },
    "anomalies.history": ({ assetId, from, to, maxPoints }) => {
      const asset = this.asset(assetId);
      const fromMs = Date.parse(from);
      const intervalSeconds = pickIntervalSeconds((Date.parse(to) - fromMs) / 1000, maxPoints);
      return {
        assetId,
        threshold: ANOMALY_THRESHOLD,
        intervalSeconds,
        points: anomalyHistory(this.world, asset, fromMs, Date.parse(to), intervalSeconds, this.now()),
      };
    },

    "alarms.list": (p) => {
      if (p.scopeId) this.scope(p.scopeId); // 404 for an unknown scope
      return paginate(this.alarms.query(p), p.offset, p.limit);
    },
    "alarms.analytics": ({ scopeId, window }) => {
      if (scopeId) this.scope(scopeId);
      const inScope = this.inScope(scopeId);
      // Each site has its own control room, so rates are judged per site.
      const siteIds = new Set([...this.world.assets.values()].filter((a) => inScope(a.data.id)).map((a) => a.data.siteId));
      const sites = [...this.world.sites.values()].filter((s) => siteIds.has(s.site.id)).map((s) => ({ id: s.site.id, name: s.site.name }));
      return this.alarms.analytics({ window, scopeId, sites, now: this.now() });
    },
    "alarms.summary": ({ scopeId }) => {
      this.scope(scopeId);
      return this.alarms.summary(scopeId ?? ENTERPRISE_SCOPE, this.now());
    },
    "alarms.acknowledge": ({ alarmIds }) => {
      const items = this.alarms.acknowledge(alarmIds, this.me().id, this.now());
      this.flushLive();
      return { items };
    },
    "alarms.shelve": ({ alarmId, reason, until }) => {
      const alarm = this.alarms.shelve(alarmId, reason, Date.parse(until), this.me().id, this.now());
      this.flushLive();
      return alarm;
    },
    "alarms.escalate": ({ alarmId }) => {
      const alarm = this.alarms.escalate(alarmId, this.me().id, this.now());
      this.flushLive();
      return alarm;
    },
    "alarms.onCall": ({ scopeId }) => {
      if (scopeId) this.scope(scopeId);
      const inScope = this.inScope(scopeId);
      const siteIds = new Set([...this.world.assets.values()].filter((a) => inScope(a.data.id)).map((a) => a.data.siteId));
      const sites = [...this.world.sites.values()].filter((s) => siteIds.has(s.site.id)).map((s) => ({ id: s.site.id, name: s.site.name }));
      return this.alarms.onCall(sites, this.now());
    },
    "alarms.unshelve": ({ alarmId }) => {
      const alarm = this.alarms.unshelve(alarmId, this.me().id, this.now());
      this.flushLive();
      return alarm;
    },
    "reportSchedules.list": () => ({ items: this.reportSchedules.mine(this.me().id) }),
    "reportSchedules.create": (input) => {
      this.scope(input.scopeId); // 404 for an unknown scope
      return this.reportSchedules.create(this.me().id, input, this.now());
    },
    "reportSchedules.setActive": ({ scheduleId, active }) => this.reportSchedules.setActive(scheduleId, this.me().id, active, this.now()),
    "reportSchedules.delete": ({ scheduleId }) => {
      this.reportSchedules.remove(scheduleId, this.me().id);
      return { deleted: true };
    },
    "exports.record": ({ what, rows, format }) => {
      this.auditDetail = `${what}: ${rows} rows as ${format}`;
      return { recorded: true };
    },
    "notifications.list": (p) => this.myNotifications(p),
    "notifications.markRead": ({ ids }) => {
      this.notifications.markRead(this.me(), ids, this.now());
      return this.myNotifications({ unreadOnly: false, limit: 100 });
    },
    "notifications.snooze": ({ id, until }) => {
      this.notifications.snooze(this.me(), id, Date.parse(until));
      return this.myNotifications({ unreadOnly: false, limit: 100 });
    },
    "events.list": (p) => ({
      items: listEvents(p, {
        alarms: this.alarms,
        workOrders: this.workOrders,
        snapshot: this.snapshot(),
        log: this.log,
        inScope: this.inScope(p.scopeId),
      }),
    }),

    "kpis.get": ({ scopeId, keys }) =>
      computeKpis(
        {
          scopeId: scopeId ?? ENTERPRISE_SCOPE,
          assets: this.scope(scopeId),
          snapshot: this.snapshot(),
          alarms: this.alarms,
          workOrders: this.workOrders,
          failures: allFailures(this.world, this.workOrders),
          pmCompliancePct: pmCompliance(this.pmContext(scopeId)),
          valueAvoided: () => this.financials(scopeId).value.avoided,
          now: this.now(),
        },
        keys,
      ),
    "briefing.daily": () => aiOnly("briefing.daily"),

    "workOrders.list": ({ offset, limit, scopeId, ...filters }) =>
      paginate(this.workOrders.query(filters, this.inScope(scopeId)), offset, limit),
    "workOrders.get": ({ workOrderId }) => this.workOrders.get(workOrderId),
    "workOrders.transition": (request) => {
      const now = this.now();
      const wo = this.workOrders.transition(request, this.me().id, now);
      this.addLog({
        kind: "maintenance",
        t: iso(now),
        assetId: wo.assetId,
        title: `${wo.number} → ${request.to.replace("_", " ")}`,
        detail: request.note ?? null,
        severity: null,
        refId: wo.id,
      });
      return wo;
    },
    "workOrders.closeOut": (request) => {
      const now = this.now();
      const wo = this.workOrders.closeOut(request, this.me().id, now);
      // Closing the feedback loop from the field: the technician's verdict becomes the prediction's feedback.
      if (wo.source.kind === "prediction" && wo.source.refId && request.predictionVerdict) {
        this.overlays.set(wo.source.refId, { ...this.overlays.get(wo.source.refId), feedback: request.predictionVerdict });
        this.invalidate();
      }
      this.addLog({
        kind: "maintenance",
        t: iso(now),
        assetId: wo.assetId,
        title: `${wo.number} completed: ${request.findings.slice(0, 80)}`,
        detail: `${request.failureMode} / ${request.cause} / ${request.remedy} · ${request.laborHours} h`,
        severity: null,
        refId: wo.id,
      });
      return wo;
    },
    "workOrders.reschedule": (request) => {
      const now = this.now();
      const wo = this.workOrders.reschedule(request, this.me().id, now);
      this.addLog({
        kind: "maintenance",
        t: iso(now),
        assetId: wo.assetId,
        title: `${wo.number} rescheduled`,
        detail: wo.history.at(-1)?.note ?? null,
        severity: null,
        refId: wo.id,
      });
      return wo;
    },
    "workOrders.create": (request) => {
      const now = this.now();
      const wo = this.workOrders.create(request, this.me().id, now);
      if (request.source.kind === "alarm" && request.source.refId) this.alarms.linkWorkOrder(request.source.refId, wo.id);
      if (request.source.kind === "prediction" && request.source.refId) {
        const previous = this.overlays.get(request.source.refId);
        this.overlays.set(request.source.refId, { ...previous, status: "actioned", workOrderId: wo.id });
      }
      this.addLog({
        kind: "maintenance",
        t: iso(now),
        assetId: wo.assetId,
        title: `${wo.number} raised: ${wo.title}`,
        detail: null,
        severity: null,
        refId: wo.id,
      });
      this.invalidate();
      this.flushLive();
      return wo;
    },
  };

  // ─── Time & live data ──────────────────────────────────────────────────────

  /** Advance the simulation to "now" and push live updates. Called once per second by the worker or the server. */
  tick(): void {
    const now = this.now();
    this.lastTickAt = now;
    this.storyline.tick(now);
    this.alarms.tick(now);
    this.reportSchedules.tick(now);
    this.invalidate();
    // Drained once and shared, so every open connection (several on the server) sees every change.
    const changed = this.alarms.drainChanges();
    for (const hub of this.hubs) hub.tick(now, changed);
  }

  /** Push alarm changes straight away (after an operator action) instead of waiting for the next tick. */
  private flushLive(): void {
    const now = this.now();
    const changed = this.alarms.drainChanges();
    for (const hub of this.hubs) hub.sendAlarms(now, changed);
  }

  /** Open a live connection. `send` receives every server message. */
  connect(send: (message: ServerMessage) => void): { handle: (message: ClientMessage) => void; close: () => void } {
    const hub = new LiveHub(this.world, this.chaos, this.alarms, send);
    this.hubs.add(hub);
    return {
      handle: (message) => hub.handle(message, this.now()),
      close: () => this.hubs.delete(hub),
    };
  }

  // ─── Demo controls ─────────────────────────────────────────────────────────

  control(control: SimulationControl): SimulationStatus {
    switch (control.type) {
      case "set_speed":
        this.clock.setSpeed(control.speed);
        break;
      case "set_chaos":
        this.chaos.set(control.enabled, this.now());
        break;
      case "set_role":
        this.role = control.role;
        break;
      case "start_storyline":
        this.storyline.start(this.now());
        this.invalidate();
        break;
      case "get_status":
        break;
    }
    // Changes to the plant are kept; which role demo mode is viewing as, and asking, aren't.
    if (control.type !== "set_role" && control.type !== "get_status") this.emit({ kind: "control", control });
    return this.status();
  }

  status(): SimulationStatus {
    const now = this.now();
    return {
      simTime: iso(now),
      speed: this.clock.speed as SimSpeed,
      chaos: this.chaos.enabled,
      role: this.role,
      storyline: this.storyline.status(now),
    };
  }
}

function condition(snap: Snapshot, asset: AssetRecord) {
  const c = snap.conditions.get(asset.data.id);
  if (!c) throw new ApiFailure("internal", `No condition for ${asset.data.id}`);
  return c;
}

/** Input (or output) fields naming the item a change was made to, most specific first. */
const TARGET_KEYS = [
  "workOrderId",
  "alarmId",
  "predictionId",
  "tagId",
  "userId",
  "ruleId",
  "modelId",
  "permitId",
  "mocId",
  "rcaId",
  "partNumber",
  "assetId",
  "id",
];

const LIMIT_ORDER = ["lowTrip", "lowAlarm", "lowAlert", "highAlert", "highAlarm", "highTrip"] as const;
const LIMIT_LABEL: Record<(typeof LIMIT_ORDER)[number], string> = {
  lowTrip: "Low trip",
  lowAlarm: "Low alarm",
  lowAlert: "Low alert",
  highAlert: "High alert",
  highAlarm: "High alarm",
  highTrip: "High trip",
};

function paginate<T>(items: readonly T[], offset: number, limit: number) {
  return { items: items.slice(offset, offset + limit), total: items.length, offset, limit };
}

export function createMockBackend(options?: MockBackendOptions): MockBackend {
  return new MockBackend(options);
}

/** The AI endpoints are answered by the provider, through requestAsync. */
function aiOnly(name: string): never {
  throw new ApiFailure("internal", `${name} comes from the AI provider: use requestAsync`);
}
