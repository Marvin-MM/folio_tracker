# Deploy Folio on Vercel and k3s

`apps/web` stays on Vercel at `https://folio.renult.xyz`. Only `apps/agent-api` runs on k3s at `https://agent-api.renult.xyz`. Both use the same production Turso database and shared Upstash Redis. Keep Inngest functions registered at the Vercel web app’s `/api/inngest` route. The agent sends reminder events and Vercel runs the workers.

## Quick Start: Single-File k3s Deploy & CI/CD (`barrest0/agent-api`)

The active deployment pipeline uses:
- **Single-file k3s manifest**: [`infra/k3s/k8s-agent-deploy.yaml`](./k8s-agent-deploy.yaml) (`Namespace`, `ConfigMap`, `Secret`, `Deployment` for `docker.io/barrest0/agent-api`, `PDB`, `HPA`, `Service`, and `nginx` `Ingress` with TLS + unbuffered SSE streaming).
- **CI/CD workflow**: [`.github/workflows/agent-api-ci.yml`](../../.github/workflows/agent-api-ci.yml) (Static Analysis → Tests → Security Scan → Docker + Smoke Test + Trivy → Push to `docker.io/barrest0/agent-api` → **Turso DB migration in CI (`bun run db:migrate`)** → SSH k3s rolling image update).
- Legacy `.github/workflows/deploy-production.yml` and older helper manifests remain in place for reference, with the legacy workflow disabled.

### Initial Cluster Bootstrap
```bash
# 1. Copy the manifest, populate real secrets (never commit secret values), and apply once:
kubectl apply -f infra/k3s/k8s-agent-deploy.yaml

# Or create/update the secret cleanly from an untracked env file:
kubectl -n folio-agent create secret generic folio-agent-secrets \
  --from-env-file=infra/k3s/.env.agent \
  --dry-run=client -o yaml | kubectl apply -f -
```

### Required GitHub Actions Secrets & Variables (`.github/workflows/agent-api-ci.yml`)
| Secret / Variable | Purpose |
| --- | --- |
| `DOCKERHUB_USERNAME`, `DOCKERHUB_TOKEN` | Push `docker.io/barrest0/agent-api` (`sha-<sha>`, `latest`, semver tags) |
| `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN` | Run `bun run db:migrate` directly in CI before rolling pods |
| `VPS_HOST`, `VPS_USER`, `VPS_SSH_KEY`, `VPS_SSH_PORT` (optional, default `22`) | SSH into k3s VPS to run `kubectl -n folio-agent set image` & `rollout status` |
| `AGENT_API_HEALTH_URL` (optional repo variable) | e.g. `https://agent-api.renult.xyz/readyz` post-rollout readiness check |

---

## 1. Vercel project settings

In the existing Vercel project, configure the following.

| Setting | Value |
| --- | --- |
| Production branch | `main` |
| Framework | Next.js |
| Root Directory | `apps/web` |
| Include source files outside the Root Directory | Enabled |
| Install Command | `bun install --frozen-lockfile` |
| Build Command | `bun run build` |
| Output Directory | Framework default |
| Node.js Version | 22.x |

Remove the old pnpm overrides, including any build command that invokes a migration. The root `bun.lock` selects Bun for dependencies. Vercel still uses Node.js for Next.js. Vercel’s Git integration deploys `main` (production) and preview branches directly from the Vercel dashboard, so no Vercel CLI deploy step or `VERCEL_TOKEN` is needed in GitHub Actions. If you want Vercel to wait for CI before promoting production, configure Vercel Deployment Checks against the `checks` job and keep database migrations additive and backward compatible while deployments overlap. [Vercel monorepo settings](https://vercel.com/docs/monorepos) · [Vercel package managers](https://vercel.com/docs/package-managers)

Set these production variables in addition to the existing authentication, Inngest, email and push configuration.

| Vercel variable | Production value or scope |
| --- | --- |
| `BETTER_AUTH_URL` | `https://folio.renult.xyz` |
| `NEXT_PUBLIC_AGENT_API_URL` | `https://agent-api.renult.xyz` at build time |
| `AGENT_API_INTERNAL_URL` | `https://agent-api.renult.xyz` for server calls |
| `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN` | The production Turso primary |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | The same production Redis as the agent |
| `AGENT_JWT_SECRET` | Same on both apps, or use an Ed25519 private key on Vercel and matching public key on k3s |
| `AGENT_INTERNAL_SECRET`, `AI_SECRETS_ENCRYPTION_KEY`, `ADMIN_EMAILS` | Match the agent configuration |

Register `https://folio.renult.xyz/api/auth/callback/google` in the Google OAuth client. For local development, register `http://localhost:3000/api/auth/callback/google` or the exact loopback origin configured in `BETTER_AUTH_URL`. Use separate preview credentials and data when exercising preview sign-in or Panda. Explicitly allow the preview origin through its agent deployment’s `WEB_APP_ORIGIN` when needed. [Google OAuth redirect requirements](https://developers.google.com/identity/protocols/oauth2/web-server)

## 2. Bootstrap the k3s namespace

Run these from a checkout on the VPS or an operator workstation with a trusted Kubernetes context. The release account only needs the dedicated namespace.

```bash
kubectl config current-context
kubectl create namespace folio-agent --dry-run=client -o yaml | kubectl apply -f -
kubectl apply -f infra/k3s/release-access.yaml

install -m 600 infra/k3s/.env.agent.example "$HOME/.folio-agent.env"
# Fill in the private file from your secret store before applying it.
kubectl -n folio-agent create secret generic folio-agent-runtime \
  --from-env-file="$HOME/.folio-agent.env" --dry-run=client -o yaml | kubectl apply -f -
```

Set `WEB_APP_ORIGIN=https://folio.renult.xyz`, production Turso and Upstash credentials, the matching JWT verifier configuration, encryption and internal-call secrets, and the Inngest event key. Keep `INNGEST_DEV` unset. To use Ed25519, place `AGENT_JWT_PUBLIC_KEY` in the agent Secret and remove `AGENT_JWT_SECRET` from it. Encode PEM newlines as literal `\n` in the env file. Provider credentials belong in the encrypted AI registry. Change shared secrets on both services as part of the same release.

Create a Docker Hub pull secret using a separate read-only access token. Run this in a trusted shell with `DOCKERHUB_PULL_USERNAME` and `DOCKERHUB_PULL_TOKEN` set.

```bash
kubectl -n folio-agent create secret docker-registry dockerhub-pull \
  --docker-server=https://index.docker.io/v1/ \
  --docker-username="$DOCKERHUB_PULL_USERNAME" \
  --docker-password="$DOCKERHUB_PULL_TOKEN" \
  --dry-run=client -o yaml | kubectl apply -f -
kubectl get apiservice v1beta1.metrics.k8s.io
kubectl top nodes
```

The HPA maintains two replicas and scales to four at 65% average requested CPU. Metrics Server must be available. Allow capacity for one extra pod during a rolling update. The manifest sets CPU requests because utilization-based HPA uses them as its denominator. Its initial memory and CPU values should be checked against your actual traffic and ONNX usage. The workflow builds a Linux amd64 image for amd64 k3s nodes. [K3s packaged components](https://docs.k3s.io/installation/packaged-components) · [Kubernetes HPA](https://kubernetes.io/docs/tasks/run-application/horizontal-pod-autoscale/)

Give the non-root SSH release user a kubeconfig for the Kubernetes identity `folio-agent-release` or adapt the RoleBinding to your existing release identity. Set the default context for noninteractive SSH and keep its kubeconfig at mode `600`. The CI release identity can apply workloads in this namespace, so protect its key like a deployment credential.

```bash
kubectl auth can-i patch deployments -n folio-agent
kubectl auth can-i patch deployments -n default
```

The first check should say `yes` and the second `no`. Run both as the SSH release user.

## 3. DNS, Nginx and the first release

Point `agent-api.renult.xyz` at the VPS. Issue a certificate for that exact host using your existing Nginx/ACME setup. Nginx on a k3s node can target the agent’s ClusterIP, and k3s balances traffic across ready replicas. Keep port 4000 private.

The Service can be created before the first workload rollout so Nginx can be configured in advance.

```bash
kubectl -n folio-agent create service clusterip folio-agent-api \
  --tcp=4000:4000 --dry-run=client -o json |
  jq '.spec.selector = {"app.kubernetes.io/name":"folio-agent-api"} | .spec.ports[0].name = "http" | .spec.ports[0].targetPort = "http"' |
  kubectl apply --server-side --field-manager=folio-agent-release -f -
kubectl -n folio-agent get service folio-agent-api -o jsonpath='{.spec.clusterIP}{"\n"}'
```

Copy [the Nginx template](nginx-agent-api.conf) into your site configuration. Replace the sample ClusterIP with that value, then run `sudo nginx -t` and reload Nginx. Preserve the streaming settings so chat reaches the browser as it is generated. If Nginx is on a different machine outside the cluster network, use a private upstream reachable from it and restrict that upstream to Nginx’s source addresses.

## 4. GitHub Actions

Configure [the production workflow](../../.github/workflows/deploy-production.yml). Restrict the GitHub `production` environment to your protected `main` branch.

| Location | Names |
| --- | --- |
| Repository secrets used by the image job | `DOCKERHUB_USERNAME`, `DOCKERHUB_TOKEN` |
| Repository variable | `DOCKERHUB_REPOSITORY` as `owner/repository`, without a tag |
| Production environment secrets | `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`, `K3S_SSH_PRIVATE_KEY`, `K3S_SSH_KNOWN_HOSTS` |
| Production environment variables | `K3S_SSH_HOST`, `K3S_SSH_USER`, optionally `K3S_SSH_PORT` |

Use a Docker Hub push token restricted to the image repository. Set `K3S_SSH_KNOWN_HOSTS` from a trusted copy of the VPS host public key, with `[host]:port` syntax for a nonstandard port.

Dispatch **Deploy Folio production** on `main` for the first release. Later code changes on `main` trigger it automatically. It tests the checkout, builds and smokes the agent container, and pushes a commit tag to Docker Hub. The production job migrates shared Turso once, uses SSH to apply the same immutable digest to k3s, and verifies the HTTPS readiness endpoint. Kubernetes pulls the image directly from Docker Hub, while `apps/web` is built and deployed independently by Vercel’s dashboard Git integration on `main`.

**Run database migrations from the release job** (never inside Vercel builds, container startup, or pod init containers). Because Vercel deploys `apps/web` automatically on push to `main` in parallel with the k3s workflow, always keep schema migrations additive and backward compatible (expand-and-contract) so both the outgoing and incoming app versions run safely while a rollout completes. For a recovery or first manual migration before pushing a breaking release, run `bun run db:migrate` from the repository root of the exact release checkout with the production Turso URL and token injected securely. Use a single operator when doing this manually, and take a backup before any destructive schema change.

## 5. Verify and roll back

```bash
kubectl -n folio-agent rollout status deployment/folio-agent-api
kubectl -n folio-agent get deploy,pods,svc,hpa,pdb
curl -fsS https://agent-api.renult.xyz/readyz
curl -fsS https://agent-api.renult.xyz/health
curl -sS -o /dev/null -w '%{http_code}\n' https://agent-api.renult.xyz/v1/auth/me
```

Expect `401` for the last check. Verify Google sign-in on Vercel, then send a Panda message as a regular user and look for streamed output. Verify the Inngest workspace points at `https://folio.renult.xyz/api/inngest`.

To reapply or roll back the agent, render a known good digest and apply it with the same field manager. Roll back the web deployment in Vercel as needed. The previous images must support the schema already migrated by the release.

```bash
bash infra/k3s/render-agent.sh 'docker.io/owner/repo@sha256:<64-digit-digest>' |
  kubectl apply --server-side --field-manager=folio-agent-release -f -
kubectl -n folio-agent rollout status deployment/folio-agent-api
```

## Local sign-in and mixed modes

Open the web origin specified by `BETTER_AUTH_URL`. Folio moves between loopback host aliases before starting Google OAuth so the state cookie belongs to the registered callback host. The web process must be able to resolve and connect to Google’s OAuth endpoints for the token exchange.

Both `next dev` and a local `next start` use the same-origin Panda route. Set the serving process’s `AGENT_API_INTERNAL_URL` to the current local agent origin and start the agent with the same database and JWT settings. The browser can keep using a previously built web artifact when only the local agent port changes. A deployed Vercel build uses `NEXT_PUBLIC_AGENT_API_URL` directly, so rebuild when the public agent origin changes.
