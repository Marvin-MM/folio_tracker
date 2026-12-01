import { afterEach, expect, it, vi } from "vitest";
import { getWorkerForPush } from "@/lib/pwa-registration";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function registration() {
  const worker = Object.assign(new EventTarget(), { state: "installing" });
  return Object.assign(new EventTarget(), {
    active: null as typeof worker | null,
    installing: worker as typeof worker | null,
    waiting: null,
  });
}

it("rejects immediately when the first installation becomes redundant", async () => {
  const current = registration();
  vi.stubGlobal("navigator", { serviceWorker: { register: vi.fn().mockResolvedValue(current) } });
  const worker = current.installing!;
  const cleanup = vi.spyOn(worker, "removeEventListener");
  const result = expect(getWorkerForPush()).rejects.toThrow("could not install");
  await Promise.resolve();
  current.installing = null;
  worker.state = "redundant";
  worker.dispatchEvent(new Event("statechange"));
  await result;
  expect(cleanup).toHaveBeenCalledWith("statechange", expect.any(Function));
});

it("returns the registration when its first worker becomes active", async () => {
  const current = registration();
  const register = vi.fn().mockResolvedValue(current);
  vi.stubGlobal("navigator", { serviceWorker: { register } });
  const result = getWorkerForPush();
  await Promise.resolve();
  current.active = current.installing!;
  current.installing = null;
  current.active.state = "activated";
  current.active.dispatchEvent(new Event("statechange"));
  await expect(result).resolves.toBe(current);
  expect(register).toHaveBeenCalledWith("/sw.js", { scope: "/", updateViaCache: "none" });
});

it("cleans up a stalled installation, handles a late register rejection and allows retry", async () => {
  vi.useFakeTimers();
  const stalled = registration();
  const cleanup = vi.spyOn(stalled, "removeEventListener");
  const active = Object.assign(new EventTarget(), { active: { state: "activated" } });
  let rejectRegistration!: (error: Error) => void;
  const late = new Promise((_, reject) => { rejectRegistration = reject; });
  const register = vi.fn().mockResolvedValueOnce(stalled).mockReturnValueOnce(late).mockResolvedValue(active);
  vi.stubGlobal("navigator", { serviceWorker: { register } });

  for (let attempt = 0; attempt < 2; attempt++) {
    const result = expect(getWorkerForPush()).rejects.toThrow("taking too long");
    await vi.advanceTimersByTimeAsync(20_000);
    await result;
  }
  expect(cleanup).toHaveBeenCalledWith("updatefound", expect.any(Function));
  rejectRegistration(new Error("Network disconnected"));
  await expect(getWorkerForPush()).resolves.toBe(active);
  expect(vi.getTimerCount()).toBe(0);
});
