// Hero dot grid: the dots under the cursor light up, like an LED panel
// following the pointer. The bright layer is .hero__lights (styled in
// brand.css); this only moves its mask by setting --mx / --my on it, easing
// toward the pointer so the light trails slightly instead of snapping.

export function initDots(): void {
    const hero = document.querySelector<HTMLElement>(".hero");
    const grid = hero?.querySelector<HTMLElement>(".hero__lights");
    if (!hero || !grid) return;
    // Mouse and pen only: on touch there is no hover, and a tap would just flash.
    if (!window.matchMedia("(hover: hover) and (pointer: fine)").matches) return;

    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let tx = 0, ty = 0;   // target, in grid coordinates
    let x = 0, y = 0;     // current, eased
    let frame = 0;

    const paint = (): void => {
        grid.style.setProperty("--mx", `${x.toFixed(1)}px`);
        grid.style.setProperty("--my", `${y.toFixed(1)}px`);
    };

    const step = (): void => {
        x += (tx - x) * 0.18;
        y += (ty - y) * 0.18;
        paint();
        frame = Math.abs(tx - x) + Math.abs(ty - y) > 0.5 ? requestAnimationFrame(step) : 0;
    };

    hero.addEventListener("pointermove", (e: PointerEvent) => {
        if (e.pointerType === "touch") return;
        const r = grid.getBoundingClientRect();
        tx = e.clientX - r.left;
        ty = e.clientY - r.top;
        if (!grid.classList.contains("is-lit")) {
            // entering: start the light where the pointer is rather than sliding in from 0,0
            x = tx;
            y = ty;
            paint();
            grid.classList.add("is-lit");
        }
        if (still) {
            x = tx;
            y = ty;
            paint();
        } else if (!frame) {
            frame = requestAnimationFrame(step);
        }
    });

    hero.addEventListener("pointerleave", () => {
        grid.classList.remove("is-lit");
    });
}
