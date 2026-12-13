const PITCH = 16;
const TAU = 2 * Math.PI;
const STREAMS = [
    { lane: 0.29, offset: 0.05, period: 2.1, length: 0.36 },
    { lane: 0.47, offset: 0.51, period: 5.7, length: 0.23 },
    { lane: 0.63, offset: 0.84, period: 2.8, length: 0.32 },
    { lane: 0.79, offset: 0.28, period: 7.6, length: 0.21 },
];

export function initStatementPulses(): void {
    const grid = document.querySelector<HTMLElement>(".statement__grid");
    if (!grid) return;

    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    canvas.className = "statement__pulses";
    grid.append(canvas);

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let width = 0;
    let height = 0;
    let frame = 0;
    let lastTime = 0;
    let elapsed = 0;
    let inView = true;

    const resize = (): void => {
        width = grid.clientWidth;
        height = grid.clientHeight;
        const scale = Math.min(window.devicePixelRatio || 1, 2);
        canvas.width = Math.round(width * scale);
        canvas.height = Math.round(height * scale);
        ctx.setTransform(scale, 0, 0, scale, 0, 0);
    };

    const draw = (now: number): void => {
        if (lastTime) elapsed += Math.min(now - lastTime, 50) / 1000;
        lastTime = now;
        ctx.clearRect(0, 0, width, height);
        ctx.fillStyle = getComputedStyle(grid).getPropertyValue("--statement-pulse").trim();

        for (const { lane, offset, period, length } of STREAMS) {
            const tail = Math.min(280, width * length);
            const progress = (elapsed / period + offset) % 1;
            const head = progress * (width + 2 * tail) - tail / 2;
            const y = (Math.floor(height * lane / PITCH) + 0.5) * PITCH;
            for (let x = PITCH / 2; x < width; x += PITCH) {
                const distance = head - x;
                if (distance < -PITCH || distance > tail) continue;

                const phase = x / width * TAU + offset * TAU;
                // Negative depth carries the pulse behind the surface. It
                // reappears farther along the same track as the curve rises.
                const depth = Math.max(0, (Math.sin(phase * 1.4) + 0.5) / 1.5);
                const strength = (1 - Math.max(0, distance) / tail) ** 1.7
                    * (1 + Math.min(0, distance) / PITCH) * depth ** 1.5;
                if (strength < 0.015) continue;

                ctx.globalAlpha = strength * 0.88;
                ctx.beginPath();
                ctx.arc(x, y, 2 + 1.8 * depth, 0, TAU);
                ctx.fill();
            }
        }

        frame = requestAnimationFrame(draw);
    };

    const sync = (): void => {
        if (document.hidden || reducedMotion.matches || !inView) {
            cancelAnimationFrame(frame);
            frame = 0;
            lastTime = 0;
            ctx.clearRect(0, 0, width, height);
        } else if (!frame) {
            frame = requestAnimationFrame(draw);
        }
    };

    resize();
    new ResizeObserver(resize).observe(grid);
    new IntersectionObserver(([entry]) => {
        inView = entry.isIntersecting;
        sync();
    }).observe(grid);
    document.addEventListener("visibilitychange", sync);
    reducedMotion.addEventListener("change", sync);
    sync();
}
