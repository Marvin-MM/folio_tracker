import { createHash } from "node:crypto";
import type { ContentHasherPort } from "../../../application/ports/outbound/hash-port";

export class NodeSha256Hasher implements ContentHasherPort {
  sha256Hex(input: string): string {
    return createHash("sha256").update(input, "utf8").digest("hex");
  }
}
