#!/usr/bin/env node
// Generate the crawler/LLM-facing view of wago.sh from the same committed
// sources as the visual page. Builds replace the checked-in performance section
// with wasm.fyi results before generating the deployed metadata.

import { access, readFile, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BENCHMARK_SOURCE, loadBenchmarks, renderBenchmarks } from "./wasmfyi-benchmarks.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const INDEX = join(ROOT, "index.html");
const STATS = join(ROOT, "data", "stats.json");
const FACTS = join(ROOT, "data", "facts.json");
const PROJECT = join(ROOT, "data", "project.json");
const LLMS = join(ROOT, "llms.txt");
const LLMS_FULL = join(ROOT, "llms-full.txt");
const SITEMAP = join(ROOT, "sitemap.xml");
const CHECK = process.argv.includes("--check");
const DIST = process.argv.includes("--dist");
const AI_START = "        <!-- AI-METADATA:START -->";
const AI_END = "        <!-- AI-METADATA:END -->";

function decodeHtml(value) {
  const named = {
    amp: "&",
    apos: "'",
    gt: ">",
    lt: "<",
    micro: "µ",
    nbsp: " ",
    quot: '"',
  };
  return value
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([\da-f]+);/gi, (_, n) => String.fromCodePoint(Number.parseInt(n, 16)))
    .replace(/&([a-z]+);/gi, (match, name) => named[name.toLowerCase()] ?? match);
}

function text(value) {
  return decodeHtml(value.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim());
}

function normalizeHomepageClaims(index) {
  const modes = {
    wago: "single-pass",
    wazero: "compiler",
    wasmtime: "cranelift",
    v8: "turboshaft",
    wamr: "compiler",
    wasmi: "interpreter",
    wasm3: "interpreter",
  };
  let updated = index.replace(
    /(<span\b[^>]*class="rank__name"[^>]*>)([\s\S]*?)(<span\b[^>]*class="rank__tag"[^>]*>)([\s\S]*?)(<\/span><\/span>)/g,
    (whole, open, runtimeHtml, tagOpen, _tag, close) => {
      const runtime = text(runtimeHtml).toLowerCase();
      return modes[runtime]
        ? `${open}${runtimeHtml}${tagOpen}${modes[runtime]}${close}`
        : whole;
    },
  );
  return updated;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function extractDivAt(html, start) {
  const tags = /<\/?div\b[^>]*>/g;
  tags.lastIndex = start;
  let depth = 0;
  for (let match; (match = tags.exec(html)); ) {
    depth += match[0].startsWith("</") ? -1 : 1;
    if (depth === 0) return html.slice(start, tags.lastIndex);
  }
  throw new Error(`unterminated div at byte ${start}`);
}

function extractDivById(html, id) {
  const idAt = html.indexOf(`id="${id}"`);
  if (idAt < 0) throw new Error(`index.html: missing #${id}`);
  const start = html.lastIndexOf("<div", idAt);
  if (start < 0) throw new Error(`index.html: #${id} is not a div`);
  return extractDivAt(html, start);
}

function extractBetween(html, startMarker, endMarker) {
  const start = html.indexOf(startMarker);
  const end = html.indexOf(endMarker, start + startMarker.length);
  if (start < 0 || end < 0) {
    throw new Error(`index.html: missing section markers ${startMarker} / ${endMarker}`);
  }
  return html.slice(start, end);
}

function capture(block, pattern, label) {
  const match = pattern.exec(block);
  if (!match) throw new Error(`index.html: could not parse ${label}`);
  return text(match[1]);
}

function parseStartup(index) {
  const section = extractBetween(index, "END-TO-END LATENCY", "PERFORMANCE");
  const architectures = {};
  for (const arch of ["arm64", "amd64"]) {
    if (!section.includes(`id="startup-arch-panel-${arch}"`)) continue;
    const architecturePanel = extractDivById(section, `startup-arch-panel-${arch}`);
    const workloads = [];
    const tabs = [
      ...architecturePanel.matchAll(
        new RegExp(`<button\\b[^>]*id="su-${arch}-tab-([^"]+)"[^>]*>([\\s\\S]*?)<\\/button>`, "g"),
      ),
    ];
    for (const [, id, labelHtml] of tabs) {
      const panel = extractDivById(architecturePanel, `su-${arch}-panel-${id}`);
      const rows = [];
      const rowStarts = [...panel.matchAll(/<div\b[^>]*class="[^"]*\brank__row\b[^"]*"[^>]*>/g)];
      for (const rowStart of rowStarts) {
        const row = extractDivAt(panel, rowStart.index);
        const nameBlock = capture(
          row,
          /<span\b[^>]*class="rank__name"[^>]*>([\s\S]*?)<\/span>/,
          `end-to-end runtime for ${arch}/${id}`,
        );
        const tierMatch = /<span\b[^>]*class="rank__tag"[^>]*>([\s\S]*?)<\/span>/.exec(row);
        const tier = tierMatch ? text(tierMatch[1]) : "";
        const runtime = tier && nameBlock.endsWith(tier) ? nameBlock.slice(0, -tier.length) : nameBlock;
        rows.push({
          runtime: runtime.trim(),
          ...(tier ? { executionMode: tier } : {}),
          value: capture(
            row,
            /<span\b[^>]*class="rank__val"[^>]*>([\s\S]*?)<\/span>/,
            `end-to-end value for ${arch}/${id}`,
          ),
        });
      }
      workloads.push({ id, label: text(labelHtml), unit: "wall-clock process latency", results: rows });
    }
    if (workloads.length === 0) throw new Error(`index.html: no ${arch} end-to-end workloads found`);
    architectures[arch] = { architecture: arch, workloads };
  }
  const published = Object.values(architectures);
  if (published.length === 0) throw new Error("index.html: no end-to-end architecture panels");
  return { architectures, workloadCount: published[0].workloads.length };
}

function parseComparisonRows(panel, backend = "wago") {
  const entries = [];
  const token = /<div\b[^>]*class="vs__(group|row)"[^>]*>/g;
  let group = "";
  for (let match; (match = token.exec(panel)); ) {
    if (match[1] === "group") {
      const end = panel.indexOf("</div>", token.lastIndex);
      group = text(panel.slice(token.lastIndex, end));
      token.lastIndex = end + 6;
      continue;
    }
    const row = extractDivAt(panel, match.index);
    const values = [
      ...row.matchAll(/<span\b[^>]*class="[^"]*\bvs__val\b[^"]*"[^>]*>([\s\S]*?)<\/span>/g),
    ].map((value) => text(value[1]));
    const deltaMatch =
      /<span\b[^>]*class="[^"]*\bvs__delta\b[^"]*"[^>]*>([\s\S]*?)<\/span>/.exec(row);
    const deltaClass = /\bvs__delta--(win|behind|tie)\b/.exec(row)?.[1] ?? "context";
    const engines = Object.fromEntries(
      [...row.matchAll(/<div\b[^>]*class="[^"]*\bvs__line\b[^"]*"[^>]*data-engine="([^"]+)"[^>]*>[\s\S]*?<span\b[^>]*class="[^"]*\bvs__val\b[^"]*"[^>]*>([\s\S]*?)<\/span>/g)]
        .map((value) => [value[1], text(value[2])]),
    );
    entries.push({
      ...(group ? { group } : {}),
      label: capture(
        row,
        /<span\b[^>]*class="vs__label"[^>]*>([\s\S]*?)<\/span\s*>/,
        "performance label",
      ),
      workload: capture(
        row,
        /<span\b[^>]*class="vs__sub"[^>]*>([\s\S]*?)<\/span\s*>/,
        "performance workload",
      ),
      wago: engines.railshot ?? values[0],
      ...(engines.wazero || (!Object.keys(engines).length && values[1]) ? { wazero: engines.wazero ?? values[1] } : {}),
      ...(Object.keys(engines).length ? { engines } : {}),
      comparison: deltaMatch ? text(deltaMatch[1]) : "",
      result:
        deltaClass === "win"
          ? values[1]
            ? `${backend} ahead`
            : "throughput context"
          : deltaClass === "behind"
            ? `${backend} behind`
            : deltaClass === "tie"
              ? "tie"
              : "context",
    });
    token.lastIndex = match.index + row.length;
  }
  return entries;
}

function parsePerformance(index) {
  const section = extractBetween(index, "PERFORMANCE", "PLUGINS");
  const architectures = {};
  const archIds = [
    ...new Set([...section.matchAll(/id="arch-panel-([^"]+)"/g)].map((match) => match[1])),
  ];
  for (const arch of archIds) {
    const archPanel = extractDivById(section, `arch-panel-${arch}`);
    const backends = {};
    const backendIds = [
      ...new Set(
        [...archPanel.matchAll(new RegExp(`id="backend-panel-${arch}-([^"]+)"`, "g"))]
          .map((match) => match[1]),
      ),
    ];
    if (backendIds.length === 0 && archPanel.includes(`id="engine-panel-${arch}"`)) {
      const enginePanel = extractDivById(archPanel, `engine-panel-${arch}`);
      const categoryLabels = new Map(
        [...enginePanel.matchAll(new RegExp(`<button\\b[^>]*id="perf-${arch}-tab-([^"]+)"[^>]*>([\\s\\S]*?)<\\/button>`, "g"))]
          .map((match) => [match[1], text(match[2])]),
      );
      const categories = [...categoryLabels].map(([id, label]) => ({
        id,
        label,
        entries: parseComparisonRows(extractDivById(enginePanel, `perf-${arch}-panel-${id}`), "multi-engine"),
      }));
      backends.comparison = { backend: "comparison", categories };
    }
    for (const backend of backendIds) {
      const backendPanel = extractDivById(archPanel, `backend-panel-${arch}-${backend}`);
      const categoryLabels = new Map(
        [...backendPanel.matchAll(
          new RegExp(
            `<button\\b[^>]*id="perf-${arch}-${backend}-tab-([^"]+)"[^>]*>([\\s\\S]*?)<\\/button>`,
            "g",
          ),
        )].map((match) => [match[1], text(match[2])]),
      );
      const categories = [];
      for (const [id, label] of categoryLabels) {
        const panel = extractDivById(backendPanel, `perf-${arch}-${backend}-panel-${id}`);
        categories.push({ id, label, entries: parseComparisonRows(panel, backend) });
      }
      backends[backend] = { backend, categories };
    }
    architectures[arch] = { architecture: arch, backends };
  }
  const comparisonCount = Object.values(architectures).reduce(
    (total, architecture) =>
      total + Object.values(architecture.backends).reduce(
        (backendTotal, backend) =>
          backendTotal + backend.categories.reduce((sum, category) => sum + category.entries.length, 0),
        0,
      ),
    0,
  );
  if (Object.keys(architectures).length === 0 || comparisonCount === 0) {
    throw new Error("index.html: no performance comparisons found");
  }
  return { architectures, comparisonCount };
}

const STATUS_CLASS = {
  pass: "tag--pass",
  partial: "tag--partial",
  planned: "tag--planned",
  none: "tag--none",
  unsupported: "tag--none",
  flag: "tag--partial",
  plugin: "tag--partial",
  unknown: "tag--none",
};

const STATUS_TEXT = {
  pass: "pass",
  partial: "partial",
  planned: "planned",
  none: "not planned",
  unsupported: "unsupported",
  flag: "flag",
  plugin: "plugin",
  unknown: "unknown",
};

function renderVersions(versions) {
  const groups = versions.map((version) => {
    const statusClass = STATUS_CLASS[version.status];
    if (!statusClass || !Array.isArray(version.features)) {
      throw new Error(`stats.json: invalid version group ${version.version}`);
    }
    const rows = version.features
      .map((feature) => {
        const featureClass = STATUS_CLASS[feature.status];
        if (!featureClass) throw new Error(`stats.json: invalid status for ${feature.label}`);
        return `                                <div class="vgroup__row">
                                    <span class="vgroup__feat">${escapeHtml(feature.label)}</span>
                                    <span class="tag ${featureClass}">${STATUS_TEXT[feature.status]}</span>
                                </div>`;
      })
      .join("\n");
    const percent = Math.max(0, Math.min(100, version.pct ?? 0));
    return `                        <details class="vgroup" name="wasm-versions">
                            <summary class="vgroup__head">
                                <span class="vgroup__headrow">
                                    <span class="vgroup__chevron" aria-hidden="true"></span>
                                    <span class="vgroup__title">${escapeHtml(version.label)}</span>
                                    <span class="vgroup__sub">${escapeHtml(version.sub)}</span>
                                    <span class="vgroup__count">${version.done}/${version.total}</span>
                                    <span class="tag ${statusClass}">${STATUS_TEXT[version.status]}</span>
                                </span>
                                <span class="vgroup__prog">
                                    <span class="vgroup__prog-fill" data-bar data-width="${percent}"></span>
                                </span>
                            </summary>
                            <div class="vgroup__body">
${rows}
                            </div>
                        </details>`;
  });
  return `                    <div class="vtracker" data-versions>
${groups.join("\n")}
                    </div>`;
}

function replaceDataStat(index, key, target, display) {
  const pattern = new RegExp(
    `(<span\\b(?=[^>]*\\bdata-stat="${key}")[^>]*>)[\\s\\S]*?(<\\/span\\s*>)`,
    "g",
  );
  let found = false;
  const updated = index.replace(pattern, (_, open, close) => {
    found = true;
    const nextOpen = /\bdata-target="[^"]*"/.test(open)
      ? open.replace(/\bdata-target="[^"]*"/, `data-target="${target}"`)
      : open;
    return `${nextOpen}${display}${close}`;
  });
  if (!found) throw new Error(`index.html: missing data-stat="${key}"`);
  return updated;
}

function syncStaticStats(index, stats) {
  // The page's only static stat left is the conformance percentage; the
  // files / assertions / platforms strip under the hero was removed.
  // Prefer the Core 3 suite for the conformance value and progress bar.
  const a = stats.core3?.assertions;
  const conf = a && a.passed + a.failed > 0 ? Math.floor((a.passed / (a.passed + a.failed)) * 100) : stats.mvp.percent;
  let updated = replaceDataStat(index, "conf", conf, String(conf));

  // data-stat-total ("/57") lived in the removed stats strip; keep it in sync if it comes back.
  updated = updated.replace(
    /(<span\b[^>]*\bdata-stat-total\b[^>]*>)[\s\S]*?(<\/span>)/g,
    `$1/${stats.mvp.filesTotal}$2`,
  );
  if (!/\bdata-stat-bar\b/.test(updated)) {
    throw new Error("index.html: missing data-stat-bar");
  }
  updated = updated.replace(
    /(<div\b(?=[^>]*\bdata-stat-bar\b)[^>]*\bdata-width=")[^"]*("[^>]*>)/g,
    (_, open, close) => `${open}${conf}${close}`,
  );

  const versionsAt = updated.indexOf("data-versions");
  if (versionsAt < 0) throw new Error("index.html: missing data-versions");
  const versionsStart = updated.lastIndexOf("<div", versionsAt);
  const versionsLineStart = updated.lastIndexOf("\n", versionsStart) + 1;
  const versionsReplaceStart = /^\s*$/.test(updated.slice(versionsLineStart, versionsStart))
    ? versionsLineStart
    : versionsStart;
  const versionsBlock = extractDivAt(updated, versionsStart);
  return `${updated.slice(0, versionsReplaceStart)}${renderVersions(stats.versions)}${updated.slice(
    versionsStart + versionsBlock.length,
  )}`;
}

function markdownTable(rows) {
  return [
    "| Runtime | Mode | Result |",
    "| --- | --- | ---: |",
    ...rows.map(
      (row) =>
        `| ${row.runtime} | ${row.executionMode ?? ""} | ${row.value} |`,
    ),
  ].join("\n");
}

function comparisonTable(entries, backend) {
  if (entries.some((entry) => entry.engines)) {
    const engines = ["railshot", "wazero", "wasmtime", "v8", "wavm"].filter((engine) =>
      entries.some((entry) => entry.engines && engine in entry.engines),
    );
    const engineLabels = { railshot: "wago" };
    return [
      `| Group | Benchmark | Workload | ${engines.map((engine) => engineLabels[engine] ?? engine).join(" | ")} |`,
      `| --- | --- | --- | ${engines.map(() => "---:").join(" | ")} |`,
      ...entries.map((entry) =>
        `| ${entry.group ?? ""} | ${entry.label} | ${entry.workload} | ${engines.map((engine) => entry.engines?.[engine] ?? "n/a").join(" | ")} |`,
      ),
    ].join("\n");
  }
  return [
    `| Group | Benchmark | Workload | ${backend} | wazero | Comparison | Result |`,
    "| --- | --- | --- | ---: | ---: | --- | --- |",
    ...entries.map(
      (entry) =>
        `| ${entry.group ?? ""} | ${entry.label} | ${entry.workload} | ${entry.wago} | ${entry.wazero ?? "n/a"} | ${entry.comparison} | ${entry.result} |`,
    ),
  ].join("\n");
}

function makeProject(stats, canonicalFacts, startup, performance) {
  return {
    schemaVersion: 1,
    generated: stats.generated,
    canonicalUrl: "https://wago.sh/",
    name: "wago",
    summary: "WebAssembly, made for Go.",
    repository: "https://github.com/wago-org/wago",
    documentation: "https://docs.wago.sh",
    roadmap: "https://github.com/wago-org/wago/blob/main/ROADMAP.md",
    license: canonicalFacts.identity.license,
    programmingLanguage: "Go",
    sourceData: stats.source,
    canonicalFacts,
    facts: {
      nativeArchitectures: [...new Set(canonicalFacts.platforms.filter((p) => p.status === "supported").map((p) => p.target.split("/")[1]))],
      cgoLines: stats.cgoLines,
      conformance: stats.mvp,
      suiteAssertions: stats.suiteAssertions,
      verification: stats.verification,
      coveragePercent: stats.coverage,
      featureGroups: stats.versions,
      accountingNote:
        "SPECTEST.md, SIMD, and Core 3 use different corpus and accounting boundaries; do not combine or substitute their counts.",
    },
    benchmarks: {
      caveat:
        "Compare wago with other runtimes only within the same workload and architecture. Architectures are measured on different machines.",
      methodology: "https://github.com/wago-org/wago/tree/main/bench",
      startup: {
        definition: "Whole-process spawn-to-exit wall-clock latency.",
        workloadCount: startup.workloadCount,
        architectures: startup.architectures,
      },
      wagoVsWazero: performance,
    },
    machineReadable: {
      project: "https://wago.sh/data/project.json",
      facts: "https://wago.sh/data/facts.json",
      factsSchema: "https://wago.sh/data/facts.schema.json",
      conformance: "https://wago.sh/data/stats.json",
      llmSummary: "https://wago.sh/llms.txt",
      llmFull: "https://wago.sh/llms-full.txt",
      manifestSchema: "https://wago.sh/v1/schema.json",
      providerCatalogSchema: "https://wago.sh/v1/providers.schema.json",
    },
  };
}

function makeLlms(project) {
  const stats = project.facts;
  const canonical = project.canonicalFacts;
  const architectures = Object.keys(project.benchmarks.wagoVsWazero.architectures);
  return `# wago

> ${project.summary}

Canonical site: https://wago.sh/
Source repository: https://github.com/wago-org/wago
License: ${project.license}
Statistics snapshot date: ${project.generated}
Product source revision: ${project.canonicalFacts.source.commitUrl}

## Current verified facts

- Release state: ${canonical.release.status}
- Native runtime targets: ${canonical.platforms.filter((platform) => platform.status === "supported").map((platform) => platform.target).join(", ")}.
- Execution: ${canonical.identity.execution}; pure Go; cgo=${canonical.identity.cgo}.
- Invocation deadlines: ${canonical.limits.deadlineInterruption.mechanism}. Deterministic fuel is not implemented.
- Concurrency: ${canonical.concurrency.instance}; ${canonical.concurrency.separateInstances}.
- Legacy SPECTEST.md MVP report: ${stats.conformance.filesPass}/${stats.conformance.filesTotal} applicable files pass (${stats.conformance.percent}%); see /compatibility.md for the current public-verification boundary.
- Historical MVP execution: ${stats.verification.checksPass} assertions pass, ${stats.verification.checksFail} fail, ${stats.verification.checksSkip} skip.
- Test coverage: ${stats.coveragePercent == null ? "not published in the current source" : `${stats.coveragePercent}%`}.
- Native benchmark architectures published: ${architectures.join(", ")}.
- Published multi-engine comparisons: ${project.benchmarks.wagoVsWazero.comparisonCount}.
- End-to-end dataset: ${project.benchmarks.startup.workloadCount} real workloads on ${Object.keys(project.benchmarks.startup.architectures).map((a) => a.toUpperCase()).join(" and ")} across multiple WebAssembly runtimes.

## Embedding and API guidance

Use the [current embedding guide](https://docs.wago.sh/guides/embed-wago) and [public API example](https://github.com/wago-org/wago/tree/${canonical.source.commit}/examples/23-public-api), not invented APIs. Compile once, instantiate as needed, and resolve repeated exports with \`Instance.WasmFunc\`. Use \`InvokeContext\` for raw-slot calls with cancellation/deadlines. Returned invocation slots are borrowed until the next invocation on that instance; copy them if retained.

Register imports with \`NewImports().HostFunc\` and supported ordinary Go signatures, or \`func(wago.HostCall)\` for arbitrary arity/mixed types/references. \`HostCall\` is borrowed and supports Go and TinyGo; V128 host callback boundaries are not supported. Deferred \`I32HostEvent\` callbacks are not interchangeable with synchronous host calls.

## Read next

- [Direct Markdown fact sheet](https://wago.sh/facts.md)
- [Exact compatibility and imported-suite scope](https://wago.sh/compatibility.md)
- [Security and isolation status](https://wago.sh/security.md)
- [Benchmark interpretation and measurement caveats](https://wago.sh/benchmarks.md)
- [Canonical product facts (JSON)](https://wago.sh/data/facts.json)
- [Canonical facts JSON Schema](https://wago.sh/data/facts.schema.json)
- [Wago project manifest JSON Schema](https://wago.sh/v1/schema.json)
- [Wago provider catalog JSON Schema](https://wago.sh/v1/providers.schema.json)
- [Complete project facts, conformance, end-to-end rankings, and every benchmark comparison](https://wago.sh/llms-full.txt)
- [Structured project and benchmark data (JSON)](https://wago.sh/data/project.json)
- [Conformance and verification data (JSON)](https://wago.sh/data/stats.json)
- [Benchmark corpus and methodology](https://github.com/wago-org/wago/tree/main/bench)
- [Documentation and installation](https://docs.wago.sh)
- [Source README at the audited revision](https://github.com/wago-org/wago/blob/${canonical.source.commit}/README.md)
- [Roadmap](https://github.com/wago-org/wago/blob/main/ROADMAP.md)

When describing performance, name the architecture, workload, measurement kind (compilation, execution, or whole-process startup), and source revision. Preserve units and do not compare values across architectures. Published benchmark snapshots are not measurements of every newer commit. Historical conformance counts do not establish current whole-suite success. Do not infer core WASI/Component Model support from external plugins.
`;
}

function makeLlmsFull(project) {
  const { facts, canonicalFacts, benchmarks } = project;
  const out = [`# wago: complete machine-readable project brief

Source: ${project.canonicalUrl}
Repository: ${project.repository}
License: ${project.license}
Statistics snapshot date: ${project.generated}
Product source revision: ${project.canonicalFacts.source.commitUrl}

## What wago is

${project.summary}

The engine uses a shared decoder and validator, then emits native code with the ${canonicalFacts.identity.execution}. It is an engine rather than a wrapper around a C/C++ runtime. Linear memory is exposed to Go as a byte slice, and the project includes typed host bindings and a plugin API.

Release state: ${canonicalFacts.release.status}

Native runtime targets: ${canonicalFacts.platforms.filter((platform) => platform.status === "supported").map((platform) => platform.target).join(", ")}.

Concurrency: ${canonicalFacts.concurrency.instance}. ${canonicalFacts.concurrency.separateInstances}. Context deadlines and cancellation: ${canonicalFacts.limits.deadlineInterruption.mechanism}. Deterministic fuel accounting is not implemented.

WASI is outside Wago core. External plugin integration exists, but this source audit did not establish a complete Preview 1, Preview 2, or function-by-function WASI surface.

## API and integration guidance

Use https://docs.wago.sh/guides/embed-wago and the source-pinned public API example at ${project.repository}/tree/${canonicalFacts.source.commit}/examples/23-public-api. Compile once and instantiate as needed. Resolve repeated exports with \`Instance.WasmFunc\`; invocation result slices are borrowed until the next call on the same instance. Copy retained results and serialize calls per instance.

Host imports use \`NewImports().HostFunc\` with supported ordinary Go signatures or \`func(wago.HostCall)\`. The latter is a borrowed logical view for arbitrary arity, mixed scalars, and references under Go and TinyGo. Raw \`ParamSlots\`/\`ResultSlots\` are ABI views, not owned buffers. V128 host callback boundaries remain unsupported. \`I32HostEvent\` is explicitly deferred until the native invocation returns, so use synchronous callbacks when guest code needs immediate effects.

Independent execution defaults on; admission excludes imported memories/tables/globals and cross-instance Wasm function bindings, and shared Runtime GC domains can require the process-wide fallback. Native-resource publication can revoke eligibility. Private threaded execution has its own local-lease path: neither “every instance runs in parallel” nor “all shared memory serializes globally” is a valid blanket claim. See ${project.repository}/blob/${canonicalFacts.source.commit}/src/wago/instantiate.go and ${project.repository}/blob/${canonicalFacts.source.commit}/src/wago/instance_native_context.go.

Public installers and \`go get github.com/wago-org/wago\` are documented in the source README. This remains beta; use commit hashes, not discontinued canary tags, for development builds. Consult plugin documentation for capabilities and authority grants rather than automatically granting all requested permissions.

## Verification and conformance

- Applicable MVP files passing: ${facts.conformance.filesPass}/${facts.conformance.filesTotal} (${facts.conformance.percent}%)
- Historical MVP execution assertions: ${facts.verification.checksPass} pass; ${facts.verification.checksFail} fail; ${facts.verification.checksSkip} skip
- Legacy SPECTEST.md MVP page: ${facts.conformance.filesPass}/${facts.conformance.filesTotal} applicable files; ${facts.conformance.assertionsPass} passing, ${facts.conformance.assertionsFail} failing, ${facts.conformance.assertionsSkip} skipped assertions
- Test coverage: ${facts.coveragePercent == null ? "not published in the current source" : `${facts.coveragePercent}%`}
- cgo lines: ${facts.cgoLines}

The historical MVP and Core 3 baselines use different corpus and accounting boundaries. Their values must not be added together or substituted for one another. Detailed status is available at https://wago.sh/data/stats.json and exact gate scope at https://wago.sh/compatibility.md.

## Benchmark interpretation

${benchmarks.caveat}
Published benchmark snapshots are not measurements of every newer commit. Preserve measurement kind (compilation, execution, whole-process startup), units, and source revision.

Methodology and corpus: ${benchmarks.methodology}${benchmarks.wagoVsWazero.source ? `\nRuntime performance data: ${benchmarks.wagoVsWazero.source}` : ""}

### Whole-process end-to-end latency

Definition: ${benchmarks.startup.definition}
`];
  for (const architecture of Object.values(benchmarks.startup.architectures)) {
    out.push(`#### ${architecture.architecture}`);
    for (const workload of architecture.workloads) {
      out.push(`##### ${workload.label}\n\n${markdownTable(workload.results)}`);
    }
  }
  out.push("## Runtime and compiler comparisons");
  for (const architecture of Object.values(benchmarks.wagoVsWazero.architectures)) {
    out.push(`### ${architecture.architecture}`);
    for (const backend of Object.values(architecture.backends)) {
      out.push(`#### ${backend.backend}`);
      for (const category of backend.categories) {
        out.push(`##### ${category.label}\n\n${comparisonTable(category.entries, backend.backend)}`);
      }
    }
  }
  out.push(`## Canonical machine-readable sources

- Canonical product facts: https://wago.sh/data/facts.json
- Canonical facts JSON Schema: https://wago.sh/data/facts.schema.json
- Direct Markdown facts: https://wago.sh/facts.md
- Exact compatibility scope: https://wago.sh/compatibility.md
- Complete structured project data: https://wago.sh/data/project.json
- Conformance and verification data: https://wago.sh/data/stats.json
- Wago manifest JSON Schema: https://wago.sh/v1/schema.json
- Wago provider catalog JSON Schema: https://wago.sh/v1/providers.schema.json
- Human-facing page: https://wago.sh/
`);
  return `${out.join("\n\n").trim()}\n`;
}

function makeJsonLd(project) {
  const facts = project.facts;
  const data = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "WebSite",
        "@id": "https://wago.sh/#website",
        url: "https://wago.sh/",
        name: "wago",
        description: project.summary,
        inLanguage: "en",
        dateModified: project.generated,
        publisher: { "@id": "https://wago.sh/#org" },
      },
      {
        "@type": "Organization",
        "@id": "https://wago.sh/#org",
        name: "wago",
        url: "https://wago.sh/",
        logo: "https://wago.sh/assets/brand/icon-512.png",
        sameAs: [project.repository],
      },
      {
        "@type": "SoftwareApplication",
        "@id": "https://wago.sh/#app",
        name: "wago",
        applicationCategory: "DeveloperApplication",
        operatingSystem: project.canonicalFacts.platforms.filter((p) => p.status === "supported").map((p) => p.target),
        description: project.summary,
        url: "https://wago.sh/",
        downloadUrl: project.repository,
        codeRepository: project.repository,
        programmingLanguage: "Go",
        license: `${project.repository}/blob/${project.canonicalFacts.source.commit}/LICENSE`,
        isAccessibleForFree: true,
        featureList: [
          "Pure Go with no cgo",
          "Single-pass native compiler backends",
          "WebAssembly validation and tracked conformance",
          "Capability-based plugin support",
        ],
        offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
        author: { "@id": "https://wago.sh/#org" },
      },
      {
        "@type": "Dataset",
        "@id": "https://wago.sh/#verification-dataset",
        name: "wago verification, conformance, and benchmark data",
        description:
          "Auto-generated conformance facts, verification totals, end-to-end rankings, and architecture-specific multi-engine comparisons.",
        url: "https://wago.sh/data/project.json",
        dateModified: project.generated,
        creator: { "@id": "https://wago.sh/#org" },
        measurementTechnique: "https://github.com/wago-org/wago/tree/main/bench",
        variableMeasured: [
          `MVP files passing: ${facts.conformance.filesPass}/${facts.conformance.filesTotal}`,
          `Verification checks passing: ${facts.verification.checksPass}`,
          ...(facts.coveragePercent == null ? [] : [`Test coverage: ${facts.coveragePercent}%`]),
          `Published performance comparisons: ${project.benchmarks.wagoVsWazero.comparisonCount}`,
        ],
        distribution: [
          {
            "@type": "DataDownload",
            encodingFormat: "application/json",
            contentUrl: "https://wago.sh/data/facts.json",
          },
          {
            "@type": "DataDownload",
            encodingFormat: "application/schema+json",
            contentUrl: "https://wago.sh/data/facts.schema.json",
          },
          {
            "@type": "DataDownload",
            encodingFormat: "application/json",
            contentUrl: "https://wago.sh/data/project.json",
          },
          {
            "@type": "DataDownload",
            encodingFormat: "text/plain",
            contentUrl: "https://wago.sh/llms-full.txt",
          },
        ],
      },
    ],
  };
  return `${AI_START}
        <link rel="alternate" type="text/plain" href="/llms.txt" title="wago summary for language models" />
        <link rel="alternate" type="application/json" href="/data/facts.json" title="canonical wago product facts" />
        <link rel="alternate" type="application/json" href="/data/project.json" title="wago project and benchmark data" />
        <script type="application/ld+json">
${JSON.stringify(data, null, 12)}
        </script>
${AI_END}`;
}

function replaceGeneratedBlock(index, replacement) {
  const start = index.indexOf(AI_START);
  const end = index.indexOf(AI_END, start + AI_START.length);
  if (start < 0 || end < 0) {
    throw new Error("index.html: missing AI-METADATA markers");
  }
  return `${index.slice(0, start)}${replacement}${index.slice(end + AI_END.length)}`;
}

function updateSitemap(sitemap, generated) {
  return sitemap.replace(/<lastmod>[^<]+<\/lastmod>/g, `<lastmod>${generated}</lastmod>`);
}

async function exists(path) {
  try {
    await access(path, constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

async function syncFile(path, content, stale) {
  const current = (await exists(path)) ? await readFile(path, "utf8") : "";
  if (current === content) return;
  if (CHECK) {
    stale.push(path.slice(ROOT.length + 1));
    return;
  }
  await writeFile(path, content);
}

let index = normalizeHomepageClaims(await readFile(INDEX, "utf8"));
const stats = JSON.parse(await readFile(STATS, "utf8"));
const canonicalFacts = JSON.parse(await readFile(FACTS, "utf8"));
const benchmarks = DIST ? await loadBenchmarks() : null;
if (benchmarks) index = renderBenchmarks(index, benchmarks, escapeHtml);
const startup = parseStartup(index);
const performance = parsePerformance(index);
if (benchmarks) {
  performance.source = BENCHMARK_SOURCE;
  for (const { platform, revision, configurations } of benchmarks) {
    Object.assign(performance.architectures[platform.arch], { platform, revision, configurations });
  }
}
const project = makeProject(stats, canonicalFacts, startup, performance);
const nextIndex = replaceGeneratedBlock(syncStaticStats(index, stats), makeJsonLd(project));
const sitemap = await readFile(SITEMAP, "utf8");
const stale = [];

const output = (path) => DIST ? join(ROOT, "dist", path.slice(ROOT.length + 1)) : path;
await syncFile(output(PROJECT), `${JSON.stringify(project, null, 2)}\n`, stale);
await syncFile(output(LLMS), makeLlms(project), stale);
await syncFile(output(LLMS_FULL), makeLlmsFull(project), stale);
await syncFile(output(INDEX), nextIndex, stale);
await syncFile(output(SITEMAP), updateSitemap(sitemap, stats.generated), stale);

if (CHECK && stale.length > 0) {
  console.error(`AI metadata is stale: ${stale.join(", ")}`);
  process.exitCode = 1;
} else {
  console.log(
    `AI metadata is current: ${startup.workloadCount} startup workloads on ${Object.keys(startup.architectures).length} architecture(s), ` +
      `${Object.keys(performance.architectures).length} architectures, ` +
      `${performance.comparisonCount} performance comparisons`,
  );
}
