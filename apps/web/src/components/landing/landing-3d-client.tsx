"use client";

import dynamic from "next/dynamic";
import { OrbitSculpture } from "./landing-art";

const HeroAgentic3DScene = dynamic(
  () => import("./landing-3d-scenes").then((mod) => mod.HeroAgentic3DScene),
  { ssr: false }
);

const Blueprint3DOrbitScene = dynamic(
  () => import("./landing-3d-scenes").then((mod) => mod.Blueprint3DOrbitScene),
  {
    ssr: false,
    loading: () => <OrbitSculpture />,
  }
);

export function HeroSpatial3DCanvas({ className }: { className?: string }) {
  return <HeroAgentic3DScene className={className} />;
}

export function BlueprintSpatial3DOrbit({ className }: { className?: string }) {
  return <Blueprint3DOrbitScene className={className} />;
}
