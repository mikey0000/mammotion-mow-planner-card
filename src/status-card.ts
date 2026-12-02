import {
  mdiAlarm,
  mdiAngleAcute,
  mdiArrowExpandHorizontal,
  mdiArrowExpandVertical,
  mdiCheck,
  mdiClose,
  mdiAlertCircleOutline,
  mdiCrosshairsGps,
  mdiGestureTap,
  mdiGestureTapButton,
  mdiHomeImportOutline,
  mdiMapMarkerDistance,
  mdiPause,
  mdiPlay,
  mdiReorderHorizontal,
  mdiRobotMower,
  mdiSatelliteVariant,
  mdiSawBlade,
  mdiSpeedometer,
  mdiStopCircleOutline,
  mdiTimerOutline,
  mdiTune,
  mdiUpdate,
  mdiVectorSquare,
  mdiWeatherRainy,
  mdiWifi,
} from "@mdi/js";
import { css, html, LitElement, nothing, type PropertyValues, type TemplateResult } from "lit";
import { query, state } from "lit/decorators.js";
import "./components/map-view";
import "./components/settings-panel";
import { mdiIcon } from "./components/icons";
import { previewArea } from "./geo/preview";
import type { MapStrings } from "./components/map-view";
import { defineOnce } from "./define";
import { loadMap, mowerMarker, projectLines, type MapState } from "./ha/map";
import {
  fetchMowProgress,
  findMowers,
  readMower,
  startMow,
  startMowData,
  type AreaSwitch,
  type Mower,
} from "./ha/mower";
import { modelPictures, modelTopView } from "./ha/picture";
import { FEATURE, readStatus, STAT_KEYS, type MowerStatus, type StatKey } from "./ha/status";
import type { HassEntity, HomeAssistant } from "./ha/types";
import { isRtl, localize, type StringKey } from "./localize";
import type { AreaPreview, MowSettings, Point, SettingName } from "./model";
import {
  normalizeStatusConfig,
  STATUS_CARD_TYPE,
  statusConfigForm,
  statusStubConfig,
  type StatusCardConfig,
  type StatTile,
} from "./status-config";
import { controlStyles } from "./styles";

/** A confirmed action: mow one area, run a preset script, or end the running job. */
type Action =
  | {
      readonly kind: "mow";
      /** In mowing order. */
      readonly areas: readonly AreaSwitch[];
      readonly settings: MowSettings;
      readonly data: Record<string, unknown>;
    }
  | { readonly kind: "preset"; readonly entity: string; readonly name: string }
  | { readonly kind: "cancel_job" };

/** The areas being planned, in the order they were tapped, with the settings changed for this mow only. */
interface Plan {
  readonly areas: readonly AreaSwitch[];
  readonly edits: Partial<MowSettings>;
  /** Showing the full settings editor rather than the summary tiles. */
  readonly editing: boolean;
}

/** A summary tile of one mow setting: its label, value, icon and the settings it shows. */
type SettingRow = readonly [label: StringKey, value: string, icon: string, names: readonly SettingName[]];

type Request =
  | { readonly status: "idle" }
  | { readonly status: "confirming"; readonly action: Action; readonly armed: boolean }
  | { readonly status: "sending" | "failed"; readonly action: Action }
  /** A mow was sent and its job has not been reported yet. */
  | { readonly status: "sent" };

const IDLE = { status: "idle" } as const;
const ACTIVE_STATES: readonly string[] = ["mowing", "paused", "returning"];
const OFFLINE_STATES: readonly string[] = ["unavailable", "unknown"];
const KNOWN_STATES = ["mowing", "paused", "returning", "docked", "idle", "error"] as const;
/** Keeps the tap that opened the dialog from also confirming it. */
const CONFIRM_ARM_MS = 600;
/** How long a sent mow waits for its job to be reported before taps are allowed again. */
const SENT_HOLD_MS = 30_000;
/** The covered ground only grows while mowing, and the integration refreshes it about this often. */
const PROGRESS_MS = 60_000;
/** An untouched plan is put away after this long, so a kiosk goes back to showing the mower. */
const PLAN_IDLE_MS = 90_000;
const RING_RADIUS = 42;
const RING_LENGTH = 2 * Math.PI * RING_RADIUS;

/** A script's name without the mower's name, which preset scripts are often named after. */
function presetName(entity: HassEntity | undefined, mowerName: string): string | undefined {
  const name = entity?.attributes.friendly_name;
  if (typeof name !== "string") return undefined;
  const full = name.trim();
  const suffix = `(${mowerName.toLowerCase()})`;
  const bare = full.toLowerCase().endsWith(suffix) ? full.slice(0, -suffix.length).trim() : full;
  return bare || full;
}

const TIME_UNITS: readonly (readonly [Intl.RelativeTimeFormatUnit, number])[] = [
  ["year", 365 * 86_400_000],
  ["month", 30 * 86_400_000],
  ["day", 86_400_000],
  ["hour", 3_600_000],
  ["minute", 60_000],
];

/** How long ago `iso` was, in its largest whole unit: "3 days ago". */
function relativeTime(language: string | undefined, iso: string): string {
  const ago = Date.now() - Date.parse(iso);
  const [unit, size] = TIME_UNITS.find(([, ms]) => ago >= ms) ?? ["minute", 60_000];
  return new Intl.RelativeTimeFormat(language, { numeric: "auto" }).format(-Math.floor(ago / size), unit);
}

const STAT_ICONS: Readonly<Record<StatKey, string>> = {
  blade_used_time: mdiSawBlade,
  maintenance_distance: mdiMapMarkerDistance,
  maintenance_work_time: mdiTimerOutline,
  gps_stars: mdiSatelliteVariant,
  positioning_mode: mdiCrosshairsGps,
  wifi_rssi: mdiWifi,
};

export class MowerStatusCard extends LitElement {
  static getConfigForm = () => statusConfigForm;
  static getStubConfig = statusStubConfig;

  @state() private config?: StatusCardConfig;
  @state() private mower?: Mower;
  @state() private status?: MowerStatus;
  @state() private map: MapState = { status: "loading" };
  @state() private progress: readonly (readonly Point[])[] = [];
  @state() private request: Request = IDLE;
  /** The tapped area, whose pattern the map previews while its settings are adjusted. */
  @state() private plan?: Plan;
  @state() private previews: readonly AreaPreview[] = [];
  /** The control button whose call is under way. */
  @state() private pending?: string;
  @state() private controlError = false;
  @state() private language?: string;
  /** Candidate URLs of the mower's picture, and which one is being tried; past the end, none loaded. */
  @state() private pictures: readonly string[] = [];
  @state() private picture = 0;
  @query("dialog") private readonly dialog?: HTMLDialogElement;
  @query(".plan") private readonly planPanel?: HTMLElement;

  private latestHass?: HomeAssistant;
  private snapshot = "";
  private previewKey = "";
  private mapFor?: string;
  private armTimer?: ReturnType<typeof setTimeout>;
  private sentTimer?: ReturnType<typeof setTimeout>;
  private progressTimer?: ReturnType<typeof setTimeout>;
  private planIdleTimer?: ReturnType<typeof setTimeout>;
  /** The area planned last, offered again by Plan a mow. */
  private lastArea?: number;
  /** The poll loop allowed to run; a loop that finds another number here has been superseded and stops. */
  private pollRun?: number;
  private pollRuns = 0;
  /** Whether the mower could answer when last seen, to reload a failed map once it can. */
  private reachable = false;

  setConfig(config: unknown): void {
    this.config = normalizeStatusConfig(config);
    this.sync();
  }

  set hass(hass: HomeAssistant) {
    this.latestHass = hass;
    this.language = hass.language;
    this.dir = isRtl(hass) ? "rtl" : "ltr";
    this.sync();
  }

  getCardSize(): number {
    return this.config?.show_map === false ? 5 : 10;
  }

  getGridOptions(): Record<string, number | string> {
    return { columns: 12, min_columns: 4, rows: "auto" };
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.addEventListener("pointerdown", this.onActivity);
    this.addEventListener("keydown", this.onActivity);
    this.syncPolling();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    clearTimeout(this.armTimer);
    clearTimeout(this.sentTimer);
    clearTimeout(this.progressTimer);
    clearTimeout(this.planIdleTimer);
    this.removeEventListener("pointerdown", this.onActivity);
    this.removeEventListener("keydown", this.onActivity);
    this.pollRun = undefined;
    if (this.request.status === "confirming") this.request = IDLE;
  }

  private get entityId(): string | undefined {
    const hass = this.latestHass;
    return this.config?.entity ?? (hass && findMowers(hass)[0]);
  }

  /** Reads the mower and its status, only replacing them when something shown changed. */
  private sync(): void {
    const { latestHass: hass, entityId } = this;
    if (!hass || !this.config) return;
    const mower = entityId ? readMower(hass, entityId) : undefined;
    const status = mower && readStatus(hass, mower.entityId);
    const { show_image, image } = this.config;
    const offline = !mower || OFFLINE_STATES.includes(mower.state) || Boolean(status?.asleep);
    const pictures = !show_image
      ? []
      : image
        ? [image]
        : mower
          ? modelPictures(hass, mower.entityId, offline)
          : [];
    if (pictures.join() !== this.pictures.join()) {
      this.pictures = pictures;
      this.picture = 0;
    }
    const tiles = this.config.stats?.map((tile) => ("entity" in tile ? hass.states[tile.entity] : undefined));
    const presets = this.config.presets?.map((preset) => hass.states[preset.entity]);
    const snapshot = JSON.stringify([mower, status, tiles, presets]);
    if (snapshot === this.snapshot) return;
    this.snapshot = snapshot;
    this.mower = mower;
    this.status = status;
  }

  private get working(): boolean {
    return Boolean(this.mower?.runningJob) || ACTIVE_STATES.includes(this.mower?.state ?? "");
  }

  private get offline(): boolean {
    return !this.mower || OFFLINE_STATES.includes(this.mower.state);
  }

  /** Why tapping an area can't start a mow right now, or undefined when it can. */
  private get tapBlocker(): "busy" | "offline" | "unsupported" | "waiting" | undefined {
    // A sleeping mower reports nothing, so a tap only offers Wake up.
    if (this.status?.asleep) return undefined;
    if (this.offline) return "offline";
    if (!this.mower?.supported) return "unsupported";
    if (this.working) return "busy";
    if (this.request.status === "sent" || this.request.status === "sending") return "waiting";
    return undefined;
  }

  private t(key: StringKey, vars?: Record<string, string | number>): string {
    return localize(this.language, key, vars);
  }

  private num(value: number, maximumFractionDigits = 0): string {
    return new Intl.NumberFormat(this.language, { maximumFractionDigits }).format(value);
  }

  protected override willUpdate(changed: PropertyValues): void {
    if (changed.has("config")) {
      this.progress = [];
      this.request = IDLE;
      this.plan = undefined;
    }
    // A job started elsewhere, or the mower dropped out or fell asleep, so the plan can't be sent.
    const blocker = this.tapBlocker;
    if (this.plan && (this.status?.asleep || (blocker && blocker !== "waiting"))) this.plan = undefined;
    this.refreshPreview();
    // The job a mow started has arrived, so taps wait for it to end instead.
    if (this.request.status === "sent" && this.working) this.request = IDLE;
    // A job started elsewhere, or the mower dropped out, while the dialog was open.
    const { request } = this;
    if (request.status === "confirming" && request.action.kind !== "cancel_job" && this.tapBlocker)
      this.closeDialog();
    if (request.status === "confirming" && request.action.kind === "cancel_job" && !this.working) {
      this.closeDialog();
    }
  }

  protected override updated(changed: PropertyValues): void {
    const mowerId = this.mower?.entityId;
    const reachable = !this.offline && !this.status?.asleep;
    const woke = reachable && !this.reachable;
    this.reachable = reachable;
    if (this.config?.show_map !== false && mowerId) {
      // A map that failed while the mower slept is tried again once it wakes.
      if (mowerId !== this.mapFor || (woke && ["empty", "error"].includes(this.map.status))) {
        this.mapFor = mowerId;
        void this.loadMap(mowerId);
      }
    }
    if (changed.has("request")) this.syncDialog();
    if (changed.has("plan") && Boolean(changed.get("plan")) !== Boolean(this.plan)) this.armPlanIdle();
    // Switching between the tiles and the editor always starts at the top.
    if (changed.has("plan") && (changed.get("plan") as Plan | undefined)?.editing !== this.plan?.editing) {
      this.planPanel?.scrollTo({ top: 0 });
    }
    this.syncPolling();
  }

  private async loadMap(mowerId: string): Promise<void> {
    const { latestHass: hass, mower } = this;
    if (!hass || !mower) return;
    this.map = { status: "loading" };
    const map = await loadMap(hass, mower);
    if (this.mapFor === mowerId) this.map = map;
  }

  /** Polls the covered ground while a job runs, then once more after it ends to show the final coverage. */
  private syncPolling(): void {
    if (this.pollRun !== undefined || !this.isConnected || this.map.status !== "ready" || !this.working)
      return;
    const run = ++this.pollRuns;
    this.pollRun = run;
    void this.pollProgress(run);
  }

  private async pollProgress(run: number): Promise<void> {
    const { latestHass: hass, mower, map } = this;
    if (hass && mower && map.status === "ready") {
      try {
        const geojson = await fetchMowProgress(hass, mower.entityId);
        if (run === this.pollRun) this.progress = geojson ? projectLines(geojson, map.model.origin) : [];
      } catch {
        // Keep what is drawn and try again next time.
      }
    }
    if (run !== this.pollRun) return;
    if (this.isConnected && this.working) {
      this.progressTimer = setTimeout(() => void this.pollProgress(run), PROGRESS_MS);
    } else {
      this.pollRun = undefined;
    }
  }

  private syncDialog(): void {
    const { dialog } = this;
    if (!dialog) return;
    const open = ["confirming", "sending", "failed"].includes(this.request.status);
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }

  private confirm(action: Action): void {
    this.request = { status: "confirming", action, armed: false };
    clearTimeout(this.armTimer);
    this.armTimer = setTimeout(() => {
      if (this.request.status === "confirming") this.request = { ...this.request, armed: true };
    }, CONFIRM_ARM_MS);
  }

  /** The settings the plan would mow with: the mower's own, with this mow's changes. */
  private get planSettings(): MowSettings | undefined {
    return this.mower && this.plan && { ...this.mower.settings, ...this.plan.edits };
  }

  /** The map's shapes of the planned areas. */
  private get planZones() {
    const { plan, map } = this;
    if (!plan || map.status !== "ready") return [];
    return plan.areas.flatMap((area) => map.model.areas.filter((z) => z.hash === area.hash));
  }

  /** Redraws the planned areas' patterns, only when the areas, settings or map changed. */
  private refreshPreview(): void {
    const { map } = this;
    const settings = this.planSettings;
    const model = map.status === "ready" ? map.model : undefined;
    const zones = this.planZones;
    const key = JSON.stringify([zones.map((z) => z.hash), settings, model?.origin, model?.bounds]);
    if (key === this.previewKey) return;
    this.previewKey = key;
    this.previews =
      model && settings ? zones.map((zone) => previewArea(zone, model.obstacles, settings)) : [];
  }

  /** Adds the tapped area to the plan, or takes it out; a sleeping mower is offered Wake up instead. */
  private readonly onAreaTap = (event: CustomEvent<{ hash: number }>) => {
    this.planArea(event.detail.hash);
  };

  /**
   * Adds an area to the plan, or takes it out if it is already in; taking out the last one puts the
   * plan away. A sleeping mower is offered Wake up instead.
   */
  private planArea(hash: number): void {
    const { mower, plan } = this;
    const area = mower?.areas.find((a) => a.hash === hash);
    if (!mower || !area || this.tapBlocker || this.request.status !== "idle") return;
    if (this.status?.asleep) {
      this.confirm({ kind: "mow", areas: [area], settings: mower.settings, data: {} });
      return;
    }
    const planned = plan?.areas ?? [];
    const taken = planned.some((a) => a.hash === hash);
    const areas = taken ? planned.filter((a) => a.hash !== hash) : [...planned, area];
    if (!taken) this.lastArea = hash;
    this.plan = areas.length
      ? { areas, edits: plan?.edits ?? {}, editing: plan?.editing ?? false }
      : undefined;
  }

  /** Any touch or key in the card keeps an open plan from being put away. */
  private readonly onActivity = () => {
    if (this.plan) this.armPlanIdle();
  };

  private armPlanIdle(): void {
    clearTimeout(this.planIdleTimer);
    if (!this.plan) return;
    this.planIdleTimer = setTimeout(() => {
      // A question or a send under way is left to finish; the plan waits for the next quiet spell.
      if (this.request.status === "idle") this.plan = undefined;
      else this.armPlanIdle();
    }, PLAN_IDLE_MS);
  }

  private readonly onPlanEdit = (event: CustomEvent<{ settings: MowSettings }>) => {
    const { mower, plan } = this;
    if (!mower || !plan || this.request.status !== "idle") return;
    const edits = Object.entries(event.detail.settings).filter(
      ([name, value]) => value !== mower.settings[name as SettingName],
    );
    this.plan = { ...plan, edits: Object.fromEntries(edits) };
  };

  private startPlan(): void {
    const { mower, plan } = this;
    const settings = this.planSettings;
    if (!mower || !plan || !settings || this.request.status !== "idle") return;
    const names = new Set([...mower.heldSettings, ...(Object.keys(plan.edits) as SettingName[])]);
    this.confirm({
      kind: "mow",
      areas: plan.areas,
      settings,
      data: startMowData(
        settings,
        [...names],
        plan.areas.map((area) => area.entityId),
      ),
    });
  }

  /** Dismisses the question or its failure; a send under way, or one already sent, is left alone. */
  private closeDialog(): void {
    clearTimeout(this.armTimer);
    if (this.request.status === "confirming" || this.request.status === "failed") this.request = IDLE;
  }

  private async send(): Promise<void> {
    const { latestHass: hass, mower, status, request } = this;
    if (!hass || !mower || request.status !== "confirming" || !request.armed) return;
    const { action } = request;
    this.request = { status: "sending", action };
    try {
      switch (action.kind) {
        case "mow":
          await startMow(hass, mower.entityId, action.data);
          break;
        case "preset":
          // turn_on returns once the script starts, so the dialog isn't held for the whole mow.
          await hass.callService("script", "turn_on", {}, { entity_id: action.entity }, true, false);
          break;
        case "cancel_job": {
          const button = status?.buttons.cancel_task;
          if (!button) throw new Error("no cancel button");
          await hass.callService("button", "press", {}, { entity_id: button }, true, false);
        }
      }
    } catch {
      this.request = { status: "failed", action };
      return;
    }
    if (action.kind === "cancel_job") {
      this.request = IDLE;
      return;
    }
    this.request = { status: "sent" };
    this.plan = undefined;
    clearTimeout(this.sentTimer);
    this.sentTimer = setTimeout(() => {
      if (this.request.status === "sent") this.request = IDLE;
    }, SENT_HOLD_MS);
  }

  /** Runs one control's call; a second press while it runs does nothing. */
  private async control(key: string, domain: string, service: string, entityId: string): Promise<void> {
    const hass = this.latestHass;
    if (!hass || this.pending) return;
    this.pending = key;
    this.controlError = false;
    try {
      await hass.callService(domain, service, {}, { entity_id: entityId }, true, false);
    } catch {
      this.controlError = true;
    } finally {
      this.pending = undefined;
    }
  }

  private get stateKey(): "asleep" | "charging" | (typeof KNOWN_STATES)[number] | "unavailable" {
    const { mower, status } = this;
    if (!mower || this.offline) return status?.asleep ? "asleep" : "unavailable";
    if (status?.asleep && !this.working) return "asleep";
    if (status?.charging && !this.working) return "charging";
    return KNOWN_STATES.find((s) => s === mower.state) ?? "idle";
  }

  private stateLabel(key: MowerStatusCard["stateKey"]): string {
    if (key === "asleep") return this.t("status.asleep");
    if (key === "charging") return this.t("status.charging");
    return this.t(`state.${key}`);
  }

  private get mapStrings(): MapStrings {
    return {
      mapLabel: this.t("map.label"),
      zoomIn: this.t("map.zoom_in"),
      zoomOut: this.t("map.zoom_out"),
      fit: this.t("map.fit"),
      dock: this.t("map.dock"),
      mower: this.t("map.mower"),
      noGoZone: this.t("map.no_go_zone"),
      passesPerBand: (n) => this.t("map.bands", { n }),
      area: ({ name, areaM2 }) => this.t("map.area_label", { name, size: this.num(areaM2) }),
    };
  }

  protected override render() {
    const { mower, status, config } = this;
    if (!config) return nothing;
    if (!mower || !status) {
      return html`<ha-card><p class="empty">${this.t("mower.none")}</p></ha-card>`;
    }
    const key = this.stateKey;
    return html`
      <ha-card class="state-${key} ${this.working ? "working" : ""}">
        ${this.renderHero(mower, status, key)}
        <div class="body">
          ${config.show_map ? this.renderMap(mower) : nothing}
          <div class="side-slot">
            <div class="side" ?inert=${Boolean(this.plan)}>
              ${this.renderStats(status)} ${this.renderControls(mower, status)}
            </div>
            ${this.plan ? this.renderPlan(mower, this.plan) : nothing}
          </div>
        </div>
        ${this.renderDialog(mower, status)}
      </ha-card>
    `;
  }

  private renderIcon(path: string): TemplateResult {
    return html`<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${mdiIcon(path)}</svg>`;
  }

  private renderHero(mower: Mower, status: MowerStatus, key: MowerStatusCard["stateKey"]): TemplateResult {
    const showProgress = this.working && status.progress !== undefined;
    const value = showProgress ? status.progress : mower.battery;
    const fraction = Math.min(Math.max((value ?? 0) / 100, 0), 1);
    // Time left and battery are shown again by the readout on a wide card, so they're marked to hide there.
    const details: (readonly [text: string, inReadout: boolean])[] = this.working
      ? [
          // Away from a job the integration names a state here ("Not working"), not a place.
          ...(mower.state === "mowing" && status.location ? [[status.location, false] as const] : []),
          ...(status.leftMin !== undefined && status.leftMin > 0
            ? [[this.t("status.left", { minutes: this.num(status.leftMin) }), true] as const]
            : []),
          ...(mower.battery !== undefined
            ? [[this.t("mower.battery", { percent: this.num(mower.battery) }), true] as const]
            : []),
        ]
      : [];
    return html`
      <header class="hero">
        <div
          class="ring"
          role="img"
          aria-label=${value === undefined ? "" : `${this.t(showProgress ? "status.ring_progress" : "status.ring_battery")} ${this.num(value)}%`}
        >
          <svg viewBox="0 0 100 100" aria-hidden="true">
            <circle class="track" cx="50" cy="50" r=${RING_RADIUS} />
            <circle
              class="meter"
              cx="50"
              cy="50"
              r=${RING_RADIUS}
              stroke-dasharray=${RING_LENGTH}
              stroke-dashoffset=${RING_LENGTH * (1 - fraction)}
            />
          </svg>
          <div class="ring-text">
            <span class="ring-value">${value === undefined ? "–" : this.num(value)}<small>%</small></span>
            <span class="ring-label"
              >${this.t(showProgress ? "status.ring_progress" : "status.ring_battery")}</span
            >
          </div>
        </div>
        <div class="headline">
          <h2>${this.config?.title ?? mower.name}</h2>
          <span class="pill"><span class="dot"></span>${this.stateLabel(key)}</span>
          ${
            details.length
              ? html`<p class="details">
                  ${details.map(
                    ([text, inReadout]) =>
                      html`<span class="detail ${inReadout ? "in-readout" : ""}">${text}</span>`,
                  )}
                </p>`
              : nothing
          }
          ${this.renderChips(mower, status)}
        </div>
        ${this.renderReadout(mower, status)}
        ${
          this.pictures[this.picture]
            ? html`<img
                class="picture"
                src=${this.pictures[this.picture] ?? ""}
                alt=""
                @error=${() => {
                  this.picture += 1;
                }}
              />`
            : html`<svg class="mascot" viewBox="0 0 24 24" aria-hidden="true">${mdiIcon(mdiRobotMower)}</svg>`
        }
      </header>
    `;
  }

  /**
   * Time left and battery, large, for the space a wide card leaves beside the name; narrower cards
   * show them in the details line instead.
   */
  private renderReadout(mower: Mower, status: MowerStatus): TemplateResult | typeof nothing {
    const left = status.leftMin !== undefined && status.leftMin > 0 ? status.leftMin : undefined;
    const { battery } = mower;
    if (!this.working || (left === undefined && battery === undefined)) return nothing;
    const done =
      left !== undefined &&
      new Intl.DateTimeFormat(this.language, { hour: "numeric", minute: "2-digit" }).format(
        Date.now() + left * 60_000,
      );
    const level = battery === undefined ? "" : battery > 50 ? "high" : battery > 20 ? "mid" : "low";
    return html`<div class="readout">
      ${left === undefined ? nothing : html`<span class="readout-value">${this.num(left)}<small> min</small></span>`}
      ${
        battery === undefined
          ? nothing
          : html`<div
              class="battery ${level}"
              role="img"
              aria-label=${this.t("mower.battery", { percent: this.num(battery) })}
            >
              <span class="battery-track"
                ><span style="width: ${Math.min(Math.max(battery, 0), 100)}%"></span
              ></span>
              <span class="battery-value">${this.num(battery)}%</span>
            </div>`
      }
      ${done ? html`<span class="readout-label">${this.t("status.done_at", { time: done })}</span>` : nothing}
    </div>`;
  }

  private renderChips(mower: Mower, status: MowerStatus): TemplateResult | typeof nothing {
    const chips: [string, string, string][] = [];
    if (mower.state === "error") {
      chips.push(["error", mdiAlertCircleOutline, status.errorMessage ?? this.t("state.error")]);
    }
    if (status.raining) chips.push(["warn", mdiWeatherRainy, this.t("chip.rain")]);
    const { bladeHours, bladeWarnHours } = status;
    if (bladeHours !== undefined && bladeWarnHours !== undefined && bladeHours >= bladeWarnHours) {
      chips.push(["warn", mdiSawBlade, this.t("chip.blades")]);
    }
    if (status.updateAvailable) chips.push(["info", mdiUpdate, this.t("chip.update")]);
    if (!mower.supported && !this.offline)
      chips.push(["warn", mdiAlertCircleOutline, this.t("warn.unsupported")]);
    if (!chips.length) return nothing;
    return html`<ul class="chips">
      ${chips.map(([kind, icon, text]) => html`<li class="chip ${kind}">${this.renderIcon(icon)}<span>${text}</span></li>`)}
    </ul>`;
  }

  private renderMap(mower: Mower): TemplateResult {
    const { map } = this;
    const blocker = this.tapBlocker;
    const { plan, request } = this;
    const hint = plan
      ? this.t("plan.hint")
      : this.status?.asleep
        ? this.t("status.asleep_hint", { name: mower.name })
        : blocker === "busy"
          ? this.t("status.busy_hint", { name: mower.name })
          : blocker
            ? undefined
            : this.t("status.tap_hint");
    return html`
      <div class="map">
        ${
          map.status === "ready"
            ? html`<mow-planner-map
                .model=${map.model}
                .background=${this.config?.background}
                .selected=${
                  mower.runningJob?.areas ??
                  (plan
                    ? plan.areas.map((area) => area.hash)
                    : request.status === "confirming" && request.action.kind === "mow"
                      ? request.action.areas.map((area) => area.hash)
                      : [])
                }
                .previews=${plan ? this.previews : []}
                .route=${plan ? undefined : this.progress}
                .mower=${mowerMarker(mower, map, this.config?.heading_offset)}
                .mowerImage=${this.latestHass && modelTopView(this.latestHass, mower.entityId)}
                .strings=${this.mapStrings}
                .note=${hint}
                ?readonly=${Boolean(blocker)}
                @area-toggle=${this.onAreaTap}
              ></mow-planner-map>`
            : html`<p class="map-state">
                ${this.t(
                  map.status === "loading"
                    ? "map.loading"
                    : map.status === "empty"
                      ? "map.unavailable"
                      : "map.error",
                )}
                ${
                  map.status === "loading"
                    ? nothing
                    : html`<button
                        class="text-button"
                        @click=${() => {
                          if (this.mapFor) void this.loadMap(this.mapFor);
                        }}
                      >
                        ${this.t("map.retry")}
                      </button>`
                }
              </p>`
        }
      </div>
    `;
  }

  private renderStats(status: MowerStatus): TemplateResult {
    const hass = this.latestHass;
    const format = (entity?: HassEntity) => {
      if (!entity) return "–";
      const unit = entity.attributes.unit_of_measurement;
      return (
        hass?.formatEntityState?.(entity) ?? `${entity.state}${typeof unit === "string" ? ` ${unit}` : ""}`
      );
    };
    const tiles = (this.config?.stats ?? STAT_KEYS.map((key): StatTile => ({ key }))).flatMap(
      (tile): { key?: StatKey; icon?: string; entity?: HassEntity; label: string }[] => {
        if ("key" in tile) {
          const entity = status.stats[tile.key];
          // The mower's own stats are left out when it lacks the sensor.
          return entity ? [{ ...tile, entity, label: tile.name ?? this.t(`stat.${tile.key}`) }] : [];
        }
        const entity = hass?.states[tile.entity];
        const friendly = entity?.attributes.friendly_name;
        return [
          {
            ...(tile.icon && { icon: tile.icon }),
            ...(entity && { entity }),
            label: tile.name ?? (typeof friendly === "string" ? friendly : tile.entity),
          },
        ];
      },
    );
    return html`
      <ul class="stats">
        ${tiles.map((tile) => {
          const blades = tile.key === "blade_used_time" ? status : undefined;
          const due = blades?.bladeHours !== undefined && blades.bladeWarnHours !== undefined;
          const overdue = due && (blades.bladeHours ?? 0) >= (blades.bladeWarnHours ?? 0);
          return html`<li>
            <button
              class="stat ${overdue ? "overdue" : ""}"
              ?disabled=${!tile.entity}
              @click=${() => {
                this.dispatchEvent(
                  new CustomEvent("hass-more-info", {
                    detail: { entityId: tile.entity?.entity_id },
                    bubbles: true,
                    composed: true,
                  }),
                );
              }}
            >
              ${
                tile.icon
                  ? html`<ha-icon class="icon" .icon=${tile.icon}></ha-icon>`
                  : tile.key
                    ? this.renderIcon(STAT_ICONS[tile.key])
                    : html`<ha-state-icon
                        class="icon"
                        .hass=${hass}
                        .stateObj=${tile.entity}
                      ></ha-state-icon>`
              }
              <span class="stat-label">${tile.label}</span>
              <span class="stat-value"
                >${
                  due
                    ? this.t("stat.blades_of", {
                        used: this.num(blades.bladeHours ?? 0, 1),
                        limit: this.num(blades.bladeWarnHours ?? 0),
                      })
                    : format(tile.entity)
                }</span
              >
              ${
                due
                  ? html`<span class="bar"
                      ><span
                        style="inline-size: ${Math.min(100, ((blades.bladeHours ?? 0) / (blades.bladeWarnHours ?? 1)) * 100)}%"
                      ></span
                    ></span>`
                  : nothing
              }
            </button>
          </li>`;
        })}
      </ul>
    `;
  }

  /** The tapped areas' settings beside their previewed patterns, then Start, which asks first. */
  private renderPlan(mower: Mower, plan: Plan): TemplateResult {
    const settings = this.planSettings ?? mower.settings;
    const zones = this.planZones;
    const areaM2 = zones.reduce((sum, z) => sum + z.areaM2, 0);
    const lengthM = this.previews.reduce((sum, p) => sum + p.lengthM, 0);
    const minutes = settings.speed > 0 ? Math.max(1, Math.round(lengthM / settings.speed / 60)) : 0;
    const summary = [
      zones.length > 0 && this.t("summary.area_size", { size: this.num(areaM2) }),
      lengthM > 0 && this.t("summary.distance", { km: this.num(lengthM / 1000, 1) }),
      lengthM > 0 &&
        minutes > 0 &&
        (minutes >= 60
          ? this.t("summary.duration_hours", { hours: Math.floor(minutes / 60), minutes: minutes % 60 })
          : this.t("summary.duration", { minutes })),
    ].filter(Boolean);
    const idle = this.request.status === "idle";
    return html`
      <section
        class="plan"
        role="dialog"
        aria-labelledby="plan-title"
        @keydown=${(event: KeyboardEvent) => {
          if (event.key === "Escape" && idle) this.plan = undefined;
        }}
      >
        <div class="plan-head">
          <h3 id="plan-title">${this.t("plan.title", { area: this.areaList(plan.areas) })}</h3>
          <button
            class="icon-button"
            aria-label=${this.t("action.cancel")}
            ?disabled=${!idle}
            @click=${() => {
              this.plan = undefined;
            }}
          >
            ${this.renderIcon(mdiClose)}
          </button>
        </div>
        <p class="plan-summary">${summary.join(" · ")}</p>
        ${
          plan.editing
            ? html`<mow-planner-settings
                .settings=${settings}
                .limits=${mower.limits}
                .language=${this.language}
                .disabled=${!idle}
                @settings-changed=${this.onPlanEdit}
              ></mow-planner-settings>`
            : html`<ul class="plan-tiles">
                ${this.settingRows(settings).map(
                  ([label, value, icon, names]) =>
                    html`<li>
                      <button
                        class="plan-tile ${names.some((name) => name in plan.edits) ? "changed" : ""}"
                        ?disabled=${!idle}
                        @click=${() => {
                          this.plan = { ...plan, editing: true };
                        }}
                      >
                        ${this.renderIcon(icon)}
                        <span class="stat-label">${this.t(label)}</span>
                        <span class="stat-value">${value}</span>
                      </button>
                    </li>`,
                )}
              </ul>`
        }
        <p class="plan-note">${this.t("plan.once")}</p>
        <div class="plan-actions">
          <button
            class="control"
            ?disabled=${!idle}
            @click=${() => {
              this.plan = undefined;
            }}
          >
            ${this.t("action.cancel")}
          </button>
          <button
            class="control"
            ?disabled=${!idle}
            @click=${() => {
              this.plan = { ...plan, editing: !plan.editing };
            }}
          >
            ${this.renderIcon(plan.editing ? mdiCheck : mdiTune)}<span
              >${this.t(plan.editing ? "plan.done" : "plan.edit")}</span
            >
          </button>
          <button
            class="control primary"
            ?disabled=${!idle}
            @click=${() => {
              this.startPlan();
            }}
          >
            ${this.renderIcon(mdiPlay)}<span>${this.t("action.start")}</span>
          </button>
        </div>
      </section>
    `;
  }

  private renderControls(mower: Mower, status: MowerStatus): TemplateResult {
    const { features, buttons } = status;
    const id = mower.entityId;
    const has = (bit: number) => (features & bit) !== 0;
    const button = (key: string, icon: string, label: StringKey, run: () => void, primary = false) =>
      html`<button
        class="control ${primary ? "primary" : ""}"
        ?disabled=${Boolean(this.pending) || (this.offline && key !== "wake")}
        aria-busy=${this.pending === key ? "true" : "false"}
        @click=${run}
      >
        ${this.renderIcon(icon)}<span>${this.t(label)}</span>
      </button>`;
    const controls: TemplateResult[] = [];
    const { state } = mower;
    if (buttons.wake_up && (status.asleep || !this.working)) {
      controls.push(
        button(
          "wake",
          mdiAlarm,
          "control.wake",
          () => void this.control("wake", "button", "press", buttons.wake_up ?? ""),
          status.asleep,
        ),
      );
    }
    const areas = mower.areas;
    if (!status.asleep && !this.tapBlocker && !this.plan && areas.length && this.map.status === "ready") {
      controls.push(
        button(
          "plan",
          mdiGestureTapButton,
          "control.plan",
          () => {
            const last = areas.find((a) => a.hash === this.lastArea) ?? areas[0];
            if (last) this.planArea(last.hash);
          },
          true,
        ),
      );
    }
    if (state === "mowing" && has(FEATURE.PAUSE)) {
      controls.push(
        button(
          "pause",
          mdiPause,
          "control.pause",
          () => void this.control("pause", "lawn_mower", "pause", id),
          true,
        ),
      );
    }
    if (state === "paused" && has(FEATURE.START)) {
      controls.push(
        button(
          "resume",
          mdiPlay,
          "control.resume",
          () => void this.control("resume", "lawn_mower", "start_mowing", id),
          true,
        ),
      );
    }
    if (["mowing", "paused", "idle", "error"].includes(state) && has(FEATURE.DOCK)) {
      controls.push(
        button(
          "dock",
          mdiHomeImportOutline,
          "control.dock",
          () => void this.control("dock", "lawn_mower", "dock", id),
        ),
      );
    }
    if (this.working && buttons.cancel_task) {
      controls.push(
        button("cancel", mdiStopCircleOutline, "control.cancel_job", () => {
          if (this.request.status === "idle") this.confirm({ kind: "cancel_job" });
        }),
      );
    }
    return html`
      <div class="controls">${controls}</div>
      ${this.renderPresets(mower)}
      ${
        this.controlError
          ? html`<p class="error" role="alert">${this.t("control.failed", { name: mower.name })}</p>`
          : nothing
      }
      ${
        this.request.status === "sent"
          ? html`<p class="sent" role="status">
              ${this.renderIcon(mdiGestureTap)} ${this.t("start.sent", { name: mower.name })}
            </p>`
          : nothing
      }
    `;
  }

  /** The configured scripts as buttons; each asks first, and none runs while the mower can't take a mow. */
  private renderPresets(mower: Mower): TemplateResult | typeof nothing {
    const presets = this.config?.presets;
    const hass = this.latestHass;
    if (!presets?.length) return nothing;
    const blocked = Boolean(this.tapBlocker) || this.request.status !== "idle" || Boolean(this.pending);
    return html`<section class="presets" aria-labelledby="presets-title">
      <h3 id="presets-title">${this.t("presets.title")}</h3>
      <ul>
        ${presets.map((preset) => {
          const entity = hass?.states[preset.entity];
          const name = preset.name ?? presetName(entity, mower.name) ?? preset.entity;
          const last = entity?.attributes.last_triggered;
          return html`<li>
            <button
              class="preset"
              ?disabled=${blocked || !entity || OFFLINE_STATES.includes(entity.state)}
              @click=${() => {
                this.confirm({ kind: "preset", entity: preset.entity, name });
              }}
            >
              ${
                preset.icon
                  ? html`<ha-icon class="icon" .icon=${preset.icon}></ha-icon>`
                  : html`<ha-state-icon class="icon" .hass=${hass} .stateObj=${entity}></ha-state-icon>`
              }
              <span class="preset-name">${name}</span>
              ${
                typeof last === "string"
                  ? html`<span class="preset-last">${relativeTime(this.language, last)}</span>`
                  : nothing
              }
            </button>
          </li>`;
        })}
      </ul>
    </section>`;
  }

  private renderDialog(mower: Mower, status: MowerStatus): TemplateResult {
    const { request } = this;
    const action = "action" in request ? request.action : undefined;
    const sending = request.status === "sending";
    const armed = request.status === "confirming" && request.armed;
    const asleep = action !== undefined && action.kind !== "cancel_job" && status.asleep;
    return html`
      <dialog
        aria-labelledby="dialog-title"
        @cancel=${(event: Event) => {
          if (sending) event.preventDefault();
        }}
        @close=${() => {
          this.closeDialog();
        }}
      >
        ${
          action?.kind === "mow"
            ? this.renderMowBody(mower, action.areas, action.settings)
            : action?.kind === "preset"
              ? html`<h3 id="dialog-title">${this.t("preset.title", { name: action.name })}</h3>
                  <p>${this.t("preset.body", { name: mower.name })}</p>`
              : action
                ? html`<h3 id="dialog-title">${this.t("cancel_job.title")}</h3>
                    <p>${this.t("cancel_job.body", { name: mower.name })}</p>`
                : nothing
        }
        ${asleep ? html`<p class="warning">${this.t("mow.asleep", { name: mower.name })}</p>` : nothing}
        ${
          request.status === "failed"
            ? html`<p class="error" role="alert">
                ${this.t(action?.kind === "cancel_job" ? "control.failed" : "start.failed", { name: mower.name })}
              </p>`
            : nothing
        }
        <div class="dialog-actions">
          <button
            class="text-button"
            ?disabled=${sending}
            @click=${() => {
              this.closeDialog();
            }}
          >
            ${this.t("action.cancel")}
          </button>
          ${
            asleep && status.buttons.wake_up
              ? html`<button
                  class="control primary"
                  ?disabled=${Boolean(this.pending)}
                  @click=${() => {
                    this.closeDialog();
                    void this.control("wake", "button", "press", status.buttons.wake_up ?? "");
                  }}
                >
                  ${this.renderIcon(mdiAlarm)}<span>${this.t("control.wake")}</span>
                </button>`
              : request.status === "failed"
                ? nothing
                : html`<button
                    class="control primary ${action?.kind === "cancel_job" ? "danger" : ""} ${
                      request.status === "confirming" && !armed ? "arming" : ""
                    }"
                    ?disabled=${!armed || sending}
                    @click=${() => void this.send()}
                  >
                    ${this.renderIcon(action?.kind === "cancel_job" ? mdiStopCircleOutline : mdiPlay)}
                    <span
                      >${this.t(
                        sending
                          ? "action.starting"
                          : action?.kind === "cancel_job"
                            ? "control.cancel_job"
                            : "action.confirm_start",
                      )}</span
                    >
                  </button>`
          }
        </div>
      </dialog>
    `;
  }

  /** The settings a mow is summed up by, in the order they are shown. */
  private settingRows(s: MowSettings): SettingRow[] {
    const rows: (SettingRow | false)[] = [
      ["settings.pattern", this.t(`pattern.${s.pattern}`), mdiReorderHorizontal, ["pattern"]],
      [
        "settings.angle",
        s.angleMode === "absolute_angle"
          ? this.t("unit.degrees", { value: this.num(s.angle) })
          : this.t(`angle_mode.${s.angleMode}`),
        mdiAngleAcute,
        ["angleMode", "angle", "crossAngle"],
      ],
      s.bladeHeight !== undefined && [
        "settings.blade_height",
        this.t("unit.mm", { value: this.num(s.bladeHeight) }),
        mdiArrowExpandVertical,
        ["bladeHeight"],
      ],
      ["settings.speed", this.t("unit.speed", { value: this.num(s.speed, 2) }), mdiSpeedometer, ["speed"]],
      [
        "settings.spacing",
        this.t("unit.cm", { value: this.num(s.spacingCm) }),
        mdiArrowExpandHorizontal,
        ["spacingCm"],
      ],
      ["settings.perimeter_laps", String(s.perimeterLaps), mdiVectorSquare, ["perimeterLaps"]],
    ];
    return rows.filter((row) => row !== false);
  }

  /** Area names, as the map labels them, as a list in the card's language: "Front, Back and Side". */
  private areaList(areas: readonly AreaSwitch[]): string {
    const { map } = this;
    const name = (area: AreaSwitch) =>
      (map.status === "ready" ? map.model.areas.find((z) => z.hash === area.hash)?.name : undefined) ??
      area.name;
    return new Intl.ListFormat(this.language, { type: "conjunction" }).format(areas.map(name));
  }

  private renderMowBody(mower: Mower, areas: readonly AreaSwitch[], s: MowSettings): TemplateResult {
    const { map } = this;
    const hashes = new Set(areas.map((a) => a.hash));
    const areaM2 =
      map.status === "ready"
        ? map.model.areas.filter((z) => hashes.has(z.hash)).reduce((sum, z) => sum + z.areaM2, 0)
        : 0;
    const names = this.areaList(areas);
    return html`
      <h3 id="dialog-title">${this.t("mow.title", { area: names })}</h3>
      <p>${this.t("mow.body", { name: mower.name, area: names, size: this.num(areaM2) })}</p>
      <dl class="settings">
        ${this.settingRows(s).map(
          ([label, value]) =>
            html`<div>
              <dt>${this.t(label)}</dt>
              <dd>${value}</dd>
            </div>`,
        )}
      </dl>
    `;
  }

  static override styles = [
    controlStyles,
    css`
      :host {
        display: block;
        --state-color: var(--state-idle-color, #78909c);
      }
      ha-card {
        container-type: inline-size;
        overflow: hidden;
        position: relative;
      }
      ha-card.state-mowing {
        --state-color: var(--success-color, #43a047);
      }
      ha-card.state-returning {
        --state-color: var(--info-color, #039be5);
      }
      ha-card.state-paused {
        --state-color: var(--warning-color, #ffa600);
      }
      ha-card.state-error,
      ha-card.state-unavailable {
        --state-color: var(--error-color, #db4437);
      }
      ha-card.state-charging,
      ha-card.state-docked {
        --state-color: #26a69a;
      }
      ha-card.state-asleep {
        --state-color: #7e57c2;
      }
      .empty,
      .map-state {
        padding: 24px 16px;
        margin: 0;
        color: var(--secondary-text-color, #727272);
        text-align: center;
      }
      .map-state {
        display: grid;
        place-content: center;
        gap: 8px;
        height: 100%;
        box-sizing: border-box;
      }

      /* Hero: a ring, the name and state, and a lawn striped in the state's colour. */
      .hero {
        position: relative;
        display: flex;
        align-items: center;
        gap: 16px;
        padding: 16px;
        isolation: isolate;
        background:
          repeating-linear-gradient(
            100deg,
            color-mix(in srgb, var(--state-color) 7%, transparent) 0 22px,
            transparent 22px 44px
          ),
          linear-gradient(
            135deg,
            color-mix(in srgb, var(--state-color) 26%, transparent),
            color-mix(in srgb, var(--state-color) 4%, transparent) 70%
          );
        background-size:
          200% 100%,
          auto;
      }
      .working .hero {
        animation: mow 18s linear infinite;
      }
      @keyframes mow {
        to {
          background-position:
            -88px 0,
            0 0;
        }
      }
      .mascot {
        position: absolute;
        inset-inline-end: -12px;
        inset-block-end: -18px;
        width: 120px;
        height: 120px;
        fill: var(--state-color);
        opacity: 0.12;
        z-index: -1;
      }
      .picture {
        flex: none;
        margin-inline-start: auto;
        width: clamp(96px, 26cqw, 220px);
        aspect-ratio: 3 / 2;
        object-fit: contain;
        filter: drop-shadow(0 10px 14px color-mix(in srgb, var(--state-color) 35%, rgba(0, 0, 0, 0.25)));
      }
      :host([dir="rtl"]) .picture {
        transform: scaleX(-1);
      }
      .working .mascot,
      .working .picture {
        animation: trundle 3s ease-in-out infinite alternate;
      }
      @keyframes trundle {
        to {
          transform: translateX(-14px) rotate(-3deg);
        }
      }
      .ring {
        position: relative;
        flex: none;
        width: 96px;
        height: 96px;
      }
      .ring svg {
        width: 100%;
        height: 100%;
        transform: rotate(-90deg);
        overflow: visible;
      }
      .ring circle {
        fill: none;
        stroke-width: 8;
      }
      .ring .track {
        stroke: color-mix(in srgb, var(--state-color) 18%, transparent);
      }
      .ring .meter {
        stroke: var(--state-color);
        stroke-linecap: round;
        transition: stroke-dashoffset 1s ease;
        filter: drop-shadow(0 0 4px color-mix(in srgb, var(--state-color) 60%, transparent));
      }
      .working .ring .meter {
        animation: glow 2.4s ease-in-out infinite;
      }
      @keyframes glow {
        50% {
          filter: drop-shadow(0 0 10px var(--state-color));
        }
      }
      .ring-text {
        position: absolute;
        inset: 0;
        display: grid;
        place-content: center;
        text-align: center;
        line-height: 1.1;
      }
      .ring-value {
        font-size: 26px;
        font-weight: 600;
        font-variant-numeric: tabular-nums;
      }
      .ring-value small {
        font-size: 13px;
        font-weight: 500;
      }
      .ring-label {
        font-size: 11px;
        letter-spacing: 0.06em;
        text-transform: uppercase;
        color: var(--secondary-text-color, #727272);
      }
      .headline {
        min-width: 0;
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        gap: 6px;
      }
      h2 {
        margin: 0;
        font-size: var(--ha-font-size-xl, 20px);
        font-weight: 600;
        line-height: 1.2;
      }
      .pill {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 3px 10px;
        border-radius: 999px;
        background: color-mix(in srgb, var(--state-color) 20%, transparent);
        font-size: var(--ha-font-size-s, 12px);
        font-weight: 600;
      }
      .dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: var(--state-color);
      }
      .working .dot {
        animation: pulse 1.6s ease-out infinite;
      }
      @keyframes pulse {
        from {
          box-shadow: 0 0 0 0 color-mix(in srgb, var(--state-color) 70%, transparent);
        }
        to {
          box-shadow: 0 0 0 8px transparent;
        }
      }
      .details {
        margin: 0;
        color: var(--secondary-text-color, #727272);
        font-size: var(--ha-font-size-s, 12px);
      }
      .detail + .detail::before {
        content: " · ";
      }
      .presets h3 {
        margin: 4px 0 8px;
        font-size: var(--ha-font-size-s, 12px);
        font-weight: 600;
        letter-spacing: 0.04em;
        text-transform: uppercase;
        color: var(--secondary-text-color, #727272);
      }
      .presets ul {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
        gap: 8px;
        margin: 0;
        padding: 0;
        list-style: none;
      }
      .presets li {
        display: grid;
      }
      .preset {
        display: grid;
        grid-template-columns: auto 1fr;
        grid-template-areas: "icon name" "icon last";
        column-gap: 10px;
        align-items: center;
        min-height: 56px;
        padding: 8px 12px;
        border: 0;
        border-radius: var(--mmp-radius);
        background: var(--mmp-surface);
        font: inherit;
        color: inherit;
        text-align: start;
        cursor: pointer;
        transition:
          background-color 0.15s ease,
          transform 0.1s ease;
      }
      .preset:not(:disabled):active {
        transform: scale(0.97);
        background: color-mix(in srgb, var(--state-color) 18%, var(--mmp-surface));
      }
      .preset:disabled {
        cursor: default;
        opacity: 0.45;
      }
      .preset .icon {
        grid-area: icon;
        color: var(--state-color);
        --mdc-icon-size: 24px;
      }
      .preset-name {
        grid-area: name;
        font-weight: 600;
      }
      .preset-last {
        grid-area: last;
        font-size: var(--ha-font-size-s, 12px);
        color: var(--secondary-text-color, #727272);
      }
      .chips {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        margin: 0;
        padding: 0;
        list-style: none;
      }
      .chip {
        --chip-color: var(--info-color, #039be5);
        display: inline-flex;
        align-items: center;
        gap: 4px;
        padding: 2px 8px 2px 4px;
        border-radius: 999px;
        border: 1px solid color-mix(in srgb, var(--chip-color) 50%, transparent);
        background: color-mix(in srgb, var(--chip-color) 14%, transparent);
        font-size: var(--ha-font-size-s, 12px);
      }
      .chip .icon {
        width: 16px;
        height: 16px;
        color: var(--chip-color);
      }
      .chip.error {
        --chip-color: var(--error-color, #db4437);
      }
      .chip.warn {
        --chip-color: var(--warning-color, #ffa600);
      }
      .chip.sleep {
        --chip-color: #7e57c2;
      }

      /* Body: map and side panel, side by side on a wide card. */
      .body {
        display: grid;
        gap: 12px;
        padding: 12px;
      }
      .map {
        position: relative;
        border-radius: var(--mmp-radius);
        overflow: hidden;
        background: color-mix(
          in srgb,
          var(--primary-text-color, #212121) 5%,
          var(--card-background-color, #fff)
        );
        height: clamp(220px, 70cqw, 380px);
      }
      mow-planner-map {
        height: 100%;
        --mmp-mower-color: var(--state-color);
        --mmp-route-color: color-mix(in srgb, var(--state-color) 85%, var(--primary-text-color, #212121));
      }
      .side {
        display: flex;
        flex-direction: column;
        gap: 12px;
        min-width: 0;
      }
      .stats {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(130px, 1fr));
        gap: 8px;
        margin: 0;
        padding: 0;
        list-style: none;
      }
      .stat {
        display: grid;
        grid-template-columns: auto 1fr;
        grid-template-areas: "icon label" "icon value" "bar bar";
        column-gap: 10px;
        align-items: center;
        padding: 10px 12px;
        border-radius: var(--mmp-radius);
        background: var(--mmp-surface);
      }
      .stats li {
        display: grid;
      }
      .stat.overdue {
        --state-color: var(--error-color, #db4437);
        background: color-mix(in srgb, var(--state-color) 10%, var(--mmp-surface));
      }
      .stat {
        border: 0;
        font: inherit;
        color: inherit;
        text-align: start;
        cursor: pointer;
      }
      .stat:disabled {
        cursor: default;
        opacity: 0.6;
      }
      .stat .icon {
        grid-area: icon;
        color: var(--state-color);
        --mdc-icon-size: 24px;
      }
      .stat-label {
        grid-area: label;
        font-size: var(--ha-font-size-s, 12px);
        color: var(--secondary-text-color, #727272);
      }
      .stat-value {
        grid-area: value;
        font-weight: 600;
        font-variant-numeric: tabular-nums;
        overflow-wrap: anywhere;
      }
      .bar {
        grid-area: bar;
        margin-top: 8px;
        height: 4px;
        border-radius: 2px;
        background: color-mix(in srgb, var(--state-color) 18%, transparent);
        overflow: hidden;
      }
      .bar span {
        display: block;
        height: 100%;
        background: var(--state-color);
      }
      .side-slot {
        position: relative;
        min-width: 0;
      }
      /* Floats over the stats and controls, so it neither moves nor covers the map. */
      .plan {
        position: absolute;
        z-index: 2;
        inset: 0;
        overflow-y: auto;
        overscroll-behavior: contain;
        display: flex;
        flex-direction: column;
        gap: 8px;
        padding: 12px;
        border-radius: var(--mmp-radius);
        background: color-mix(in srgb, var(--card-background-color, #fff) 92%, transparent);
        backdrop-filter: blur(10px);
        border: 1px solid color-mix(in srgb, var(--state-color) 35%, transparent);
        box-shadow: 0 12px 32px rgba(0, 0, 0, 0.28);
        animation: float-in 180ms ease-out;
      }
      @keyframes float-in {
        from {
          opacity: 0;
          transform: translateY(12px);
        }
      }
      @media (prefers-reduced-motion: reduce) {
        *,
        *::before,
        *::after {
          animation: none !important;
          transition: none !important;
        }
      }
      .side[inert] {
        opacity: 0.35;
      }
      .plan-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      .plan h3 {
        margin: 0;
        font-size: var(--ha-font-size-l, 18px);
      }
      .icon-button {
        display: inline-grid;
        place-items: center;
        inline-size: 48px;
        block-size: 48px;
        margin: -8px;
        border: 0;
        border-radius: 50%;
        background: none;
        color: inherit;
        cursor: pointer;
      }
      .icon-button:hover:not(:disabled) {
        background: var(--mmp-surface);
      }
      /* The editor takes the card's state colour and kiosk-sized controls. */
      .plan mow-planner-settings {
        --primary-color: var(--state-color);
      }
      .plan-summary,
      .plan-note {
        margin: 0;
        font-size: var(--ha-font-size-s, 12px);
        color: var(--secondary-text-color, #727272);
      }
      .plan-summary {
        font-variant-numeric: tabular-nums;
      }
      .plan-actions {
        position: sticky;
        inset-block-end: -12px;
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        margin: 0 -12px -12px;
        padding: 12px;
        background: inherit;
      }
      .plan-actions .control {
        min-height: 52px;
        flex: 1 1 90px;
      }
      .plan-actions .primary {
        flex-grow: 2;
      }
      .plan-tiles {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(120px, 1fr));
        gap: 8px;
        margin: 0;
        padding: 0;
        list-style: none;
      }
      .plan-tiles li {
        display: grid;
      }
      .plan-tile {
        display: grid;
        grid-template-columns: auto 1fr;
        grid-template-areas: "icon label" "icon value";
        column-gap: 10px;
        align-items: center;
        min-height: 64px;
        padding: 10px 12px;
        border: 2px solid transparent;
        border-radius: var(--mmp-radius);
        background: var(--mmp-surface);
        font: inherit;
        color: inherit;
        text-align: start;
        cursor: pointer;
        transition: transform 0.12s ease;
      }
      .plan-tile:active:not(:disabled) {
        transform: scale(0.97);
      }
      .plan-tile .icon {
        grid-area: icon;
        color: var(--state-color);
      }
      .plan-tile .stat-value {
        font-size: var(--ha-font-size-l, 18px);
      }
      .plan-tile.changed {
        border-color: var(--state-color);
        background: color-mix(in srgb, var(--state-color) 12%, var(--mmp-surface));
      }
      .controls {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
      }
      .controls:empty {
        display: none;
      }
      .control {
        flex: 1 1 110px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        min-height: 48px;
        padding-inline: 14px;
        border-radius: var(--mmp-radius);
        background: var(--mmp-surface);
        font-weight: 500;
        transition:
          transform 0.12s ease,
          background 0.2s ease;
      }
      .control:hover:not(:disabled) {
        background: var(--mmp-tint);
      }
      .control:active:not(:disabled) {
        transform: scale(0.97);
      }
      .control.primary {
        background: var(--state-color);
        color: var(--text-primary-color, #fff);
        box-shadow: 0 4px 14px color-mix(in srgb, var(--state-color) 40%, transparent);
      }
      .control.danger {
        --state-color: var(--error-color, #db4437);
      }
      .control:disabled {
        opacity: 0.5;
      }
      .control[aria-busy="true"] .icon {
        animation: spin 1s linear infinite;
      }
      @keyframes spin {
        to {
          transform: rotate(360deg);
        }
      }
      .error,
      .warning,
      .sent {
        display: flex;
        align-items: center;
        gap: 6px;
        margin: 0;
        font-size: var(--ha-font-size-s, 12px);
      }
      .error {
        color: var(--error-color, #db4437);
      }
      .warning {
        color: var(--warning-color, #ffa600);
      }
      .sent {
        padding: 10px 12px;
        border-radius: var(--mmp-radius);
        background: color-mix(in srgb, var(--success-color, #43a047) 14%, transparent);
        color: var(--success-color, #43a047);
        font-size: var(--ha-font-size-m, 14px);
        font-weight: 500;
        animation: sent-in 0.35s ease-out;
      }
      .sent .icon {
        animation: trundle-on 1.4s ease-in-out infinite alternate;
      }
      @keyframes sent-in {
        from {
          opacity: 0;
          transform: scale(0.94);
        }
      }
      @keyframes trundle-on {
        to {
          transform: translateX(6px);
        }
      }
      .arming {
        position: relative;
        overflow: hidden;
      }
      .arming::after {
        content: "";
        position: absolute;
        inset: 0;
        background: currentColor;
        opacity: 0.18;
        transform-origin: left;
        animation: arm ${CONFIRM_ARM_MS}ms linear forwards;
      }
      @keyframes arm {
        from {
          transform: scaleX(0);
        }
      }
      .readout {
        display: none;
      }

      dialog {
        width: min(420px, calc(100vw - 32px));
        box-sizing: border-box;
        padding: 20px;
        border: none;
        border-radius: var(--ha-dialog-border-radius, 24px);
        background: var(--card-background-color, #fff);
        color: var(--primary-text-color, #212121);
        box-shadow: 0 12px 40px rgba(0, 0, 0, 0.35);
      }
      dialog[open] {
        animation: rise 0.18s ease-out;
      }
      @keyframes rise {
        from {
          opacity: 0;
          transform: translateY(12px) scale(0.98);
        }
      }
      dialog::backdrop {
        background: rgba(0, 0, 0, 0.45);
        backdrop-filter: blur(2px);
      }
      h3 {
        margin: 0 0 8px;
        font-size: var(--ha-font-size-l, 18px);
      }
      dialog p {
        margin: 0 0 12px;
      }
      .settings {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 8px;
        margin: 0 0 16px;
      }
      .settings div {
        padding: 8px 10px;
        border-radius: var(--ha-border-radius-md, 8px);
        background: var(--mmp-surface);
      }
      .settings dt {
        font-size: var(--ha-font-size-s, 12px);
        color: var(--secondary-text-color, #727272);
      }
      .settings dd {
        margin: 0;
        font-weight: 600;
      }
      .dialog-actions {
        display: flex;
        justify-content: flex-end;
        align-items: center;
        gap: 8px;
      }
      .dialog-actions .control {
        flex: 0 0 auto;
      }
      .text-button {
        min-height: 44px;
        padding-inline: 14px;
        border-radius: var(--mmp-radius);
        color: var(--primary-color, #03a9f4);
        font-weight: 500;
      }

      @container (max-width: 359px) {
        .hero {
          gap: 12px;
          padding: 12px;
        }
        .ring {
          width: 76px;
          height: 76px;
        }
        .ring-value {
          font-size: 20px;
        }
        .body {
          padding: 8px;
          gap: 8px;
        }
      }
      @container (min-width: 720px) {
        .readout {
          display: grid;
          justify-items: end;
          margin-inline-start: auto;
          z-index: 1;
          text-shadow: 0 1px 12px var(--card-background-color, #fff);
        }
        .readout-value {
          font-size: 44px;
          font-weight: 700;
          line-height: 1;
          font-variant-numeric: tabular-nums;
          color: var(--state-color);
        }
        .readout-value small {
          font-size: 18px;
          font-weight: 500;
        }
        .readout-label {
          color: var(--secondary-text-color, #727272);
        }
        .detail.in-readout {
          display: none;
        }
        .battery {
          --battery-color: var(--success-color, #43a047);
          display: flex;
          align-items: center;
          gap: 8px;
          justify-self: stretch;
          min-width: 140px;
          margin: 8px 0 4px;
          text-shadow: none;
        }
        .battery.mid {
          --battery-color: var(--warning-color, #ffa600);
        }
        .battery.low {
          --battery-color: var(--error-color, #db4437);
        }
        .battery-track {
          flex: 1;
          height: 8px;
          border-radius: 4px;
          background: color-mix(in srgb, var(--battery-color) 22%, transparent);
          overflow: hidden;
        }
        .battery-track span {
          display: block;
          height: 100%;
          border-radius: inherit;
          background: var(--battery-color);
          transition:
            width 0.6s ease,
            background-color 0.6s ease;
        }
        .battery-value {
          font-size: var(--ha-font-size-s, 12px);
          font-weight: 600;
          font-variant-numeric: tabular-nums;
          color: var(--battery-color);
        }
        .body {
          grid-template-columns: minmax(0, 1.5fr) minmax(280px, 1fr);
          align-items: stretch;
        }
        .map {
          height: auto;
          min-height: 340px;
        }
        .ring {
          width: 112px;
          height: 112px;
        }
        .ring-value {
          font-size: 30px;
        }
      }
    `,
  ];
}

defineOnce(STATUS_CARD_TYPE, MowerStatusCard);

window.customCards ??= [];
if (!window.customCards.some((card) => card.type === STATUS_CARD_TYPE)) {
  window.customCards.push({
    type: STATUS_CARD_TYPE,
    name: "Mammotion Mower",
    description: "A mower's live status, stats and controls, with a map where tapping an area mows it.",
  });
}
