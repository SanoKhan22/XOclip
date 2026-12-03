"use client";

import { Check, Search } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { request as requestHosted, StagingError } from "@/features/staging/staging-client";
import { request } from "./local-settings-request";

type RecordedAIStatus = { ready: boolean; provider: string; models: string[]; tested_model: string | null };
const recordedAI = "/v1/ops/recorded-ai";
const latency = (ms: number) => ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;

export function HostedAiSettings({ token }: { token: string }) {
  const [config, setConfig] = useState<RecordedAIStatus>();
  const [loadError, setLoadError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<{ text: string; error?: boolean }>();
  const testRequest = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    requestHosted<RecordedAIStatus>(recordedAI, token, { signal: controller.signal }).then(
      (value) => { if (!controller.signal.aborted) setConfig(value); },
      (error) => {
        if (!controller.signal.aborted) setLoadError(error instanceof StagingError && error.status === 403
          ? "An XOclip operator manages the AI provider." : "Couldn’t load the recorded AI configuration.");
      },
    );
    return () => { controller.abort(); testRequest.current?.abort(); };
  }, [attempt, token]);

  async function testConnection() {
    if (testing) return;
    const controller = new AbortController();
    testRequest.current = controller;
    setTesting(true);
    setResult(undefined);
    try {
      const tested = await requestHosted<RecordedAIStatus>(recordedAI + "/test", token,
        { method: "POST", signal: controller.signal });
      if (!controller.signal.aborted) setResult({ text: `${tested.tested_model} answered.` });
    } catch (error) {
      if (!controller.signal.aborted) setResult({
        text: error instanceof StagingError ? error.message : "Couldn’t test the connection. Try again.",
        error: true,
      });
    } finally {
      if (!controller.signal.aborted) { setTesting(false); testRequest.current = null; }
    }
  }

  return <section className="settings-panel">
    <h2>AI</h2>
    <p>Check the provider used to find moments in recorded videos.</p>
    {loadError ? <>
      <p className="mt-4" role="alert">{loadError}</p>
      <Button variant="secondary" className="mt-3" type="button" onClick={() => {
        setLoadError(""); setAttempt((value) => value + 1);
      }}>Try again</Button>
    </> : !config ? <p className="mt-4" role="status">Loading AI settings…</p>
      : config.ready ? <div className="mt-4 space-y-3">
        <dl className="space-y-2 break-words">
          <div><dt className="font-semibold">Provider</dt><dd>{config.provider}</dd></div>
          <div><dt className="font-semibold">Default model</dt><dd>{config.models[0]}</dd></div>
        </dl>
        <Button type="button" variant="secondary" disabled={testing} onClick={() => void testConnection()}>
          {testing ? "Testing connection…" : "Test connection"}
        </Button>
        {result && <p role={result.error ? "alert" : "status"}>{result.text}</p>}
        <HostedModelCatalog token={token} onSaved={(model) => {
          setConfig({ ...config, models: [model] });
          setResult(undefined);
        }} />
      </div> : <p className="mt-4">The recorded worker has no AI provider configured. It selects moments by loudness.</p>}
  </section>;
}

function HostedModelCatalog({ token, onSaved }: { token: string; onSaved: (model: string) => void }) {
  const [models, setModels] = useState<string[]>();
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState("");
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ text: string; error?: boolean; testId?: string }>();
  const [latencies, setLatencies] = useState<Record<string, number>>({});
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const requestRef = useRef<AbortController | null>(null);

  useEffect(() => () => requestRef.current?.abort(), []);

  async function findModels() {
    if (requestRef.current) return;
    const controller = new AbortController();
    requestRef.current = controller;
    setLoading(true);
    setError("");
    try {
      const catalog = await requestHosted<{ models: string[] }>(recordedAI + "/models", token,
        { signal: controller.signal });
      if (!controller.signal.aborted) {
        setModels(catalog.models);
        if (!catalog.models.includes(selected)) {
          setSelected("");
          setTestResult(undefined);
          setSaveError("");
        }
      }
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof StagingError
        ? failure.message : "Couldn’t load the model catalog. Try again.");
    } finally {
      if (!controller.signal.aborted) { setLoading(false); requestRef.current = null; }
    }
  }

  async function testCandidate() {
    if (!selected || requestRef.current) return;
    const controller = new AbortController();
    requestRef.current = controller;
    setTesting(true);
    setTestResult(undefined);
    setSaveError("");
    try {
      const clip = await requestHosted<{
        start: number; end: number; score: number; test_id: string; provider_latency_ms: number;
      }>(recordedAI + "/test-candidate", token,
        { method: "POST", body: JSON.stringify({ model: selected }), signal: controller.signal });
      if (!controller.signal.aborted) {
        setLatencies((times) => ({ ...times, [selected]: clip.provider_latency_ms }));
        setTestResult({
          text: `Passed in ${latency(clip.provider_latency_ms)}. The model found a clip from ${clip.start}s to ${clip.end}s and scored it ${clip.score}/100.`,
          testId: clip.test_id,
        });
      }
    } catch (failure) {
      if (!controller.signal.aborted) setTestResult({
        text: failure instanceof StagingError ? failure.message : "Couldn’t test the selected model. Try again.",
        error: true,
      });
    } finally {
      if (!controller.signal.aborted) { setTesting(false); requestRef.current = null; }
    }
  }

  async function saveDefault(testId: string) {
    if (requestRef.current) return;
    const controller = new AbortController();
    requestRef.current = controller;
    setSaving(true);
    setSaveError("");
    try {
      const { model } = await requestHosted<{ model: string }>(recordedAI + "/default",
        token, { method: "PUT", body: JSON.stringify({ test_id: testId }), signal: controller.signal });
      if (!controller.signal.aborted) {
        onSaved(model);
        setTestResult({ text: `Saved ${model} as the default for new jobs.` });
      }
    } catch (failure) {
      if (!controller.signal.aborted) setSaveError(failure instanceof StagingError
        ? failure.message : "Couldn’t save the default. Try again.");
    } finally {
      if (!controller.signal.aborted) { setSaving(false); requestRef.current = null; }
    }
  }

  const busy = loading || testing || saving;
  const testId = testResult?.testId;
  const matches = models?.filter((model) => model.toLowerCase().includes(query.trim().toLowerCase()));

  return <section className="mt-5 space-y-3 border-t border-[var(--line)] pt-4" aria-labelledby="ai-model-catalog">
    <h3 id="ai-model-catalog" className="font-semibold">Available models</h3>
    <Button type="button" variant="secondary" disabled={busy} onClick={() => void findModels()}>
      <Search size={16} aria-hidden="true" />
      {loading ? "Finding models…" : models ? "Refresh models" : "Find models"}
    </Button>
    {loading && <p role="status">Loading models from the configured provider…</p>}
    {error && <p role="alert">{error}</p>}
    {models && models.length === 0 && <p role="status">The provider returned no models.</p>}
    {models && models.length > 0 && matches && <>
      <label className="block space-y-1">
        <span className="block font-medium">Search models</span>
        <input type="search" value={query} onChange={(event) => setQuery(event.target.value)}
          className="min-h-11 w-full rounded-md border border-[var(--line-strong)] px-3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--orange)]" />
      </label>
      <p role="status">{matches.length ? `${matches.length} of ${models.length} models` : "No models match your search."}</p>
      {matches.length > 0 && <ul aria-label="Model results" tabIndex={0}
        className="max-h-64 divide-y divide-[var(--line)] overflow-y-auto rounded-md border border-[var(--line)]">
        {matches.map((model) => <li key={model} className="flex flex-wrap items-center hover:bg-[var(--surface)]">
          <label className="flex min-w-0 flex-1 items-start gap-2 px-3 py-3 text-sm">
            <input type="radio" name="ai-model-candidate" value={model} checked={selected === model}
              disabled={busy} className="mt-1 accent-[var(--orange)]" onChange={() => {
                setSelected(model); setTestResult(undefined); setSaveError("");
              }} />
            <span className="min-w-0 wrap-anywhere">{model}</span>
          </label>
          {typeof latencies[model] === "number" && <span className="shrink-0 px-3 py-2 text-sm tabular-nums">
            Last pass {latency(latencies[model])}
          </span>}
        </li>)}
      </ul>}
    </>}
    {selected && <div className="space-y-2">
      <p className="wrap-anywhere">Selected for testing: <strong>{selected}</strong></p>
      <Button type="button" variant="secondary" disabled={busy} onClick={() => void testCandidate()}>
        {testing ? "Testing selected model…" : "Test selected model"}
      </Button>
      <p className="text-sm">Response time measures the provider call on a sample transcript. Saving applies to new jobs.</p>
      {testResult && <p role={testResult.error ? "alert" : "status"}>{testResult.text}</p>}
      {testId && <Button type="button" disabled={busy} onClick={() => void saveDefault(testId)}>
        {saving ? "Saving default…" : "Save as default"}
      </Button>}
      {saveError && <p role="alert">{saveError}</p>}
    </div>}
  </section>;
}

type Provider = { id: string; label: string; address?: string; needs_key: boolean; key_url?: string; example?: string };
type AiConfig = {
  provider: string;
  models: string[];
  base_url: string;
  has_key: boolean;
  key_hint?: string;
  ready: boolean;
  label: string;
  providers: Provider[];
};

export function LocalAiSettings() {
  const [config, setConfig] = useState<AiConfig>();
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    request<AiConfig>("/api/ai", { signal: controller.signal }).then(
      (value) => { if (!controller.signal.aborted) setConfig(value); },
      () => { if (!controller.signal.aborted) setFailed(true); },
    );
    return () => controller.abort();
  }, [attempt]);

  return (
    <section className="settings-panel">
      <h2>AI</h2>
      <p>XOclip uses AI to pick moments worth clipping and write hooks, titles and captions. Without a key, clips are picked by loudness.</p>
      {failed ? (
        <div className="mt-4">
          <p role="alert">Couldn’t load AI settings.</p>
          <Button type="button" className="mt-3" onClick={() => { setFailed(false); setAttempt(attempt + 1); }}>Try again</Button>
        </div>
      ) : config ? <AiForm initial={config} /> : <p className="mt-4" role="status">Loading AI settings…</p>}
    </section>
  );
}

function AiForm({ initial }: { initial: AiConfig }) {
  const [config, setConfig] = useState(initial);
  const [provider, setProvider] = useState(initial.provider);
  const [address, setAddress] = useState(initial.base_url);
  const [model, setModel] = useState(initial.models.join(", "));
  const [key, setKey] = useState("");
  const [models, setModels] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const active = useRef(false);
  const modelInput = useRef<HTMLInputElement>(null);
  const [message, setMessage] = useState<{ text: string; error: boolean }>();
  const selected = config.providers.find((item) => item.id === provider);
  const sameProvider = provider === config.provider;
  const showAddress = provider === "custom" || (sameProvider && Boolean(config.base_url));

  function failure(error: unknown, fallback: string) {
    const text = error instanceof Error ? error.message : fallback;
    return key.trim() ? text.split(key.trim()).join("[key]") : text;
  }

  async function run(action: () => Promise<void>) {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    setMessage(undefined);
    try {
      await action();
    } catch (error) {
      setMessage({ text: failure(error, "XOclip couldn’t complete the request."), error: true });
    } finally {
      active.current = false;
      setBusy(false);
    }
  }

  const connection = { provider, base_url: showAddress ? address.trim() : "", key: key.trim() || undefined };

  async function testProvider(saved: boolean) {
    try {
      const result = await request<{ model: string }>("/api/ai/test", { method: "POST" });
      setMessage({ text: `${saved ? "Settings saved. " : ""}${result.model} answered.`, error: false });
    } catch (error) {
      setMessage({ text: `${saved ? "Settings saved. " : ""}The test failed. ${failure(error, "The service did not answer.")}`, error: true });
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void run(async () => {
      const updated = await request<AiConfig>("/api/ai", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...connection, models: model }),
      });
      setConfig(updated);
      setProvider(updated.provider);
      setAddress(updated.base_url);
      setModel(updated.models.join(", "));
      setKey("");
      await testProvider(true);
    });
  }

  return (
    <>
      <div className="mt-4 flex flex-wrap items-center gap-2 text-sm">
        {config.ready ? <span className="status status--ready inline-flex items-center gap-1"><Check size={14} aria-hidden="true" /> Ready</span>
          : <span className="status status--processing">Not set up</span>}
        {config.ready && <span>{[config.label, config.models[0]].filter(Boolean).join(" · ")}</span>}
      </div>
      <form className="storage-form ai-settings-form" onSubmit={submit}>
        <label><span>AI service</span>
          <select name="provider" value={provider} disabled={busy} onChange={(event) => {
            const next = event.target.value;
            setProvider(next);
            setAddress(next === config.provider ? config.base_url : "");
            setKey("");
            setModels([]);
          }}>
            {config.providers.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
          </select>
        </label>
        <div>
          <label htmlFor="ai-key">Key</label>
          <input id="ai-key" name="key" type="password" autoComplete="off" spellCheck={false} value={key} disabled={busy}
            onChange={(event) => setKey(event.target.value)} aria-describedby="ai-key-help"
            placeholder={sameProvider && config.has_key ? `Saved${config.key_hint ? `, ends in ${config.key_hint}` : ""}` : selected?.needs_key ? "Paste your key" : "Optional"} />
          <small id="ai-key-help" className="block text-[var(--secondary)]">
            {selected?.key_url?.startsWith("https://") && <><a className="underline" href={selected.key_url} target="_blank" rel="noreferrer">Get a key</a>. </>}
            {sameProvider && config.has_key ? "Leave blank to keep your saved key." : "XOclip stores the key on the server."}
          </small>
        </div>
        {showAddress && <label><span>Address</span>
          <input type="text" name="address" value={address} disabled={busy} spellCheck={false}
            placeholder={selected?.address || "http://127.0.0.1:1234/v1"} onChange={(event) => setAddress(event.target.value)} />
        </label>}
        <div>
          <label htmlFor="ai-model">Model</label>
          <div className="flex flex-wrap gap-2">
            <input id="ai-model" className="min-w-0 flex-1" ref={modelInput} type="text" name="model" list="ai-models"
              value={model} placeholder={selected?.example} spellCheck={false} required aria-describedby="ai-model-help"
              onChange={(event) => setModel(event.target.value)} />
            <Button type="button" variant="secondary" disabled={busy} onClick={() => void run(async () => {
              const result = await request<{ models: string[] }>("/api/ai/models", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(connection),
              });
              setModels(result.models);
              setMessage({ text: result.models.length ? `${result.models.length} ${result.models.length === 1 ? "model" : "models"} found.` : "The service listed no models. Type the model yourself.", error: false });
              modelInput.current?.focus();
            })}>Find models</Button>
          </div>
          <datalist id="ai-models">{models.map((item) => <option value={item} key={item} />)}</datalist>
          <small id="ai-model-help" className="block text-[var(--secondary)]">Separate fallback model IDs with a comma.</small>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={busy}>Save and test</Button>
          {config.ready && <Button type="button" variant="secondary" disabled={busy} onClick={() => void run(() => testProvider(false))}>Test again</Button>}
        </div>
      </form>
      {message && <p className="storage-note" role={message.error ? "alert" : "status"}>{message.text}</p>}
    </>
  );
}
