"use client";

import { useEffect, useRef } from "react";

type Dot = { x: number; y: number; vx: number; vy: number; hub: boolean };
const REACH = 118;

/** Drifting records that link up when close. Links near the pointer light up, and a pulse travels along some of them. */
export default function Constellation({ className }: { className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current!;
    const ctx = canvas.getContext("2d")!;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let w = 0, h = 0, frame = 0;
    let dots: Dot[] = [];
    const mouse = { x: -999, y: -999 };

    const draw = (t: number) => {
      ctx.clearRect(0, 0, w, h);
      for (const d of dots) {
        d.x += d.vx;
        d.y += d.vy;
        if (d.x < 0 || d.x > w) d.vx *= -1;
        if (d.y < 0 || d.y > h) d.vy *= -1;
      }
      for (let i = 0; i < dots.length; i++) for (let j = i + 1; j < dots.length; j++) {
        const a = dots[i], b = dots[j];
        const len = Math.hypot(a.x - b.x, a.y - b.y);
        if (len > REACH) continue;
        const lit = Math.hypot(mouse.x - (a.x + b.x) / 2, mouse.y - (a.y + b.y) / 2) < 130;
        const k = 1 - len / REACH;
        ctx.strokeStyle = lit ? `rgba(13,148,136,${k * 0.75})` : `rgba(32,32,30,${k * 0.16})`;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
        if (a.hub || lit) {
          const p = (t / 1600 + i * 0.37 + j * 0.13) % 1;
          ctx.fillStyle = `rgba(13,148,136,${k * 0.9})`;
          ctx.beginPath();
          ctx.arc(a.x + (b.x - a.x) * p, a.y + (b.y - a.y) * p, 1.7, 0, 7);
          ctx.fill();
        }
      }
      for (const d of dots) {
        ctx.fillStyle = d.hub ? "rgba(13,148,136,.85)" : "rgba(32,32,30,.3)";
        ctx.beginPath();
        ctx.arc(d.x, d.y, d.hub ? 3.4 : 2, 0, 7);
        ctx.fill();
      }
      if (!still) frame = requestAnimationFrame(draw);
    };
    const fit = () => {
      const box = canvas.getBoundingClientRect();
      const ratio = Math.min(2, window.devicePixelRatio || 1);
      w = box.width;
      h = box.height;
      canvas.width = w * ratio;
      canvas.height = h * ratio;
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      const n = Math.min(70, Math.round((w * h) / 9000));
      dots = Array.from({ length: n }, (_, i) => ({
        x: Math.random() * w, y: Math.random() * h,
        vx: (Math.random() - 0.5) * 0.32, vy: (Math.random() - 0.5) * 0.32, hub: i % 9 === 0,
      }));
      cancelAnimationFrame(frame);
      draw(performance.now());
    };
    const move = (e: PointerEvent) => {
      const box = canvas.getBoundingClientRect();
      mouse.x = e.clientX - box.left;
      mouse.y = e.clientY - box.top;
    };
    const watch = new ResizeObserver(fit);
    watch.observe(canvas);
    window.addEventListener("pointermove", move);
    return () => {
      watch.disconnect();
      window.removeEventListener("pointermove", move);
      cancelAnimationFrame(frame);
    };
  }, []);
  return <canvas ref={ref} className={className} aria-hidden="true" />;
}
