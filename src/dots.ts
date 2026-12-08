// Hero dot grid twinkle: a few dots of the faint background grid light up and
// fade out at random, like idle LEDs on a panel. Each twinkle is a small span
// placed exactly on a grid dot (20px pitch, dots centred at 10 + 20k) inside
// .hero__grid, so it inherits the grid's edge fade. When a span finishes one
// blink it jumps to another random dot, so the pattern never repeats.
//
// Each span's timing (duration and a negative start offset) is set once and
// never touched again: changing a running animation's duration or delay makes
// the browser recompute where it "should" be, and after the tab has been in
// the background that skipped through many blinks at once (a burst of fast
// flicker on return). Between blinks we only move the span. The twinkles are
// also paused while the page is hidden.

const PITCH = 20;
const COUNT = 48;

export function initDots(): void {
    const grid = document.querySelector<HTMLElement>(".hero__grid");
    if (!grid) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    // Pick a dot, favouring the middle of the grid where the fade lets it show.
    const place = (el: HTMLElement): void => {
        const cols = Math.floor(grid.clientWidth / PITCH);
        const rows = Math.floor(grid.clientHeight / PITCH);
        let c = 0, r = 0;
        for (let tries = 0; tries < 20; tries++) {
            c = Math.floor(Math.random() * cols);
            r = 4 + Math.floor(Math.random() * (rows - 4)); // keep clear of the nav above the hero
            const dx = (c + 0.5) / cols - 0.5;
            const dy = (r + 0.5) / rows - 0.46;
            if ((dx / 0.36) ** 2 + (dy / 0.5) ** 2 < 1) break;
        }
        el.style.left = `${c * PITCH + PITCH / 2}px`;
        el.style.top = `${r * PITCH + PITCH / 2}px`;
    };

    for (let i = 0; i < COUNT; i++) {
        const el = document.createElement("span");
        el.className = "hero__twinkle";
        place(el);
        // Timing is fixed per span. A negative delay starts each one part-way
        // through its cycle, so they are spread out from the first frame.
        const dur = 2.6 + Math.random() * 3;
        el.style.animationDuration = `${dur.toFixed(2)}s`;
        el.style.animationDelay = `${(-Math.random() * dur).toFixed(2)}s`;
        // Fires at the end of a blink, when the span is fully transparent, so the move is invisible.
        el.addEventListener("animationiteration", () => place(el));
        grid.appendChild(el);
    }

    const sync = (): void => {
        grid.classList.toggle("is-paused", document.hidden);
    };
    document.addEventListener("visibilitychange", sync);
    sync();
}
