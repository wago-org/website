// Hero parallax: the dot grid sits "behind" the page and the tile sits "in
// front", so moving the mouse shifts them in opposite directions (and tilts
// the tile a little), and scrolling lets the grid lag behind the content.
// This only sets CSS variables on .hero; brand.css turns them into transforms:
//   --px, --py  pointer position across the hero, eased, -1..1
//   --sy        scroll offset in px while the hero is on screen

export function initDots(): void {
    const hero = document.querySelector<HTMLElement>(".hero");
    if (!hero) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    let tx = 0, ty = 0;   // target pointer, -1..1
    let x = 0, y = 0;     // eased pointer
    let frame = 0;

    const step = (): void => {
        x += (tx - x) * 0.08;
        y += (ty - y) * 0.08;
        hero.style.setProperty("--px", x.toFixed(4));
        hero.style.setProperty("--py", y.toFixed(4));
        frame = Math.abs(tx - x) + Math.abs(ty - y) > 0.001 ? requestAnimationFrame(step) : 0;
    };
    const kick = (): void => {
        if (!frame) frame = requestAnimationFrame(step);
    };

    // Pointer: mouse and pen only (touch has no hover to follow).
    if (window.matchMedia("(hover: hover) and (pointer: fine)").matches) {
        hero.addEventListener("pointermove", (e: PointerEvent) => {
            if (e.pointerType === "touch") return;
            const r = hero.getBoundingClientRect();
            tx = Math.max(-1, Math.min(1, ((e.clientX - r.left) / r.width) * 2 - 1));
            ty = Math.max(-1, Math.min(1, ((e.clientY - r.top) / r.height) * 2 - 1));
            kick();
        });
        hero.addEventListener("pointerleave", () => {
            tx = 0;
            ty = 0;
            kick();
        });
    }

    // Scroll: works on every device; capped to the hero's own height.
    let ticking = false;
    const onScroll = (): void => {
        if (ticking) return;
        ticking = true;
        requestAnimationFrame(() => {
            ticking = false;
            const sy = Math.min(window.scrollY, hero.offsetHeight + hero.offsetTop);
            hero.style.setProperty("--sy", `${sy.toFixed(1)}px`);
        });
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
}
