export interface BustRegistryCacheUseCase {
  execute(): { busted: true; timestampMs: number };
}
