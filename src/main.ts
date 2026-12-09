// Entry point - wires up the interactive pieces of the landing page.
import { initReveal, normalizeRelativeBars } from "./reveal.js";
import { initTabs, initArchToggle, initScrollCue, initStartupArchitecture, initPanelHeight } from "./tabs.js";
import { initCopyButtons } from "./copy.js";
import { initInstallSplit } from "./install-split.js";
import { initScrollSpy } from "./scrollspy.js";
import { initTheme } from "./theme.js";
import { initDots } from "./dots.js";
import { initSiteMenu } from "./site-menu.js";

function init(): void {
    initTheme();
    initSiteMenu();
    initDots();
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
    init();
}
