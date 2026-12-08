// Hero dot grid twinkle: a few dots of the faint background grid light up and
// fade out at random, like idle LEDs on a panel. Each twinkle is a small span
// placed exactly on a grid dot (20px pitch, dots centred at 10 + 20k) inside
// .hero__grid, so it inherits the grid's edge fade. When a span finishes one
// blink it jumps to another random dot, so the pattern never repeats.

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
            const dy = (r + 0.5) / rows - 0.4;
            if ((dx / 0.42) ** 2 + (dy / 0.42) ** 2 < 1) break;
        }
        el.style.left = `${c * PITCH + PITCH / 2}px`;
        el.style.top = `${r * PITCH + PITCH / 2}px`;
        el.style.setProperty("--tw-dur", `${(1.8 + Math.random() * 2.4).toFixed(2)}s`);
    };

    for (let i = 0; i < COUNT; i++) {
        const el = document.createElement("span");
        el.className = "hero__twinkle";
        place(el);
        // spread the first blinks out so they don't all start together
        el.style.animationDelay = `${(Math.random() * 5).toFixed(2)}s`;
        el.addEventListener("animationiteration", () => {
            el.style.animationDelay = "0s";
            place(el);
        });
        grid.appendChild(el);
    }
}
