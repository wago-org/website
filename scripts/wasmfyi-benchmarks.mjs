const ORIGIN = "https://stage.wasm.fyi";
export const BENCHMARK_SOURCE = `${ORIGIN}/benchmarks/`;
const HOSTS = [
  { arch: "amd64", os: "linux", cpu: "AMD Ryzen 7 7800X3D" },
  { arch: "arm64", os: "darwin", cpu: "Apple M4 Max" },
];
const ENGINE_IDS = new Set(["wago-go", "wago", "wazero"]);
const METRICS = [
  { id: "compile", label: "Compile", tab: "Compile latency", phase: "compile", field: "latencyNs", status: "latencyStatus" },
  { id: "compile-memory", label: "Compile peak RSS", phase: "compile", field: "peakRssBytes", status: "memoryStatus", bytes: true },
  { id: "instantiate", label: "Instantiate", tab: "Instantiate latency", phase: "instantiate", field: "latencyNs", status: "latencyStatus" },
  { id: "execution", label: "Execution", phase: "steady", field: "latencyNs", status: "latencyStatus" },
];
const PHASES = [...new Set(METRICS.map((metric) => metric.phase))];

class SnapshotChanged extends Error {}

async function request(path, params = {}) {
  const url = new URL(path, ORIGIN);
  url.search = new URLSearchParams(params);
  const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  if (response.status === 409) throw new SnapshotChanged(`wasm.fyi changed while reading ${url.pathname}`);
  if (!response.ok) throw new Error(`wasm.fyi ${url.pathname}: HTTP ${response.status}`);
  return response.json();
}

async function loadPhase(platform, phase) {
  const rows = [];
  const cursors = new Set();
  let cursor;
  let revision;
  do {
    const page = await request("/api/benchmarks", {
      platform, phase, limit: 200, ...(cursor ? { cursor } : {}),
    });
    if (revision && page.revision !== revision) throw new SnapshotChanged(`wasm.fyi changed while reading ${phase}`);
    if (!page.revision || page.platform !== platform || page.phase !== phase || !Array.isArray(page.items)) {
      throw new Error(`Malformed wasm.fyi benchmark response for ${phase}`);
    }
    revision = page.revision;
    rows.push(...page.items.filter((row) => ENGINE_IDS.has(row.engine)));
    cursor = page.nextCursor;
    if (cursor && cursors.has(cursor)) throw new Error(`Repeated wasm.fyi cursor for ${phase}`);
    cursors.add(cursor);
  } while (cursor);
  return { revision, rows };
}

async function loadPlatform(platform) {
  for (let attempt = 0; ; attempt++) {
    try {
      const pages = await Promise.all(PHASES.map((phase) => loadPhase(platform.id, phase)));
      const revision = pages[0].revision;
      if (pages.some((page) => page.revision !== revision)) {
        throw new SnapshotChanged(`wasm.fyi changed while reading ${platform.arch}`);
      }
      return { platform, revision, rows: Object.fromEntries(PHASES.map((phase, i) => [phase, pages[i].rows])) };
    } catch (error) {
      if (!(error instanceof SnapshotChanged) || attempt === 2) throw error;
    }
  }
}

function metricValue(row, metric) {
  if (row?.[metric.status] !== "ok") return;
  const value = row[metric.field];
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

const contractKey = (row) => JSON.stringify([row.workload, row.contractSha256, row.artifactSha256]);

function comparisons(snapshot, metric, engines) {
  const lanes = new Map(engines.map((engine) => [engine.id, new Map()]));
  for (const row of snapshot.rows[metric.phase]) {
    const lane = lanes.get(row.engine);
    if (!lane || !row.contractSha256 || !row.artifactSha256) continue;
    if (lane.has(contractKey(row))) throw new Error(`Duplicate wasm.fyi ${metric.phase} result for ${row.engine}/${row.workload}`);
    lane.set(contractKey(row), row);
  }
  const detail = [];
  for (const [id, row] of lanes.get(engines[0].id)) {
    if (metricValue(row, metric) === undefined) continue;
    const values = engines.flatMap((engine) => {
      const result = lanes.get(engine.id).get(id);
      const value = metricValue(result, metric);
      return value === undefined ? [] : [{ engine, value }];
    });
    detail.push({
      id,
      group: row.display?.group || "Workloads",
      label: row.workload,
      workload: row.display?.purpose || row.workload,
      values,
    });
  }
  detail.sort((a, b) => a.group.localeCompare(b.group, "en") || a.label.localeCompare(b.label, "en"));
  if (!detail.length) throw new Error(`No wasm.fyi ${metric.label} results for wago on ${snapshot.platform.arch}`);

  return { ...metric, detail };
}

function pairedSummary(label, detail, bytes) {
  const pairs = detail.map(({ values }) => values).filter((values) => values.length === 2);
  if (!pairs.length) return null;
  return {
    label, bytes,
    workload: `Geomean · ${pairs.length} workloads`,
    values: pairs[0].map(({ engine }, i) => ({
      engine,
      value: Math.exp(pairs.reduce((sum, pair) => sum + Math.log(pair[i].value), 0) / pairs.length),
    })),
  };
}

function summaryRows(categories) {
  const find = (id) => categories.find((metric) => metric.id === id);
  const instantiation = new Map(find("instantiate").detail.map((row) => [row.id, row.values]));
  const combined = find("compile").detail.map(({ id, values }) => ({
    values: values.flatMap(({ engine, value }) => {
      const next = instantiation.get(id)?.find((entry) => entry.engine === engine);
      return next ? [{ engine, value: value + next.value }] : [];
    }),
  }));
  const timings = categories.map(({ label, detail, bytes }) => pairedSummary(label, detail, bytes));
  const execution = find("execution").detail;
  const hostToWasm = execution.find((row) => row.label === "mechanisms/host-to-wasm-call");
  const wasmToHost = execution.find((row) => row.label === "mechanisms/wasm-host-wasm-loop");
  const calls = [
    hostToWasm && { label: "Host → Wasm", workload: "Median per call", values: hostToWasm.values },
    wasmToHost?.values.length === 2 && {
      label: "Wasm → host",
      workload: "Per callback · steady loop",
      // The benchmarks API reports the full invocation of 1,000,000 callbacks.
      values: wasmToHost.values.map(({ engine, value }) => ({ engine, value: value / 1_000_000 })),
    },
  ];
  return [...timings, pairedSummary("Compile + instantiate", combined), ...calls].filter(Boolean);
}

export async function loadBenchmarks() {
  const catalog = await request("/api/summary");
  return Promise.all(HOSTS.map(async ({ arch, os, cpu }) => {
    const platforms = catalog.platforms
      .filter((item) => item.arch === arch && item.os === os && item.cpu.startsWith(cpu))
      .sort((a, b) => Date.parse(b.capturedAt) - Date.parse(a.capturedAt));
    for (const platform of platforms) {
      const snapshot = await loadPlatform(platform);
      const successful = snapshot.rows.steady.filter((row) => row.latencyStatus === "ok" && row.latencyNs > 0);
      const baseline = new Set(successful.filter((row) => row.engine === "wazero").map(contractKey));
      const wago = ["wago-go", "wago"].find((id) =>
        successful.some((row) => row.engine === id && baseline.has(contractKey(row))),
      );
      if (!wago) continue;
      const engines = [
        { id: wago, key: "railshot", label: "wago", color: "railshot" },
        { id: "wazero", key: "wazero", label: "wazero", color: "wazero" },
      ];
      const configurations = engines.map(({ id }) => {
        const rows = successful.filter((row) => row.engine === id);
        const { backend, version } = rows[0];
        const capturedAt = rows.map((row) => row.capturedAt).sort().at(-1);
        return { id, backend, version, capturedAt };
      });
      return {
        platform,
        revision: snapshot.revision,
        configurations,
        categories: METRICS.map((metric) => comparisons(snapshot, metric, engines)),
      };
    }
    throw new Error(`No matched wasm.fyi Wago and wazero capture for ${os}/${arch} on ${cpu}`);
  }));
}

function format(value, bytes) {
  const units = bytes
    ? [[2 ** 30, "GiB"], [2 ** 20, "MiB"], [1024, "KiB"], [1, "B"]]
    : [[1e9, "s"], [1e6, "ms"], [1e3, "µs"], [1, "ns"]];
  const [scale, unit] = units.find(([scale]) => value >= scale) ?? units.at(-1);
  return `${Number((value / scale).toPrecision(3))} ${unit}`;
}

export function renderBenchmarks(index, benchmarks, escapeHtml) {
  function tab(id, panel, label, selected, className) {
    return `<button class="${className}" role="tab" id="${id}" aria-controls="${panel}" aria-selected="${selected}" tabindex="${selected ? 0 : -1}">${label}</button>`;
  }

  function renderRow(row, metric, summary = false) {
    const max = Math.max(...row.values.map(({ value }) => value));
    const lines = row.values.map(({ engine, value }) => {
      const width = value === max ? 100 : Math.max(1, Math.min(99, Math.round(value / max * 100)));
      return `<div class="vs__line" data-engine="${engine.key}">
        <span class="vs__engine">${engine.label}</span>
        <span class="vs__track"><span class="vs__fill vs__fill--${engine.color}" data-bar data-value="${value}" data-width="${width}"></span></span>
        <span class="vs__val">${format(value, metric.bytes)}</span>
      </div>`;
    }).join("\n");
    let delta = "";
    if (summary && row.values.length === 2) {
      const [wago, peer] = row.values.map(({ value }) => value);
      const ratio = Math.max(wago / peer, peer / wago);
      const win = wago < peer;
      const kind = ratio < 1.05 ? "tie" : win ? "win" : "behind";
      const change = metric.bytes ? (win ? "less" : "more") : (win ? "faster" : "slower");
      delta = `<span class="vs__delta vs__delta--${kind}">${kind === "tie" ? "≈ tied" : `${ratio.toFixed(1)}× ${change}`}</span>`;
    }
    return `<div class="vs__row" data-engine-row>
      <div class="vs__meta"><span class="vs__label">${escapeHtml(row.label)}</span><span class="vs__sub">${escapeHtml(row.workload)}</span></div>
      <div class="vs__bars">${lines}</div>
      ${delta}
    </div>`;
  }

  function renderPlatform({ platform, configurations, categories }, i) {
    const { arch, os, cpu } = platform;
    const tabs = [{ id: "general", label: "General" }, ...categories];
    const id = (kind, category) => `perf-${arch}-${kind}-${category}`;
    const controls = tabs.map((category, idx) => tab(id("tab", category.id), id("panel", category.id), category.tab ?? category.label, idx === 0, "vs__tab")).join("\n");
    const panels = tabs.map((category, idx) => {
      let rows;
      if (idx === 0) {
        rows = [
          '<div class="vs__generalkicker">Summary metrics · lower is better</div>',
          ...summaryRows(categories).map((row) => renderRow(row, row, true)),
        ];
      } else {
        let group;
        rows = category.detail.map((row) => {
          const heading = row.group === group ? "" : `<div class="vs__group">${escapeHtml(row.group)}</div>`;
          group = row.group;
          return heading + renderRow(row, category);
        });
      }
      return `<div class="vs__panel${idx === 0 ? " vs__panel--summary" : ""}" role="tabpanel" id="${id("panel", category.id)}" aria-labelledby="${id("tab", category.id)}"${idx === 0 ? "" : " hidden"}>${rows.join("\n")}</div>`;
    }).join("\n");
    const [capture] = configurations;
    return `<div class="vs__archpanel" role="tabpanel" id="arch-panel-${arch}" aria-labelledby="arch-tab-${arch}"${i === 0 ? "" : " hidden"}>
      <div class="vs__backendstage"><div class="vs__backendpanel" id="engine-panel-${arch}">
        <div class="vs__main">
          <div class="vs__toprow"><div class="vs__tabs" role="tablist" aria-label="Benchmark categories" data-tabs>${controls}</div></div>
          ${panels}
        </div>
      </div></div>
      <div class="vs__specs">${escapeHtml(`${os} · ${arch} · ${cpu.replace(/ [0-9]+-Core Processor$/, "")} · wago ${capture.version.startsWith("v") ? capture.version : capture.version.slice(0, 9)} · ${capture.capturedAt.slice(0, 10)}`)}</div>
    </div>`;
  }

  const controls = benchmarks.map(({ platform: { arch } }, i) => tab(`arch-tab-${arch}`, `arch-panel-${arch}`, arch, i === 0, "vs__archbtn")).join("\n");
  const section = /(<section id="performance" class="section">[\s\S]*?)(<div class="vs">[\s\S]*?)(?=<\/section>)/;
  if (!section.test(index)) throw new Error("index.html: missing performance section");
  return index.replace(section, (_match, heading) => `${heading}<div class="vs vs--wasmfyi">
    <div class="vs__body">
      <div class="vs__side" role="tablist" aria-label="Benchmark platform" data-arch-toggle>${controls}</div>
      <div class="vs__stage">${benchmarks.map(renderPlatform).join("\n")}</div>
    </div>
  </div>
  <p class="vs__foot"><a href="${BENCHMARK_SOURCE}">View the results on stage.wasm.fyi →</a></p>
  `);
}
