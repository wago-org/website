// Hydrate the page from data/stats.json - the file the "sync" CI job
// regenerates from wago's own verification and conformance reports. The HTML
// ships with sensible static defaults (so the page is correct with JS disabled
// and as a fallback if the fetch fails); when the JSON loads we refresh the
// numbers and rebuild the conformance table before reveal.ts animates them.

type Status = "pass" | "partial" | "planned" | "none" | "unsupported" | "flag" | "plugin" | "unknown";

interface Version {
  version: string;
  label: string;
  sub: string;
  status: Status;
  done: number;
  total: number;
  pct: number;
  features: { label: string; status: Status }[];
}

interface Stats {
  mvp: { filesPass: number; filesTotal: number; percent: number; assertionsPass: number };
  suiteAssertions?: { mvp: number; simd: number; total: number };
  core3?: { files: number; assertions: { passed: number; failed: number } };
  verification?: {
    checksPass: number;
    checksFail: number;
    checksSkip: number;
    coverage?: number | null;
  };
  coverage: number | null;
  platforms: number;
  versions: Version[];
}

// Point every [data-count][data-stat=key] node at a fresh target so reveal.ts
// animates to the live value.
function setTargets(key: string, value: number): void {
  document.querySelectorAll<HTMLElement>(`[data-stat="${key}"]`).forEach((n) => {
    n.setAttribute("data-target", String(value));
  });
}

const TAG_CLASS: Record<Status, string> = {
  pass: "tag--pass",
  partial: "tag--partial",
  planned: "tag--planned",
  none: "tag--none",
  unsupported: "tag--none",
  flag: "tag--partial",
  plugin: "tag--partial",
  unknown: "tag--none",
};

// Pill text: "none" (not-planned) reads better as "n/a" on the page.
const TAG_TEXT: Record<Status, string> = {
  pass: "pass",
  partial: "partial",
  planned: "planned",
  none: "not planned",
  unsupported: "unsupported",
  flag: "flag",
  plugin: "plugin",
  unknown: "unknown",
};

function escapeHtml(s: string): string {
  return s.replace(/[&<>]/g, (c) => (c === "&" ? "&amp;" : c === "<" ? "&lt;" : "&gt;"));
}

// Render one <details> dropdown per major wasm version, each listing its
// sub-features with a status pill. A shared name= makes them an exclusive
// accordion (opening one collapses the others, no JS needed); all start
// collapsed. Long lists scroll inside the body rather than expanding the page
// (see .vgroup__body in CSS).
function renderVersions(versions: Version[]): void {
  const host = document.querySelector<HTMLElement>("[data-versions]");
  if (!host || !Array.isArray(versions) || versions.length === 0) return;
  host.innerHTML = versions
    .filter((v) => v && Array.isArray(v.features) && TAG_CLASS[v.status])
    .map((v) => {
      const rows = v.features
        .filter((f) => f && TAG_CLASS[f.status])
        .map(
          (f) =>
            `<div class="vgroup__row"><span class="vgroup__feat">${escapeHtml(
              f.label,
            )}</span><span class="tag ${TAG_CLASS[f.status]}">${TAG_TEXT[f.status]}</span></div>`,
        )
        .join("");
      const pct = Math.max(0, Math.min(100, v.pct ?? 0));
      return `<details class="vgroup" name="wasm-versions">\
<summary class="vgroup__head">\
<span class="vgroup__headrow"><span class="vgroup__chevron" aria-hidden="true"></span>\
<span class="vgroup__title">${escapeHtml(v.label)}</span>\
<span class="vgroup__sub">${escapeHtml(v.sub)}</span>\
<span class="vgroup__count">${v.done}/${v.total}</span>\
<span class="tag ${TAG_CLASS[v.status]}">${TAG_TEXT[v.status]}</span></span>\
<span class="vgroup__prog"><span class="vgroup__prog-fill" data-bar data-width="${pct}"></span></span>\
</summary>\
<div class="vgroup__body">${rows}</div></details>`;
    })
    .join("");
}

export async function initStats(): Promise<void> {
  let data: Stats;
  try {
    const res = await fetch("/data/stats.json", { cache: "no-cache" });
    if (!res.ok) return;
    data = (await res.json()) as Stats;
  } catch {
    return; // keep the static fallback already in the HTML
  }
  if (!data?.mvp) return;

  setTargets("files", data.mvp.filesPass);
  setTargets(
    "assertions",
    data.verification?.checksPass ?? data.suiteAssertions?.total ?? data.mvp.assertionsPass,
  );
  const conf = confPercent(data);
  setTargets("conf", conf);
  setTargets("platforms", data.platforms);

  document.querySelectorAll<HTMLElement>("[data-stat-total]").forEach((n) => {
    n.textContent = "/" + data.mvp.filesTotal;
  });
  document.querySelectorAll<HTMLElement>("[data-stat-bar]").forEach((n) => {
    n.setAttribute("data-width", String(conf));
  });

  renderVersions(data.versions);
}

// The conformance headline is labelled "wasm 3.0 files pass": use the Core 3
// suite when stats.json has it (floored, so any failure shows below 100), and
// fall back to the MVP figure otherwise.
function confPercent(data: Stats): number {
  const a = data.core3?.assertions;
  if (a && a.passed + a.failed > 0) return Math.floor((a.passed / (a.passed + a.failed)) * 100);
  return data.mvp.percent;
}
