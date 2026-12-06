"use client";

import { useEffect, useRef } from "react";
import * as THREE from "three";

interface Palette {
  paper: number;
  ink: number;
  accentAmber: number;
  accentSage: number;
  accentBlue: number;
  wire: number;
}

function getThemePalette(): Palette {
  const isDark =
    typeof document !== "undefined" &&
    document.documentElement.classList.contains("dark");
  if (isDark) {
    return {
      paper: 0x262522,
      ink: 0xe6e3dc,
      accentAmber: 0xe09b2d,
      accentSage: 0x52b765,
      accentBlue: 0x6ea8fe,
      wire: 0x4a4741,
    };
  }
  return {
    paper: 0xfbfaf7,
    ink: 0x22201d,
    accentAmber: 0xc27803,
    accentSage: 0x2e7d32,
    accentBlue: 0x2563eb,
    wire: 0xd4cfc5,
  };
}

/**
 * Calm, theme-aware Three.js 3D spatial folio prism for the Hero section:
 * layered tactile paper cards orbiting an amber/sage agentic command ring.
 */
export function HeroAgentic3DScene({ className }: { className?: string }) {
  const hostRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const container = hostRef.current;
    if (!container || typeof window === "undefined") return;

    const reducedMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)"
    ).matches;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: true,
        powerPreference: "low-power",
      });
    } catch {
      return;
    }

    const disposables: Array<{ dispose: () => void }> = [];
    const track = <T extends { dispose: () => void }>(item: T): T => {
      disposables.push(item);
      return item;
    };

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 40);
    camera.position.set(0, 0.45, 7.6);

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.setClearColor(0x000000, 0);

    const resize = () => {
      const rect = container.getBoundingClientRect();
      const width = Math.max(160, Math.round(rect.width));
      const height = Math.max(120, Math.round(rect.height));
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      renderer.setSize(width, height, false);
    };
    resize();

    renderer.domElement.style.width = "100%";
    renderer.domElement.style.height = "100%";
    renderer.domElement.style.display = "block";
    container.appendChild(renderer.domElement);

    const ambient = new THREE.AmbientLight(0xffffff, 1.35);
    const keyLight = new THREE.DirectionalLight(0xfff7e8, 1.45);
    keyLight.position.set(3.5, 4.2, 5.5);
    const rimLight = new THREE.DirectionalLight(0xd9e8ff, 0.85);
    rimLight.position.set(-4.2, -2.1, 3.2);
    scene.add(ambient, keyLight, rimLight);

    const root = new THREE.Group();
    scene.add(root);

    let palette = getThemePalette();

    const paperMat = track(
      new THREE.MeshStandardMaterial({
        color: palette.paper,
        roughness: 0.72,
        metalness: 0.05,
      })
    );
    const inkMat = track(
      new THREE.MeshStandardMaterial({
        color: palette.ink,
        roughness: 0.45,
        metalness: 0.18,
      })
    );
    const wireMat = track(
      new THREE.MeshStandardMaterial({
        color: palette.wire,
        roughness: 0.65,
        metalness: 0.12,
        transparent: true,
        opacity: 0.7,
      })
    );
    const amberMat = track(
      new THREE.MeshStandardMaterial({
        color: palette.accentAmber,
        roughness: 0.35,
        metalness: 0.25,
      })
    );
    const sageMat = track(
      new THREE.MeshStandardMaterial({
        color: palette.accentSage,
        roughness: 0.38,
        metalness: 0.2,
      })
    );
    const blueMat = track(
      new THREE.MeshStandardMaterial({
        color: palette.accentBlue,
        roughness: 0.35,
        metalness: 0.22,
      })
    );

    // Central stacked Folio sheets (tactile workspace layers)
    const sheetGeo = track(new THREE.BoxGeometry(2.15, 1.38, 0.06));
    const sheetEdgeGeo = track(new THREE.EdgesGeometry(sheetGeo));
    const edgeLineMat = track(
      new THREE.LineBasicMaterial({
        color: palette.wire,
        transparent: true,
        opacity: 0.55,
      })
    );

    const sheets: THREE.Group[] = [];
    const offsets = [
      { y: -0.34, z: -0.34, ry: -0.22, rz: -0.05 },
      { y: 0.0, z: 0.0, ry: -0.1, rz: 0.01 },
      { y: 0.34, z: 0.34, ry: 0.04, rz: 0.04 },
    ];
    for (const [idx, cfg] of offsets.entries()) {
      const card = new THREE.Group();
      const mesh = new THREE.Mesh(sheetGeo, paperMat);
      const border = new THREE.LineSegments(sheetEdgeGeo, edgeLineMat);
      card.add(mesh, border);

      // Minimal line bars on the top sheet representing task/note rows
      if (idx === 2) {
        const dotGeo = track(new THREE.SphereGeometry(0.065, 16, 16));
        const barGeo = track(new THREE.BoxGeometry(1.15, 0.08, 0.03));
        const barShortGeo = track(new THREE.BoxGeometry(0.78, 0.075, 0.03));
        const rowColors = [sageMat, amberMat, blueMat];
        for (let r = 0; r < 3; r++) {
          const yPos = 0.32 - r * 0.32;
          const dot = new THREE.Mesh(dotGeo, rowColors[r]);
          dot.position.set(-0.76, yPos, 0.05);
          const bar = new THREE.Mesh(r === 1 ? barShortGeo : barGeo, inkMat);
          bar.position.set(r === 1 ? -0.18 : 0.0, yPos, 0.045);
          card.add(dot, bar);
        }
      }

      card.position.set(0, cfg.y, cfg.z);
      card.rotation.set(0.24, cfg.ry, cfg.rz);
      root.add(card);
      sheets.push(card);
    }

    // Dual inclined orbital agentic rings
    const outerRingGeo = track(new THREE.TorusGeometry(2.15, 0.016, 12, 84));
    const outerRing = new THREE.Mesh(outerRingGeo, wireMat);
    outerRing.rotation.set(Math.PI * 0.44, 0.25, 0.14);
    root.add(outerRing);

    const innerRingGeo = track(new THREE.TorusGeometry(1.74, 0.014, 12, 72));
    const innerRing = new THREE.Mesh(innerRingGeo, amberMat);
    innerRing.rotation.set(-Math.PI * 0.36, -0.32, 0.28);
    root.add(innerRing);

    // Three orbiting agentic node satellites (Plan · Execute · Undo)
    const nodeGeo = track(new THREE.OctahedronGeometry(0.11, 1));
    const satellites = [
      { mesh: new THREE.Mesh(nodeGeo, amberMat), radius: 2.15, speed: 0.45, phase: 0, tilt: 0.42 },
      { mesh: new THREE.Mesh(nodeGeo, sageMat), radius: 1.74, speed: -0.58, phase: 2.1, tilt: -0.52 },
      { mesh: new THREE.Mesh(nodeGeo, blueMat), radius: 2.02, speed: 0.36, phase: 4.3, tilt: 0.28 },
    ];
    for (const sat of satellites) root.add(sat.mesh);

    const applyTheme = () => {
      palette = getThemePalette();
      paperMat.color.setHex(palette.paper);
      inkMat.color.setHex(palette.ink);
      wireMat.color.setHex(palette.wire);
      edgeLineMat.color.setHex(palette.wire);
      amberMat.color.setHex(palette.accentAmber);
      sageMat.color.setHex(palette.accentSage);
      blueMat.color.setHex(palette.accentBlue);
    };

    const themeObserver = new MutationObserver(applyTheme);
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });

    const pointer = { x: 0, y: 0 };
    const onPointerMove = (e: PointerEvent) => {
      const rect = container.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      pointer.x = ((e.clientX - rect.left) / rect.width - 0.5) * 2;
      pointer.y = ((e.clientY - rect.top) / rect.height - 0.5) * 2;
    };
    const onPointerLeave = () => {
      pointer.x = 0;
      pointer.y = 0;
    };
    container.addEventListener("pointermove", onPointerMove, { passive: true });
    container.addEventListener("pointerleave", onPointerLeave);

    let inView = true;
    const io = new IntersectionObserver(
      (entries) => {
        inView = entries[0]?.isIntersecting ?? true;
      },
      { threshold: 0.05 }
    );
    io.observe(container);

    const ro = new ResizeObserver(resize);
    ro.observe(container);

    let frameId = 0;
    const start = performance.now();

    const renderFrame = (now: number) => {
      const t = (now - start) / 1000;
      const targetRotY = Math.sin(t * 0.32) * 0.18 + pointer.x * 0.24;
      const targetRotX = 0.08 + Math.cos(t * 0.26) * 0.06 + pointer.y * 0.14;
      root.rotation.y += (targetRotY - root.rotation.y) * 0.055;
      root.rotation.x += (targetRotX - root.rotation.x) * 0.055;

      sheets.forEach((card, idx) => {
        const base = offsets[idx]!;
        card.position.y = base.y + Math.sin(t * 1.15 + idx * 0.9) * 0.045;
      });

      outerRing.rotation.z = 0.14 + t * 0.12;
      innerRing.rotation.z = 0.28 - t * 0.16;

      for (const sat of satellites) {
        const angle = sat.phase + t * sat.speed;
        sat.mesh.position.set(
          Math.cos(angle) * sat.radius,
          Math.sin(angle) * sat.radius * Math.sin(sat.tilt),
          Math.sin(angle) * sat.radius * Math.cos(sat.tilt)
        );
        sat.mesh.rotation.y = t * 1.1;
        sat.mesh.rotation.x = t * 0.8;
      }

      renderer.render(scene, camera);
    };

    if (reducedMotion) {
      renderFrame(start + 1200);
    } else {
      const loop = (now: number) => {
        frameId = window.requestAnimationFrame(loop);
        if (!inView || document.hidden) return;
        renderFrame(now);
      };
      frameId = window.requestAnimationFrame(loop);
    }

    return () => {
      window.cancelAnimationFrame(frameId);
      io.disconnect();
      ro.disconnect();
      themeObserver.disconnect();
      container.removeEventListener("pointermove", onPointerMove);
      container.removeEventListener("pointerleave", onPointerLeave);
      for (const item of disposables) item.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, []);

  return (
    <div
      ref={hostRef}
      aria-hidden="true"
      className={className}
      data-landing-3d="hero-prism"
    />
  );
}

/**
 * Tactile Three.js 3D Gyroscopic Blueprint Core for the `#blueprints` section:
 * nested rotating rings around a faceted icosahedron core representing
 * repeatable Operations (Capture -> Organize -> Run -> Review).
 */
export function Blueprint3DOrbitScene({ className }: { className?: string }) {
  const hostRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const container = hostRef.current;
    if (!container || typeof window === "undefined") return;

    const reducedMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)"
    ).matches;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: true,
        powerPreference: "low-power",
      });
    } catch {
      return;
    }

    const disposables: Array<{ dispose: () => void }> = [];
    const track = <T extends { dispose: () => void }>(item: T): T => {
      disposables.push(item);
      return item;
    };

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(36, 1, 0.1, 30);
    camera.position.set(0, 0.2, 7.2);

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.setClearColor(0x000000, 0);

    const resize = () => {
      const rect = container.getBoundingClientRect();
      const width = Math.max(140, Math.round(rect.width));
      const height = Math.max(140, Math.round(rect.height));
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      renderer.setSize(width, height, false);
    };
    resize();

    renderer.domElement.style.width = "100%";
    renderer.domElement.style.height = "100%";
    renderer.domElement.style.display = "block";
    container.appendChild(renderer.domElement);

    const ambient = new THREE.AmbientLight(0xffffff, 1.3);
    const keyLight = new THREE.DirectionalLight(0xfff6e5, 1.5);
    keyLight.position.set(3, 4, 5);
    const fillLight = new THREE.DirectionalLight(0xd2e4ff, 0.85);
    fillLight.position.set(-4, -2, 3);
    scene.add(ambient, keyLight, fillLight);

    const root = new THREE.Group();
    scene.add(root);

    let palette = getThemePalette();

    const coreMat = track(
      new THREE.MeshStandardMaterial({
        color: palette.paper,
        roughness: 0.42,
        metalness: 0.15,
        flatShading: true,
      })
    );
    const wireMat = track(
      new THREE.MeshBasicMaterial({
        color: palette.ink,
        wireframe: true,
        transparent: true,
        opacity: 0.22,
      })
    );
    const ringAMat = track(
      new THREE.MeshStandardMaterial({
        color: palette.accentAmber,
        roughness: 0.32,
        metalness: 0.35,
      })
    );
    const ringBMat = track(
      new THREE.MeshStandardMaterial({
        color: palette.accentSage,
        roughness: 0.36,
        metalness: 0.28,
      })
    );
    const ringCMat = track(
      new THREE.MeshStandardMaterial({
        color: palette.wire,
        roughness: 0.55,
        metalness: 0.2,
      })
    );

    const coreGeo = track(new THREE.IcosahedronGeometry(0.86, 0));
    const coreMesh = new THREE.Mesh(coreGeo, coreMat);
    const coreWire = new THREE.Mesh(coreGeo, wireMat);
    coreWire.scale.setScalar(1.03);
    const coreGroup = new THREE.Group();
    coreGroup.add(coreMesh, coreWire);
    root.add(coreGroup);

    const ringAGeo = track(new THREE.TorusGeometry(1.42, 0.028, 16, 72));
    const ringA = new THREE.Mesh(ringAGeo, ringAMat);
    ringA.rotation.set(0.85, 0.3, 0);

    const ringBGeo = track(new THREE.TorusGeometry(1.74, 0.022, 16, 72));
    const ringB = new THREE.Mesh(ringBGeo, ringBMat);
    ringB.rotation.set(-0.62, 0.85, 0.2);

    const ringCGeo = track(new THREE.TorusGeometry(2.04, 0.016, 12, 84));
    const ringC = new THREE.Mesh(ringCGeo, ringCMat);
    ringC.rotation.set(1.2, -0.4, 0.5);

    root.add(ringA, ringB, ringC);

    // 4 checkpoint pips along the middle ring (Capture, Organize, Run, Review)
    const pipGeo = track(new THREE.SphereGeometry(0.085, 18, 16));
    const pipMats = [ringAMat, ringBMat, ringAMat, ringBMat];
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2;
      const pip = new THREE.Mesh(pipGeo, pipMats[i]);
      pip.position.set(Math.cos(a) * 1.42, Math.sin(a) * 1.42, 0);
      ringA.add(pip);
    }

    const applyTheme = () => {
      palette = getThemePalette();
      coreMat.color.setHex(palette.paper);
      wireMat.color.setHex(palette.ink);
      ringAMat.color.setHex(palette.accentAmber);
      ringBMat.color.setHex(palette.accentSage);
      ringCMat.color.setHex(palette.wire);
    };

    const themeObserver = new MutationObserver(applyTheme);
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });

    let inView = true;
    const io = new IntersectionObserver(
      (entries) => {
        inView = entries[0]?.isIntersecting ?? true;
      },
      { threshold: 0.05 }
    );
    io.observe(container);

    const ro = new ResizeObserver(resize);
    ro.observe(container);

    let frameId = 0;
    const start = performance.now();

    const renderFrame = (now: number) => {
      const t = (now - start) / 1000;
      coreGroup.rotation.y = t * 0.42;
      coreGroup.rotation.x = Math.sin(t * 0.35) * 0.25;
      ringA.rotation.z = t * 0.36;
      ringB.rotation.z = -t * 0.28;
      ringB.rotation.x = -0.62 + Math.sin(t * 0.24) * 0.14;
      ringC.rotation.y = -0.4 + t * 0.18;
      renderer.render(scene, camera);
    };

    if (reducedMotion) {
      renderFrame(start + 1500);
    } else {
      const loop = (now: number) => {
        frameId = window.requestAnimationFrame(loop);
        if (!inView || document.hidden) return;
        renderFrame(now);
      };
      frameId = window.requestAnimationFrame(loop);
    }

    return () => {
      window.cancelAnimationFrame(frameId);
      io.disconnect();
      ro.disconnect();
      themeObserver.disconnect();
      for (const item of disposables) item.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, []);

  return (
    <div
      ref={hostRef}
      aria-hidden="true"
      className={className}
      data-landing-3d="blueprint-orbit"
    />
  );
}
