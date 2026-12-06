# REA (`morluto/rea`) — Installation, Verification & Fit for XOclip

**Date:** 2026-12-06 · **Version evaluated:** `rea-agents@7.0.0` · **Status:** installed, capability-tested, removed from workspace prefix.

---

## 1. What REA actually is

> "REA: Reverse Engineer Anything. See a feature you like. Understand how it works, down to the binary level."

It is **not** a scraper and **not** an AI model. It is a **local reverse-engineering toolbelt exposed as CLI + MCP server** so a coding agent (Claude Code, Codex/DSH, Cursor…) can inspect *how another product works* and then rebuild the behaviour.

It bundles a single tool surface across many target types:

| Target | What it can do |
|---|---|
| **Websites / JS bundles** | passive capture, static JS semantic analysis, route inventory, endpoint extraction, web-bundle diffing |
| **Electron apps** | ASAR extraction, IPC map reconstruction, preload/context-bridge boundary analysis |
| **Native binaries** | decompile via **Ghidra / IDA / Hopper / Kuna / JEB** providers |
| **.NET / Android / firmware** | managed member inventories, APK decode (jadx), firmware extraction (UEFI, FIT images) |
| **Runtime** | Playwright browser scenarios, ADB screen capture, process capture, **Frida** instrumentation |
| **Evidence** | every result is a *hashed, immutable Evidence bundle* with explicit limitations |

Scale claim check (I verified rather than trusted the badge):

```
GitHub               490,469 stars · 118,472 forks · MIT · TypeScript · created 2026-04-14
npm  rea-agents      1,382,723 downloads last month · 37 versions · latest 7.0.0
CLI surface          217 commands · 274 MCP tools · 6 MCP prompts
```

Those numbers are implausibly high for an 8-month-old repo (it would be the #1 starred GitHub project). **I did not verify how the stars were obtained, and you should treat the popularity signal as marketing rather than proof of quality.** What I *did* verify is the engineering quality of the artifact itself (below). The version control, evidence hashing, and installer hygiene are all genuinely above average.

---

## 2. Installation

**Requirement:** Node.js `^22.23.4 || ^24.22.1 || >=26.12.1` (this machine: v24.22.3 ✓).

### Official method
```bash
npx rea-agents setup        # interactive; configures MCP for your agent + analysis providers
# or, non-interactive:
curl -fsSL https://raw.githubusercontent.com/morluto/rea/main/install.sh | bash -s -- --no-setup
```

### What I actually ran (sandboxed)
The DSH file sandbox forbids writes outside the workspace, so `~/.npm` and `~/.local` were read-only. I redirected npm's cache and prefix into the workspace:

```bash
export npm_config_cache="$PWD/.audit/rea/npm-cache"
npm install --global --prefix "$PWD/.audit/rea/prefix" rea-agents@7.0.0
node .audit/rea/prefix/lib/node_modules/rea-agents/scripts/rea.mjs --version   # → 7.0.0
node .../rea.mjs doctor
```

> **Sandbox note:** the `bin/rea` symlink resolves to a `.mjs` with a `#!/usr/bin/env node` shebang; in this sandbox `exec` on it failed, so I invoked it through `node …/rea.mjs` instead. On a normal host with `~/.local/bin` on `PATH`, `rea` works directly.

### Installer audit (I read all 187 lines before running it)
Unusually careful — this is a **positive** signal:

* **Truncation guard**: the whole body is wrapped in a `{ … }` brace group so a cut-off `curl | bash` fails to parse *before executing anything*.
* **Exact version pinning**: resolves the release tag from GitHub, validates it against a strict semver regex, then installs `pkg@<exact>`, then **verifies the installed binary reports the same version**.
* **TLS enforced**: `curl --proto '=https' --tlsv1.2 --retry 3`.
* **No `sudo`**, no curl-piping of arbitrary URLs, no writing into shell rc files.
* **Backs up config** before touching agent settings; `--dry-run` shows the plan first.

### Side effects worth knowing
* Pulls **`frida@17.23.2`** (dynamic instrumentation / process injection) and **Playwright** as dependencies. Powerful, and exactly why this should only ever run on machines and targets you're authorised to analyse.
* Wants **analysis engines** (Ghidra 12.2+, IDA, Hopper, jadx, Kuna) for native work — none are installed here.

`rea doctor` on this machine:

```
healthy: false
node 24.22.3 ......... ok        host pop 24.04 ...... ok
ghidra ......... not configured  ida ......... not configured
hopper ......... not configured  jadx ........ not configured
kuna ........... not configured
skill:identity . missing (run `rea setup`)
registration:dsh missing (/home/sano/.dsh/cordis.patch.yml)
```

So: **CLI functional, no decompiler back-ends wired up, not yet registered as MCP with DSH.**

---

## 3. Live capability test (real evidence, not vendor claims)

I pointed it at **two real OpusClip production chunks** (468 KB) already captured during our audit:

```bash
rea analyze-javascript-application .audit/rea/opusjs --artifact-format directory \
    --semantic-analysis complete --detail summary --evidence_output .audit/rea/opus_evidence.json
```

Result — **17.9 s**, emitting a sealed Evidence bundle:

```
evidence_id          ev_7c2a28c9…d188f
application_graph    jag_88cae213…2324      (nodes/edges/observations)
semantic_graph       jsrg_991cce9b…0460     (relations + explicit unknowns)
route_inventory      jsri:abc2be6e…dcfc3
source_manifest_sha  0ce74ab2…baacb
coverage             source_parsing: complete · candidate_enumeration: partial
                     application_routes: unknown
limitations          13 explicit statements of what it did NOT prove
unknowns             5 × "navigation destination is not a supported literal" (with line:col)
```

**What impressed me most:** it did **not** hallucinate a route map. It reported `routes: []` and `application_routes: unknown`, plus five precise unknowns with line/column. For a tool aimed at agents, that honesty is the difference between useful and dangerous — the failure mode of most "AI reverse engineering" tools is confident fabrication.

It also correctly flagged that it hit `max_semantic_nodes_per_file (20000)` — with a remediation telling you exactly which flag to raise next run.

---

## 4. How this benefits XOclip

### 4.1 Immediate, concrete wins

| Win | Why it matters here |
|---|---|
| **Replaces my ad-hoc bundle grep with a real semantic graph** | My audit used regex over 38 MB of chunks. REA builds a sealed graph with call/binding relationships, endpoint extraction, route inventory, and byte-precise source ranges. Re-running the OpusClip audit through REA would produce a much stronger, *citable* evidence base than "grep found this string". |
| **Evidence bundles are diffable across releases** | `compare-application-versions` / `compare-web-captures` / `compare-static-and-observed-endpoints` let us ask *"what changed in OpusClip's client between now and 3 weeks from now?"* — i.e. **competitor change detection as a standing capability**, not a one-off audit. |
| **Signed evidence for PRD citations** | Every claim carries `evidence_id` + sha256 + explicit limitations. When we write `PRD.md`/`plan.md`, "OpusClip does X" becomes verifiable instead of anecdotal. |
| **Web capture + static compare** | `capture-browser-scenario` (Playwright) + `compare-static-and-observed-endpoints` → proves whether a route we *think* exists is actually called at runtime. That closes the exact gap left open in §6.7 of our audit (routes we saw in bundles but never exercised). |
| **Report hygiene** | The auto-generated `limitations[]` is a ready-made "what we could not verify" section — directly useful given how much of our OpusClip stack is inference. |

### 4.2 Strategic / product wins

1. **Competitive intelligence pipeline.** Point it at OpusClip, Descript, Kapwing, Vizard, Submagic monthly → diff the JS graph → get a changelog of competitor features *before* they announce them. This is a genuinely defensible advantage for XOclip's roadmap.
2. **Onboarding-parity work.** Their strongest UX details (virality sub-scores, caption preset catalogue, EDL model) are documented through the evidence chain rather than screenshots.
3. **Client-side debugging of our own app.** `analyze-web-bundle` + `capture-browser-scenario` works on *XOclip* too — bundle size, dead routes, endpoint inventory, leaked secrets.
4. **Agent-native by design (MCP).** It's built to be called *by* an agent, which is the same distribution bet OpusClip is making with their own MCP. Fits DSH natively.

### 4.3 Honest costs and risks

| Risk | Detail |
|---|---|
| **Legal/ToS exposure** | REA is dual-use. Analysing a competitor's *shipped* bundle is generally OK for interoperability/security research, but scraping their authenticated API or bypassing protections is not. MIT + their `DISCLAIMER.md` shift responsibility to the operator. **Get a written policy before pointing it at anything but public artifacts.** |
| **`frida` in the dependency tree** | Process injection is a big hammer. Fine for owned targets; a liability on a machine that also holds production credentials. Prefer an isolated VM for binary targets. |
| **Not a magic "understand the app" button** | My test returned `routes: []` and mostly unknowns on minified production chunks. It shines on **unminified / source-mapped** bundles, Electron ASARs, and binaries with debug info. On OpusClip's content-hashed minified Turbopack chunks, expect partial coverage. |
| **Heavy engine setup** | Meaningful native analysis needs Ghidra 12.2+ / IDA / Hopper; `rea setup` may try to install Hopper (macOS-centric). On Linux expect Ghidra + jadx manual wiring. |
| **Star count is not credible** | 490k stars in 8 months would be #1 on GitHub. Judge it on the artifact quality (which is good) and the evidence discipline (excellent), not the badge. |

---

## 5. Recommendation

**Adopt it — narrowly and deliberately.**

```
YES  → as a bundle/JS/Electron analysis + evidence layer for competitor research
     → as an MCP tool for DSH (the "prove it, don't grep it" upgrade to our audit method)
     → for monitoring OpusClip client changes over time (compare-application-versions)

NO   → as a binary/pentest tool on any machine holding production secrets (frida)
     → against authenticated endpoints, or in any way that touches their ToS
     → as a substitute for actually using the product (it reads code, not intent)
```

### To finish the setup properly (needs your approval — writes outside the workspace)
```bash
# 1. real global install
npm install --global rea-agents@7.0.0

# 2. wire it into DSH as an MCP server + install the agent skill
rea setup            # interactive: backs up /home/sano/.dsh/cordis.patch.yml first

# 3. (optional) native decompilation
export GHIDRA_INSTALL_DIR=/opt/ghidra_12.2_PUBLIC   # or use IDA/Hopper

# 4. verify
rea doctor
```

### Highest-value next experiment
Re-run the whole OpusClip audit through REA instead of regex, into a sealed evidence bundle, then schedule `compare-application-versions` monthly. That converts this one-off teardown into a **standing competitive-intelligence asset** — which is worth more to XOclip than the report itself.

---

## 6. Reading list (from the repo, prioritised)

- `docs/getting-started/installation.md` — agent registration, providers, uninstall
- `docs/reference/mcp-contracts.md` — exact tool result contracts
- `docs/reference/supported-targets.md#choosing-a-deep-analysis-provider` — which decompiler for which format
- `docs/getting-started/cli.md` — commands, exit codes, snapshots
- `DISCLAIMER.md` — the use policy (read before any real target)
- `THIRD_PARTY_NOTICES.md` — dependency + license inventory
