import ModelPicker from "./model-picker/ModelPicker";
import type { ModelRef } from "../core/types";
import { useEffect, useRef, useState } from "react";
import {
  ANTHROPIC_MODELS,
  APP_VERSION,
  DEEPSEEK_MODELS,
  OPENAI_MODELS,
  OPENROUTER_SIGN_IN_TIMEOUT_MS,
  SETUP_OLLAMA_PROBE_MS,
  SETUP_START_MODELS,
} from "../core/config";
import { describeKeyRejection, signInErrorText } from "../core/errors";
import { addFact, foldFact, normalizeFact, parseMemory } from "../core/memory";
import { newestFirst, parseTags } from "../core/ollama-models";
import { parseModels } from "../core/openrouter-models";
import { firstProfile, serializeProfiles, shortPath } from "../core/profiles";
import { deleteKey, saveKey } from "../ipc/keys";
import {
  libraryRoot,
  memoryRead,
  memoryWrite,
  profilePickFolder,
  profilesWrite,
} from "../ipc/library";
import { ollamaModels, openOllamaDownload } from "../ipc/ollama";
import { cancelOpenRouterSignIn, openRouterModels, openRouterSignIn } from "../ipc/openrouter";
import { setupCheckFolder, setupPrepareFolder } from "../ipc/setup";
import { MARK_16 } from "./Logo";

type Step = 1 | 2;
type OllamaProbe = "checking" | "found" | "missing";
type SignInState = "signed-out" | "waiting" | "connected";
type KeyProvider = "anthropic" | "openai" | "deepseek";

function SetupKeyRow({
  provider,
  label,
  saved,
  help,
  onSaved,
}: {
  provider: KeyProvider;
  label: string;
  saved: boolean;
  help?: string;
  onSaved: (saved: boolean) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function save(): Promise<void> {
    const value = input.current?.value ?? "";
    // Clear the field before the call so the key never waits in a state or ref.
    if (input.current) input.current.value = "";
    if (value.trim().length === 0) return;
    setError(null);
    setSaving(true);
    try {
      await saveKey(provider, value);
      onSaved(true);
    } catch (caught: unknown) {
      setError(describeKeyRejection(caught));
    } finally {
      setSaving(false);
    }
  }

  async function remove(): Promise<void> {
    setError(null);
    try {
      await deleteKey(provider);
      onSaved(false);
    } catch (caught: unknown) {
      setError(describeKeyRejection(caught));
    }
  }

  return (
    <div className="rd-ob-key rd-keyrow">
      <span className="label">{label}</span>
      {saved ? (
        <span className="rd-ob-found">Saved</span>
      ) : (
        <input
          ref={input}
          className="t-field"
          aria-label={`${label} API key`}
          type="password"
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          placeholder="Paste key here"
        />
      )}
      <div className="rd-keyrow-acts">
        {saved ? (
          <button type="button" className="t-btn t-btn--quiet" onClick={() => void remove()}>
            Remove
          </button>
        ) : (
          <button
            type="button"
            className="t-btn"
            disabled={saving}
            onClick={() => void save()}
          >
            Save
          </button>
        )}
      </div>
      {help && !saved ? <p className="rd-keyrow-note">{help}</p> : null}
      {error ? <p className="rd-keyrow-note error-text">{error}</p> : null}
    </div>
  );
}

/** First launch: where the library lives, then one model connection. */
export default function Setup({
  saveProfiles = true,
  onComplete,
}: {
  saveProfiles?: boolean;
  onComplete: (startModel: ModelRef | null) => void;
}) {
  const [step, setStep] = useState<Step>(1);
  const [root, setRoot] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [nameFailed, setNameFailed] = useState(false);
  const [folderError, setFolderError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [libraryInfo, setLibraryInfo] = useState<{ existing: boolean; chats: number } | null>(
    null,
  );
  const [signIn, setSignIn] = useState<SignInState>("signed-out");
  const [signInError, setSignInError] = useState<string | null>(null);
  const [ollama, setOllama] = useState<OllamaProbe>("checking");
  const [ollamaCount, setOllamaCount] = useState(0);
  const [ollamaUsed, setOllamaUsed] = useState(false);
  const [savedKeys, setSavedKeys] = useState<Record<KeyProvider, boolean>>({
    anthropic: false,
    openai: false,
    deepseek: false,
  });
  const [newestLocal, setNewestLocal] = useState<string | null>(null);
  const [pickedModel, setPickedModel] = useState<ModelRef | null>(null);
  const [openRouterDefault, setOpenRouterDefault] = useState<ModelRef | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    void libraryRoot()
      .then((value) => {
        if (mounted.current) setRoot((current) => current ?? value);
      })
      .catch(() => {
        // The label keeps the default path; choosing one resolves it again.
      });
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (root === null) return;
    let cancelled = false;
    void setupCheckFolder(root).then(
      (result) => {
        if (!cancelled && mounted.current) setLibraryInfo(result);
      },
      () => {
        if (!cancelled && mounted.current) setLibraryInfo(null);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [root]);

  async function resolveRoot(): Promise<string> {
    if (root !== null) return root;
    try {
      const value = await libraryRoot();
      setRoot((current) => current ?? value);
      return value;
    } catch {
      return "~/Documents/Grapple";
    }
  }

  async function chooseFolder(): Promise<void> {
    setFolderError(null);
    try {
      const suggested = root ?? "~/Documents/Grapple";
      const picked = await profilePickFolder(suggested);
      if (picked !== null) {
        setRoot(picked);
        setLibraryInfo(null);
      }
    } catch {
      setFolderError("Grapple can't open the folder picker. Try again.");
    }
  }

  async function useFolder(): Promise<void> {
    setFolderError(null);
    setBusy(true);
    try {
      const chosen = await resolveRoot();
      await setupPrepareFolder(chosen);
      if (saveProfiles) {
        await profilesWrite(serializeProfiles(firstProfile(chosen)));
      }
      let memoryFailed = false;
      const cleaned = name.trim().replace(/\s+/g, " ");
      if (cleaned.length > 0) {
        try {
          const checked = normalizeFact(`My name is ${cleaned}.`);
          if (!checked.ok) throw new Error(checked.error);
          const fact = checked.text;
          const existing = await memoryRead();
          const alreadySaved = parseMemory(existing).facts.some(
            (entry) => foldFact(entry.text) === foldFact(fact),
          );
          if (!alreadySaved) await memoryWrite(addFact(existing, fact));
        } catch {
          memoryFailed = true;
        }
      }
      if (mounted.current) {
        setNameFailed(memoryFailed);
        setStep(2);
      }
    } catch {
      if (mounted.current) {
        setFolderError("Grapple can't write to this folder. Choose another.");
      }
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  async function probeOllama(): Promise<void> {
    setOllama("checking");
    let timer: number | undefined;
    try {
      const timeout = new Promise<never>((_resolve, reject) => {
        timer = window.setTimeout(() => reject(new Error("timeout")), SETUP_OLLAMA_PROBE_MS);
      });
      const text = await Promise.race([ollamaModels("local", { fresh: true }), timeout]);
      if (typeof text !== "string") throw new Error("no probe");
      const models = parseTags(text);
      if (!mounted.current) return;
      setOllamaCount(models.length);
      const newest = newestFirst(
        models.filter((model) => !model.remote && !/embed/i.test(model.id)),
      )[0];
      setNewestLocal(newest?.id ?? null);
      setOllama("found");
    } catch {
      if (mounted.current) {
        setNewestLocal(null);
        setOllama("missing");
      }
    } finally {
      if (timer !== undefined) window.clearTimeout(timer);
    }
  }

  useEffect(() => {
    if (step !== 2) return;
    void probeOllama();
  }, [step]);

  async function startSignIn(): Promise<void> {
    setSignInError(null);
    setSignIn("waiting");
    try {
      await openRouterSignIn(OPENROUTER_SIGN_IN_TIMEOUT_MS);
      if (mounted.current) setSignIn("connected");
    } catch (caught: unknown) {
      if (!mounted.current) return;
      setSignIn("signed-out");
      setSignInError(signInErrorText(caught));
    }
  }

  async function cancelSignIn(): Promise<void> {
    try {
      await cancelOpenRouterSignIn();
    } catch {
      // The wait already ended.
    }
    if (mounted.current) setSignIn("signed-out");
  }

  useEffect(() => {
    if (signIn !== "connected") {
      setOpenRouterDefault(null);
      return;
    }
    let cancelled = false;
    const id = SETUP_START_MODELS.openrouter;
    void (async () => {
      try {
        const text = await Promise.resolve(openRouterModels());
        if (cancelled) return;
        const models = typeof text === "string" ? parseModels(text) : [];
        setOpenRouterDefault(
          models.some((model) => model.id === id)
            ? { provider: "openrouter", id }
            : null,
        );
      } catch {
        if (!cancelled) setOpenRouterDefault(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [signIn]);

  const connected =
    signIn === "connected" ||
    ollamaUsed ||
    savedKeys.anthropic ||
    savedKeys.openai ||
    savedKeys.deepseek;

  const defaultModel: ModelRef | null = (() => {
    if (savedKeys.anthropic) {
      const id = SETUP_START_MODELS.anthropic;
      return ANTHROPIC_MODELS.some((model) => model.id === id)
        ? { provider: "anthropic", id }
        : null;
    }
    if (signIn === "connected") return openRouterDefault;
    if (savedKeys.openai) {
      const id = SETUP_START_MODELS.openai;
      return OPENAI_MODELS.some((model) => model.id === id)
        ? { provider: "openai", id }
        : null;
    }
    if (savedKeys.deepseek) {
      const id = SETUP_START_MODELS.deepseek;
      return DEEPSEEK_MODELS.some((model) => model.id === id)
        ? { provider: "deepseek", id }
        : null;
    }
    if (ollamaUsed && newestLocal !== null) {
      return { provider: "ollama", id: newestLocal };
    }
    return null;
  })();
  const startModel: ModelRef | null = pickedModel ?? defaultModel;

  return (
    <div className="rd-ob">
      <div className="rd-ob-top">
        <svg
          width={32}
          height={24}
          viewBox="0 3 16 12"
          shapeRendering="crispEdges"
          aria-hidden="true"
          focusable="false"
        >
          {MARK_16}
        </svg>
        <span>Grapple</span>
        <nav className="rd-ob-steps" aria-label="Setup">
          <span
            className="rd-ob-step"
            aria-current={step === 1 ? "step" : undefined}
            data-done={step === 2 ? "true" : undefined}
          >
            Folder
          </span>
          <span
            className="rd-ob-step"
            aria-current={step === 2 ? "step" : undefined}
            data-done={undefined}
          >
            Model
          </span>
        </nav>
      </div>

      {step === 1 ? (
        <main className="rd-ob-main">
          <section className="rd-ob-card">
            <h1 className="rd-ob-h">Where should Grapple keep your work?</h1>
            <p className="rd-ob-p">
              Every chat, note and file Grapple makes is a plain file in this folder. You own
              them, and they open in any editor.
            </p>
            <div className="rd-ob-path">
              <code>{root === null ? "~/Documents/Grapple" : shortPath(root)}</code>
              <button type="button" className="t-btn" onClick={() => void chooseFolder()}>
                Choose…
              </button>
            </div>
            {libraryInfo?.existing === true ? (
              <p className="rd-ob-note">
                {`Grapple found ${libraryInfo.chats} chats here and will use them.`}
              </p>
            ) : (
              <p className="rd-ob-note">You can move it later in Settings.</p>
            )}
            <div className="rd-ob-name">
              <label htmlFor="ob-name">What should models call you?</label>
              <input
                id="ob-name"
                className="t-field"
                type="text"
                autoComplete="given-name"
                autoCorrect="off"
                spellCheck={false}
                placeholder="Your name"
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
              <p className="rd-ob-note">
                {"Saved as your first memory and sent to every model. Change or remove it in the Memory tab."}
              </p>
            </div>
            {folderError !== null ? (
              <p className="error-text" role="alert">
                {folderError}
              </p>
            ) : null}
            <div className="rd-ob-acts">
              <button
                type="button"
                className="t-btn t-btn--primary"
                disabled={busy}
                onClick={() => void useFolder()}
              >
                Use this folder
              </button>
            </div>
          </section>
        </main>
      ) : (
        <main className="rd-ob-main">
          <section className="rd-ob-card">
            <h1 className="rd-ob-h">Connect a model</h1>
            <p className="rd-ob-p">
              Pick one now and add more any time. Grapple keeps keys in your Mac's keychain and
              shows every call on its receipt.
            </p>
            {nameFailed ? (
              <p className="rd-ob-note">
                {"Grapple couldn't save your name. Add it in the Memory tab."}
              </p>
            ) : null}
            <div className="rd-ob-pair">
              <div className="rd-ob-opt">
                <h3>OpenRouter</h3>
                <span className="rd-rec">Recommended</span>
                <p>One account for Claude, DeepSeek, GPT and hundreds more. You pay OpenRouter per message.</p>
                {signIn === "connected" ? (
                  <span className="rd-ob-found">Connected</span>
                ) : signIn === "waiting" ? (
                  <div className="rd-ob-opt-acts">
                    <button type="button" className="t-btn t-btn--primary" disabled>
                      Waiting for OpenRouter…
                    </button>
                    <button
                      type="button"
                      className="t-btn t-btn--quiet"
                      onClick={() => void cancelSignIn()}
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="t-btn t-btn--primary"
                    onClick={() => void startSignIn()}
                  >
                    Sign in with OpenRouter
                  </button>
                )}
                {signInError !== null ? (
                  <p className="error-text" role="alert">
                    {signInError}
                  </p>
                ) : null}
              </div>
              <div className="rd-ob-opt">
                <h3>Ollama</h3>
                {ollama === "found" ? (
                  <span className="rd-ob-found">{`Found on this Mac, ${ollamaCount} models`}</span>
                ) : ollama === "missing" ? (
                  <span className="rd-ob-missing">Not running on this Mac</span>
                ) : null}
                <p>Models that run on your Mac for free, plus Ollama Cloud.</p>
                {ollama === "found" ? (
                  ollamaUsed ? (
                    <span className="rd-ob-found">Connected</span>
                  ) : (
                    <button
                      type="button"
                      className="t-btn"
                      onClick={() => setOllamaUsed(true)}
                    >
                      Use Ollama
                    </button>
                  )
                ) : ollama === "missing" ? (
                  <div className="rd-ob-opt-acts">
                    <button
                      type="button"
                      className="t-btn"
                      onClick={() => void openOllamaDownload().catch(() => {})}
                    >
                      Get Ollama
                    </button>
                    <button
                      type="button"
                      className="t-btn t-btn--quiet"
                      onClick={() => void probeOllama()}
                    >
                      Check again
                    </button>
                  </div>
                ) : null}
              </div>
            </div>
            <details className="rd-ob-more">
              <summary>Other providers</summary>
              <SetupKeyRow
                provider="anthropic"
                label="Claude"
                saved={savedKeys.anthropic}
                help="Get a key at platform.claude.com"
                onSaved={(saved) => setSavedKeys((current) => ({ ...current, anthropic: saved }))}
              />
              <SetupKeyRow
                provider="openai"
                label="OpenAI"
                saved={savedKeys.openai}
                help="Get a key at platform.openai.com/api-keys. It's billed separately from a ChatGPT plan."
                onSaved={(saved) => setSavedKeys((current) => ({ ...current, openai: saved }))}
              />
              <SetupKeyRow
                provider="deepseek"
                label="DeepSeek"
                saved={savedKeys.deepseek}
                help="Get a key at platform.deepseek.com/api_keys"
                onSaved={(saved) => setSavedKeys((current) => ({ ...current, deepseek: saved }))}
              />
            </details>
            <div className="rd-ob-acts">
              <button
                type="button"
                className="t-btn t-btn--quiet"
                onClick={() => setStep(1)}
              >
                Back
              </button>
              {connected ? (
                <span className="rd-ob-start" title="You can change it in any chat">
                  You'll start with
                  <ModelPicker value={startModel} onChoose={setPickedModel} onOpenSettings={() => {}} />
                </span>
              ) : null}
              {connected ? (
                <button
                  type="button"
                  className="t-btn t-btn--primary rd-ob-skip"
                  onClick={() => {
                    onComplete(startModel);
                  }}
                >
                  Start
                </button>
              ) : (
                <button
                  type="button"
                  className="t-btn t-btn--quiet rd-ob-skip"
                  onClick={() => onComplete(null)}
                >
                  Skip for now
                </button>
              )}
            </div>
          </section>
        </main>
      )}
      <div className="rd-ob-foot">{`Grapple ${APP_VERSION}`}</div>
    </div>
  );
}
