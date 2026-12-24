import { useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from "react";
import {
  ANTHROPIC_MODELS,
  DEEPSEEK_MODELS,
  OPENAI_MODELS,
  OLLAMA_MODELS_MAX_AGE_MS,
  OPENROUTER_MODELS_MAX_AGE_MS,
  PICKER_GROUP_ROWS,
  PICKER_MAX_ROWS,
} from "../../core/config";
import { modelButtonName } from "../../core/model-display";
import { rankModels } from "../../core/model-rank";
import type { ModelUse } from "../../core/model-rank";
import { makerIconForOllama, newestFirst, parseTags } from "../../core/ollama-models";
import type { OllamaModel } from "../../core/ollama-models";
import { formatPrice, makerIcon, parseModels, searchModels } from "../../core/openrouter-models";
import type { OpenRouterModel } from "../../core/openrouter-models";
import { ANTHROPIC_PRICES } from "../../core/prices/anthropic";
import { DEEPSEEK_PRICES } from "../../core/prices/deepseek";
import { OPENAI_PRICES } from "../../core/prices/openai";
import { OLLAMA_CLOUD_PRICES, ollamaPriceKey } from "../../core/prices/ollama-cloud";
import type { ModelRef } from "../../core/types";
import { keyStatus } from "../../ipc/keys";
import { ollamaModels } from "../../ipc/ollama";
import { openRouterModels } from "../../ipc/openrouter";
import { rememberOpenRouterModels } from "../model-names";
import PixelArt from "../pixels/PixelArt";
import RedrawIcon from "../pixels/RedrawIcon";
import MakerIcon from "../pixels/MakerIcon";
import Popover from "../primitives/Popover";
import { loadModelUsage } from "../prefs";

type Group =
  | "Free"
  | "On this Mac"
  | "Ollama Cloud"
  | "OpenRouter"
  | "Claude, direct"
  | "OpenAI"
  | "DeepSeek";

const GROUPS: Group[] = [
  "Free",
  "On this Mac",
  "Ollama Cloud",
  "OpenRouter",
  "Claude, direct",
  "OpenAI",
  "DeepSeek",
];

interface Row {
  key: string;
  model: ModelRef;
  name: string;
  price: string;
  icon: string | null;
  group: Group;
}

type OptionRow =
  | { kind: "model"; row: Row }
  | { kind: "more"; group: Group; total: number };

interface GroupView {
  models: Row[];
  total: number;
}

interface ModelsCache {
  models: OpenRouterModel[];
  at: number;
}

interface OllamaCache {
  models: OllamaModel[];
  at: number;
}

let cache: ModelsCache | null = null;
let localCache: OllamaCache | null = null;
let cloudCache: OllamaCache | null = null;

/** Tests start from an empty cache; the app never needs this. */
export function clearModelCache(): void {
  cache = null;
  localCache = null;
  cloudCache = null;
  rememberOpenRouterModels(null);
}

const CLAUDE_PRICES: Record<string, { inUsdPerM: number; outUsdPerM: number }> = Object.fromEntries(
  Object.entries(ANTHROPIC_PRICES.models).map(([id, price]) => [
    id,
    {
      inUsdPerM: price.upTo100k.inputMicroUsdPerMTok / 1_000_000,
      outUsdPerM: price.upTo100k.outputMicroUsdPerMTok / 1_000_000,
    },
  ]),
);

function sameModel(left: ModelRef, right: ModelRef | null): boolean {
  return right !== null && left.provider === right.provider && left.id === right.id;
}

function matches(name: string, id: string, query: string): boolean {
  return searchModels([{ name, id }], query).length > 0;
}

function nothingExpanded(): Record<Group, boolean> {
  return {
    Free: false,
    "On this Mac": false,
    "Ollama Cloud": false,
    OpenRouter: false,
    "Claude, direct": false,
    OpenAI: false,
    DeepSeek: false,
  };
}

/** The Ollama Cloud price for a model, or "Not listed". */
function ollamaPrice(name: string): string {
  const key = ollamaPriceKey(name);
  const price = key === null ? undefined : OLLAMA_CLOUD_PRICES.models[key];
  if (price === undefined) return "Not listed";
  return formatPrice(
    price.standard.inputMicroUsdPerMTok / 1_000_000,
    price.standard.outputMicroUsdPerMTok / 1_000_000,
  );
}

export default function ModelPicker({
  value,
  onChoose,
  onNameChange,
  onOpenChange,
  onOpenRouterModels,
  disabled,
  onOpenSettings,
  openRequest,
  triggerLabel,
  triggerClassName,
}: {
  value: ModelRef | null;
  onChoose: (model: ModelRef) => void;
  onNameChange?: (name: string) => void;
  onOpenChange?: (open: boolean) => void;
  onOpenRouterModels?: (models: OpenRouterModel[]) => void;
  disabled?: boolean;
  onOpenSettings: () => void;
  openRequest?: { token: number; onChoose: (model: ModelRef) => void } | null;
  /** A plain trigger label instead of the model chip (Settings → Add model). */
  triggerLabel?: string;
  triggerClassName?: string;
}) {
  const [open, setOpen] = useState(false);
  const pendingChoose = useRef<((model: ModelRef) => void) | null>(null);
  const lastOpenRequest = useRef<number | null>(null);

  function changeOpen(next: boolean): void {
    if (!next) pendingChoose.current = null;
    setOpen(next);
    onOpenChange?.(next);
  }

  useEffect(() => {
    if (!openRequest || openRequest.token === lastOpenRequest.current) return;
    lastOpenRequest.current = openRequest.token;
    pendingChoose.current = openRequest.onChoose;
    setOpen(true);
    onOpenChange?.(true);
  }, [openRequest]);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(-1);
  const [usage, setUsage] = useState<ModelUse[]>(() => loadModelUsage());
  const [now, setNow] = useState(() => new Date().toISOString());
  const [expanded, setExpanded] = useState<Record<Group, boolean>>(nothingExpanded);
  const [models, setModels] = useState<OpenRouterModel[] | null>(
    () => (cache === null ? null : cache.models),
  );
  const [loading, setLoading] = useState(cache === null);
  const [failed, setFailed] = useState(false);
  const [local, setLocal] = useState<OllamaModel[] | null>(
    () => (localCache === null ? null : localCache.models),
  );
  const [localLoading, setLocalLoading] = useState(localCache === null);
  const [localFailed, setLocalFailed] = useState(false);
  const [cloud, setCloud] = useState<OllamaModel[] | null>(
    () => (cloudCache === null ? null : cloudCache.models),
  );
  const [cloudLoading, setCloudLoading] = useState(false);
  const [cloudFailed, setCloudFailed] = useState(false);
  const [hasAnthropic, setHasAnthropic] = useState(false);
  const [hasOpenAI, setHasOpenAI] = useState(false);
  const [hasDeepSeek, setHasDeepSeek] = useState(false);
  const [hasOpenRouter, setHasOpenRouter] = useState(false);
  const [hasOllamaCloud, setHasOllamaCloud] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const anchor = useRef<HTMLSpanElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const localBusy = useRef(false);
  const cloudBusy = useRef(false);

  async function load(): Promise<void> {
    if (cache !== null && Date.now() - cache.at < OPENROUTER_MODELS_MAX_AGE_MS) {
      setModels(cache.models);
      setLoading(false);
      setFailed(false);
      return;
    }
    setLoading(true);
    setFailed(false);
    try {
      const parsed = parseModels(await openRouterModels());
      cache = { models: parsed, at: Date.now() };
      setModels(parsed);
      setLoading(false);
    } catch {
      setLoading(false);
      setFailed(true);
    }
  }

  async function loadLocal(force = false): Promise<void> {
    const fresh =
      localCache !== null && Date.now() - localCache.at < OLLAMA_MODELS_MAX_AGE_MS.local;
    if (!force && fresh) {
      setLocal(localCache?.models ?? null);
      setLocalLoading(false);
      setLocalFailed(false);
      return;
    }
    if (localBusy.current) return;
    localBusy.current = true;
    setLocalLoading(true);
    setLocalFailed(false);
    try {
      const parsed = parseTags(await ollamaModels("local", { fresh: force }));
      localCache = { models: parsed, at: Date.now() };
      setLocal(parsed);
      setLocalLoading(false);
      setLocalFailed(false);
    } catch {
      setLocalLoading(false);
      setLocalFailed(true);
    } finally {
      localBusy.current = false;
    }
  }

  async function loadCloud(force = false): Promise<void> {
    const fresh =
      cloudCache !== null && Date.now() - cloudCache.at < OLLAMA_MODELS_MAX_AGE_MS.cloud;
    if (!force && fresh) {
      setCloud(cloudCache?.models ?? null);
      setCloudLoading(false);
      setCloudFailed(false);
      return;
    }
    if (cloudBusy.current) return;
    cloudBusy.current = true;
    setCloudLoading(true);
    setCloudFailed(false);
    try {
      const parsed = parseTags(await ollamaModels("cloud", { fresh: force }));
      cloudCache = { models: parsed, at: Date.now() };
      setCloud(parsed);
      setCloudLoading(false);
      setCloudFailed(false);
    } catch {
      setCloudLoading(false);
      setCloudFailed(true);
    } finally {
      cloudBusy.current = false;
    }
  }

  async function readKeys(): Promise<boolean> {
    const [anthropic, openai, deepseek, openrouter, ollamaCloud] = await Promise.all([
      Promise.resolve(keyStatus("anthropic")).catch(() => false),
      Promise.resolve(keyStatus("openai")).catch(() => false),
      Promise.resolve(keyStatus("deepseek")).catch(() => false),
      Promise.resolve(keyStatus("openrouter")).catch(() => false),
      Promise.resolve(keyStatus("ollama-cloud")).catch(() => false),
    ]);
    setHasAnthropic(anthropic);
    setHasOpenAI(openai);
    setHasDeepSeek(deepseek);
    setHasOpenRouter(openrouter);
    setHasOllamaCloud(ollamaCloud);
    if (!ollamaCloud) {
      setCloud(null);
      setCloudLoading(false);
      setCloudFailed(false);
    }
    return ollamaCloud;
  }

  useEffect(() => {
    void load();
    void loadLocal();
    void (async () => {
      if (await readKeys()) await loadCloud();
    })();
  }, []);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActive(-1);
    setExpanded(nothingExpanded());
    setUsage(loadModelUsage());
    setNow(new Date().toISOString());
    void load();
    void loadLocal();
    void (async () => {
      if (await readKeys()) await loadCloud();
    })();
    queueMicrotask(() => search.current?.focus());
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function outside(event: PointerEvent): void {
      const target = event.target as Node;
      if (anchor.current?.contains(target) || popup.current?.contains(target)) return;
      changeOpen(false);
    }
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  const openRows = useMemo(() => {
    if (models === null) return [];
    return searchModels(models, query).slice(0, PICKER_MAX_ROWS);
  }, [models, query]);
  const truncated = models !== null && searchModels(models, query).length > openRows.length;

  const localRows = useMemo(
    () => (local === null ? [] : searchModels(newestFirst(local), query)),
    [local, query],
  );
  const cloudRows = useMemo(
    () => (cloud === null ? [] : searchModels(cloud, query)),
    [cloud, query],
  );

  const rows: Row[] = useMemo(() => {
    const list: Row[] = [];
    for (const model of localRows) {
      list.push({
        key: `ollama:${model.name}`,
        model: { provider: "ollama", id: model.name },
        name: model.name,
        price: model.remote ? ollamaPrice(model.name) : "Free",
        icon: makerIconForOllama(model.name),
        group: "On this Mac",
      });
    }
    for (const model of cloudRows) {
      list.push({
        key: `ollama-cloud:${model.name}`,
        model: { provider: "ollama-cloud", id: model.name },
        name: model.name,
        price: ollamaPrice(model.name),
        icon: makerIconForOllama(model.name),
        group: "Ollama Cloud",
      });
    }
    for (const model of openRows) {
      list.push({
        key: `openrouter:${model.id}`,
        model: { provider: "openrouter", id: model.id },
        name: model.name,
        price: formatPrice(model.inUsdPerM, model.outUsdPerM),
        icon: makerIcon(model.id),
        group: "OpenRouter",
      });
    }
    if (hasAnthropic) {
      for (const model of ANTHROPIC_MODELS) {
        const price = CLAUDE_PRICES[model.id];
        if (!matches(model.label, model.id, query)) continue;
        list.push({
          key: `anthropic:${model.id}`,
          model: { provider: "anthropic", id: model.id },
          name: model.label,
          price: price === undefined ? "" : formatPrice(price.inUsdPerM, price.outUsdPerM),
          icon: "anthropic",
          group: "Claude, direct",
        });
      }
    }
    if (hasOpenAI) {
      for (const model of OPENAI_MODELS) {
        if (!matches(model.label, model.id, query)) continue;
        const price = OPENAI_PRICES.models[model.id];
        list.push({
          key: `openai:${model.id}`,
          model: { provider: "openai", id: model.id },
          name: model.label,
          price:
            price === undefined
              ? ""
              : `$${(price.inputMicroUsdPerMTok / 1_000_000).toFixed(2)} / $${(
                  price.outputMicroUsdPerMTok / 1_000_000
                ).toFixed(2)}`,
          icon: "openai",
          group: "OpenAI",
        });
      }
    }
    if (hasDeepSeek) {
      for (const model of DEEPSEEK_MODELS) {
        if (!matches(model.label, model.id, query)) continue;
        const price = DEEPSEEK_PRICES.models[model.id]?.peak;
        list.push({
          key: `deepseek:${model.id}`,
          model: { provider: "deepseek", id: model.id },
          name: model.label,
          price:
            price === undefined
              ? ""
              : formatPrice(
                  price.cacheMissMicroUsdPerMTok / 1_000_000,
                  price.outputMicroUsdPerMTok / 1_000_000,
                ),
          icon: "deepseek",
          group: "DeepSeek",
        });
      }
    }
    return list;
  }, [hasAnthropic, hasOpenAI, hasDeepSeek, localRows, cloudRows, openRows, query]);

  const views = useMemo(() => {
    const result = {} as Record<Group, GroupView>;
    for (const group of GROUPS) {
      const base = rows.filter(
        (row) => row.group === group && (group !== "OpenRouter" || hasOpenRouter),
      );
      const ranked = rankModels(
        base.map((row) => ({
          row,
          provider: row.model.provider,
          id: row.model.id,
          name: row.name,
        })),
        usage,
        now,
      ).map((entry) => entry.row);
      if (expanded[group]) {
        result[group] = { models: ranked, total: ranked.length };
        continue;
      }
      const shown = ranked.slice(0, PICKER_GROUP_ROWS);
      // The chat's own model always shows, even when your ranking pushes it down.
      const current = ranked.find((row) => sameModel(row.model, value));
      if (current !== undefined && !shown.includes(current)) shown.push(current);
      result[group] = { models: shown, total: ranked.length };
    }
    return result;
  }, [rows, hasOpenRouter, usage, now, expanded, value]);

  const { optionRows, indexOf, moreIndex } = useMemo(() => {
    const list: OptionRow[] = [];
    const modelIndexes = new Map<Row, number>();
    const moreIndexes = new Map<Group, number>();
    for (const group of GROUPS) {
      for (const row of views[group].models) {
        modelIndexes.set(row, list.length);
        list.push({ kind: "model", row });
      }
      if (!expanded[group] && views[group].total > PICKER_GROUP_ROWS) {
        moreIndexes.set(group, list.length);
        list.push({ kind: "more", group, total: views[group].total });
      }
    }
    return { optionRows: list, indexOf: modelIndexes, moreIndex: moreIndexes };
  }, [views, expanded]);

  const noMatches = query.trim().length > 0 && optionRows.length === 0;

  const buttonName = modelButtonName(value, models);
  const buttonIcon =
    value === null
      ? null
      : value.provider === "openrouter"
        ? makerIcon(value.id)
        : value.provider === "openai"
          ? "openai"
          : value.provider === "deepseek"
            ? "deepseek"
          : value.provider === "ollama"
            ? "provider-local-16"
            : value.provider === "ollama-cloud"
              ? "provider-cloud-16"
              : value.provider === "anthropic"
                ? "anthropic"
                : null;

  useEffect(() => {
    onNameChange?.(buttonName);
  }, [buttonName, onNameChange]);

  useEffect(() => {
    if (models !== null) {
      rememberOpenRouterModels(models);
      onOpenRouterModels?.(models);
    }
  }, [models, onOpenRouterModels]);

  function choose(row: Row): void {
    const pending = pendingChoose.current;
    pendingChoose.current = null;
    changeOpen(false);
    if (pending) pending(row.model);
    else onChoose(row.model);
  }

  function expand(group: Group): void {
    setExpanded((current) => ({ ...current, [group]: true }));
  }

  function onSearchKey(event: ReactKeyboardEvent<HTMLInputElement>): void {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((index) => Math.min(optionRows.length - 1, index + 1));
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((index) => Math.max(0, index - 1));
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      const option = optionRows[active];
      if (!option) return;
      if (option.kind === "model") choose(option.row);
      else expand(option.group);
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      changeOpen(false);
      button.current?.focus();
    }
  }

  function option(row: Row) {
    const index = indexOf.get(row) ?? -1;
    const selected = sameModel(row.model, value);
    return (
      <div
        key={row.key}
        id={`model-option-${index}`}
        className={index === active ? "t-picker-opt is-active" : "t-picker-opt"}
        role="option"
        aria-selected={selected}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => choose(row)}
      >
        <span className="t-picker-check">{selected ? "✓" : ""}</span>
        {row.model.provider === "demo" ? (
          <PixelArt sprite="providerDemo" scale={1} />
        ) : (
          <MakerIcon icon={row.icon} />
        )}
        <span className="t-picker-name">{row.name}</span>
        <span className="t-picker-price">{row.price}</span>
      </div>
    );
  }

  function more(group: Group, total: number) {
    const index = moreIndex.get(group) ?? -1;
    return (
      <div
        key={`more:${group}`}
        id={`model-option-${index}`}
        className={index === active ? "t-picker-opt t-picker-more is-active" : "t-picker-opt t-picker-more"}
        role="option"
        aria-selected={false}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => expand(group)}
      >
        <span className="t-picker-check" />
        <span className="t-picker-name">Show all {total}</span>
      </div>
    );
  }

  function groupBlock(
    group: Group,
    label: string,
    small: string | null,
    note: ReactNode | null,
  ) {
    return (
      <div className="t-picker-group" role="group" aria-label={group}>
        <div className="t-picker-label">
          {label}
          {small === null ? null : <small>{small}</small>}
        </div>
        {note ?? (
          <>
            {views[group].models.map(option)}
            {expanded[group] ? null : views[group].total > PICKER_GROUP_ROWS ? (
              more(group, views[group].total)
            ) : null}
            {group === "OpenRouter" && truncated ? (
              <div className="t-picker-empty">Keep typing to narrow the list</div>
            ) : null}
          </>
        )}
      </div>
    );
  }

  const trigger = (
    <button
      ref={button}
      type="button"
      className={triggerLabel === undefined ? "t-model" : (triggerClassName ?? "t-btn t-btn--quiet")}
      aria-haspopup="dialog"
      aria-expanded={open}
      title={triggerLabel === undefined ? buttonName : undefined}
      disabled={disabled}
      onMouseDown={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        if (event.key === "ArrowDown" || event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          changeOpen(true);
        }
      }}
    >
      {triggerLabel !== undefined ? (
        triggerLabel
      ) : (
        <>
          {value === null ? null : value.provider === "demo" ? (
            <PixelArt sprite="providerDemo" scale={1} />
          ) : (
            <MakerIcon icon={buttonIcon} />
          )}
          <span className="t-model-name">{buttonName} ▾</span>
          <span className="t-model-short" aria-hidden="true">
            <span>{buttonName.replace(/^Claude /, "")}</span> ▾
          </span>
        </>
      )}
    </button>
  );

  return (
    <span className="t-picker-anchor" ref={anchor}>
      <Popover
        open={open}
        onOpenChange={changeOpen}
        trigger={trigger}
        popupRef={popup}
        className="t-picker t-popover"
        ariaLabel="Choose a model"
        side="top"
        align="start"
        sideOffset={8}
      >
          <div className="t-picker-search">
            <RedrawIcon icon="search-16" />
            <input
              ref={search}
              className="t-picker-input"
              role="combobox"
              aria-expanded="true"
              aria-controls="model-picker-list"
              aria-label="Search models"
              placeholder="Search models"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setActive(-1);
              }}
              onKeyDown={onSearchKey}
              {...(active >= 0 ? { "aria-activedescendant": `model-option-${active}` } : {})}
            />
          </div>
          <div className="t-picker-list" id="model-picker-list" role="listbox">
            {noMatches ? (
              <div className="t-picker-empty">No models match</div>
            ) : (
              <>
                {views.Free.total > 0 ? groupBlock("Free", "Free", null, null) : null}
                {groupBlock(
                  "On this Mac",
                  "On this Mac",
                  "Ollama · free, private",
                  localLoading && local === null ? (
                    <div className="t-picker-empty">Looking for Ollama…</div>
                  ) : localFailed ? (
                    <div className="t-picker-note">
                      Start Ollama on this Mac to use models that run here, free and private.
                      <br />
                      <button
                        type="button"
                        className="t-btn t-btn--quiet"
                        aria-label="Try loading Ollama models again"
                        onClick={() => void loadLocal(true)}
                      >
                        Try again
                      </button>
                    </div>
                  ) : local !== null && local.length === 0 ? (
                    <div className="t-picker-note">
                      Ollama is running but has no models yet. Pull one with{" "}
                      <code>ollama pull llama3.3</code>.
                    </div>
                  ) : null,
                )}
                {groupBlock(
                  "Ollama Cloud",
                  "Ollama Cloud",
                  "per 1M tokens, in / out",
                  !hasOllamaCloud ? (
                    <div className="t-picker-note">
                      Add an Ollama Cloud key in Settings to use Ollama's big open models.
                      <br />
                      <button
                        type="button"
                        className="t-btn t-btn--primary"
                        onClick={() => {
                          changeOpen(false);
                          onOpenSettings();
                        }}
                      >
                        Open Settings
                      </button>
                    </div>
                  ) : cloudLoading && cloud === null ? (
                    <div className="t-picker-empty">Loading models…</div>
                  ) : cloudFailed ? (
                    <div className="t-picker-note">
                      Couldn't load Ollama Cloud's models.
                      <br />
                      <button
                        type="button"
                        className="t-btn t-btn--quiet"
                        aria-label="Try loading Ollama Cloud models again"
                        onClick={() => void loadCloud(true)}
                      >
                        Try again
                      </button>
                    </div>
                  ) : null,
                )}
                {groupBlock(
                  "OpenRouter",
                  "OpenRouter",
                  "per 1M tokens, in / out",
                  !hasOpenRouter ? (
                    <div className="t-picker-note">
                      Sign in to OpenRouter to use hundreds of models with one account.
                      <br />
                      <button
                        type="button"
                        className="t-btn t-btn--primary"
                        onClick={() => {
                          changeOpen(false);
                          onOpenSettings();
                        }}
                      >
                        Sign in with OpenRouter
                      </button>
                    </div>
                  ) : loading ? (
                    <div className="t-picker-empty">Loading models…</div>
                  ) : failed ? (
                    <div className="t-picker-note">
                      Couldn't load OpenRouter's models.
                      <br />
                      <button
                        type="button"
                        className="t-btn t-btn--quiet"
                        aria-label="Try loading OpenRouter models again"
                        onClick={() => void load()}
                      >
                        Try again
                      </button>
                    </div>
                  ) : null,
                )}
                {views["Claude, direct"].total > 0
                  ? groupBlock("Claude, direct", "Claude, direct", null, null)
                  : null}
                {views.OpenAI.total > 0
                  ? groupBlock("OpenAI", "OpenAI", "per 1M tokens, in / out", null)
                  : null}
                {groupBlock(
                  "DeepSeek",
                  "DeepSeek",
                  "per 1M tokens, in / out",
                  !hasDeepSeek ? (
                    <div className="t-picker-note">
                      Add a key in Settings
                      <br />
                      <button
                        type="button"
                        className="t-btn t-btn--primary"
                        onClick={() => {
                          changeOpen(false);
                          onOpenSettings();
                        }}
                      >
                        Open Settings
                      </button>
                    </div>
                  ) : null,
                )}
              </>
            )}
          </div>
      </Popover>
    </span>
  );
}
