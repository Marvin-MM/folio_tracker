export function registerFolioWorker() {
  return navigator.serviceWorker.register("/sw.js", {
    scope: "/",
    updateViaCache: "none",
  });
}

export function getWorkerForPush(): Promise<ServiceWorkerRegistration> {
  return new Promise((resolve, reject) => {
    let registration: ServiceWorkerRegistration | undefined;
    let worker: ServiceWorker | null = null;
    let finished = false;
    const timer = setTimeout(() => finish(new Error(
      "Folio’s service worker is taking too long to start. Check your connection and try again."
    )), 20_000);

    function finish(error?: unknown) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      registration?.removeEventListener("updatefound", observe);
      worker?.removeEventListener("statechange", observe);
      if (registration && error === undefined) resolve(registration);
      else reject(error);
    }

    function observe() {
      if (!registration) return;
      if (registration.active?.state === "activated") return finish();
      const next = registration.installing ?? registration.waiting ?? registration.active;
      if (next && next !== worker) {
        worker?.removeEventListener("statechange", observe);
        worker = next;
        worker.addEventListener("statechange", observe);
      }
      if (worker?.state === "redundant") {
        finish(new Error("Folio’s service worker could not install. Check your connection and try again."));
      }
    }

    registerFolioWorker().then(current => {
      if (finished) return;
      registration = current;
      current.addEventListener("updatefound", observe);
      observe();
    }).catch(finish);
  });
}
