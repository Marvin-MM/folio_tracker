import Image from "next/image";
import { cn } from "@/lib/utils";

export function PandaIcon({ size = 20, className }: { size?: number; className?: string }) {
  return <Image src="/panda.png" alt="" width={size} height={size} className={cn("shrink-0 object-contain", className)} />;
}
