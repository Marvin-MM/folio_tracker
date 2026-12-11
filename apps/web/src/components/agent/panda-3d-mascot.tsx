"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import * as THREE from "three";
import { cn } from "@/lib/utils";

export interface Panda3DMascotProps {
  readonly size?: number;
  readonly className?: string;
}

const GAZE_TARGETS: ReadonlyArray<readonly [number, number]> = [
  [0, 0],
  [-0.42, 0.02],
  [0.42, 0.02],
  [0.03, -0.28],
  [-0.03, 0.26],
  [-0.34, -0.22],
  [0.34, 0.2],
  [0, 0],
];

let cachedFeltCanvas: HTMLCanvasElement | null = null;

function createFeltBumpTexture(): THREE.CanvasTexture | null {
  if (typeof document === "undefined") return null;
  if (!cachedFeltCanvas) {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;

    const img = ctx.createImageData(64, 64);
    let seed = 1337;
    const nextRand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };
    for (let i = 0; i < img.data.length; i += 4) {
      const grain = 112 + Math.floor(nextRand() * 34);
      img.data[i] = grain;
      img.data[i + 1] = grain;
      img.data[i + 2] = grain;
      img.data[i + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);

    ctx.strokeStyle = "rgba(180,180,180,0.22)";
    ctx.lineWidth = 0.7;
    for (let i = 0; i < 64; i++) {
      const x = nextRand() * 64;
      const y = nextRand() * 64;
      const angle = nextRand() * Math.PI * 2;
      const len = 3 + nextRand() * 6;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + Math.cos(angle) * len, y + Math.sin(angle) * len);
      ctx.stroke();
    }
    cachedFeltCanvas = canvas;
  }

  const texture = new THREE.CanvasTexture(cachedFeltCanvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(3, 3);
  return texture;
}

function buildPandaModel(bumpMap: THREE.Texture | null) {
  const root = new THREE.Group();
  const disposables: Array<{ dispose: () => void }> = [];
  const track = <T extends { dispose: () => void }>(item: T): T => {
    disposables.push(item);
    return item;
  };

  const creamMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xefece6,
      roughness: 0.92,
      metalness: 0.02,
      ...(bumpMap ? { bumpMap, bumpScale: 0.014 } : {}),
    })
  );
  const charcoalMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x1d1c1a,
      roughness: 0.9,
      metalness: 0.04,
      ...(bumpMap ? { bumpMap, bumpScale: 0.012 } : {}),
    })
  );
  const scleraMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.16,
      metalness: 0.02,
    })
  );
  const pupilMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x0d0d0c,
      roughness: 0.08,
      metalness: 0.12,
    })
  );
  const catchlightMat = track(
    new THREE.MeshBasicMaterial({ color: 0xffffff })
  );
  const noseMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x171614,
      roughness: 0.55,
      metalness: 0.06,
    })
  );

  // Tapered charcoal shoulder bust matching panda.png
  const bustGeo = track(new THREE.SphereGeometry(0.86, 24, 18, 0, Math.PI * 2, 0, Math.PI * 0.62));
  const bust = new THREE.Mesh(bustGeo, charcoalMat);
  bust.scale.set(1.02, 0.86, 0.72);
  bust.position.set(0, -1.04, -0.06);
  root.add(bust);

  const bustCapGeo = track(new THREE.CircleGeometry(0.82, 22));
  const bustCap = new THREE.Mesh(bustCapGeo, charcoalMat);
  bustCap.rotation.x = Math.PI / 2;
  bustCap.scale.set(1.02, 0.72, 1);
  bustCap.position.set(0, -1.26, -0.06);
  root.add(bustCap);

  // Soft head group (tilts gently with eye glances)
  const headGroup = new THREE.Group();
  headGroup.position.set(0, 0.22, 0);
  root.add(headGroup);

  // Off-white spherical head
  const headGeo = track(new THREE.SphereGeometry(1.0, 28, 22));
  const head = new THREE.Mesh(headGeo, creamMat);
  head.scale.set(1.05, 0.96, 0.95);
  headGroup.add(head);

  // Matte charcoal ears
  const earGeo = track(new THREE.SphereGeometry(0.35, 20, 16));
  for (const side of [-1, 1] as const) {
    const ear = new THREE.Mesh(earGeo, charcoalMat);
    ear.scale.set(1.0, 0.95, 0.72);
    ear.position.set(side * 0.74, 0.74, -0.1);
    ear.rotation.z = -side * 0.28;
    headGroup.add(ear);
  }

  // Tilted dark oval eye patches
  const patchGeo = track(new THREE.SphereGeometry(0.34, 20, 16));
  for (const side of [-1, 1] as const) {
    const patch = new THREE.Mesh(patchGeo, charcoalMat);
    patch.scale.set(0.92, 1.18, 0.34);
    patch.position.set(side * 0.39, 0.04, 0.84);
    patch.rotation.y = side * 0.32;
    patch.rotation.z = side * 0.24;
    headGroup.add(patch);
  }

  // Articulated eye pivots (sclera + pupil + specular catchlights)
  const scleraGeo = track(new THREE.SphereGeometry(0.148, 18, 14));
  const pupilGeo = track(new THREE.SphereGeometry(0.088, 16, 12));
  const glintBigGeo = track(new THREE.SphereGeometry(0.028, 10, 8));
  const glintSmallGeo = track(new THREE.SphereGeometry(0.014, 8, 8));

  const eyePivots: THREE.Group[] = [];
  for (const side of [-1, 1] as const) {
    const eyeSocket = new THREE.Group();
    eyeSocket.position.set(side * 0.37, 0.08, 0.87);
    eyeSocket.rotation.y = side * 0.2;

    const pivot = new THREE.Group();
    const sclera = new THREE.Mesh(scleraGeo, scleraMat);
    pivot.add(sclera);

    const pupil = new THREE.Mesh(pupilGeo, pupilMat);
    pupil.position.set(0, 0, 0.095);
    pivot.add(pupil);

    const glintBig = new THREE.Mesh(glintBigGeo, catchlightMat);
    glintBig.position.set(0.032, 0.034, 0.165);
    pivot.add(glintBig);

    const glintSmall = new THREE.Mesh(glintSmallGeo, catchlightMat);
    glintSmall.position.set(-0.026, -0.026, 0.162);
    pivot.add(glintSmall);

    eyeSocket.add(pivot);
    headGroup.add(eyeSocket);
    eyePivots.push(pivot);
  }

  // Small rounded inverted-triangle nose
  const noseGeo = track(new THREE.SphereGeometry(0.11, 14, 12));
  const nose = new THREE.Mesh(noseGeo, noseMat);
  nose.scale.set(1.3, 0.82, 0.72);
  nose.position.set(0, -0.17, 0.94);
  headGroup.add(nose);

  // Cute curved W-smile mouth matching panda.png
  for (const side of [-1, 1] as const) {
    const curve = new THREE.QuadraticBezierCurve3(
      new THREE.Vector3(0, -0.25, 0.935),
      new THREE.Vector3(side * 0.085, -0.355, 0.915),
      new THREE.Vector3(side * 0.165, -0.275, 0.885)
    );
    const tubeGeo = track(new THREE.TubeGeometry(curve, 10, 0.017, 6, false));
    headGroup.add(new THREE.Mesh(tubeGeo, charcoalMat));
  }

  // Subtle vertical bridge from nose to smile center
  const philtrumCurve = new THREE.LineCurve3(
    new THREE.Vector3(0, -0.19, 0.945),
    new THREE.Vector3(0, -0.255, 0.935)
  );
  const philtrumGeo = track(new THREE.TubeGeometry(philtrumCurve, 3, 0.015, 6, false));
  headGroup.add(new THREE.Mesh(philtrumGeo, charcoalMat));

  return {
    root,
    headGroup,
    eyePivots,
    dispose: () => {
      for (const item of disposables) item.dispose();
    },
  };
}

export function Panda3DMascot({ size = 104, className }: Panda3DMascotProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const pointerGaze = useRef<{ x: number; y: number } | null>(null);
  const [webglReady, setWebglReady] = useState(false);

  useEffect(() => {
    const container = hostRef.current;
    if (!container || typeof window === "undefined") return;

    let cancelled = false;
    let bootRafId: number | null = null;
    let cleanupScene: (() => void) | null = null;

    const mountScene = () => {
      if (cancelled || !hostRef.current) return;

      const prefersReducedMotion =
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;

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

      const onContextLost = (event: Event) => {
        event.preventDefault();
        if (!cancelled) setWebglReady(false);
      };
      renderer.domElement.addEventListener("webglcontextlost", onContextLost);

      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      renderer.setPixelRatio(dpr);
      renderer.setSize(size, size, false);
      renderer.setClearColor(0x000000, 0);
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.08;

      const canvas = renderer.domElement;
      canvas.style.width = `${size}px`;
      canvas.style.height = `${size}px`;
      canvas.style.display = "block";
      container.replaceChildren(canvas);

      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 20);
      camera.position.set(0, 0.05, 5.45);
      camera.lookAt(0, -0.04, 0);

      const hemi = new THREE.HemisphereLight(0xfffdf8, 0x3b3936, 1.35);
      scene.add(hemi);

      const keyLight = new THREE.DirectionalLight(0xfff9f0, 1.45);
      keyLight.position.set(2.4, 3.2, 4.2);
      scene.add(keyLight);

      const rimLight = new THREE.DirectionalLight(0xe6eefc, 1.55);
      rimLight.position.set(-2.8, 2.4, -2.4);
      scene.add(rimLight);

      const rimLightRight = new THREE.DirectionalLight(0xf6efe6, 1.15);
      rimLightRight.position.set(2.8, 1.8, -2.5);
      scene.add(rimLightRight);

      const fillLight = new THREE.DirectionalLight(0xffffff, 0.55);
      fillLight.position.set(0, -1.6, 3.2);
      scene.add(fillLight);

      const bumpTexture = createFeltBumpTexture();
      const panda = buildPandaModel(bumpTexture);
      scene.add(panda.root);

      renderer.render(scene, camera);
      if (!cancelled) setWebglReady(true);

      if (prefersReducedMotion) {
        cleanupScene = () => {
          canvas.removeEventListener("webglcontextlost", onContextLost);
          panda.dispose();
          bumpTexture?.dispose();
          renderer.dispose();
          container.replaceChildren();
        };
        return;
      }

      let rafId: number | null = null;
      let visible = true;
      let lastTime = performance.now();
      let elapsed = 0;
      let gazeIndex = 0;
      let nextGazeAt = 1.3;
      let nextBlinkAt = 3.2;
      let blinkTimer = -1;
      let currentYaw = 0;
      let currentPitch = 0;

      const step = (now: number) => {
        rafId = null;
        if (!visible || document.hidden) return;

        const delta = Math.min((now - lastTime) / 1000, 0.08);
        lastTime = now;
        elapsed += delta;

        let targetYaw = GAZE_TARGETS[gazeIndex]![0];
        let targetPitch = GAZE_TARGETS[gazeIndex]![1];

        if (pointerGaze.current) {
          targetYaw = pointerGaze.current.x * 0.44;
          targetPitch = pointerGaze.current.y * 0.3;
        } else if (elapsed >= nextGazeAt) {
          gazeIndex = (gazeIndex + 1) % GAZE_TARGETS.length;
          nextGazeAt = elapsed + 1.4 + ((gazeIndex * 37) % 10) * 0.14;
        }

        const damping = 1 - Math.exp(-delta * 6.5);
        currentYaw += (targetYaw - currentYaw) * damping;
        currentPitch += (targetPitch - currentPitch) * damping;

        let eyeScaleY = 1;
        if (elapsed >= nextBlinkAt && blinkTimer < 0) {
          blinkTimer = 0;
          nextBlinkAt = elapsed + 3.4 + ((Math.floor(elapsed * 13) % 10) * 0.24);
        }
        if (blinkTimer >= 0) {
          blinkTimer += delta;
          const duration = 0.15;
          if (blinkTimer >= duration) {
            blinkTimer = -1;
            eyeScaleY = 1;
          } else {
            const phase = blinkTimer / duration;
            eyeScaleY = 1 - Math.sin(phase * Math.PI) * 0.9;
          }
        }

        for (const pivot of panda.eyePivots) {
          pivot.rotation.y = currentYaw;
          pivot.rotation.x = currentPitch;
          pivot.scale.y = eyeScaleY;
        }

        panda.headGroup.rotation.y = currentYaw * 0.22;
        panda.headGroup.rotation.x = currentPitch * 0.16;
        panda.root.position.y = Math.sin(elapsed * 1.5) * 0.025;

        renderer.render(scene, camera);
        rafId = window.requestAnimationFrame(step);
      };

      const startLoop = () => {
        if (rafId !== null || !visible || document.hidden) return;
        lastTime = performance.now();
        rafId = window.requestAnimationFrame(step);
      };

      const stopLoop = () => {
        if (rafId !== null) {
          window.cancelAnimationFrame(rafId);
          rafId = null;
        }
      };

      const onVisibilityChange = () => {
        if (document.hidden) stopLoop();
        else startLoop();
      };
      document.addEventListener("visibilitychange", onVisibilityChange);

      let observer: IntersectionObserver | null = null;
      if (typeof IntersectionObserver !== "undefined") {
        observer = new IntersectionObserver(
          ([entry]) => {
            visible = Boolean(entry?.isIntersecting);
            if (visible) startLoop();
            else stopLoop();
          },
          { threshold: 0.05 }
        );
        observer.observe(container);
      }

      startLoop();

      cleanupScene = () => {
        stopLoop();
        canvas.removeEventListener("webglcontextlost", onContextLost);
        document.removeEventListener("visibilitychange", onVisibilityChange);
        observer?.disconnect();
        panda.dispose();
        bumpTexture?.dispose();
        renderer.dispose();
        container.replaceChildren();
      };
    };

    // Paint the panel + instant 2D Panda on frame 1 before initializing WebGL
    bootRafId = window.requestAnimationFrame(() => {
      bootRafId = null;
      mountScene();
    });

    return () => {
      cancelled = true;
      if (bootRafId !== null) {
        window.cancelAnimationFrame(bootRafId);
      }
      cleanupScene?.();
      cleanupScene = null;
    };
  }, [size]);

  const fallbackSize = Math.round(size * 0.74);

  return (
    <div
      role="img"
      aria-label="Panda, your Folio workspace assistant"
      data-testid="panda-3d-mascot"
      onPointerMove={(event) => {
        const rect = event.currentTarget.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        const nx = ((event.clientX - rect.left) / rect.width) * 2 - 1;
        const ny = ((event.clientY - rect.top) / rect.height) * 2 - 1;
        pointerGaze.current = {
          x: Math.max(-1, Math.min(1, nx)),
          y: Math.max(-1, Math.min(1, ny)),
        };
      }}
      onPointerLeave={() => {
        pointerGaze.current = null;
      }}
      className={cn(
        "relative inline-flex items-center justify-center select-none",
        className
      )}
      style={{ width: size, height: size }}
    >
      <Image
        src="/panda.png"
        alt="Panda"
        width={fallbackSize}
        height={fallbackSize}
        className={cn(
          "pointer-events-none object-contain transition-opacity duration-150",
          webglReady ? "opacity-0" : "opacity-100"
        )}
        priority
      />
      <div
        ref={hostRef}
        aria-hidden="true"
        className={cn(
          "absolute inset-0 flex items-center justify-center transition-opacity duration-150",
          webglReady ? "opacity-100" : "opacity-0"
        )}
      />
    </div>
  );
}
