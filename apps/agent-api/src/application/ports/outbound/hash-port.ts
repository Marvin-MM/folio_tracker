export interface ContentHasherPort {
  sha256Hex(input: string): string;
}
