// Entry point - wires up the interactive pieces of the landing page.
import { initStats } from "./stats.js";
import { initReveal, normalizeRelativeBars } from "./reveal.js";
import { initTabs, initArchToggle, initScrollCue, initStartupArchitecture, initPanelHeight } from "./tabs.js";
import { initCopyButtons } from "./copy.js";
import { initInstallSplit } from "./install-split.js";
import { initScrollSpy } from "./scrollspy.js";
import { initTheme } from "./theme.js";
import { initDots } from "./dots.js";

async function init(): Promise<void> {
    initTheme();
    initDots();
    // Refresh numbers/statuses from data/stats.json first, then animate them.
    await initStats();
    normalizeRelativeBars();
    initTabs();
    initStartupArchitecture();
    initArchToggle();
    initPanelHeight();
    initScrollCue();
    initReveal();
    initCopyButtons();
    initInstallSplit();
    initScrollSpy();
}

if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
} else {
    void init();
}
