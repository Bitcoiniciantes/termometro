"use client";

import { useEffect, useRef, type CSSProperties } from "react";
import styles from "./OrbitalMenu.module.css";

export type OrbitalMenuItem = { id: string; label: string };

type OrbitalMenuProps = {
  open: boolean;
  items: readonly OrbitalMenuItem[];
  activeId?: string;
  onClose: () => void;
  onSelect: (item: OrbitalMenuItem) => void;
};

const iconPaths: Record<string, string> = {
  grafico: "M5 3v18m7-20v19m7-15v16M3 8h4v7H3zm7-3h4v8h-4zm7 6h4v7h-4z",
  termometro: "M10 13V5a2 2 0 0 1 4 0v8a5 5 0 1 1-4 0Zm2-4v8m5-11h3m-3 4h3",
  "radar-compra-venda": "M3 7h16m-4-4 4 4-4 4M21 17H5m4-4-4 4 4 4",
  nexus: "m12 3 9 5v8l-9 5-9-5V8Zm0 0v18M3 8l18 8m0-8L3 16",
  "radar-reversao": "M3 17l6-7 5 5 6-9m-5 0h5v5",
  "rsi-geral": "M3 5h18M3 19h18M3 14l4-5 5 7 4-8 5 4",
  "rsi-projetado": "M3 4v17h18M6 16l4-5 4 2 6-7m-4 0h4v4",
  "analista-digital": "M12 2l2.5 7.5L22 12l-7.5 2.5L12 22l-2.5-7.5L2 12l7.5-2.5Z",
  "fng-root": "M4 17a8 8 0 1 1 16 0M12 13l4-4M7 17h10",
  regras: "M3 5h18M3 12h18M3 19h18M8 3v4m8 3v4m-5 3v4",
  alertas: "M5 17h14l-2-3V9a5 5 0 1 0-10 0v5zm5 3a2 2 0 0 0 4 0",
};

const rings = [0.25, 0.36, 0.49, 0.65, 0.82, 0.92, 1, 1.1];
const skyFlashes = [
  { x: 50, y: 24, phase: -0.4 },
  { x: 75, y: 38, phase: -2.1 },
  { x: 23, y: 61, phase: -3.8 },
  { x: 65, y: 64, phase: -5.5 },
];

function fraction(seed: number) {
  const value = Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b);
  return ((value ^ (value >>> 16)) >>> 0) / 2 ** 32;
}

const stars = Array.from({ length: 235 }, (_, index) => ({
  x: fraction(index * 3 + 1) * 1000,
  y: fraction(index * 3 + 2) * 600,
  radius: 0.45 + fraction(index * 3 + 3) * 1.25,
  opacity: 0.2 + fraction(index + 731) * 0.65,
}));

const raysPerSide = 13;
const iconRays = Array.from({ length: 2 * raysPerSide }, (_, index) => {
  const side = index < raysPerSide ? -1 : 1;
  const angle = ((index % raysPerSide) - (raysPerSide - 1) / 2) * 0.105;
  const distance = 68 + fraction(index + 42) * 29;
  const x = side * Math.cos(angle);
  const y = Math.sin(angle);
  return {
    startX: (x * 55).toFixed(3), startY: (y * 55).toFixed(3),
    endX: (x * distance).toFixed(3), endY: (y * distance).toFixed(3),
    radius: 0.85 + fraction(index + 92) * 1.65,
  };
});

function IconParticles({ index }: { index: number }) {
  return <svg className={styles.particles} viewBox="-104 -63 208 126" aria-hidden="true">
    {iconRays.map((ray, rayIndex) => {
      const pulses = rayIndex % raysPerSide % 4 === 2;
      const phase = `-${fraction(index * 23 + rayIndex) * 3.6}s`;
      return <g key={rayIndex} style={pulses ? { "--phase": phase } as CSSProperties : undefined}>
        <line x1={ray.startX} y1={ray.startY} x2={ray.endX} y2={ray.endY}/>
        <circle className={pulses ? styles.particleSpark : undefined} cx={ray.endX} cy={ray.endY} r={ray.radius}/>
        {pulses && <circle className={styles.particlePulse} cx={ray.endX} cy={ray.endY} r="5.5"/>}
      </g>;
    })}
  </svg>;
}

export function OrbitalMenu({ open, items, activeId, onClose, onSelect }: OrbitalMenuProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const coreRef = useRef<HTMLAnchorElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !dialog) return;
    const opener = document.activeElement;
    coreRef.current?.focus({ preventScroll: true });
    return () => {
      const focused = document.activeElement;
      if ((focused === document.body || dialog.contains(focused)) && opener instanceof HTMLElement) opener.focus({ preventScroll: true });
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function handlePointerDown(event: PointerEvent) {
      if (!(event.target instanceof Element)) return;
      if (dialogRef.current?.contains(event.target) || event.target.closest('[aria-controls="orbital-menu"]')) return;
      onClose();
    }
    function handleKeyDown(event: KeyboardEvent) { if (event.key === "Escape") onClose(); }
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, onClose]);

  return <div id="orbital-menu" ref={dialogRef} className={styles.root} role="dialog"
    aria-label="Menu do Termômetro 2.0" data-open={open} inert={!open}>
    <div className={styles.scene}>
      <div className={styles.disc} aria-hidden="true"/>
      <svg className={styles.sky} viewBox="0 0 1000 600" preserveAspectRatio="none" aria-hidden="true">
        {stars.map((star, index) => <circle key={index} cx={star.x} cy={star.y} r={star.radius}
          opacity={star.opacity} fill={index % 3 ? "#ffb049" : "#59b8ff"}/>)}
        <g transform="translate(500 300) rotate(-8) scale(390 214)">
          {rings.map((radius, index) => <circle key={radius} r={radius} fill="none"
            stroke={index % 3 ? "#ffa72d" : "#ffd487"} opacity={0.23 + index * 0.055}
            strokeWidth={index === 6 ? 1.6 : 0.9} strokeDasharray={index === 7 ? "2 5" : undefined}
            vectorEffect="non-scaling-stroke"/>)}
          {[0.36, 0.49, 0.65, 0.82, 1, 1.1].map((radius, index) => <g key={radius}
            className={styles.orbitLight} style={{ "--period": `${21 + index * 5}s`, "--phase": `-${index * 11}s` } as CSSProperties}>
            <circle cx={radius} r=".014" fill="#ff9a24" opacity=".36"/><circle cx={radius} r=".006" fill="#fff0bd"/>
          </g>)}
        </g>
      </svg>
      <div className={styles.skyFlashes} aria-hidden="true">{skyFlashes.map(({ x, y, phase }) =>
        <i key={x} className={styles.skyFlash} style={{ left: `${x}%`, top: `${y}%`, "--phase": `${phase}s` } as CSSProperties}/>)}</div>
      <a ref={coreRef} className={styles.core} href="https://estudebitcoin.pages.dev/" target="_blank"
        rel="noopener noreferrer" aria-label="Estude Bitcoin (abre em nova aba)"><span aria-hidden="true">₿</span></a>
      <div className={styles.items}>{items.map((item, index) => {
        const angle = -Math.PI * 0.68 + index * 2 * Math.PI / items.length;
        return <button key={item.id} className={styles.item} type="button"
          aria-current={activeId === item.id ? "location" : undefined}
          style={{ "--x": `${(50 + Math.cos(angle) * 39).toFixed(3)}%`, "--y": `${(50 + Math.sin(angle) * 35.7 - Math.cos(angle) * 9).toFixed(3)}%` } as CSSProperties}
          onClick={() => onSelect(item)}>
          <IconParticles index={index}/>
          <svg className={styles.itemIcon} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.55"
            strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={iconPaths[item.id] ?? "M4 4h16v16H4zM8 12h8m-4-4v8"}/></svg>
          <span>{item.label}</span>
        </button>;
      })}</div>
    </div>
  </div>;
}
