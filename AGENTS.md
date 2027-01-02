# Atlas Project Guide for AI Agents

## ⚠️ CRITICAL INSTRUCTIONS FOR AI AGENTS

### 1. Git & Deploy Policy

**Agents MAY branch, commit, push, open/rebase PRs, merge to `main` and
`flux reconcile` when needed** (see "Development Workflow" in §4). **For a big
change, wait for the user's approval before merging to `main`** — merging is
the deployment.

- Never commit on `main`: feature branch → Conventional Commit → push → PR →
  rebase on `origin/main` (`--force-with-lease`) → rebase merge
  (`gh pr merge <pr> --rebase`, `--admin` if branch policy blocks it) → delete
  the branch → `git checkout main && git pull --ff-only`.
- **Small change** (one app's values/resources, a new HTTPRoute, docs) → merge directly.
- **Big change** → open + rebase the PR, link it, and wait for approval before
  merging. Big = restarts stateful apps holding real data (media PVCs, CNPG,
  zot, palworld), touches several apps at once, changes Gateways/DNS/OIDC/cert
  issuers, deletes resources or changes `prune`, or has an unclear rollback.
  When unsure, treat it as big.
- Never amend commits or force-push `main`.

### 2. Documentation Policy

**ALWAYS UPDATE THIS FILE (AGENTS.md) IF YOU MAKE ANY CHANGES TO THE PROJECT**

Whenever you modify the codebase:

- Add/update relevant sections in this AGENTS.md file
- Document new apps, components, versions, or configurations
- Update directory structure if files are added/removed
- Update the "Last Updated" date at the end of this file
- Include the AGENTS.md update in the same commit/PR as the change

---

## Project Overview

**Atlas** is RPCU's GitOps repository for the **production** workload cluster,
built with Flux CD. It is a **single-cluster application repo** — the heavy
platform lifting (cluster provisioning, CNI, storage drivers, Gateway
controller, Vault auth, cert-manager, base ExternalDNS) is delivered by the
**argus** repo (`../argus`, <https://github.com/RPCU/argus.git>) via Sveltos
ClusterProfiles pushed from the mgmt cluster. Atlas layers the actual
applications (a media stack) and the production-cluster-specific glue on top.

### How the cluster is bootstrapped

1. The production cluster is a CAPI/CAPO-provisioned OpenStack workload cluster
   managed from the argus **mgmt** cluster.
2. Sveltos (on mgmt) deploys Cilium, the Flux Operator + FluxInstance, ESO +
   the `vault-backend` ClusterSecretStore, cert-manager + `vault-issuer`,
   Gateway API + kgateway + the internal `https` Gateway
   (`*.production.rpcu.lan`), ExternalDNS (Designate), the Cinder CSI, and
   csi-driver-nfs — all gated by `sveltos.argus.rpcu.io/*: enabled` labels on
   the CAPI `Cluster` CR.
3. The FluxInstance's own sync points at argus (`./infrastructure/fluxcd/operator`,
   GitRepository `flux-system` in ns flux-system).
4. Atlas plugs in via its own `GitRepository` + `Kustomization` CRs
   (`clusters/production/gitrepository.yaml` + `flux-kustomization.yaml`):
   Flux additionally pulls `https://github.com/RPCU/atlas.git` (branch main)
   and reconciles `./clusters/production`.

### Cross-repo coupling with argus (IMPORTANT)

Atlas resources depend on objects that are **NOT defined in this repo**:

| Dependency (argus/Sveltos-owned)                                                              | Consumed by (atlas)                                                                                                                                         |
| --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GitRepository `flux-system` (the argus repo itself)                                           | `crossplane.yaml` + `crossplane-zitadel.yaml` Flux Kustomizations (source argus paths `./infrastructure/crossplane`, `./infrastructure/crossplane-zitadel`) |
| `vault-backend` ClusterSecretStore (Sveltos `vault-auth` add-on)                              | every `ExternalSecret`/`PushSecret` in this repo                                                                                                            |
| kgateway controller + GatewayClass + `gwp-static-ip` GatewayParameters                        | `infrastructure/kgateway/gateway.yaml` (`https-external` Gateway)                                                                                           |
| Internal `https` Gateway `*.production.rpcu.lan` (Sveltos `gateway-api` add-on)               | radarr/prowlarr/qbittorrent HTTPRoutes                                                                                                                      |
| cert-manager install (Sveltos `cert-manager` add-on)                                          | `infrastructure/cert-manager/clusterissuer.yaml` (ACME ClusterIssuer)                                                                                       |
| HelmRepository `external-dns` (ns `internal-dns`, argus base)                                 | `infrastructure/external-dns/helmrelease.yaml` (Cloudflare instance)                                                                                        |
| StorageClasses: `csi-cinder-sc-delete` (default, RWO) + `ceph-cephfs` (RWX)                   | all PVCs (see Storage section)                                                                                                                              |
| Shared Zitadel org/projects (argus openstack overlay owns the platform)                       | `clusters/production/crossplane/oidc-*.yaml` (reference org/project by literal external ID)                                                                 |
| DragonflyDB operator (argus Sveltos `dragonfly` add-on, label-gated)                          | `clusters/production/zot/dragonfly.yaml` (zot's Redis remoteCache)                                                                                          |
| Zitadel `groupsClaim` Action + the org's roles (argus openstack overlay)                      | `gateway.yaml` rawConfig uses `jwt.groups` for per-group tiered rate limits (`rpcu-admin` / `public-admin` / `public-user`)                                 |
| kube-prometheus-stack (Sveltos `monitoring` add-on)                                           | `clusters/production/palworld/servicemonitor.yaml` — MUST carry `release: kube-prometheus-stack`                                                            |
| kro (argus Sveltos `kro` add-on, Flux Kustomization `kro`) + ExternalDNS reading ListenerSets | `infrastructure/actual-budget/` (RGD `actualbudget`, per-user Actual servers)                                                                               |

If something in atlas fails to reconcile, check whether its argus-side
prerequisite (Sveltos add-on label, Vault path, shared Gateway) exists first.

---

## 1. Directory Structure

### Root Level

- `clusters/production/` - The single cluster's configuration (Flux sync root)
- `infrastructure/` - Production-cluster-specific infrastructure glue
- `devenv.nix` / `devenv.yaml` / `devenv.lock` - Development environment
- `.envrc` - Direnv shell environment loader
- `.yamllint` - YAML linting rules
- `renovate.json5` - Renovate dependency-update configuration
- `README.md` - Project overview

### clusters/production/ - Cluster Configuration

Key files (all listed in `kustomization.yaml`, the kustomize build root that
the `atlas` Flux Kustomization reconciles):

- `kustomization.yaml` - Master orchestration file (Flux Kustomizations + the 4 app dirs)
- `gitrepository.yaml` - Flux `GitRepository` `atlas` (`https://github.com/RPCU/atlas.git`, branch main, interval 1m)
- `flux-kustomization.yaml` - Flux `Kustomization` `atlas` → `./clusters/production` (self-reconciling root, interval 10m)
- `cert-manager.yaml` - Flux Kustomization `cert-manager-issuer` → `./infrastructure/cert-manager` (wait: true)
- `kgateway.yaml` - Flux Kustomization `kgateway-external` → `./infrastructure/kgateway` (wait: true)
- `external-dns.yaml` - Flux Kustomization `external-dns` → `./infrastructure/external-dns` (wait: true)
- `cnpg.yaml` - Flux Kustomization `cnpg` → `./infrastructure/cnpg` (wait: true) — installs the CloudNativePG operator + CRDs consumed by jellystat's Postgres `Cluster`
- `volsync.yaml` - Flux Kustomization `volsync` → `./infrastructure/volsync` (wait: true) — VolSync operator + CRDs, Cinder `VolumeSnapshotClass`
- `backups.yaml` - Flux Kustomization `backups` → `./infrastructure/backups` (dependsOn volsync, wait: true) — one folder per backed-up app
- `actual-budget.yaml` - TWO Flux Kustomizations: `actual-budget` → `./infrastructure/actual-budget` (dependsOn kro, crossplane-zitadel, volsync; wait: true) — the `ActualBudget` kind and its hostname policy; and `actual-budgets` → `./clusters/production/actual-budgets` (dependsOn actual-budget, **prune: false**) — the per-user instances
- `crossplane.yaml` - Flux Kustomization `crossplane` → **argus** `./infrastructure/crossplane` (sourceRef GitRepository `flux-system`, i.e. the argus repo — the path does not exist in atlas)
- `crossplane-zitadel.yaml` - Flux Kustomization `crossplane-zitadel` → **argus** `./infrastructure/crossplane-zitadel` (dependsOn crossplane). Provider package only.
- `crossplane-resources.yaml` - Flux Kustomization `crossplane-resources` → `./clusters/production/crossplane` (dependsOn crossplane-zitadel, **prune: false**)

**crossplane/** - Zitadel ProviderConfig + OIDC apps (ns `zitadel`)

- `namespace.yaml` - Namespace `zitadel`
- `external-secret.yaml` - ESO `ExternalSecret` `crossplane-provider-zitadel` ← Vault `secrets-production/zitadel/crossplane` (property `credentials`, a Zitadel JWT-profile JSON, populated out of band) via the `vault-backend` ClusterSecretStore
- `providerConfig.yaml` - Zitadel `ProviderConfig` `default` (`zitadel.didactiklabs.io/v1beta1`) → that secret
- `oidc-jellyfin.yaml` - `Oidc` app for jellyfin's in-app SSO plugin (redirect URIs at `jellyfin.rpcu.io/sso/...` + TwoFactorAuth callback), project `370001231784969038` ("public"), connection secret `jellyfin-oidc` → ns media
- `oidc-radarr.yaml` / `oidc-prowlarr.yaml` / `oidc-qbittorrent.yaml` - `Oidc` apps for the oauth2-proxy fronting each app (redirect `https://<app>.production.rpcu.lan/oauth2/callback`), project `370001231734928333` ("administration"), connection secrets `<app>-oidc` → ns media
- `oidc-jellystat.yaml` - `Oidc` app for jellystat's oauth2-proxy (redirect `https://jellystat.production.rpcu.lan/oauth2/callback`), project `370001231734928333` ("administration"), connection secret `jellystat-oidc` → ns media
- `oidc-jellysweep.yaml` - `Oidc` app for jellysweep's **native** OIDC login (redirect `https://jellysweep.rpcu.io/auth/oidc/callback`), project `370001231784969038` ("public"), **role assertion enabled** (id/access token + userinfo) so the argus `groupsClaim` action surfaces the `groups` claim jellysweep matches against `admin_group: public-admin`. Connection secret `jellysweep-oidc` → ns media
- `oidc-zot.yaml` - `Oidc` app for the **zot** container registry's **native** OIDC web-UI login (redirect `https://zot.rpcu.io/zot/auth/callback/oidc`), project `370001231734928333` ("administration"), **role assertion enabled** so the argus `groupsClaim` action surfaces the `groups` claim zot matches against its `admin` group ACL. Connection secret `zot-oidc` → **ns registry** (not media)
- `oidc-sparkyfitness.yaml` - `Oidc` app for SparkyFitness's **native** OIDC login (redirect `https://fit.rpcu.io/api/auth/sso/callback/zitadel`; the path ends in the env provider slug), project `370001231784969038` ("public"), **role assertion enabled** so the `groups` claim carries `public-admin` (SparkyFitness admin). Connection secret `sparkyfitness-oidc` → **ns fitness**
- `oidc-dawarich.yaml` - `Oidc` app for Dawarich's **native** OIDC login (omniauth `openid_connect`, discovery; redirect `https://dawarich.rpcu.io/users/auth/openid_connect/callback`), project `370001231784969038` ("public"), no role assertion (Dawarich has no group→admin mapping). Connection secret `dawarich-oidc` → **ns dawarich**
- `oidc-omnibus.yaml` - `Oidc` app for Omnibus' **native** OIDC login (NextAuth provider `oidc`, redirect `https://omnibus.rpcu.io/api/auth/callback/oidc`), project `370001231784969038` ("public"), **role assertion enabled** so the `groups` claim carries `public-admin` (Omnibus admin group). Connection secret `omnibus-oidc` → ns media
- `oidc-komga.yaml` - `Oidc` app for Komga's **native** OIDC login (Spring registration `zitadel`, redirect `https://komga.rpcu.io/login/oauth2/code/zitadel`), project `370001231784969038` ("public"), no role assertion (Komga has no group→role mapping). Connection secret `komga-oidc` → ns media
- `oidc-airtrail.yaml` - `Oidc` app for AirTrail's **native** OIDC login (discovery; redirect `https://airtrail.rpcu.io/login`), project `370001231784969038` ("public"), no role assertion. Connection secret `airtrail-oidc` → **ns airtrail**
- `oidc-ente-code.yaml` - `Oidc` app for the **Ente code page** (`photos-code.rpcu.io`, redirect `/callback`, code flow + PKCE, no refresh tokens), project `370001231784969038` ("public"). Connection secret `ente-code-oidc` → **ns ente**
- `oidc-ente-immich.yaml` - `Oidc` app for the **Ente-to-Immich bridge's setup page** (`photos-code.rpcu.io/apps`, redirect `/apps/callback`), project "public". Connection secret `ente-immich-oidc` → **ns ente**

> **Shared Zitadel ownership.** The Zitadel org `rpcu` (`369994019545117645`)
> and its projects are OWNED by the argus openstack cluster overlay. Atlas
> only manages its own `Oidc` apps and references org/project by **literal
> external ID** (an `orgIdRef`/`projectIdRef` would never resolve here).
> `crossplane-resources` is `prune: false` so removing an Oidc from Git does
> not delete the live Zitadel app — clean up manually and beware two clusters
> fighting over the same external object.

**Apps** (all in namespace `media`; the namespace is declared in
`jellyfin/namespace.yaml` with `kustomize.toolkit.fluxcd.io/prune: disabled`):

- `jellyfin/` - Media server, image `jellyfin/jellyfin:12.4`
  - `deploy.yaml` - Deployment (`replicas: 1`, Recreate, requests-only resources, postStart sed on the jellyfin-web bundle (library page size: no paging by default), GPU passthrough TODO/commented). Probes all hit `/health` (includes a SQLite DB check): `startupProbe` 10s×30 (5 min to boot), readiness timeout 5s, liveness 30s period / 10s timeout / 5 failures, `terminationGracePeriodSeconds: 30`. The old 1s-timeout liveness probe kept killing it mid-startup on the CPU-contended workers.
  - `service.yaml` - ClusterIP 8096, `appProtocol: kubernetes.io/wss` (WebSocket)
  - `httproute.yaml` - **Public**: `jellyfin.rpcu.io` on the `https-external` Gateway, 3600s timeouts. No oauth2-proxy — auth is the in-app Zitadel SSO plugin
  - `pvc.yaml` - `config` 10Gi RWO, `cache` 30Gi RWO, `transcodes` 100Gi RWO (default SC = Cinder). Media libraries served from the shared `media` PVC via subPath
  - `cm.yaml` + `custom-css-cm.yaml` - jellyfin-web `config.json` + custom CSS (`custom.css` is mounted but nothing loads it: the live theme is **ElegantFin**, imported from jsDelivr by Dashboard → Branding → Custom CSS, stored in `branding.xml` on the config PVC, not in git)
  - `branding/` - RPCU branding matching the homepage (Glance `theme` colours, logo). ConfigMap `jellyfin-branding` (`configMapGenerator`, mounted at `/branding`; a change **restarts Jellyfin**). `apply.sh` runs from postStart: copies the images to `web/rpcu/`, links `rpcu.css` and `rpcu.js` in `index.html`, replaces favicon/touch icon and the PWA `manifest.json`. `rpcu.css` only overrides ElegantFin variables and the header/splash/login logos (doubled selectors, since the Custom CSS is injected later); keep it in sync with `glance.yml` `theme`. The admin dashboard does not load ElegantFin and keeps the stock look. Images are committed as `*.img` (Flux drops `*.png`). After a Jellyfin upgrade, check that the `sed` patterns in `apply.sh` still match `index.html`. `rpcu.js` starts each browser once on 12's "Legacy" layout, the look from before 12: ElegantFin does not fully support the default "Modern" one. People can still pick Modern (Settings > Display, "Auto").
  - **Upgrades**: plugins live on the `config` PVC, not in git, and are built per server line (.NET 9 for 10.11, .NET 10 for 12). First check that "Jellyfin Security" (the only sign-in) has a version for the target. The old builds start on 12, Jellyfin then downloads the matching ones by itself ("Update Plugins" at start): **restart the pod once** when the log says `Plugin installed`. The RPCU Party plugin (repo `RPCU/party`, `jellyfin-bridge/`; init container `party-bridge` copies it, image tag = the repo's commit) must be rebuilt for each version and bumped with it. The database migration is one-way: take a backup of `jellyfin-config` first. **Going back** = restore that backup from volsync-ui (it holds the pod), and revert the image tag before the restore ends.
  - **API clients**: since 12 only `Authorization: MediaBrowser Token="..."` and `?ApiKey=` are accepted; `X-Emby-Token`, `X-Emby-Authorization`, `api_key=` and the `/emby` routes answer 401/404.
  - **SSO-only login page** (end of `branding/rpcu.css`): the password form, 2FA, passkey and forgot-password controls are hidden, leaving Zitadel + Quick Connect. Cosmetic only: local accounts still work (API, native apps). **Break-glass: `https://jellyfin.rpcu.io/web/?local`** shows the full form; it also shows by itself if the Zitadel button is missing.
  - **Same RPCU branding on seerr, komga, dawarich, airtrail and sparkyfitness** (`<app>/branding/`, ConfigMap `<app>-branding`, images as `*.img`; any change restarts the app). When `glance.yml` `theme` changes, update them all. Jellysweep has it in its own source (RPCU/jellysweep `input.css`). Each depends on upstream internals, so **look at the UI after an upgrade**:
    - seerr: `brand.js` runs before `npm start`; replaces logos/icons, writes a recoloured copy of the compiled Tailwind CSS to `public/rpcu.css` and links it by patching the compiled `_document`. On a mismatch it logs `rpcu branding: ...` and keeps the stock look.
    - komga: the UI is inside the jar, so two init containers (jar copy, then `brand.py`) write patched `index.html`/icons/CSS to an emptyDir placed before the jar on the classpath. The container `command` is therefore the image's own with `-jar` replaced by `-cp ... org.gotson.komga.ApplicationKt`: **compare with the image entrypoint on upgrades, and bump the image tag in both places**. The "new UI" is not themed. The login page hides the email/password form (cosmetic; local accounts still work for OPDS/apps); **break-glass: `https://komga.rpcu.io/login?local`**.
    - dawarich: `_favicon.html.erb` is mounted over the image's `app/views/application/_favicon.html.erb` (rendered in every layout head) and links `/rpcu/rpcu.css`, which overrides the daisyUI variables. Never mount over files in `public/` itself: the entrypoint copies assets there and exits if one is read-only (2026-12-24 crash loop). The installed-app (PWA) icons stay stock for that reason.
    - airtrail (`clusters/production/airtrail/branding/`): nginx sidecar `branding` (Service port 8080 `web`) links `/rpcu/rpcu.css` in each page and answers for the icons; `/api` and in-cluster callers use port 3000 directly.
    - sparkyfitness (`clusters/production/sparkyfitness/branding/`): `apply.sh` runs before the frontend image's entrypoint (the image ignores `/docker-entrypoint.d`), links `rpcu.css` in `index.html`, replaces logo/icons and bumps their revisions in `sw.js` (else installed copies keep the stock page). The revision must also depend on upstream's `index.html`: before 2026-12-27 it did not, and browsers kept the old page after an upgrade (blank page, 404 on `/assets/*`). On a mismatch it logs `rpcu branding: ...`.
  - `pushsecret-oidc.yaml` - ESO `PushSecret`: `jellyfin-oidc` → Vault `secrets-production/jellyfin/oidc`
  - `party-key.yaml` - key of the RPCU Party plugin (`party-bridge`), generated once → Vault `secrets-production/party/bridge`
  - **Buttons on film and show pages** (web page only, not native apps): "Watch together" (`party-bridge`, on when `PARTY_URL` is set; also a banner on the home page while a party is on) and "Keep or delete" with the leaving date and the answer to one's own request, in a labelled row under the icons; an open page offers a reload after Jellyfin restarted. Before a restart, check that nobody is watching (plugin `Jellysweep Button`, image `jellysweep-jellyfin`, from RPCU/jellysweep `jellyfin-plugin/`). Both plugins add their script to `index.html` on its way out and are built for one Jellyfin version: rebuild both before a Jellyfin upgrade.
  - `jellysweep-key.yaml` - key `jellysweep-button` between that button and Jellysweep (`JELLYSWEEP_API_KEY` on both), generated once
- `radarr/` - Movie manager, image `ghcr.io/linuxserver/radarr:6.2.1-nightly`
  - `deploy.yaml` - AUTHENTICATION_METHOD=External, API key injected via postStart from ExternalSecret; mounts `radarr-config` + shared `media` PVC (subPath: `movies`, `downloads`)
  - `httproute.yaml` - **Internal**: `radarr.production.rpcu.lan` on the Sveltos-pushed `https` Gateway → backend `radarr-oauth2-proxy:80`
  - `secrets.yaml` - ExternalSecret `radarr-secrets` (API_KEY ← Vault `secrets-production/radarr/config`)
  - `pushsecret-oidc.yaml` - PushSecret `radarr-oidc` → Vault `secrets-production/radarr/oidc`
  - `oauth2-proxy/` - HelmRelease `radarr-oauth2-proxy` (chart oauth2-proxy v10.6.0), OIDC issuer `https://rpcu-gabeck.eu1.zitadel.cloud`, client id/secret straight from the Crossplane connection secret (`attribute.client_id`/`attribute.client_secret` keys), cookie secret ← Vault `secrets-production/oauth2-proxy/config`
- `chaptarr/` - **Chaptarr** (`docker.io/chaptarr/chaptarr`, Readarr fork, **beta**), book library manager. **Internal** at `chaptarr.production.rpcu.lan`, radarr pattern (oauth2-proxy; its own OIDC exists but is only settable in `config.xml`). Added 2026-12-29. Runs as 1000 without root. API key generated in-cluster (`chaptarr-config`, pushed to `secrets-production/chaptarr/config`).
  - **Its ebook root folder `/media/books` is Komga's `Books` library.** Set once through the API, kept in its database: ebooks renamed to `<Author>/<Title>.epub` (Komga makes one series per folder), profile `E-Book` allows only EPUB and PDF (Komga can't open MOBI/AZW3). Komga scans hourly. No audiobook folder.
  - **Downloads** (set in the UIs' databases, not git): qBittorrent `http://qbittorrent:8080`, category `chaptarr`, finished torrents stay and seed, imports are hardlinks. Prowlarr app `Chaptarr` (type Readarr), tags `arr` + `books`, categories 7000/7020 only: no comics (Omnibus) and no audiobooks. That gives it C411 and Knaben; Knaben carries `books`, not `arr`, so it stays out of Radarr/Sonarr. Releases that don't name their format are refused (quality `Unknown`): often Kindle-only.
  - **Komga scan** (set in its database, not git): Connect → Webhook `Komga scan`, `POST http://komga-add.komga:8080/scan`, on import, upgrade, rename and file delete. The Komga add page's server (`komga/add/server.py`) turns calls into one scan of the Books library; `/scan` only answers inside the cluster (the public route sends only `/add` there).
- `prowlarr/` - Indexer manager (indexers/apps configured in its UI/API, not git). **App sync is tag-scoped**: Radarr/Sonarr and the arr indexers carry tag `arr`, so indexers without it (Nyaa.si (Manga), untagged; Knaben, tagged `books` for Chaptarr) never sync to Radarr/Sonarr; tag a new indexer `arr` if the arrs should get it. Public trackers 1337x/TPB/Anidex/TorrentDownload/EBookBay are unreachable from this network (ISP blocking); the `thepiratebay10.xyz` mirror works but has little manga. The existing Nyaa.si (id 22) is `cat-id` 3 (anime only) for Sonarr. image `ghcr.io/linuxserver/prowlarr:2.4.0-nightly` + flaresolverr-compatible sidecar `ghcr.io/thephaseless/byparr:main` (digest-pinned, port 8191). Same pattern as radarr (`prowlarr.production.rpcu.lan`, oauth2-proxy, Vault `secrets-production/prowlarr/*`)
- `qbittorrent/` - Torrent client, image `binhex/arch-qbittorrentvpn:5.2.3-1-01`, **privileged** (wireguard VPN support; `VPN_ENABLED` currently "no"; wg0.conf ← Vault `secrets-production/qbittorrent/config`). Mounts `qbittorrent-config` (RWO) + shared `media` PVC (subPath: `downloads`, `movies`, `tvshows`). Internal HTTPRoute behind oauth2-proxy like the arrs
- `bazarr/` - Subtitle manager, image `ghcr.io/linuxserver/bazarr:1.5.7-development` (adapted from `../bealv`). No API key ExternalSecret (bazarr auth is set to External via oauth2-proxy; no `secrets.yaml`). Mounts `bazarr-config` (RWO) + shared `media` PVC (subPath: `movies`, `tvshows`, `animes`, `downloads`). Same pattern as the arrs (`bazarr.production.rpcu.lan`, oauth2-proxy → `bazarr.media:6767`, `pushsecret-oidc.yaml` → Vault `secrets-production/bazarr/oidc`)
- `holyarrs/` - [HolyArrs](https://github.com/HolyArrs/HolyArrs) (one app for Sonarr, Radarr, Prowlarr, Bazarr and Seerr), image `docker.io/holyarrs/holyarrs`, **on trial next to the old apps, read-only**: `/media` mounted read-only, qBittorrent locked (`HOLYARRS_READONLY_DOWNLOADERS`), what the import brought (Indexers, Downloaders, lists) is paused, and `config/holyarrs.yaml` (`HOLYARRS_CONFIG_FILE`, applied at every start) keeps the Library folders **look-only** and **hands-off mode** on, so it grabs, moves, scans and deletes nothing. HolyArrs refuses a read-only Library folder unless it is look-only (the first import failed every title for that). Old apps are reached by short Service names (`http://radarr:7878`): HolyArrs rejects the `.svc.cluster.local` names. The Service is named `holyarrs`, so `enableServiceLinks: false` (the injected `HOLYARRS_PORT=tcp://...` stops the start). Sign-in: **both pages go through an oauth2-proxy sidecar** (shared alpha config `oauth2-proxy/alpha.yaml`, port/upstream from env), which signs in with Zitadel and injects `Remote-User` = the Zitadel user id into HolyArrs' trusted proxy sign-in (`HOLYARRS_FORWARD_AUTH_*`, trusts only localhost). Same identity on both pages = **one HolyArrs account per person**. Public `holyarrs.rpcu.io` → sidecar `oauth2-proxy-public` (4181, Zitadel app `crossplane/oidc-holyarrs.yaml`, public project) → **6263** (`HOLYARRS_REQUESTS_ADDR`, requests only: no Settings/Library/approvals, even for admins). Internal `holyarrs.production.rpcu.lan` → sidecar `oauth2-proxy` (4180, `oidc-holyarrs-admin`, **administration project only**) → **6262** (whole app). Newcomers join as members who can only ask (`HOLYARRS_FORWARD_AUTH_ALLOW_JOIN`); the admin role is given once by hand in Settings › People (HolyArrs ignores proxy role headers, and roles from groups only exist for its own OIDC, not used: its one callback could only be on one page). Don't change `HOLYARRS_FORWARD_AUTH_ISSUER`: it labels the source, a new value makes everyone a new account. Jellysweep and Glance call 6262 directly with old-app keys (NetworkPolicy); they can't claim a name. **No local login from the web**: the routes send `/api/v1/auth/login`, `/owner-reset` and `/reauth` back to `/`, the sign-in page shows only the proxy button relabelled "Login with Zitadel" (custom CSS), and `sign-in.owner_reset_link` is off (config file). HolyArrs has no setting to turn passwords off. Break-glass: `kubectl port-forward` to 6262 (skips the gateway) with the owner password. A proxy sign-in never counts as a fresh password check, so admins can't do the few "risky" actions in the UI (roles, removing people, API keys, backups): do them with the owner over a port-forward. **Branding**: `branding/rpcu.css` (homepage palette, RPCU raccoon inlined from `branding/icon-192.img`) is HolyArrs' custom CSS, kept in its database (the config file can't hold it): after editing, run `branding/apply.py` over a port-forward with the `holyarrs-api-key` secret. The sign-in page's film backdrops are HolyArrs' own. Owner `admin`, password in Vault `secrets-production/holyarrs/owner` (works on the internal name as a fallback). Owner password and API key (`hak_` + 43 chars) made in-cluster (`secrets.yaml`) and read from files; `runAsUser` 1000, no shell in the image. `/config` is a 5Gi Cinder disk (NFS refused) holding the database and the master key `holyarrs.key`, backed up with it (06:33 UTC). `networkpolicy.yaml`: the gateways reach only the two sidecars. **Switching over**: make `/media` writable, set `look_only: false` and hands-off off in `config/holyarrs.yaml`, drop `HOLYARRS_READONLY_DOWNLOADERS`, resume Indexers and Downloaders in HolyArrs, then stop the old apps (and point Jellysweep and the Glance "Downloading" widget at it).
- `jellystat/` - Jellyfin statistics app, image `cyfershepard/jellystat:1.1.11`. **Internal** behind oauth2-proxy at `jellystat.production.rpcu.lan` (oauth2-proxy → `jellystat.media:3000`, project `370001231734928333` "administration", `pushsecret-oidc.yaml` → Vault `secrets-production/jellystat/oidc`). Needs a **Postgres** DB provisioned via **CNPG**:
  - `cnpg.yaml` - CNPG `Cluster` `jellystat-postgres` (**3 instances**: 1 primary + 2 streaming replicas, 10Gi each on default Cinder SC, bootstrap db `jfstat`/owner `jellystat`). CNPG exposes the RW service `jellystat-postgres-rw` which the app connects to via `POSTGRES_IP` (always routes to the primary; `-ro`/`-r` services exist for read-only traffic but jellystat does not use them).
  - `secrets.yaml` - ExternalSecret `jellystat-db` ← Vault `secrets-production/jellystat/config` (`username`/`password`/`jwtSecret`), templated as a `kubernetes.io/basic-auth` secret so CNPG can consume it as the bootstrap secret AND the app can read `POSTGRES_USER`/`POSTGRES_PASSWORD`/`JWT_SECRET`. **Populate this Vault path out of band before deploy.**
  - `deploy.yaml` - Deployment (1 replica, Recreate), backup PVC `jellystat-backup` (5Gi RWO) mounted at `/app/backend/backup-data`
- `jellysweep/` - Smart Jellyfin cleanup tool, image `zot.rpcu.io/public/jellysweep:v0.16.2-rpcu.50eb8649`: the **RPCU fork** [RPCU/jellysweep](https://github.com/RPCU/jellysweep) (upstream `jon4hz/jellysweep` v0.16.2 + deletion requests). Every push to the fork's `main` builds `<sha8>` and `<upstream tag>-rpcu.<sha8>` into zot; bump the tag here by hand (Renovate ignores this image). Fork maintenance (rebasing on upstream) is in the fork's `RPCU.md`. **Internal** at `jellysweep.production.rpcu.lan` but uses **native Zitadel OIDC** (NOT oauth2-proxy) — the HTTPRoute points straight at `jellysweep:3002`. `dry_run: false` (**live deletions**), cleanup_mode `all`. Plugged into the whole stack: connects to `jellyfin.media:8096`, `sonarr.media:8989`, `radarr.media:7878`, `seerr.media:5055` (jellyseerr) and `jellystat.media:3000` via API keys.
  - `cm.yaml` - ConfigMap `jellysweep-config` (`cleanup_delay: 7` days on Movies/Shows/Animes since 2026-12-22, was 45, before that 60; applies to newly marked items, already-scheduled ones keep their date) (`config.yml`: libraries `Movies`/`TV Shows` — names must match Jellyfin library names, service URLs, OIDC auth block with `admin_group: public-admin`, SQLite DB at `/app/data/jellysweep.db`). Secret values (API keys, session key, OIDC client id/secret) are injected via `JELLYSWEEP_*` env vars which override the file.
  - `secrets.yaml` - ExternalSecret `jellysweep-secrets`: `session-key`/`jellyfin-api-key`/`seerr-api-key`/`jellystat-api-key` ← Vault `secrets-production/jellysweep/config` (**populate out of band**); **reuses** existing `radarr-api-key` ← `secrets-production/radarr/config` and `sonarr-api-key` ← `secrets-production/sonarr/config`.
  - OIDC (`oidc-jellysweep.yaml`, project `370001231784969038` "public", redirect `.../auth/oidc/callback`, role assertion enabled so the argus `groupsClaim` action surfaces the `groups` claim). `admin_group` = `public-admin`. `pushsecret-oidc.yaml` → Vault `secrets-production/jellysweep/oidc`.
  - `pvc.yaml` - `jellysweep-data` 2Gi RWO for the SQLite DB
  - **Keep requests** (fork feature, 2026-12-27): next to it, any user can ask to keep a title that is not queued yet; an admin approves (admins: right away) and it is protected for `protection_period` (90 days), also when its file is replaced. Details in the fork's RPCU.md.
  - **Deletion requests** (fork feature): any user can browse the libraries (dashboard tab "Library": library pills, search, sort by date added/title/year/size on disk (size: largest first, from Radarr/Sonarr so series have one too), posters, date added, last stream from jellystat, movie size) and ask for a title to be deleted, even if the filters never picked it up. Admins (`public-admin`) approve in the admin panel's Approval Queue (which also lists the latest 30 decided/queued requests); admin requests are auto-approved. At the next cleanup run (every 12h) approved items are queued with the library's `cleanup_delay` (7 days), flagged `media.user_requested` so streams and exclude tags don't dequeue them, and they show up in the Glance feed / Discord digest like other queued items. Every new request (user or admin) is also posted right away to the same Discord webhook as the digest (fork `discord` notifier: `discord.enabled` in `cm.yaml`, `JELLYSWEEP_DISCORD_WEBHOOK_URL` from secret `jellysweep-discord`). Items not managed by Sonarr/Radarr end as `unavailable`. Extra table `deletion_requests`; going back to the upstream image leaves it and the `user_requested` column unused.
  - **Deletions feed** (sidecar `feed`, `python:3.13-alpine`, script `feed/deletions_feed.py` → ConfigMap `jellysweep-feed` via `configMapGenerator`): read-only JSON of upcoming deletions for the Glance "Leaving soon" widget, `GET http://jellysweep.media:8099/deletions` (Service port `feed`, cluster-internal, no auth). It mounts the data PVC **read-only**, copies `jellysweep.db` (+ `-wal`) to an emptyDir per request and reads the copy (table `media`: `deleted_at IS NULL`, protected items skipped, date = `estimated_delete_at` else `default_delete_at`). Jellysweep's own API cannot list without a login session (its `/plugin` API key only checks one title). Re-check the `media` columns on jellysweep upgrades.
  - **Weekly Discord digest**: CronJob `jellysweep-discord` (`cronjob-discord.yaml`, Monday 10:00 Europe/Paris, `python:3.13-alpine`, script `feed/discord_digest.py` from the same ConfigMap) reads the deletions feed and posts one embed (title, year, library, days left, link to request a keep) to the webhook in ExternalSecret `jellysweep-discord` ← Vault `secrets-production/jellysweep/discord` property `webhookUrl` (**populate out of band**; unset = the job logs and sends nothing). Jellysweep itself has no Discord support (email/ntfy/web push only). Run now: `kubectl -n media create job --from=cronjob/jellysweep-discord jellysweep-discord-manual`.

- `omnibus/` - **Omnibus** ([hankscafe/omnibus](https://github.com/hankscafe/omnibus), GPL-3.0), comic/manga manager: requests, downloads (GetComics built in; Prowlarr/qBittorrent optional, not wired), ComicVine/Metron metadata, web reader, OPDS. **Public** at `omnibus.rpcu.io`, **native Zitadel OIDC**. Added 2026-12-23.
  - `deploy.yaml` - ONE pod, three main containers (plus the two helper sidecars below) sharing the SQLite DB on `omnibus-config` (10Gi RWO Cinder; SQLite must not sit on the NFS share): `omnibus` (web, `ghcr.io/hankscafe/omnibus:v1.4.11`, :3000, entrypoint runs `prisma db push`), `engine` (`ghcr.io/hankscafe/omnibus-engine:v1.4.11`, **binds 127.0.0.1:8000 only**: its API mutates DB/files and must never be exposed), `redis` (`redis:7-alpine`, job queue, 127.0.0.1, no persistence). All run as 1000, `UMASK=002`. **Manga is media**: the WHOLE shared `media` PVC is mounted at `/media` (like the arrs) so qBittorrent's `/media/downloads` and the library are one mount (moves are renames). Torrent imports are always **copied** (Omnibus has no hardlink mode, and it writes ComicInfo metadata into the library copy, so hardlink dedupe is impossible: measured 44/46 files differ). To bound the second copy, `qbit-helper` sets **ratio 1.0 or 24h seeding** (`PUBLIC_RATIO`/`PUBLIC_SEED_MINUTES`) on every non-private torrent in `omnibus`/`omnibus-imported`; qBittorrent's global action then removes torrent + files. Omnibus' automatic grabs pass no seed limit (`addDownload(..., 0, 0)`), so the Indexer table's seedTime/seedRatio do nothing there. Private (C411) torrents keep the global ratio-1.0 rule only, so their download copy stays until then. Omnibus' tree is `/media/manga/`: `library/` (library `Manga`, path `/media/manga/library`), `downloads/` (GetComics/direct download path), `watched/` and `unmatched/`; init container `media-dirs` creates them owned 1000, mode 2775, plus `/config/{cache,logs,backups}` (Omnibus does not create its cache dir; System Health flags it and reading/conversions fail).
  - `secrets.yaml` - **generated in-cluster** (ESO `Password`, `refreshInterval: "0"`): `omnibus-config` (`nextauthSecret` = `NEXTAUTH_SECRET`, which ALSO encrypts the API keys/OIDC secret stored in the DB — **never rotate**) and `omnibus-admin` (break-glass local admin `admin`). `pushsecret.yaml` backs them up + the Zitadel client to `secrets-production/omnibus/{config,admin,oidc}`.
  - **OIDC settings live in Omnibus' DB, not env** (Admin → Settings → Access & Security): issuer `https://rpcu-gabeck.eu1.zitadel.cloud`, client id/secret from `omnibus-oidc`, admin group `public-admin`, no user group (any Zitadel user of the public project), auto-approve on, Force SSO on (local login stays at `/login?local=true`). Set once at install by writing `SystemSetting` rows with Prisma inside the web container (plaintext; the app encrypts `oidc_client_secret` itself on the next start). Re-do this if the DB is ever recreated.
  - `httproute.yaml` - `https-external` (`sectionName: https`), 600s timeouts. `/setup` and `/api/auth/register` redirect to `/login`: the first registered user becomes admin, so the admin was created in-cluster (`POST /api/auth/register` from inside the pod) and nobody can self-register around SSO.
  - **ComicVine API key from Vault**: ExternalSecret `omnibus-comicvine` ← `secrets-production/omnibus/comicvine` property `apiKey` (**populate out of band**: `vault kv put secrets-production/omnibus/comicvine apiKey=<key>`, then `kubectl -n media rollout restart deploy/omnibus`). Omnibus has no env var for it (settings are DB-only), so the web container's args run `seed/seed-settings.js` (ConfigMap `omnibus-seed`, `configMapGenerator`) between the entrypoint's `prisma db push` and `node server.js`: every non-empty `OMNIBUS_SETTING_<KEY>` env var is upserted as setting `<key>` in plaintext, and the server's db-init encrypts it on the same boot. Git/Vault win over the UI at each start. Add more DB-only settings (e.g. `metron_api_token`) the same way. The same script also upserts **DownloadClient / Indexer rows** from the JSON env vars `OMNIBUS_SEED_DOWNLOAD_CLIENTS` / `OMNIBUS_SEED_INDEXERS` (by `id`).
  - **`qbit-helper` sidecar** (`seed/qbit-helper.js`, formerly qbit-name-sync; omnibus image, node): every 10s renames each `omnibus`-category torrent's top-level folder (or single file, extension kept) **on disk** to the torrent name (qBittorrent `renameFolder`/`renameFile`). Omnibus' importer (v1.4.11) looks for `<localPath>/<torrent name>` and ignores `content_path`, so releases whose folder differs from their name (common on Nyaa) failed with "Source file not found ... Check Path Mappings"; failed imports retry by themselves. **Never rename the torrent itself**: Omnibus' cron fuzzy-matches torrents not tracked by hash to DOWNLOADING requests by name, guarded only by the year/number in the name. A bare "Dragon Ball Super" (first version of this sidecar, 2026-12-23) re-imported v24 into six other requests. Move imported torrents out of the category (e.g. `omnibus-imported`) if a completed one ever gets re-matched.
  - **Verify imports by content, not file count.** The importer numbers a file from its NAME: French `T03` is not parsed (→ #001) and a `.v2` (release revision, e.g. `T18.v2`) is read as volume 2, so a batch of Dreamland grabs once produced 20 copies of #001/#002 while every request said COMPLETED. Pack files without an embedded ComicVine id are parked in `/media/manga/unmatched` by design. Reliable fix for both: put the file in `/media/manga/unmatched` and `POST /api/library/match-series` `{oldFolderPath, cvId: <series metadataId>, name, year, publisher, exactIssueNumber}` (what the UI Smart Matcher does; it closes the request).
  - Packs are only recognised as packs when the title contains pack/collection/complete/bundle/run/...; `Series v01-23 (Digital)`-style packs never auto-match: grab them by hand (one manual grab per request with the same release; later ones join the batch).
  - **Discord**: "available" messages (one per requester and batch) go to the webhook in Vault `secrets-production/omnibus/discord` `webhookUrl` (ExternalSecret `omnibus-discord`), upserted as webhook `rpcu-discord` at each start by `seed-settings.js`.
  - **`pack-grabber` sidecar** (`seed/pack-grabber.js`): Omnibus' matcher only takes titles with the exact volume number and year, so packs (`Ao.Ashi.[INTEGRALE].FR`, `v01-33`) and French singles never matched and requests stayed "Not Found Yet". For those requests (manga library only) it searches the series on Prowlarr (daily, or right after a new request is parked), under every name AniList knows for it ("Rainbow: Nisha Rokubō no Shichinin" ships as "Rainbow"; a short name shared by several series also needs the authors, in the title or by an indexer search "<name> <authors>", or exactly all its volumes), keeps the exact series, edition's language first, then the other of English/French; also opens packs whose title does not say what they hold, and zips folders of images. Refused on purpose: chapters, deluxe/omnibus editions (other volume numbers), PDF, other languages. Reasons are in its log. It downloads the best release in qBittorrent category `omnibus-packs` (unknown to Omnibus), copies the missing volumes to the series folder as `<Series> Vol. 005.cbz`, triggers an engine scan and the Series Monitor, which closes the requests. Never replaces a file. State: `/config/pack-grabber.json`; to see its choices: `kubectl -n media logs deploy/omnibus -c pack-grabber`. By-hand grabs below are only needed when it finds nothing.
  - **Downloads via qBittorrent + Prowlarr** — the auto-matcher rejects French scene names (`Title.T01.Author.FR.[CBZ]-Group`: no `T01` number parsing, no year, author words trip the off-series guard), so C411 releases must be grabbed by hand (Interactive Search, or `POST /api/request/manual` with `source: prowlarr` + `requestId`). Prowlarr briefly disables C411 after bursts of searches; space them out. (all seeded from `deploy.yaml`): `prowlarr_url` `http://prowlarr.media:9696`, `prowlarr_key` ← `prowlarr-secrets` `API_KEY` (shared with the arrs), categories `7000,7030,8030`; `allow_bulk_packs` true; indexers restricted to Prowlarr ids **56 Nyaa.si (Manga)** (priority 5; a second Nyaa instance with `cat-id` 10 = Literature - English-translated: English digital manga), **54 C411** (FR private, 10), **57 Knaben** (public meta-search, 20), **22 Nyaa.si** (anime), **37 Tokyo Toshokan** (an empty Indexer table would search the movie trackers too; re-check the ids if indexers are re-added in Prowlarr); seed limits 0 = qBittorrent's global share limit (qBittorrent's global ratio limit). Client `rpcu-qbittorrent` → `http://qbittorrent.media:8080`, category `omnibus`, no credentials (qBittorrent bypasses WebUI auth in-cluster, as for radarr). qBittorrent uses manual torrent management, so downloads land in its default `/media/downloads`; the client row sets `localPath: /media/downloads` because the importer otherwise looks under Omnibus' own `download_path` (`/media/manga/downloads`). GetComics stays first in the source order; Prowlarr is the fallback (French titles are rarely on GetComics). Until Vault has the key the env var is optional and nothing is seeded.
- `komga/` - **Komga** (`ghcr.io/gotson/komga:1.30.3`), comic/manga reading server (web reader, OPDS, Mihon/Tachiyomi). **Public** at `komga.rpcu.io`, **native Zitadel OIDC** via Spring env (`SPRING_SECURITY_OAUTH2_CLIENT_*`, registration `zitadel`, `SERVER_FORWARD_HEADERS_STRATEGY=framework` so redirect URIs are https, `KOMGA_OAUTH2ACCOUNTCREATION=true`: first SSO login creates the account by verified email, as a plain user). Added 2026-12-23.
  - `deploy.yaml` - 1 replica, Recreate, runs as 1000, `-Xmx1g`. `komga-config` (5Gi RWO) at `/config`; the `media` PVC `subPath: manga/library` at `/data` **read-only** (Omnibus owns the files). Library `Manga` → `/data`, created through the API at install. Library `Books` → `/books` (same PVC, `subPath: books`, read-only; added 2026-12-29 through the API): EPUBs put there by Chaptarr or by hand, one folder per series or author, books on their own in `Singles/` (its `oneshotsDirectory`). Metadata comes only from inside the EPUB.
  - `add.yaml` + `add/` - **page to drop EPUB/PDF/CBZ/CBR into the Books library**, `komga.rpcu.io/add/` (public host, own pod `komga-add`, Python standard library only). The visitor's Komga cookie is checked against Komga on every request; anyone signed in may add (user's decision, 2026-12-29), the pod's log says which account added what. A **Books / Manga** choice: manga (CBZ, CBR, EPUB) goes to Omnibus' watched folder (`manga/watched`, env `MANGA`), which Omnibus sweeps every 15 min into its library (Komga's Manga library), or into `manga/unmatched` for an admin to match when the file has no ComicVine/Metron ids. Every added or updated book starts a scan of the Books library. Komga admins and the accounts in `EDITORS` (Komga user ids) also get the list of books there, to correct a title or author and look the rest up again. Stops at 500 GB left on the volume. For EPUB and PDF, `add/details.py` then fills empty fields (title, author, year, summary, cover) from Open Library when the match is sure, and locks them. Never replaces a file; refuses DRM and Kindle files; then starts a scan as the break-glass admin. The "+ Add books" button in Komga is `branding/add-books.js`, shown once signed in.
  - `secrets.yaml` - generated break-glass admin `admin@komga.rpcu.io` (`komga-admin`, pushed to `secrets-production/komga/admin`), claimed in-cluster (`POST /api/v1/claim`); `httproute.yaml` redirects a public `POST /api/v1/claim`. Komga has no group→role mapping: grant admin to an SSO account from the break-glass admin (Server → Users).

**Gaming Apps** (in namespace `gaming`; the namespace is declared in
`palworld/namespace.yaml` with `kustomize.toolkit.fluxcd.io/prune: disabled`):

- `palworld/` - Palworld dedicated game server, image `thijsvanloef/palworld-server-docker:latest`
  - `namespace.yaml` - Namespace `gaming` (prune disabled)
  - `deploy.yaml` - Deployment (**suspended: `replicas: 0` since 2026-10-21** to free CPU for the Kamaji tenant control planes on the saturated production workers; set back to 1 to resume, saves stay on the PVC; Recreate, fsGroup 1000, request-only 2Gi RAM/750m CPU, **no limits** — important/user-facing workload, sized to observed steady-state usage). Env vars from ConfigMap (`palworld-config`) via `envFrom`; `ADMIN_PASSWORD`/`SERVER_PASSWORD`/`DISCORD_WEBHOOK_URL` all sourced from the ESO Secret `palworld-secrets`. Single volume mount `/palworld` from PVC `palworld-data`. Plus a `playit` sidecar (`ghcr.io/playit-cloud/playit-agent`) whose `PLAYIT_SECRET_KEY` also comes from `palworld-secrets`; and a `exporter` sidecar (`docker.io/banhcanh/palworld-exporter`, [Banh-Canh/palworld-exporter-go](https://github.com/Banh-Canh/palworld-exporter-go) — a Go rewrite of the Python palworldlol exporter, same metric names/labels) exposing Prometheus metrics on port 18212. Unlike the Python original it scrapes the **REST API**, not RCON: `SCRAPE_URI=http://127.0.0.1:8212/v1/api` + basic auth `HTTP_USER=admin` / `HTTP_PASSWORD` ← `palworld-secrets` key `ADMIN_PASSWORD` (the REST API is on by default in the server image; `REST_API_PORT: 8212` in `cm.yaml`). It also reads save-file metrics from the `data` PVC mounted read-only at `/palworld` (`SAVE_DIRECTORY=/palworld`; since exporter `v0.0.2` the world save dir — `Pal/Saved/SaveGames/0/<worldguid>/`, holding `Level.sav` and `Players/` — is resolved below that root, with `backup/` trees excluded). The pal/guild/character metrics come from `/v1/api/game-data`, which requires `ENABLE_GAMEDATA_API: "true"` in `cm.yaml` (that collector degrades silently if the endpoint is unavailable)
  - `service.yaml` - ClusterIP service: ports 8212 TCP (REST API), 25575 TCP (RCON), 18212 TCP (exporter metrics). (Game/query UDP traffic is not on this Service — it's a NodePort elsewhere / playit tunnel)
  - `servicemonitor.yaml` - `ServiceMonitor` `palworld` (`monitoring.coreos.com/v1`) selecting the `palworld` Service's `metrics` (18212) endpoint. **MUST** carry label `release: kube-prometheus-stack` — the argus/Sveltos-pushed kube-prometheus-stack Prometheus on the production cluster uses `serviceMonitorSelectorNilUsesHelmValues: true`, so unlabeled ServiceMonitors are silently ignored. Scraped metrics (`palworld_*`) are `remote_write`n to central Mimir on mgmt (tagged `cluster="production"`). The matching **Grafana dashboard lives in the argus repo** (`infrastructure/grafana/dashboards/palworld-dashboard.yaml`, uid `palworld-server`) because Grafana is mgmt-only — it was rewritten by hand for the Go exporter's metric set (37 panels: server health, performance, container/PVC health, players, pals & world, saves & settings) and its "Pals & World" row depends on `ENABLE_GAMEDATA_API: "true"` here in `cm.yaml`
  - `httproute.yaml` - **Public**: `palworld.rpcu.io` on the `https-external` Gateway → backend `palworld:8212` (REST API only; game traffic is UDP via NodePort)
  - `pvc.yaml` - `palworld-data` 25Gi RWO (default Cinder SC) for server files, saves, and backups
  - `cm.yaml` - ConfigMap `palworld-config` (server settings: 16 players, multithreading enabled, daily backups, RCON enabled, game rate defaults). Discord notifications are on by default in the image once `DISCORD_WEBHOOK_URL` is set — no per-event `DISCORD_*` overrides configured (start/shutdown/update/backup events use image defaults; player join/leave stays off since `ENABLE_PLAYER_LOGGING=false`)
  - `secrets.yaml` - ESO `ExternalSecret` `palworld-secrets` (`ADMIN_PASSWORD`/`SERVER_PASSWORD`/`PLAYIT_SECRET_KEY`/`DISCORD_WEBHOOK_URL` ← Vault `secrets-production/palworld/config`) via the `vault-backend` ClusterSecretStore. **Populate this Vault path out of band.** No more manually-managed direct Secret.
- `dst/` - Don't Starve Together dedicated server (**switched off: `replicas: 0` since 2026-12-25**, set back to 1 to resume, the world stays on the PVC and has no backup; **overworld only**; the Caves shard was removed 2026-11-09 to cut load on the saturated workers — `shard_enabled = false`, sinkholes stay plugged), image `docker.io/superjump22/dontstarvetogether:public-<game version>` (auto-rebuilt upstream every 30 min from Steam; game baked in, so a DST update = image tag bump). Added 2026-11-09.
  - `deploy.yaml` - Deployment `dst` (Recreate, 1 replica): init container `render-config` (same image) writes `save/Cluster_1/{cluster.ini,cluster_token.txt,Master/server.ini}` from `dst-config` + `dst-secrets` on every start (world save untouched); container `master` (UDP 10999); `stdin: true` + preStop `c_shutdown(true)` on PID 1 for a saved shutdown; `playit` sidecar (`PLAYIT_SECRET_KEY` ← `dst-secrets`, its own playit agent, tunnel UDP → 127.0.0.1:10999 set in the playit dashboard). Requests only, no limits (important workload; master 250m/1536Mi, observed ~120-250m / 1.4Gi), label `ballast.tightlinesoftware.com/mode: measure`. No Service/HTTPRoute: players join with the in-game console `c_connect("<playit ip>", <port>, "<password>")`
  - `cm.yaml` - ConfigMap `dst-config` (cluster.ini: survival, 6 players, pause when empty, single shard; Master server.ini)
  - `pvc.yaml` - `dst-data` 5Gi RWO (default Cinder SC), mounted with `subPath: save` at `/home/steam/dst/save` (a stale `Cluster_1/Caves/` from the original two-shard setup is left in place, unused)
  - `secrets.yaml` - ESO `ExternalSecret` `dst-secrets` (`CLUSTER_TOKEN`/`CLUSTER_PASSWORD`/`CLUSTER_KEY`/`PLAYIT_SECRET_KEY` ← Vault `secrets-production/dst/config`; `CLUSTER_KEY` unused while single-shard). **Populate out of band**; keep the password `[A-Za-z0-9]` (sed-substituted)

**Registry** (in namespace `registry`; the namespace is declared in
`zot/namespace.yaml` with `kustomize.toolkit.fluxcd.io/prune: disabled`):

- `zot/` - **zot** OCI registry (Helm chart `project-zot/zot` 0.2.2, image
  `ghcr.io/project-zot/zot:v2.1.24`, full-featured image with ui/search/metrics
  extensions). `startupProbe.failureThreshold: 60` (~10 min): since 2.1.24 zot
  parses repo metadata before `/startupz` passes; the chart default (~35s) and
  later ~5 min both killed it on rollout. Applied directly by the `atlas` Kustomization (no per-app Flux
  Kustomization); the HelmRelease `dependsOn` its three ExternalSecrets.
  - `namespace.yaml` - Namespace `registry` (prune disabled)
  - `helmrepo.yaml` - HelmRepository `project-zot` → `http://zotregistry.dev/helm-charts`
  - `configmap.yaml` - ConfigMap **`zot-config`** (the chart's `mountConfig` mounts
    `<release>-config` at `/etc/zot/config.json`, so the NAME must stay `zot-config`).
    Holds the full `config.json`: **S3 storage** (`storageDriver.name: s3`,
    `regionendpoint: https://s3.rpcu.vpn`, `bucket: zot`, `forcepathstyle: true`)
    → the **argus openstack** Rook `CephObjectStore rpcu-store` over the internal
    VPN; the dedup cache is a **remote Redis cache** (`remoteCache: true` +
    `cacheDriver.name: redis`, `url redis://zot-dragonfly:6379`) so zot is
    stateless (`/var/lib/registry` is an emptyDir scratch, no cache PVC). Auth is BOTH
    `htpasswd` (`/secret/htpasswd`, for docker/podman CLI login) AND Zitadel
    **OIDC social login** (`openid.providers.oidc`, issuer
    `https://rpcu-gabeck.eu1.zitadel.cloud`, `credentialsFile`
    `/secret-oidc/oidc-credentials.json`, `externalUrl: https://zot.rpcu.io`).
    `accessControl`: Zitadel **`admin` group** → full RW on `**`; other authed
    users → read+create+update; anonymous → read-only pulls; htpasswd `admin`
    user is the `adminPolicy` user.
  - `helmrelease.yaml` - HelmRelease `zot`. `mountConfig: true` + `mountSecret: true`
    (mounts `zot-secret`/htpasswd at `/secret`) + `externalSecrets` (mounts
    `zot-oidc-credentials` at `/secret-oidc`). `persistence: false` (no cache PVC —
    blobs in S3, dedup cache in Redis/Dragonfly); `/var/lib/registry` is an
    `extraVolumes` emptyDir. `strategy: Recreate`, ClusterIP:5000, S3 creds
    injected as `AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY` env from `zot-s3`.
  - **Hangs** (2026-12-25): zot has no S3 timeout and a registry-wide lock, so one dead
    S3 connection froze all pulls while `/livez` was green. Hence the init container
    (`tcp_retries2=6`, privileged, this pod's network only) and the liveness probe on
    `/v2/_catalog?n=1` (4 min of failures → restart). Glance checks the same address.
  - **RPCU branding** (`branding/`, `web.yaml`): Deployment `zot-web` (nginx, 2 replicas)
    serves only the web pages and recolours zot's compiled UI on the way through
    (`sub_filter`). `httproute.yaml` sends `/v2` and `/zot` straight to zot, so pulls,
    pushes and login do not depend on it. **Look at the UI after a zot upgrade**; to
    remove the theme, point the last rule at `zot:5000`. Update with `glance.yml` `theme`.
  - `dragonfly.yaml` - `Dragonfly` CR `zot-dragonfly` (dragonflydb.io/v1alpha1,
    1 replica, Service `zot-dragonfly:6379`) backing zot's remote dedup cache.
    Reconciled by the DragonflyDB operator, which is installed on this cluster by
    the **argus Sveltos `dragonfly` add-on** (gated by the
    `sveltos.argus.rpcu.io/dragonfly: enabled` label on the production Cluster
    CR). The operator is NOT in this repo.
  - `secrets.yaml` - THREE ExternalSecrets: `zot-secret` (`htpasswd` ←
    `secrets-production/zot/htpasswd`; **name must be `zot-secret`** for the
    chart's mountSecret), `zot-s3` (`access-key`/`secret-key` ←
    `secrets-production/zot/s3`, mapped to `AWS_*`), and `zot-oidc-credentials`
    (**templated** JSON `{clientid,clientsecret}` from
    `secrets-production/zot/oidc` for zot's `credentialsFile`). **Populate the
    htpasswd + s3 Vault paths out of band** (htpasswd via `htpasswd -bBn`; s3
    from the argus `rook-ceph` secret `rook-ceph-object-user-rpcu-rpcu`).
  - `pushsecret-oidc.yaml` - PushSecret `zot-oidc` → Vault `secrets-production/zot/oidc`
    (backs up the Crossplane connection secret; `zot-oidc-credentials` reads it back).
  - `httproute.yaml` - **Public**: `zot.rpcu.io` on the `https-external` Gateway
    (Cloudflare/Let's Encrypt) → backend `zot:5000`, 600s timeouts for large pushes.

  > **zot cross-repo/out-of-band prereqs.** (1) The S3 bucket `zot` is created on
  > first push by the argus `CephObjectStoreUser rpcu` keys — copy those keys into
  > Vault `secrets-production/zot/s3` (`access-key`/`secret-key`). (2) The Zitadel
  > **`admin` role/group** must exist on the "administration" project for the
  > group ACL to grant RW. (3) CLI clients do `docker login zot.rpcu.io` with an
  > htpasswd user; the web UI uses Zitadel OIDC.

**LLM Gateway (agentgateway + Open WebUI) — REMOVED 2026-10-21.** The whole
stack (the `agentgateway`/`agentgateway-resources` Flux Kustomizations, the
agentgateway control plane + CRDs, the `llm` Gateway and policies, the Gemini
backend, rate limiting, Open WebUI at `chat.rpcu.io`, and the Zitadel `Oidc`
app `agentgateway`) was deleted from this repo. The `agentgateway-system`
namespace and Open WebUI's `open-webui-data` PVC (10Gi, chat history) were
labelled `kustomize.toolkit.fluxcd.io/prune: disabled` first, so they were
**left on the cluster** — delete them by hand to drop the data. To restore
the stack, revert the removal commit (git history has the full config and
its docs); the PVC is picked up again as-is. Vault
`secrets-production/agentgateway/*` and `secrets-production/openwebui/config`
are left in place.

**Fitness** (in namespace `fitness`; declared in `sparkyfitness/namespace.yaml`
with `kustomize.toolkit.fluxcd.io/prune: disabled`):

- `sparkyfitness/` - **SparkyFitness** (upstream `github.com/CodeWithCJ/SparkyFitness`),
  self-hosted nutrition/exercise tracker. **Public** at `fit.rpcu.io`, **native
  Zitadel OIDC only** (no oauth2-proxy).
  - `deploy-server.yaml` - `sparkyfitness-server` (image `codewithcj/sparkyfitness_server:v1.13.2`,
    port 3010, 1 replica, Recreate, **300m CPU request** (the most both near-full workers fit; the web UI fans out ~5 requests per workout and the CPU share under contention follows the request — at 20m/150m it starved and every call returned 502). Readiness uses the light `/api/health` (not `/ready`, whose 2s internal auth/DB checks fail under load) with `failureThreshold: 18`, liveness `failureThreshold: 15`: single replica, so dropping out of the Service only turns slow into 502s). Env-configured OIDC provider slug `zitadel`
    (issuer `https://rpcu-gabeck.eu1.zitadel.cloud`, `client_secret_basic` to match
    the app's BASIC auth method, auto-register on, `SPARKY_FITNESS_OIDC_ADMIN_GROUP=public-admin`
    read from the `groups` claim). `SPARKY_FITNESS_DISABLE_EMAIL_LOGIN=true` also closes
    `/sign-up/email`, so accounts only come from Zitadel; **do NOT set
    `SPARKY_FITNESS_DISABLE_SIGNUP=true`** — it blocks OIDC auto-registration too.
    Break-glass if SSO breaks: `SPARKY_FITNESS_FORCE_EMAIL_LOGIN=true`. Migrations run
    at start (5-min `startupProbe` on `/api/health`, readiness `/api/health/ready`).
    `SPARKY_FITNESS_TRUSTED_PROXY_HOPS=2` (envoy + frontend nginx). Mounts PVCs
    `sparkyfitness-uploads` / `sparkyfitness-backup` (5Gi RWO each).
  - `deploy-frontend.yaml` - `sparkyfitness-frontend` (image `codewithcj/sparkyfitness:v1.13.2`,
    nginx on 80): serves the SPA and proxies `/api`, `/uploads`, `/health-data` to the
    server by the bare name `sparkyfitness-server`, which the image's entrypoint completes against the pod's search domains (**the cluster domain is `production.local`**, so a `*.svc.cluster.local` FQDN fails with 502s). Stateless.
  - `cnpg.yaml` - CNPG `Cluster` `sparkyfitness-postgres` (2 instances, 5Gi, db
    `sparkyfitness_db`, owner `sparky`, 100m CPU request). `postInitSQL: ALTER ROLE sparky CREATEROLE`
    so the server can create its restricted runtime role `sparky_app` on first start.
  - `secrets.yaml` - **Generated in-cluster** (ESO `Password` generator, `refreshInterval: "0"`,
    no out-of-band Vault step): `sparkyfitness-db` (basic-auth `sparky`/password, CNPG
    bootstrap + server) and `sparkyfitness-app` (`appDbPassword`, `betterAuthSecret`,
    `apiEncryptionKey` = `sha256sum` of a generated seed → 64 hex). **Never rotate**
    `betterAuthSecret` (logs everyone out, locks out 2FA) or the DB password (CNPG
    won't follow). Deleting the ExternalSecrets regenerates them — restore from Vault.
  - `pushsecret.yaml` - PushSecrets backing up `sparkyfitness-oidc` → `secrets-production/sparkyfitness/oidc`,
    `sparkyfitness-db` → `.../db`, `sparkyfitness-app` → `.../config`.
  - `service.yaml` (server 3010, frontend 80), `httproute.yaml` - **Public**: `fit.rpcu.io`
    on `https-external` → `sparkyfitness-frontend:80`, **300s** request/backend timeouts (kgateway's 15s default cut the mobile app's history imports, `POST /api/health-data`; 300s matches the frontend nginx's proxy timeouts).
  - OIDC: `crossplane/oidc-sparkyfitness.yaml`.

**Location history** (in namespace `dawarich`; declared in `dawarich/namespace.yaml`
with `kustomize.toolkit.fluxcd.io/prune: disabled`):

- `dawarich/` - **Dawarich** (upstream `github.com/Freika/dawarich`), self-hosted
  location history (Google Timeline replacement). **Public** at `dawarich.rpcu.io`,
  **native Zitadel OIDC only** (no oauth2-proxy: TREK and the phone apps call
  `/api/v1` with a per-user API key, which a proxy login would block). Added 2026-12-20.
  - `deploy.yaml` - `dawarich` (image `freikin/dawarich:1.26.0`, port 3000, 1 replica,
    Recreate, 100m/512Mi request, 2Gi limit). Puma + **embedded Sidekiq** in one process
    (`SIDEKIQ_EMBEDDED=true`, `WEB_CONCURRENCY=0`, 2 job threads), like the upstream
    compose. `web-entrypoint.sh` runs migrations, data migrations and seeds (countries,
    time zones, regions) on every start: 15-min `startupProbe`. Probes hit `/api/v1/health`
    (exempt from host authorization) with `X-Forwarded-Proto: https`, else `force_ssl`
    (`APPLICATION_PROTOCOL=https`) redirects the kubelet. `APPLICATION_HOSTS=dawarich.rpcu.io`.
    OIDC: issuer `https://rpcu-gabeck.eu1.zitadel.cloud`, `OIDC_REDIRECT_URI` pinned,
    auto-register on, `ALLOW_EMAIL_PASSWORD_LOGIN=false` + `ALLOW_EMAIL_PASSWORD_REGISTRATION=false`
    (break-glass: `ALLOW_EMAIL_PASSWORD_LOGIN=true`). PVC `dawarich-storage` (20Gi RWO)
    mounted twice by subPath: `storage` → `/var/app/storage` (ActiveStorage: imports,
    exports, photos, route videos) and `watched` → `/var/app/tmp/imports/watched`.
  - `cnpg.yaml` - CNPG `Cluster` `dawarich-postgres` (2 instances, 10Gi, db
    `dawarich_production`, owner `dawarich`, 50m/256Mi). **PostGIS operand image**
    `ghcr.io/cloudnative-pg/postgis:19.0-3.7.0-standard-trixie` (`imageName`). `postInitApplicationSQL` creates `postgis` +
    `pgcrypto` as superuser (postgis is untrusted, the app owner cannot) AND pre-seeds
    `ar_internal_metadata.first_admin_setup_complete=true` (table handed to `dawarich`):
    Dawarich otherwise leaves a public **`/setup` first-admin form** open, and blocks
    OIDC, until a user exists — on a public URL that is a takeover race.
  - **Admins**: Dawarich has no OIDC group mapping. The first Zitadel login creates a
    normal user; promote it by hand:
    `kubectl -n dawarich exec deploy/dawarich -- bin/rails runner 'User.find_by!(email: "<mail>").update!(admin: true)'`
  - `redis.yaml` - `dawarich-redis` (`redis:8.12.2-alpine`, 10m/32Mi, `--save 3600 1`,
    PVC `dawarich-redis` 1Gi) for Sidekiq queues + cache. Plain Redis, not Dragonfly
    (Dragonfly needs ≥500m/512Mi limits; the workers are near full).
  - `secrets.yaml` - **Generated in-cluster** (ESO `Password` generator, `refreshInterval: "0"`):
    `dawarich-db` (basic-auth `dawarich`/password, CNPG bootstrap + app) and `dawarich-app`
    (`secretKeyBase`, 128 hex). **Never rotate** `secretKeyBase`: it signs everyone out AND
    the ActiveRecord encryption keys (stored TREK API keys, 2FA) are derived from it.
    Plus ExternalSecret `dawarich-geocoding` (`apiKey` ← Vault `secrets-production/dawarich/geocoding`,
    **populate out of band**) → `PHOTON_API_KEY` (secretKeyRef `optional: true`: no key = geocoding off,
    pod still starts). Env reads at boot: `kubectl -n dawarich rollout restart deploy/dawarich` after
    setting/rotating the key.
  - **Geocoding**: **ChibiGeo** (Dawarich's hosted Photon), `PHOTON_API_HOST=app.chibigeo.com/v1/photon`,
    HTTPS, key header `X-Api-Key`. Default rate 1 req/s (cap 25, `REVERSE_GEOCODING_RPS`). Geocoding also sets `points.country_id`
    (matched against the seeded PostGIS `countries` table); offline alternative without a
    provider: `DataMigrations::StartSettingsPointsCountryIdsJob` (`ST_Contains` per point).
  - `pushsecret.yaml` - backups to Vault `secrets-production/dawarich/{oidc,db,config}`.
  - `service.yaml` (3000), `httproute.yaml` - **Public**: `dawarich.rpcu.io` on
    `https-external`, 600s timeouts (large GPX/Takeout uploads). A second rule on
    `/settings/api_key` rewrites `Referrer-Policy: no-referrer` → `same-origin`:
    upstream [#4150](https://github.com/Freika/dawarich/issues/4150) (1.26.0) made
    browsers POST the API-key/QR form with `Origin: null` → Rails 422. Remove when fixed upstream.
  - **TREK integration** is per-user, in the apps (nothing in Git): TREK (Admin → Addons →
    Dawarich, then Settings → Integrations) takes `https://dawarich.rpcu.io` + the user's
    Dawarich API key (Account page) to pull stays/routes; Dawarich (Settings → Integrations
    → TREK) takes the TREK URL + a TREK public-API key to import trips. Both resolve the
    public hostname, so no `ALLOW_INTERNAL_NETWORK` is needed on TREK.
  - `cronjob-flight-arcs.yaml` + `flight-arcs/flight_arcs.rb` (ConfigMap via
    `configMapGenerator`) - nightly 03:30 Europe/Paris, after Dawarich's own AirTrail sync
    (02:00): `bin/rails runner` (same image/DB/Redis env as the deploy) that gives each
    AirTrail flight (Flight model) synthetic points along its AirTrail track, else the
    great circle, so tracks/map/video studio fly instead of jumping. **Real data wins**:
    only holes > 100 km between real fixes inside the flight window (last fix at the
    origin → first at the destination) are filled; a fully recorded flight gets none and
    loses earlier synthetic points. Every flight is re-checked each run.
    No real fix at an airport (photo-only trips): the flight is anchored on the airports,
    timed from AirTrail departure/arrival, else the real fix at the other airport that day,
    else midday UTC; skipped if real fixes fall inside it or it is in the future.
    Untimed connecting flights (A→B→C within a day) are scheduled as one journey: back from
    the first fix at the final destination (land 30 min before, 2 h connections), else forward
    from the last fix at the start, else from midday.
    Points live in the per-user import **"Flight arcs from AirTrail (synthetic)"** (delete
    it to remove them all), tagged `raw_data.flight_id`/`flight_sig` (flight `updated_at`
    - hole bounds): changed flights are regenerated, deleted ones dropped, only the tracks
      around them rebuilt; fixes in the flight window > 25 km off the route (cell/wifi
      guesses) get `anomaly`. Synthetic points take the `tracker_id` of the real fix before
      them: tracks are built per tracker, so a tracker-less arc would be a second track
      overlapping the real one (same applies to any import without a tracker, e.g. Immich).
      Idempotent; `DRY_RUN=1` prints the plan. Run now:
      `kubectl -n dawarich create job --from=cronjob/dawarich-flight-arcs flight-arcs-manual`.
  - OIDC: `crossplane/oidc-dawarich.yaml`.

**Flight log** (in namespace `airtrail`; declared in `airtrail/namespace.yaml`
with `kustomize.toolkit.fluxcd.io/prune: disabled`):

- `airtrail/` - **AirTrail** (upstream `github.com/johanohly/AirTrail`), personal flight
  log; source of real flights for Dawarich/TREK. **Public** at `airtrail.rpcu.io`, no
  oauth2-proxy (native OIDC; its API is called with per-user API keys).
  - `deploy.yaml` - `airtrail` (image `johly/airtrail:v3.15.1`, port 3000, 1 replica,
    Recreate, 50m/192Mi, limit 768Mi). Runs as uid/gid 1000 (`fsGroup` 1000) so the
    entrypoint skips its root chown and `setpriv`. Migrations run at start; probes on
    `/api/ping`. `ORIGIN=https://airtrail.rpcu.io`, `DB_URL` from `airtrail-db/dbUrl`,
    PVC `airtrail-uploads` (1Gi) at `/app/uploads`. `ADDRESS_HEADER` unset: login rate
    limits are keyed on the gateway address (shared bucket), fine for a handful of users.
  - **OIDC** via `OAUTH_*` env (so read-only in Settings → OAuth): issuer
    `https://rpcu-gabeck.eu1.zitadel.cloud`, `client_secret_basic`, scope
    `openid profile email`, redirect `ORIGIN/login`, `OAUTH_AUTO_REGISTER=true` (any Zitadel user gets a default-role account on first login).
  - **Owner bootstrap**: only the `/setup` form creates the instance OWNER (OIDC users
    never become owner), and it stays open while the DB has no users. The HTTPRoute
    redirects `/setup` and `/api/users/setup` to `/login`, so it is never public. The
    owner `admin` was created once in-cluster against the pod's own port with the
    password from Secret `airtrail-owner`; it logs in once with it and links its
    Zitadel account under Settings → Security, then uses SSO (an SSO login before
    linking creates a separate default-role account). Password reset:
    `kubectl -n airtrail exec -it deploy/airtrail -- airtrail-admin reset-password`.
  - `cnpg.yaml` - CNPG `Cluster` `airtrail-postgres` (2 instances, 2Gi, db/owner
    `airtrail`, 50m/128Mi, limit 384Mi), stock operand image.
  - `secrets.yaml` - ESO `Password` generator, `refreshInterval: "0"`: `airtrail-db`
    (basic-auth `airtrail`/password + `dbUrl`) and `airtrail-owner` (owner password).
  - `pushsecret.yaml` - backups to Vault `secrets-production/airtrail/{oidc,db,owner}`.
  - `service.yaml` (3000), `httproute.yaml` - **Public**: `airtrail.rpcu.io` on
    `https-external` (`sectionName: https` only, so `http://` falls through to the gateway's
    `https-redirect-external`; AirTrail does not redirect itself and rejects http-origin
    logins), setup paths redirected (above).
  - OIDC: `crossplane/oidc-airtrail.yaml`.

**Passwords** (in namespace `vaultwarden`; declared in `vaultwarden/namespace.yaml`
with `kustomize.toolkit.fluxcd.io/prune: disabled`):

- `vaultwarden/` - **Vaultwarden** (upstream `github.com/dani-garcia/vaultwarden`), password
  manager for the Bitwarden apps. **Public** at `vaultwarden.rpcu.io`, no oauth2-proxy (native
  OIDC; the apps could not pass a proxy login). Security releases are frequent: update quickly.
  - `deploy.yaml` - image `vaultwarden/server:<version>-alpine`, port 8080, 1 replica, Recreate,
    uid 1000, read-only root filesystem. PVC `vaultwarden-data` (5Gi, attachments and the token
    signing key) at `/data`. `/alive` also checks the database.
  - **Login**: Zitadel only (`SSO_ONLY`, sign-ups off), project "public" (user's choice:
    open to external people, so any GitHub account can create a vault; storage is capped per
    user). They get an account on first login and choose a **master password**, which encrypts the vault in the browser:
    **nobody can reset or recover it**, not even with the database. `offline_access` keeps the
    session tied to Zitadel's (disabling a user there ends their access).
  - `SSO_AUDIENCE_TRUSTED` must accept the IDs of the project's other apps: Zitadel lists them all
    in the token ("is not a trusted audience" at login otherwise).
  - **No admin page** (`ADMIN_TOKEN` unset on purpose): settings are the env vars. No SMTP, so
    no emails.
  - Login rate limit is loose because all clients share the gateway's address (see `deploy.yaml`).
  - `branding/rpcu.scss.hbs` - RPCU theme through the upstream hook `user.vaultwarden.scss.hbs`;
    icons mounted over the web vault's. If it stops compiling after an update, Vaultwarden logs a
    warning and falls back to its own style.
  - `cnpg.yaml` - `vaultwarden-postgres` (2 instances, 2Gi). `secrets.yaml` generates its password;
    `pushsecret.yaml` backs it up to Vault `secrets-production/vaultwarden/{oidc,db}`.
  - Backups: `postgres-vaultwarden` and `vaultwarden-data` (daily). OIDC: `crossplane/oidc-vaultwarden.yaml`.

**Photos** (in namespace `ente`; declared in `ente/namespace.yaml` with
`kustomize.toolkit.fluxcd.io/prune: disabled`):

- `ente/` - **Ente Photos** (upstream `github.com/ente/ente`), end-to-end encrypted photos.
  **Public**, open to external people like Vaultwarden (user's request, 2026-12-31).
  - **No OIDC in Ente** (none upstream; the photos are encrypted with each person's
    password, which no SSO can replace). Accounts are Ente's own: email + password. Ente
    emails a code to create an account; **we send no email** (no SMTP): the code page
    `photos-code.rpcu.io` (`code.yaml`, repo `RPCU/ente-code`) shows it to the Zitadel user
    whose **verified** email it is. So only people who can sign in to Zitadel can create
    an account. Daily logins need no code (email two-factor, if someone turns it on,
    uses the same page). Lost password = only the recovery key Ente gave at sign-up.
  - It relies on argus' Zitadel fix (2026-12-31): `email_verified` comes from GitHub
    only. **Never bring back an action that marks emails verified.**
  - Hostnames (flat: `*.rpcu.io` does not cover `a.b.rpcu.io`): `photos` (web app),
    `photos-albums` (public links), `photos-accounts` (passkeys), `photos-api` (museum,
    the apps' "custom server"), `photos-s3` (Garage, `/ente-photos/` path only),
    `photos-code`. No oauth2-proxy anywhere: the apps talk to museum and Garage directly.
  - `museum.yaml` - server `ghcr.io/ente/server:<commit>` (upstream only tags commits;
    pin the commit of `latest`). Settings in ConfigMap `museum.yaml`, secrets as `ENTE_*`
    env (they override the image's `local.yaml` and its **development keys**). Runs in
    upstream's self-host ("local") mode. No `internal.admin(s)`: **the first account ever
    created is the admin** (Ente CLI admin API), the user's choice; the instance was reset
    to empty on 2026-12-31 for that. To pin or add admins, list user IDs in `admins`. `hostAliases` sends its S3 calls to the gateway's
    in-cluster address. Rate limits are per client address, and the gateway hides them.
    With no SMTP, museum **logs each code** ("Skipping sending email … Verification
    code"): logs are for admins only (Grafana, "administration" project), who can
    read the database anyway. Don't ship museum's logs anywhere more open.
  - `web.yaml` + `web/` - photos, albums and accounts from `ghcr.io/ente/web:<commit>`:
    an init container copies them with the API address filled in; unprivileged nginx,
    read-only root, our `web/nginx.conf` (security headers, no CSP on purpose).
    **RPCU layer** (`web/`, all served by nginx through `web/rpcu.inc` in the three apps):
    - `script.js`: login and first visit go through `photos-code.rpcu.io/login?next=login`
      (Zitadel) first; back on `/login` with the verified email in the fragment, grayed and
      locked. Account exists → Ente asks for the master password; none →
      "Set your master password" (Ente's sign-up form). `/verify`: a silent trip
      (`?next=verify`) types the code in. "Use another RPCU account" = `?next=switch`
      (Zitadel's account picker). The email lives in memory for the visit only, so a logout or
      another Zitadel account always shows the right one. At most one automatic trip a minute,
      then a button (always the button when the browser blocks site storage). Email and code
      arrive in the URL fragment and are accepted only with the random token of a trip the
      page started in the last 2 minutes (`?s=` → `#rpcu-s=`, checked by the code page too),
      so a crafted link or a site racing a popup can't plant anything; codes are typed only
      for the email being confirmed. Never relax that. Also the branding: RPCU logo instead of Ente's wordmark, login panel (RPCU
      colours and raccoon, Ente's selling points hidden and replaced by a link to the apps'
      setup guide, docs.rpcu.io `services/ente-photos`), tab title.
      No plan page after sign-up (everyone has 200 GB): `/plan` goes to the gallery and
      Ente's `justSignedUp` flag is dropped. Nor anywhere else: the settings storage card
      (`[data-sidebar-subscription]`) shows usage only, its plan picker click is hidden
      (style.css), the settings search drops "Manage subscription" (script.js), and the
      free-plan and quota texts say RPCU gives the storage (strings.sed). Under the storage card, an "RPCU Photos account" box explaining its two pages: "Your photos in other apps" (`photos-code.rpcu.io/apps`) and "Phone and desktop apps" (`photos-code.rpcu.io/`), script.js `accountLinks`.
    - `style.css`: RPCU palette (homepage's) with an Immich-like feel. Only Ente's theme
      variables (`--mui-palette-*`, and `--auth-ui-*` of the login screens, set by Ente
      through a generated class, so overridden on `:root *` with `!important`), MUI's `Mui*` classes and `rpcu-*` classes:
      never Ente's generated `css-xxxx` names.
    - `strings.sed`: English wording ("master password", "Log in with RPCU"), keys matched.
    - `prepare.sh` (init container): copies the apps, sets our API, applies the wording and
      **checks every Ente hook** the layer uses (translation keys, form field names, logo
      viewBox, API path, theme variables). One gone → the init container fails, the old pod
      keeps serving; its log says what to update. Each hook is listed once, in `script.js`'s
      `ENTE` block and in `prepare.sh`'s HOOKS list: change both together.
    - `smoke-test.mjs`: headless browser check of the whole flow and branding, light and
      dark, with the code page simulated (no login, nothing created). Run it after any change
      here (command at the top of the file).
    - Icons are `*.img` (Flux drops `*.png`), served as `/rpcu/*.png` and over Ente's favicon.
    Other languages keep Ente's text but get the same flow and branding. Phone apps can't be
    changed: there, people open `photos-code.rpcu.io` themselves.
  - `garage.yaml` - **Garage** v2.6 (own S3 store, user's choice over the shared Ceph
    S3: it must be public, phones upload to it directly). `--single-node --default-bucket`
    creates and checks the layout, bucket `ente-photos` and key from `ente-garage` at every
    start. Photos on PVC `ente-garage-photos` (`ceph-cephfs-single`: **one copy**, owner decision 2026-12-31, photos count as media; losing one Ceph OSD loses nearly every photo), LMDB metadata on `ente-garage-meta` (5Gi Cinder; LMDB does not belong on NFS). Admin
    API port 3903 in-cluster only. `garage-cors.yaml` (Job, force-recreated on change) sets
    CORS for the web apps through it.
  - **200 GB per person** (user's choice): Ente has no setting; `maintenance.yaml`
    (CronJob every 5 min, as DB owner) raises free accounts to 200 GB and grants the
    `ente_code` role SELECT on five columns of `otts` (it only exists after museum's
    migrations).
  - `cnpg.yaml` - `ente-postgres` (2 instances, 5Gi, metadata only) + managed role
    `ente_code`. `secrets.yaml` generates everything once (`refreshInterval: "0"`);
    `pushsecret.yaml` backs it up to Vault `secrets-production/ente/{keys,db,code-db,garage,code-oidc}`.
    **The museum keys are vital**: emails are encrypted and hashed with them.
  - `networkpolicy.yaml` - only the namespace, `cnpg-system` and the public gateway
    (app ports only) may connect.
  - **Upgrading Ente**: bump both commits; check that `otts` still has `email_hash`,
    `ott`, `app`, `expiration_time`, `creation_time` and that `NormalizeEmail`/`GetHash`
    are unchanged (RPCU/ente-code README); then ask the app for a code and read it on
    `photos-code.rpcu.io`. For the web image: roll out, then `kubectl logs` the init
    container `apps` ("RPCU layer: all checks passed") and run `web/smoke-test.mjs`.
  - `immich.yaml` - **Ente-to-Immich bridge** (repo `RPCU/ente-immich`): an
    Immich-compatible API over each person's Ente library, for Dawarich, TREK and other
    Immich apps: reads and writes (upload, favourite, archive, albums, date/place/
    description); **deletes only ever go to Ente's trash**. One "RPCU Photos account"
    site, `photos-code.rpcu.io`: `/` = ente-code (sign-in codes, app setup), `/apps` =
    the bridge's setup page (8080, behind Zitadel), where a person connects THEIR Ente
    account (verified email) with their master password and gets an API key. Cookie
    names never collide (`__Host-ente-immich*` vs `__Secure-ente-code-login`). The API
    (key on every call) is `https://photos-api.rpcu.io/immich` (route rewrites to the
    bridge's 8081; never the setup page's origin) and in-cluster
    `http://ente-immich.ente.svc:8081` for Dawarich. `photos-link.rpcu.io` only
    redirects to `/apps` (old address). Network: `ente-ingress` leaves the
    bridge out; `ente-immich-ingress` (gateway 8080+8081, Dawarich 8081) and the Cilium
    policy `ente-immich-egress` (museum, Postgres, DNS, and by name only Zitadel and
    `photos-s3.rpcu.io`). Postgres over `verify-full` with `ente-postgres-ca`. **Connecting gives this pod that
    person's Ente keys** (sealed with `ente-immich-seal`, Vault has a copy): opt-in,
    revocable on the page. Each person's Ente keys are locked with their own API key (plus `ente-immich-seal`):
    at rest nobody can open them; unlocked in memory only while apps use them (1 h idle).
    Own role and database `ente_immich`; **never back it up or restore it** (a restored row
    reopens with its old, revoked API key; after any restore run `DELETE FROM links;`):
    people reconnect. One replica (rate limits and the pending two-factor step are in memory).
    Endpoints, security model and "adding an endpoint": the repo's README and AGENTS.md.
  - Backups: `postgres-ente` (03:10 UTC: accounts and encrypted keys, plus the keys in
    Vault). **The photos are not backed up by the cluster** (owner decision 2026-12-31,
    sunraku too small; the owner sets up a backup elsewhere). Old repo deleted.

**CRM** (in namespace `twenty`; declared in `twenty/namespace.yaml` with
`kustomize.toolkit.fluxcd.io/prune: disabled`):

- `twenty/` - **Twenty** (upstream `github.com/twentyhq/twenty`, AGPLv3). **Internal** (NetBird)
  at `twenty.production.rpcu.lan`, no oauth2-proxy: its API and webhooks use Twenty's own
  API keys. Services outside NetBird can't reach its webhooks or MCP server.
  - `deploy.yaml` - one pod, 1 replica, Recreate: `server` (3000, 100m/768Mi, limit 2Gi),
    `worker` (50m/512Mi, limit 1536Mi; waits for the server's migrations) and `redis`
    (localhost only, `noeviction`). They share PVC `twenty-data` (10Gi, subPaths `files`
    and `redis`). Settings come from env only (`IS_CONFIG_VARIABLES_IN_DB_ENABLED=false`).
  - **Login is Zitadel only** (`AUTH_PASSWORD_ENABLED=false`). Twenty's own OIDC login is a
    paid Enterprise feature: it stays off, and its licence check must not be touched.
    Instead `zitadel/login.js` runs before the server and points the open-source Google
    login at Zitadel. It refuses files marked `@license Enterprise`, and stops the
    container when an update moved the code it edits: adapt it in the Renovate PR.
    AGPLv3 requires publishing our change: this public repository does.
  - `AUTH_PASSWORD_ENABLED=false` alone only hides the form: the API still created
    password accounts, the first one as admin. `login.js` therefore also refuses the six
    password operations in `auth.resolver.js`. Check for new ones on every update.
  - **Who gets in**: people in `ZITADEL_GROUP` (`rpcu-admin`) join the workspace at login
    without an invite, with its default role (Member), not as admins (`joinWorkspace` in
    `login.js`). Everyone else needs an invite. Members can read and delete all records.
    Leaving the group removes nothing: also remove the person in Twenty.
  - **Gmail and Google Calendar sync**: `AUTH_GOOGLE_CLIENT_*` is a real Google OAuth client
    (Vault `secrets-production/twenty/google`), so `login.js` gives the login its own
    `ZITADEL_CLIENT_*`. Google refuses `.lan` return addresses: the public
    `twenty.rpcu.io` only forwards that one path to the internal address.
  - `cnpg.yaml` - CNPG `Cluster` `twenty-postgres` (2 instances, 5Gi, Postgres 18.7:
    upstream tests with 16).
  - `secrets.yaml` - generated once: `twenty-db` and `twenty-app` (`encryptionKey`; losing
    it makes connected mailboxes and stored keys unreadable). `pushsecret.yaml` copies
    them to Vault `secrets-production/twenty/{oidc,db,app}`.
  - Backups: `backups/volumes/twenty.yaml` (06:03 UTC), `backups/postgres/twenty` (02:50 UTC).
  - OIDC: `crossplane/oidc-twenty.yaml` (project "public", client secret in the POST body).

**Papers** (one namespace `paperless-<name>` per person, created by kro; the portal is in namespace
`paperless`, declared in `paperless/namespace.yaml` with `kustomize.toolkit.fluxcd.io/prune: disabled`):

- **Per-person Paperless-ngx** (`PaperlessServer`, kind defined with **kro** by `infrastructure/paperless/`,
  Flux Kustomizations `paperless-rgd` and `paperless-servers`, instances in
  `clusters/production/paperless-servers/`), at `https://<name>.paperless.production.rpcu.lan`
  (NetBird only). Built like the Actual servers above: names, hostname policy, deletion and
  `prune: false` work the same. Instance: `vhang`.
  - **Only `spec.owner` can sign in** (Zitadel login name, or numeric user id), also before the
    first visit: ConfigMap `owner` is a small Django app (`rpcu_owner`, loaded through
    `PAPERLESS_APPS`) that creates the owner's account after the migrations and refuses every other
    Zitadel account in `pre_social_login`. Without that account the first visitor could sign
    up as admin. After changing it, restart the pods, and test with a stranger and with the owner.
  - **Not hidden from cluster admins**: files, database and backups are readable. Lock a PDF first.
  - One pod: `paperless` + `redis`, SQLite on the volume (704Mi request, about 0.8 GB used).
    The export (`paperless-export`, every 6 hours at `spec.minute`) ends with `sync`: without it a
    snapshot had empty files. The backup follows 30 minutes later, to `rpcu-backups/paperless-<name>-data`.
    **Restore or move**: `document_importer` into an empty instance of the same version; delete
    the pre-created owner first (it is in the export too).
- **Portal and "Lock a PDF"** (`paperless/portal.yaml`, Deployment `paperless-portal`, Caddy only, like Actual's):
  - `paperless/portal/` lists the servers.
  - `paperless/lock/` is served at `/lock/` of every instance (HTTPRoute + `ReferenceGrant` per
    instance), so that it can use the visitor's session. The browser locks the PDF with qpdf
    (AES-256), checks the result, then sends only the locked file. Its CSP allows no other server.
    `unlock.html` does the reverse on a
    copy, from the device or from the instance (its search and download API), to send it to someone. Sent files get the tag `Locked` (made on first use, no automatic
    matching), which `unlock.html` lists.
    `qpdf.js` and `qpdf.wasm.gz` are npm `@neslinesli93/qpdf-wasm` 0.3.1 (Renovate does not see them).
    That build always answers 2 to `--is-encrypted`/`--requires-password`, and `--check` prints the
    password to the console: use neither.
  - `dossier.html` ("Make a dossier") puts documents of the instance in one zip, as they were added,
    in the browser: it only reads. Search and filters are those of Paperless's document API (`LISTS`
    in `dossier.js`; `text` also searches in the content). No presets, at the user's request.
    A locked file goes in unlocked only if its password is typed. No library: the zip is written by
    `dossier.js`, and tested with `unzip`.
- **RPCU look and Lock/Unlock buttons inside Paperless**: Paperless has no plugins for its pages, so
  `rpcu_owner/web.py` (same ConfigMap `owner`) adds two files of `paperless/lock/` to its one page:
  `theme.css` (colours) and `buttons.js` (menu entries "Lock and upload" and "Make a dossier", and "Lock" or "Unlock" on a
  document). The buttons open the lock pages in a window. Name and logo are `PAPERLESS_APP_*`.
  - `replace.html` ("Lock") uploads a locked copy with the same labels and notes, reads it back, and
    moves the original to the trash only when the visitor asks.
  - All of it finds its place through ids and classes of Paperless. If an update changes them the
    buttons are missing and the rest works; `/lock/` stays usable.
  - **Before merging a Paperless update, run `infrastructure/paperless/test/check.sh`** from its
    branch: about two minutes, against a throwaway Paperless of that version. A change to the
    pages alone needs no restart of the instances.

**Budgets** (one namespace `actual-<name>` per user, created by kro):

- **Per-user Actual servers** (`ActualBudget`, kind defined with **kro** by `infrastructure/actual-budget/`, instances in `clusters/production/actual-budgets/`). One `ActualBudget` (cluster-scoped, `rpcu.io/v1alpha1`) = one Actual Budget sync server (`docker.io/actualbudget/actual-server`, envelope budgeting + bank sync) at `https://<name>.actual.production.rpcu.lan` (NetBird only, native OpenID, no oauth2-proxy). Added 2026-12-26. The shared server at `actual.production.rpcu.lan` (2026-12-25) was removed on 2026-12-26 with its volume, Zitadel `Oidc` `actual`, Vault `secrets-production/actual/oidc` and Garage repo `rpcu-backups/actual-data`. Keep the namespace `actual`: the portal lives there. Instances: `aamoyel` (backup 23:00 UTC), `vhang` (backup 23:15 UTC).
  - **Portal** (`clusters/production/actual/`, ns `actual`, prune disabled): `https://actual.production.rpcu.lan` lists the servers that exist and links to `https://<name>.actual.production.rpcu.lan/`; it links the user docs `https://docs.rpcu.io/services/actual-budget` (aletheia `services/actual-budget.md`: how to get a server). Caddy `actual-portal` only, no other code (`portal/Caddyfile`, non-root, read-only, config + page + logo in ConfigMap `actual-portal` via `configMapGenerator`, images as `*.img`). The list is live: the page fetches `GET /instances` (on load, when the tab comes back, every 60s), which Caddy forwards to the Kubernetes API as a fixed `list actualbudgets` (Table view, the `kubectl get actualbudget` columns) with the pod's ServiceAccount `actual-portal` (`rbac.yaml`: get/list on `actualbudgets` only; impersonation headers stripped). So the Storage and Backup columns are visible to NetBird users. Only Ready servers are clickable (others show "being set up"); names not matching the RGD name rule are dropped, so a link never leaves `actual.production.rpcu.lan`. The last server opened comes first (localStorage). Any other path gets a 302 to `/`. Listed on Glance's Internal `Apps`.
  - **Server**: 1 replica, Recreate, port 5006, uid/gid 1001, probes on `/health`. **No HA possible**: state is SQLite + budget blobs on one RWO volume; every client keeps a full copy of its budgets and can re-upload them. `enableServiceLinks: false` is required: the Service `actual` would inject `ACTUAL_PORT=tcp://...`, which Actual reads as its port (crash at start). **OpenID only** (`ACTUAL_OPENID_ENFORCE=true`, no password login; API scripts need an API key); OpenID is configured from the env on first boot. Sessions last 7 days.
  - **Bank sync** (Enable Banking): one set of credentials per server, entered in the UI and stored in `account.sqlite` in clear. Bank consents last 90 days at most, then "Reauthorize" in the UI.
  - `rgd.yaml` - RGD `actualbudget`. Name: DNS label, max 30 chars. Spec: `storage` (default `5Gi`, grow only), `backupSchedule` (cron UTC, default empty = no backup). Per instance: namespace `actual-<name>`, Zitadel `Oidc` `actual-<name>` (project "administration", connection secret `actual-oidc` in that namespace), `Certificate` `actual-tls` (`vault-issuer`), a **`ListenerSet`** `actual` on the internal `https` Gateway (one HTTPS listener for the hostname), PVC `actual-data`, Deployment/Service `actual`, HTTPRoute on the ListenerSet; with a `backupSchedule`, an ExternalSecret + `ReplicationSource` to Garage repo `rpcu-backups/actual-<name>-data` (7 daily + 4 weekly). `status.hostname` gives the URL. `kubectl get actualbudget` shows Hostname, Storage, Backup, State, Ready, Age (custom `additionalPrinterColumns` replace kro's defaults, so State/Ready/Age are listed by hand).
  - **First login = owner**: there is no `ACTUAL_USER_CREATION_MODE`, so only the first Zitadel user (any member of the administration project) to log in owns the server; nobody else gets in unless the owner adds them. Log in as the user right after creating the instance (accepted risk: someone else could claim it first).
  - **Hostname conflicts**: the name is unique (cluster-scoped kind); `hostname-policy.yaml` (`ValidatingAdmissionPolicy` `actual-budget-hostnames`, Deny, failurePolicy Fail) refuses any HTTPRoute/GRPCRoute/TLSRoute/ListenerSet/Gateway hostname under `actual.production.rpcu.lan` unless it is `<name>.actual...` in namespace `actual-<name>`, or the apex in namespace `actual` (the portal); wildcards are refused everywhere; the HTTPRoute waits for the ListenerSet to be `Accepted` + `Programmed` (kgateway marks a duplicate listener `Conflicted`); ExternalDNS (TXT registry, upsert-only) never takes over a record it does not own.
  - **Naming**: an instance is named after its user (pseudo). Nothing stops one person from having two servers.
  - `rbac.yaml` - ClusterRole `kro:actualbudget` aggregated into kro's controller role (argus runs kro with `rbac.mode: aggregation`): it must cover the `ActualBudget` kind itself (+ `/status`, `/finalizers`) and every child kind, else the RGD stays Inactive (controller cache sync timeout). A new kind in the RGD needs a rule here.
  - **Deleting an instance deletes its namespace, volume and budgets** (the Garage backup stays). `actual-budgets` is `prune: false`, so removing a file from git does not delete the instance: `kubectl delete actualbudget <name>` by hand. Deleting the RGD keeps the CRD and instances (argus `allowCRDDeletion: false`).
  - Backups: pick a free 6-minute slot (`backupSchedule`) away from `infrastructure/backups/volumes/`. The Zitadel client is not pushed to Vault (Crossplane recreates it).

**App directory** (in namespace `glance`; declared in `glance/namespace.yaml`
with `kustomize.toolkit.fluxcd.io/prune: disabled`):

- `glance/` - **Glance** (upstream `github.com/glanceapp/glance`), one-page directory of
  the public apps with an up/down status per app (`monitor` widget), plus a `clock`
  (Paris, Tokyo, Hanoi, New York) on the Internal page. **Public** at
  `home.rpcu.io`, no auth (it only lists public URLs). Stateless: image
  `glanceapp/glance:v0.8.8`, non-root, read-only root fs, 5m/24Mi request, 96Mi limit.
  - `glance.yml` - the whole config, turned into ConfigMap `glance-config` by
    `configMapGenerator` (a config change rolls the pod). Status checks hit the public
    URLs from inside the cluster (hairpin works); `alt-status-codes` for apps whose `/`
    answers 401 (chihiro).
  - **Hypervisors** `custom-api` widget: CPU / RAM / `/var` % per openstack hypervisor
    (lucy, makise, quinn) and Ceph raw usage, as PromQL queries against central Mimir
    (`https://mimir.mgmt.rpcu.lan/prometheus/api/v1/query`, tenant `anonymous`, no auth;
    `cluster="openstack"`, node-exporter `node` label, rook mgr `ceph_cluster_total_*`).
    The internal CA comes from the trust-manager `rpcu-ca-trust` ConfigMap mounted at
    `/etc/rpcu-ca` (`SSL_CERT_DIR=/etc/ssl/certs:/etc/rpcu-ca`). Values ≥ 85% turn red.
    These metrics are on the public page.
  - **Pages** (one full-width column each, so phones show everything in order):
    `RPCU` (`/`): announcements, **hero** (logo, "RPCU", one factual line about what is
    here, buttons "Get started" → the steps box and "Open Jellyfin", and `#rpcu-health`,
    a live "All N services are online" / "N services are having trouble: …" summary
    filled by the status script from the public cards), "New here?" steps, then the
    public apps as **card groups**: `Watch & read`, `Everyday life`, then `Account & help`
    and `For developers` side by side (`split-column`), then Downloading now / Leaving
    soon side by side, then the Ko-fi band. **No slogan** (owner's wish, 2027-01-01).
    **`Internal`** (`/internal`, heading "Internal", mostly administration): title + VPN pill, Hypervisors and
    the clock side by side, the internal card groups, a `Code` bookmark to the RPCU
    GitHub repositories page.
  - **Look**: system sans-serif font (nothing fetched), app cards = the `monitor` widget
    restyled by `.rpcu-apps` in `document.head` (grid of cards, whole card clickable,
    status as a dot; latency hidden; a red "Down"/"Not answering" line only when down).
    New public groups: `css-class: rpcu-apps rpcu-public` (`rpcu-public` = counted in the
    hero); new internal groups: `rpcu-apps rpcu-internal`. Each card's `data-state`
    (`ok`/`down`) is set by the status script. Relies on Glance's `.monitor-site` and
    `.dynamic-columns` markup: look at the page after a Glance upgrade.
  - **Internal services** (page `Internal`): three `monitor` widgets (`Apps`: Tally `tally.production.rpcu.lan` (shared bills, repo `RPCU/tally`, deployed by hestia);
    `Infrastructure`: Horizon `os.rpcu.vpn`, Ceph `ceph.rpcu.vpn`, VolSync UI `volsync.production.rpcu.lan`, Announcements `announce.production.rpcu.lan`, Garage `garage.production.rpcu.lan`, Grafana/Vault/Chihiro on `*.mgmt.rpcu.lan`,
    OpenChoreo console + ThunderID on `*.platform.rpcu.lan`; `Media admin`: the
    oauth2-proxied `*.production.rpcu.lan` apps). Links only work over NetBird; Glance checks
    them from the cluster with the RPCU CA. **New internal UIs go here too** (APIs such as
    keystone/nova/S3/Mimir are left out).
  - **VPN indicator**: a script + styles in `document.head` make the _visitor's browser_
    fetch `os.rpcu.vpn` and `grafana.mgmt.rpcu.lan` (`no-cors`, 4s timeout, every minute)
    and set `<html data-rpcu-vpn="checking|on|off">`. That drives the status pill under the
    logo (`#vpn-status`, tooltip with the details) and, on widgets with
    `css-class: rpcu-internal`, a header badge ("reachable" / "VPN required") plus dimmed
    content when off. Any answer means connected; DNS, TLS (RPCU CA not trusted) or timeout
    errors mean off. Scripts inside widget HTML never run (Glance inserts page content with
    innerHTML), so the logic must stay in the head. Chrome may ask once for "local network
    access" (public page → private IPs). New internal widgets: add `css-class: rpcu-internal`.
  - **Descriptions**: the `monitor` widget has no such field, so titles are written
    `Name | short description` (about 30 characters, plain words) and a script in
    `document.head` splits them; it also words the status (`Online`, `Down`, `Not answering`).
    Give every new app one. It relies on the `.monitor-site` markup: look after an upgrade.
  - **"New here?" box** (RPCU tab, under the hero, `id="start"`): `html` widget (`.welcome`), three
    numbered steps for newcomers. Open on the first visit; a script in `document.head` keeps the
    visitor's choice in localStorage (`rpcu-welcome`). Keep it true when sign-in changes.
  - **Ko-fi band** (RPCU tab, bottom): `html` widget, one link to
    `ko-fi.com/banhcanh2006`, styled by `.kofi*` in `document.head`; no Ko-fi script or
    remote image. The footer repeats the link. Keep the copy about servers and running costs, not about media content.
  - **Announcements** (RPCU tab, top, `head-widgets`): `custom-api` on
    `https://announce.production.rpcu.lan/feed` (repo `RPCU/announce`, deployed by hestia),
    refreshed every 30s. Admins write the messages there (`rpcu-admin`, NetBird); visitors
    of the public page read them. `.announce*` styles in `document.head`: the widget is
    hidden when it holds no message, also when the feed does not answer.
  - **Leaving soon** (RPCU tab, under Apps): `custom-api` on the jellysweep deletions feed (see jellysweep above), title, year, library, date and days left (red ≤ 7 days), first 6 then "show more". Public by choice: anyone can see these library titles.
  - **Downloading** (RPCU tab, under Leaving soon): `custom-api` on the live Sonarr queue
    (`http://sonarr.media:8989/api/v3/queue`, `includeSeries`/`includeEpisode`) + subrequest
    Radarr queue (`radarr.media:7878`), cache 1m. Only records with `status` **and**
    `trackedDownloadState` = `downloading` (queued, paused, stalled = `warning`, import-pending
    and completed are left out); season packs are grouped with `unique "downloadId"`
    ("Season N (K episodes)", else `SxxEyy`). Per line: title (year), Movie/Series, progress %
    - bar (`(size - sizeleft) / size`), ETA from `timeleft`, and the requester: one
      `newRequest` per title to Seerr `/api/v1/movie|tv/{tmdbId}` → `mediaInfo.requests[].requestedBy.displayName`
      (season-matched for TV; names containing `@` are never shown). Titles link to
      `seerr.rpcu.io`. First 6 then "show more", empty state "Nothing is downloading right now.".
      Why not Seerr's own `downloadStatus`: it is a copy of the same arr queues refreshed by
      Seerr's `download-sync` job once a minute, keeps stale entries until the next sync, and
      only carries release names (no clean title). Keys: `secrets.yaml` ExternalSecret
      `glance-media` (Vault `secrets-production/jellysweep/config` `seerrApiKey`,
      `secrets-production/{radarr,sonarr}/config` `API_KEY`) → env `SEERR_API_KEY`,
      `RADARR_API_KEY`, `SONARR_API_KEY` in `deploy.yaml`, used as `${...}` in `glance.yml`
      (server-side only, never in the page). Downloads added straight in the arrs (no Seerr
      request) show without a requester. Public by choice, like Leaving soon.
  - **Branding**: `branding` (app name RPCU, logo, favicon, PWA icon, docs footer) and an
    RPCU `theme` (navy background, sky-blue primary, from the logo) with `rpcu-light` and
    `rpcu-violet` presets in the theme picker. An `html` widget shows the logo above the
    clock. `assets/` holds 48/96/192 px resizes of aletheia `public/logo.png` (the
    original is 1.2 MB), served at `/assets/` from ConfigMap `glance-assets`
    (`configMapGenerator`, mounted at `/app/assets`, `server.assets-path`). They are
    committed as **`*.img`** with `.png` keys: Flux source-controller excludes `*.png`
    (and other images/archives) from the artifact by default, and a missing file
    fails the whole `atlas` build.
  - `deploy.yaml`, `service.yaml` (80 → 8080), `httproute.yaml` (`https-external`,
    `sectionName: https`), `secrets.yaml` (ExternalSecret `glance-media`, arr/Seerr API keys).
  - **Every new public app URL (an HTTPRoute on `https-external`) MUST be added to
    `glance.yml`** in the same PR. Left out on purpose: `palworld.rpcu.io` (REST
    admin API), `s3.rpcu.io` (S3 API), `openchoreo.rpcu.io` (webhook only) and the
    generated `endpoint-*-chihiro-*.rpcu.io` routes. Also listed though not hosted here: NetBird
    (`netbird.rpcu.io`), the docs (`docs.rpcu.io`, aletheia on GitHub Pages) and the
    Zitadel Cloud console (`rpcu-gabeck.eu1.zitadel.cloud`).

### infrastructure/ - Production-Specific Glue

**cert-manager/** — NOT a cert-manager install (that comes from Sveltos).
Only the public ACME issuer:

- `clusterissuer.yaml` - `ClusterIssuer` `rpcuio` (Let's Encrypt production, DNS-01 via **Cloudflare**) + ExternalSecret `cert-manager-cloudflare-external` (api-key ← Vault `secrets-production/cloudflare/api`)

**external-dns/** — A SECOND ExternalDNS instance for the **public Cloudflare
zone** `rpcu.io` (distinct from the argus/Sveltos internal ExternalDNS that
targets Designate/`production.rpcu.lan`):

- `helmrelease.yaml` - HelmRelease `external-dns` (ns `external-dns`, chart version `1.21.1`; sourceRef reuses the argus-owned HelmRepository `external-dns` in ns `internal-dns` → `https://kubernetes-sigs.github.io/external-dns/`). `provider: cloudflare`, `txtOwnerId: production`, `domainFilters: [rpcu.io]`, `policy: sync`, sources ingress + gateway-httproute
- `secrets.yaml` - ExternalSecret `external-dns-cloudflare` (api-token ← Vault `secrets-production/cloudflare/api`)

**kgateway/** — NOT a kgateway install (controller comes from Sveltos).
Only the public Gateway:

- `gateway.yaml` - Gateway `https-external` (ns kgateway-system, gatewayClassName `kgateway`, **static address `172.16.255.10`**, GatewayParameters `gwp-static-ip`), listeners HTTP/HTTPS for `*.rpcu.io`, TLS Terminate with `rpcu-io-wildcard-tls` (annotation `cert-manager.io/cluster-issuer: rpcuio`), 128Mi per-connection buffer; + HTTPRoute `https-redirect-external` (301 → https)
- `listenerpolicy.yaml` - `ListenerPolicy` `upgrades-external` on `https-external`: websocket upgrades (`spec.default.httpSettings.upgradeConfig`) and the RPCU **maintenance page** (`localReplies`): browsers get it when an app has no running pod or refuses connections; API clients and errors sent by the apps are untouched. Was an `HTTPListenerPolicy`, which kgateway 2.5 removes together with all its objects.
- `httproute-openchoreo.yaml` - **Public GitHub webhook ingress for OpenChoreo**, which stays on the platform cluster (hestia). Static `Backend` `openchoreo-platform` → the platform cluster's OpenChoreo `gateway-default` LB `172.16.255.118:80` (plain HTTP; the openchoreo-api HTTPRoute attaches to its http listener too) + HTTPRoute `openchoreo-webhook` on `openchoreo.rpcu.io` exposing **only `POST /api/v1alpha1/autobuild`** (Exact match; everything else 404s at this gateway), with a `URLRewrite` hostname → `api.platform.rpcu.lan` so the platform-side route matches. openchoreo-api serves that endpoint without auth but validates the GitHub `X-Hub-Signature-256` HMAC against its `git-webhook-secrets` Secret (hestia, Vault `secrets-platform/openchoreo/git-webhook`). Console/API/ThunderID stay internal — do not widen this route to `/`: the OIDC issuer is `*.platform.rpcu.lan`, so a public console could not log in anyway. Same static-Backend pattern as `httproute-chihiro.yaml` / `httproute-ceph-s3.yaml`

**volsync/** + **backups/** — Off-site backups of app volumes with
**VolSync** (restic) to Garage on the `sunraku` VPS
(`https://garage.rpcu.io:3943`, bucket `rpcu-backups`, 10 GB cap; hephaestus
AGENTS.md §11). Media, metrics and caches are NOT backed up.

- `volsync/helmrelease.yaml` - HelmRelease `volsync` (ns `volsync-system`, chart `volsync` **0.17.0** from `https://backube.github.io/helm-charts/`, installs the CRDs)
- `volsync/volumesnapshotclass.yaml` - `VolumeSnapshotClass` `csi-cinder-snapclass` (`force-create` to snapshot attached volumes; `deletionPolicy: Delete`)
- `clusters/production/garage-ui/` - `https://garage.production.rpcu.lan` (NetBird): oauth2-proxy (Zitadel app `garage`, "administration" project) in front of Garage's web UI on sunraku. Upstream over HTTPS with its self-signed CA trusted through `SSL_CERT_DIR`; `pass_basic_auth = false` or it overwrites the UI's own token. The UI then asks for `GARAGE_ADMIN_TOKEN` (on sunraku, `/var/lib/garage-backup/garage.env`)
- `volsync/servicemonitor.yaml` - VolSync metrics → Mimir, for the `Backup*` Grafana alerts (argus `infrastructure/grafana/alerting/rules-backups.yaml`)
- `backups/volumes/<app>.yaml` - `ExternalSecret` `<app>-backup` (restic repo `…/rpcu-backups/<pvc>`, credentials and CA ← Vault `secrets-production/volsync/garage`) + `ReplicationSource` (daily from 04:15 UTC, 6 min apart, 7 daily + 4 weekly copies, `copyMethod: Snapshot`, mover running as the files' owner). In their own Kustomization, not next to the apps: without the CRDs they would fail the whole `atlas` one. Covers seerr, radarr, sonarr, prowlarr, bazarr, komga, omnibus, qbittorrent, jellysweep, airtrail, sparkyfitness, dawarich, jellyfin, tally, announce, party and jobs (not Ente's photos: owner decision 2026-12-31; hestia's apps with data; volumes in their `dp-*` namespace). **A new app with data on a PVC gets a file here.** VolSync backs up whole volumes (no exclude patterns), except, with `restic.exclude.caches: true`, the content of folders holding a `CACHEDIR.TAG` file. Only Jellyfin uses it, for `/config/metadata` (artwork, 3.7 of 4.3 GB): after a restore, refresh the libraries' images; hand-picked posters are lost. The marker is on the volume, not in Git; if it goes missing, the artwork is just backed up again. Recreate it: `kubectl -n media exec deploy/jellyfin -c jellyfin -- sh -c 'echo "Signature: 8a477f597d28d172789f06886806bc55" > /config/metadata/CACHEDIR.TAG'`. A new `ReplicationSource` runs **immediately**, not at its schedule: add **at most ~3 per merge** and keep the 6 min spacing. Each run attaches 2 volumes, and a worker VM was full at 19 attached PVCs ("No more available PCI slots"; normally 14 per worker); 13 at once on 2026-12-24 left pods waiting and made Nova's API restart
- NOT backed up: media/cache/transcodes, Redis, the empty `*-backup` PVCs, the unused `open-webui-data` PVC (no workload mounts it), and the **game servers** (`dst-data`, `palworld-data`; owner decision 2026-12-24)
- `backups/postgres/` - CronJob `postgres-backup` per CNPG cluster (`base/` + one overlay each: **dawarich, airtrail, sparkyfitness, jellystat, twenty, vaultwarden, ente**), daily 02:10–02:40 UTC: `pg_dump` as the app's owner → restic to `…/rpcu-backups/postgres-<app>`, 7 daily + 4 weekly. The dump image must match the server's major version or newer (bump it with the cluster, else the job fails). Run now: `kubectl -n <ns> create job --from=cronjob/postgres-backup postgres-backup-manual`. Restore: the web UI, see below
- `backups/offsite/` - **second copy on Google Drive**: CronJob `offsite-copy` (ns `backups-offsite`, `rclone/rclone`, 08:00 UTC, after the last backup of the night) `rclone sync`s the whole Garage bucket `rpcu-backups` to the user's Drive, folder `rpcu-backups/current`, then `rclone check`s it. Restic already encrypted everything: Google only holds encrypted packs, readable with the same restic password. A file Garage deleted (restic prune) moves to `rpcu-backups/deleted/<date>` and is purged after 30 days; if Garage holds under half the files of the copy the job stops instead (a wiped Garage can't empty the copy). Token scope `drive.file`: it only sees what rclone created. Credentials: Garage from `secrets-production/volsync/garage`, Drive from `secrets-production/backups/gdrive` (populated by the user: own Google Cloud OAuth client, **published** so the token doesn't expire after 7 days; steps in aletheia `backups/google-drive.md`). Running since 2026-12-30 (first full copy: 2 GiB, 886 files, 14 min); watched by argus' `BackupDatabaseMissed`. The token may be stored as rclone prints it (JSON, or recent rclone's unpadded base64): the ExternalSecret template decodes both. `RCLONE_CA_CERT` lists the system bundle **and** Garage's CA (one file alone replaces the trust for Google too). Restoring from Drive needs no cluster, no sunraku and no Vault: aletheia `backups/everything-down.md` (drilled 2026-12-30 from the Drive copy).
- `backups/postgres/base/restore.{yaml,sh}` - CronJob `postgres-restore`, **suspended**, only a template: volsync-ui starts Jobs from it. Fetches the chosen backup, backs the current state up (restic host `before-restore`, never cleaned up), then in **one transaction** as the app's own role `DROP OWNED BY CURRENT_USER CASCADE` + the dump, minus extensions and what `postgres` owns. A failure changes nothing. Roles are not in the dump (sparkyfitness also needs `sparky_app` to exist). Tested 2026-12-25 on copies of all four
- `backups/postgres/policy.yaml` - `ValidatingAdmissionPolicy` `volsync-ui-jobs`: ServiceAccounts of OpenChoreo's `dp-*` namespaces may only create Jobs whose pod spec equals `postgres-backup`'s or `postgres-restore`'s, without pod labels of their own (a CronJob template with labels would be refused). Keep it: `create jobs` alone would mean access to every Secret. Its bindings are limited to the four database namespaces (elsewhere the missing CronJob would refuse everyone's Jobs, as it did on 2026-12-25); `volsync-ui-jobs-elsewhere` refuses those apps in all others. A new database's namespace goes in all three lists
- `backups/volumes/policy.yaml` - what lets volsync-ui **restore a volume** without fighting Flux, kro or OpenChoreo: a `MutatingAdmissionPolicy` (`volsync-ui-hold`) holds every new pod using the volume while its `ReplicationDestination` is labelled `volsync-ui.rpcu.io/restore: "true"` (scheduling gate + a volume name that doesn't exist, since VolSync fails on a pod that is on no node); volsync-ui then deletes the pod, never touching the Deployment. Two `ValidatingAdmissionPolicy` limit what it may restore and delete. **App stuck `SchedulingGated`**: remove that label, delete the pod. Tested 2026-12-26 on a throwaway app
- **Web UI**: `https://volsync.production.rpcu.lan` (NetBird, `rpcu-admin` only), repo `RPCU/volsync-ui`, deployed by OpenChoreo (hestia `projects/testing/volsync-ui.yaml`), not from here. Views, starts, browses, downloads, keeps and deletes backups; schedules and retention stay in `backups/`. Also **restores** volumes and starts and restores the Postgres backups. It finds a repository by the `ReplicationSource`'s **name**: `RESTIC_REPOSITORY` must end with it. "Kept" backups have the restic host `kept` instead of `volsync`, out of retention's sight. Its login (Zitadel app `volsync-ui` + PushSecret to Vault) is `clusters/production/crossplane/oidc-volsync-ui.yaml`
- Run one now: the web UI, or set `spec.trigger.manual` to a new value and remove it once the backup started (while it is set, the schedule is ignored). Status: `kubectl -n media get replicationsource`
- Restore: a `ReplicationDestination` with the same secret/`customCA`, `copyMethod: Direct` and `destinationPVC` a NEW empty PVC; check it, then point the app at it (scaled down). Never restore onto a PVC in use
- **Vaultwarden needs both backups**: the vault is in Postgres (`postgres-vaultwarden`), the sign-in key and attachments on the volume (`vaultwarden-data`). Tested 2026-12-28: both restored into a throwaway pod (own Postgres, `--no-lock`, no route), row counts of every table and all entries identical to the live ones, Vaultwarden started on the copy

**cnpg/** — The **CloudNativePG** Postgres operator (NOT argus/Sveltos-provided; installed HERE because no repo previously needed Postgres). Consumed by jellystat's `Cluster` CR:

- `namespace.yaml` - Namespace `cnpg-system`
- `helmrepo.yaml` - HelmRepository `cloudnative-pg` → `https://cloudnative-pg.github.io/charts`
- `helmrelease.yaml` - HelmRelease `cloudnative-pg` (chart `cloudnative-pg` **0.29.0**, appVersion 1.30.0), installs the `postgresql.cnpg.io` CRDs (`crds.create: true`, install `Create` / upgrade `CreateReplace`)

---

## 2. Key Configuration Details

### Two Gateways, two DNS zones, two cert chains

| —            | Public                                                       | Internal                                            |
| ------------ | ------------------------------------------------------------ | --------------------------------------------------- |
| Gateway      | `https-external` (defined HERE)                              | `https` (Sveltos-pushed from argus)                 |
| Hostname     | `*.rpcu.io`                                                  | `*.production.rpcu.lan`                             |
| Address      | static `172.16.255.10`                                       | Octavia-assigned floating IP                        |
| Certificates | Let's Encrypt via `rpcuio` ClusterIssuer (Cloudflare DNS-01) | Vault PKI via `vault-issuer` (argus)                |
| DNS sync     | ExternalDNS → Cloudflare (defined HERE)                      | ExternalDNS → Designate (Sveltos add-on)            |
| Users        | jellyfin                                                     | radarr, prowlarr, qbittorrent (behind oauth2-proxy) |

### Storage

**No StorageClass/CSI manifests live in this repo.** Storage drivers are
argus/Sveltos-delivered:

- **RWO (default)**: `csi-cinder-sc-delete` — OpenStack Cinder CSI. PVCs that
  omit `storageClassName` land here (all the `*-config`, `cache`, `transcodes`).
- **RWX**: `ceph-cephfs` — despite the name, this is the **csi-driver-nfs**
  StorageClass (`provisioner: nfs.csi.k8s.io`, server `10.0.0.245`, share
  `/rpcu-fs`): CephFS storage from the argus openstack Rook cluster, consumed
  over NFS via the Rook `CephNFS` gateway. The `ceph-cephfs` name was
  deliberately kept when argus replaced the direct ceph-csi-cephfs driver
  (which could never provision from VMs — the Rook cluster is pod-networked),
  so atlas PVC manifests did not need to change. Defined in argus at
  `infrastructure/csi-driver-nfs/storageclass.yaml`.
- The `media` PVC (900Gi RWX on `ceph-cephfs`) is a **single consolidated
  volume** shared across all media apps via `subPath` mounts. It contains
  `movies/`, `tvshows/`, `animes/`, and `downloads/` subdirectories, enabling
  hardlinks between downloads and library folders (required for the \*arr stack).
  This replaced the former 4 separate PVCs (`movies`, `tvshows`, `animes`,
  `qbittorrent-downloads`) which could not support cross-PVC hardlinks.
- **Storage hygiene (2026-12-20 audit):** no duplicates — radarr/sonarr
  `copyUsingHardlinks: true`, no recycle bin, qBittorrent saves straight to
  `/media/downloads` (no incomplete dir); a seeding download costs nothing
  while its library hardlink exists. The leak is **deleting a title from the
  library (jellysweep, or radarr/sonarr delete) leaves its torrent seeding** →
  the download becomes the only copy (`find /media/downloads -type f -links 1`).
  ~52 GiB of such orphans were removed. qBittorrent now has a global share limit
  **ratio 1.0 → "Remove torrent and its files"** (`Session\GlobalMaxRatio=1`,
  `Session\ShareLimitAction=RemoveWithContent`) — set via the WebUI/API and
  stored ONLY in `qBittorrent.conf` on the `qbittorrent-config` PVC (not in git;
  lost if that PVC is recreated). Removal only drops the downloads hardlink;
  the library copy stays. Most indexers are **private** (C411, AvistaZ,
  PrivateHD): never delete a torrent before the tracker's seed requirement.
  qBittorrent's disk I/O stays on libtorrent 2's default (memory-mapped) by
  choice: mapped files count against the container's memory, which
  OOMKilled it in a loop at 1Gi on 2026-12-22, so the limit is 2Gi; raise it
  if that recurs.
  Torrents that never reach 1.0 (most sit stalled at ~0.0x) are NOT removed
  by this rule — re-run the `-links 1` check periodically.
- PVC `spec` is immutable once created (except size increase). Changing a
  PVC's `storageClassName` in Git requires deleting/recreating the live PVC
  (data migration!) — never do this casually on the media libraries.

### Secrets (Vault via ESO)

All secrets flow through the `vault-backend` ClusterSecretStore (provisioned by
the argus Sveltos `vault-auth` add-on; Vault = `https://vault.mgmt.rpcu.lan`,
KV-v2 mount `secrets-production`). Paths in use:

- `secrets-production/cloudflare/api` — Cloudflare token (cert-manager DNS-01 + public ExternalDNS)
- `secrets-production/volsync/garage` — Garage `access-key-id`/`secret-access-key`, its self-signed `ca.crt`, and `restic-password` (**populate out of band**; the password must also be kept outside Vault, backups are unreadable without it)
- `secrets-production/backups/gdrive` — Google Drive for the offsite copy: `client-id`, `client-secret` (the user's own Google Cloud OAuth client, Desktop app, published) and `token` (the JSON `rclone authorize` prints) (**populate out of band**)
- `secrets-production/volsync-ui/oidc` — `clientId`/`clientSecret` of the VolSync UI's login (PushSecret `volsync-ui-oidc`, ns `zitadel`)
- `secrets-production/tally/oidc` — `clientId`/`clientSecret` of Tally's login (PushSecret `tally-oidc`, ns `zitadel`)
- `secrets-production/twenty/google` — `clientId`/`clientSecret` of the Google OAuth client for Twenty's Gmail and Calendar sync (**populate out of band**; Twenty does not start without it)
- `secrets-production/twenty/{db,oidc,app}` — **PushSecrets only** (backups of the generated Twenty DB password and encryption key and its Zitadel client). Nothing to populate
- `secrets-production/announce/oidc` — the same for the announcements app (PushSecret `announce-oidc`, ns `zitadel`)
- `secrets-production/party/oidc` — the same for RPCU Party (PushSecret `party-oidc`, ns `zitadel`)
- `secrets-production/jobs/oidc` — the same for RPCU Jobs (PushSecret `jobs-oidc`, ns `zitadel`)
- `secrets-production/party/bridge` — `key` between RPCU Party and its plugin in Jellyfin (generated in ns `media`, `jellyfin/party-key.yaml`), read by hestia
- `secrets-production/tally/discord` — `token` of Tally's Discord bot (**populate out of band**), read by hestia
- `secrets-production/zitadel/crossplane` — Zitadel JWT-profile credentials for provider-zitadel (populated out of band)
- `secrets-production/{radarr,prowlarr,sonarr}/config` — app API keys (`API_KEY`; sonarr/radarr keys are also reused by jellysweep)
- `secrets-production/qbittorrent/config` — wireguard `wg0.conf`
- `secrets-production/oauth2-proxy/config` — shared oauth2-proxy cookie secret
- `secrets-production/jellystat/config` — jellystat Postgres `username`/`password` + `jwtSecret` (bootstrap secret for the CNPG cluster AND app creds; **populate out of band**)
- `secrets-production/jellysweep/discord` — Discord webhook `webhookUrl` for the weekly deletions digest (**populate out of band**)
- `secrets-production/jellysweep/config` — jellysweep `sessionKey` + `jellyfinApiKey`/`seerrApiKey`/`jellystatApiKey` (**populate out of band**)
- `secrets-production/palworld/config` — palworld `ADMIN_PASSWORD`/`SERVER_PASSWORD`/`PLAYIT_SECRET_KEY` (playit sidecar) + `DISCORD_WEBHOOK_URL` (Discord lifecycle notifications), all consumed by the `palworld-secrets` ExternalSecret (**populate out of band**)
- `secrets-production/dst/config` — DST `CLUSTER_TOKEN` (Klei server token), `CLUSTER_PASSWORD`, `CLUSTER_KEY` (shard link) + `PLAYIT_SECRET_KEY` (DST's own playit agent), consumed by the `dst-secrets` ExternalSecret (**populate out of band**)
- `secrets-production/dawarich/geocoding` — ChibiGeo `apiKey` for Dawarich reverse geocoding (**populate out of band**)
- `secrets-production/dawarich/{config,db,oidc}` — **PushSecrets only** (backups of the in-cluster generated Dawarich secrets and its Zitadel client). Nothing to populate
- `secrets-production/ente/{keys,db,code-db,garage,code-oidc}` — **PushSecrets only** (backups of the generated Ente secrets, museum keys included, and the code page's Zitadel client). Nothing to populate
- `secrets-production/vaultwarden/{db,oidc}` — **PushSecrets only** (backups of the generated Vaultwarden DB password and its Zitadel client). Nothing to populate
- `secrets-production/airtrail/{db,oidc,owner}` — **PushSecrets only** (backups of the in-cluster generated AirTrail DB and owner passwords and its Zitadel client). Nothing to populate
- `secrets-production/sparkyfitness/{config,db,oidc}` — **PushSecrets only** (written BY the cluster, backups of the in-cluster generated SparkyFitness secrets and its Zitadel client). Nothing to populate
- `secrets-production/omnibus/discord` — Discord webhook `webhookUrl` for Omnibus' "available" messages (**populate out of band**)
- `secrets-production/omnibus/comicvine` — ComicVine `apiKey` for Omnibus, seeded into its DB at start (**populate out of band**)
- `secrets-production/omnibus/{config,admin,oidc}` / `secrets-production/komga/{admin,oidc}` — **PushSecrets only** (backups of the in-cluster generated Omnibus `NEXTAUTH_SECRET`, break-glass admin passwords and Zitadel clients). Nothing to populate
- `secrets-production/zot/htpasswd` — zot CLI basic-auth `htpasswd` file (bcrypt lines, `htpasswd -bBn`; **populate out of band**)
- `secrets-production/zot/s3` — Ceph S3 `access-key`/`secret-key` for the zot blob store (copy from the argus `rook-ceph` secret `rook-ceph-object-user-rpcu-rpcu`; **populate out of band**)
- `secrets-production/{jellyfin,radarr,prowlarr,qbittorrent,jellystat,jellysweep,zot,...}/oidc` — **PushSecrets** (written BY the cluster): the Crossplane Oidc connection secrets are pushed UP to Vault for backup/reuse. Note PushSecret requires the per-cluster Vault policy to allow create/update, not just read. (`zot/oidc` is additionally read BACK to template zot's OIDC credentials file.)

### Version Pins

| Component         | Version                                   | Where                                                                                                     |
| ----------------- | ----------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| oauth2-proxy      | 10.7.0 (chart)                            | `clusters/production/{radarr,prowlarr,qbittorrent,sonarr,bazarr,jellystat}/oauth2-proxy/helmrelease.yaml` |
| jellyfin          | 12.4                                      | `clusters/production/jellyfin/deploy.yaml`                                                                |
| radarr            | 6.4.1-nightly                             | `clusters/production/radarr/deploy.yaml`                                                                  |
| sonarr            | 4.0.19-develop                            | `clusters/production/sonarr/deploy.yaml`                                                                  |
| prowlarr          | 2.6.1-nightly                             | `clusters/production/prowlarr/deploy.yaml`                                                                |
| bazarr            | 1.6.1-development                         | `clusters/production/bazarr/deploy.yaml`                                                                  |
| byparr            | main (digest-pinned)                      | `clusters/production/prowlarr/deploy.yaml`                                                                |
| seerr             | michaelhthomas-oidc-<sha> (digest-pinned) | `clusters/production/seerr/deploy.yaml`                                                                   |
| qbittorrentvpn    | 5.2.3-1-01                                | `clusters/production/qbittorrent/deploy.yaml`                                                             |
| external-dns      | 1.21.1 (chart)                            | `infrastructure/external-dns/helmrelease.yaml`                                                            |
| jellystat         | 1.1.11                                    | `clusters/production/jellystat/deploy.yaml`                                                               |
| jellysweep        | v0.15.0                                   | `clusters/production/jellysweep/deploy.yaml`                                                              |
| cloudnative-pg    | 0.29.0 (chart)                            | `infrastructure/cnpg/helmrelease.yaml`                                                                    |
| volsync           | 0.17.0 (chart)                            | `infrastructure/volsync/helmrelease.yaml`                                                                 |
| palworld          | v2.7.1                                    | `clusters/production/palworld/deploy.yaml`                                                                |
| playit-agent      | 1.0.8                                     | `clusters/production/palworld/deploy.yaml`                                                                |
| palworld-exporter | v0.0.3 (Banh-Canh/palworld-exporter-go)   | `clusters/production/palworld/deploy.yaml`                                                                |
| dst (superjump22) | public-762172                             | `clusters/production/dst/deploy.yaml`                                                                     |
| zot               | v2.1.19 (image) / 0.1.122 (chart)         | `clusters/production/zot/helmrelease.yaml`                                                                |
| twenty            | v2.75.0                                   | `clusters/production/twenty/deploy.yaml`                                                                  |
| paperless-ngx     | 3.6.3                                     | `infrastructure/paperless/rgd.yaml` (three places)                                                        |
| actual-server     | 26.12.0                                   | `infrastructure/actual-budget/rgd.yaml`                                                                   |
| actual-portal     | caddy 2.11.9-alpine                       | `clusters/production/actual/deploy.yaml`                                                                  |
| sparkyfitness     | v1.13.2 (server + frontend images)        | `clusters/production/sparkyfitness/deploy-{server,frontend}.yaml`                                         |
| dawarich          | 1.26.0                                    | `clusters/production/dawarich/deploy.yaml` (+ `cronjob-flight-arcs.yaml`, keep in step)                   |
| postgis (CNPG)    | 17.12-3.7.0-standard-trixie (manual bump) | `clusters/production/dawarich/cnpg.yaml`                                                                  |
| redis (dawarich)  | 8.12.2-alpine                             | `clusters/production/dawarich/redis.yaml`                                                                 |
| airtrail          | v3.15.1                                   | `clusters/production/airtrail/deploy.yaml`                                                                |
| vaultwarden       | 1.38.0-alpine                             | `clusters/production/vaultwarden/deploy.yaml`                                                             |
| glance            | v0.8.8                                    | `clusters/production/glance/deploy.yaml`                                                                  |
| ente server / web | commit `0ff1d2c4` / `57ff8552`            | `clusters/production/ente/{museum,web}.yaml`                                                              |
| ente-code         | `40219ac5` (RPCU/ente-code)               | `clusters/production/ente/code.yaml`                                                                      |
| ente-immich       | `96600018` (RPCU/ente-immich)             | `clusters/production/ente/immich.yaml`                                                                    |
| garage (ente)     | v2.6.0                                    | `clusters/production/ente/garage.yaml`                                                                    |

Crossplane / provider-zitadel / kgateway / cert-manager versions are pinned in
**argus**, not here.

### Dependency Updates (Renovate)

`renovate.json5` drives dependency-update PRs. Renovate runs **self-hosted in
GitHub Actions** (`.github/workflows/renovate.yaml`, the
`renovatebot/github-action`) — NOT via the Mend-hosted App — mirroring the argus
setup. **No auto-merge**, PRs batched Monday early morning (`Europe/Paris`),
Dependency Dashboard issue.

**Runner + auth (self-hosted).** The workflow runs hourly (`cron: 0 * * * *`)
plus `workflow_dispatch` (`dryRun`/`logLevel` inputs); Renovate's own `schedule`
gates when branches/PRs are created, so hourly runs are cheap no-ops outside the
window (a manual dispatch bypasses the window via `RENOVATE_FORCE`). It mints a
short-lived token from the org **`rpcu-bot` GitHub App** (app_id `3164565`) via
`actions/create-github-app-token@v1`, reusing the org-level `APP_ID` /
`PRIVATE_KEY` secrets already granted to atlas (no repo-level secrets). The Mend
`renovate` App (app_id `2740`) is installed org-wide; exclude atlas from it (or
uninstall) so it does not double-run against this repo.

**Managers.** Built-in: `flux` (HelmReleases in `clusters/**` +
`infrastructure/**`), `helm-values`, `kustomize`, `github-actions`. Custom regex
managers mirror the argus ones: GitHub release-download /
`raw.githubusercontent.com` URLs, `?ref=vX` kustomize bases, annotated bare
`tag:` pins, and plain `image: repo:tag` in raw manifests (this is what tracks
the app images).

**Jellyfin's versions** went from `10.11.11` to `12.4`. Renovate's docker versioning only
proposes tags with as many numbers as the current one, so 12.x never showed up, not even in
the dashboard; a `packageRules` entry gives it a regex versioning. An image whose tags
change shape needs the same. `dontstarvetogether` tags are `public-<game build>`: read as
a patch number (builds jump by thousands, over `maxMajorIncrement`). The `seerr` fork build
(`michaelhthomas-oidc-<sha>`) has no version to compare: check it by hand. `test/` folders
are not ignored (`ignorePaths`), so Paperless' test pod follows the RGD's images.

**Automerge (user's choice, 2026-12-30):** small apps merge their own patch/minor/digest
updates once a release is 3 days old (`minimumReleaseAge`, `timestamp-optional`): the
LinuxServer `*arr` images, byparr, Chaptarr, qBittorrent, Jellystat, Palworld (+ exporter),
Don't Starve Together, playit. `ignoreTests` (no CI checks) and `platformAutomerge: false`
(the repo has no GitHub auto-merge, Renovate merges itself). Majors and every other app,
base image and chart still need review; the left-out list and why is in `renovate.json5`.

**Grouping (packageRules):** the six per-app `oauth2-proxy` HelmReleases are
grouped into one PR; the LinuxServer `*arr` images
(`ghcr.io/linuxserver/*`) are grouped and `pinDigests: true` (their moving
`-nightly`/`-develop`/`-development` tags are only trackable by digest). `major`
updates get `major-update`/`needs-careful-review` labels.

**Manifest-side pinning (all images now under Renovate).** Previously-invisible
deps were pinned so Renovate can raise PRs:
`clusters/production/qbittorrent/deploy.yaml` `binhex/arch-qbittorrentvpn` is now
tagged `5.2.3-1-01` (tracked via docker datasource);
`infrastructure/external-dns/helmrelease.yaml` pins chart `version: "1.21.1"`
(HelmRepository → `https://kubernetes-sigs.github.io/external-dns/`, argus-owned
in ns `internal-dns`). Two images ship no semver tags — `byparr:main`
(`clusters/production/prowlarr/deploy.yaml`, only `latest`/`main`/`nightly`
exist) and the seerr fork build `zadki3l/seerr:michaelhthomas-oidc-<sha>`
(`clusters/production/seerr/deploy.yaml`) — so a `packageRules` entry in
`renovate.json5` sets `pinDigests: true` for both, making Renovate pin and track
their digests (the only reproducible update path for a moving/branch tag).

---

## 3. Deployment & Sync Process

Reconciliation order (from `clusters/production/`):

1. **Sveltos prerequisites** (argus-side, not in this repo): Cilium → Flux →
   ESO/vault-auth → cert-manager → gateway-api/kgateway → cinder-csi →
   csi-driver-nfs → internal external-dns
2. **atlas** GitRepository + Kustomization (self-reconciling root, applies everything below)
3. **cert-manager-issuer** → ACME `rpcuio` ClusterIssuer (needs cert-manager + vault-backend)
4. **kgateway-external** → public `https-external` Gateway (needs kgateway controller + `gwp-static-ip`)
5. **external-dns** → Cloudflare ExternalDNS (needs the argus HelmRepository in ns internal-dns + vault-backend)
6. **cnpg** → CloudNativePG operator Helm install (provides `postgresql.cnpg.io` CRDs before jellystat's `Cluster` is applied)
7. **crossplane** → Crossplane Helm install from the ARGUS repo
8. **crossplane-zitadel** (dependsOn crossplane) → provider-zitadel package from the ARGUS repo
9. **crossplane-resources** (dependsOn crossplane-zitadel, prune: false) → ProviderConfig + the Oidc apps
   9b. **actual-budget** (dependsOn kro, crossplane-zitadel, volsync) → `ActualBudget` RGD + its RBAC and hostname policy; then **actual-budgets** (prune: false) → the per-user instances
10. **Apps** (applied directly by the `atlas` Kustomization, no per-app Flux Kustomizations): jellyfin, radarr, prowlarr, qbittorrent, sonarr, seerr, bazarr, jellystat, jellysweep, palworld, zot, sparkyfitness, dawarich, airtrail — each oauth2-proxy'd app's HelmRelease waits on its `<app>-oidc` connection secret (written by Crossplane) and the cookie-secret ExternalSecret; jellystat additionally waits on the CNPG `jellystat-postgres` cluster; jellysweep + zot + sparkyfitness use native OIDC; sparkyfitness also waits on the CNPG `sparkyfitness-postgres` cluster (no oauth2-proxy); zot's HelmRelease `dependsOn` its `zot-secret`/`zot-s3`/`zot-oidc-credentials` ExternalSecrets and stores blobs in the argus Ceph S3 store

---

## 4. Making Changes

### Common Tasks

**Add a new app behind the internal Gateway + oauth2-proxy** (copy the radarr pattern):

1. Create `clusters/production/<app>/` (deploy, service, pvc, httproute → `<app>.production.rpcu.lan` with backend `<app>-oauth2-proxy:80`, oauth2-proxy/ dir)
2. Add an `Oidc` CR in `clusters/production/crossplane/oidc-<app>.yaml` (project `370001231734928333`, redirect `https://<app>.production.rpcu.lan/oauth2/callback`, connection secret `<app>-oidc` → media) and list it in `crossplane/kustomization.yaml`
3. Add the app dir to `clusters/production/kustomization.yaml`
4. Optionally a `pushsecret-oidc.yaml` to back up the client credentials to Vault

**Expose an app publicly**: HTTPRoute on `https-external` with hostname
`<app>.rpcu.io` — the Cloudflare ExternalDNS + Let's Encrypt wildcard handle
DNS/TLS automatically. **Then add the URL to the app directory
`clusters/production/glance/glance.yml` (`home.rpcu.io`) in the same PR.**

**Add an RWX volume**: set `storageClassName: ceph-cephfs` + `ReadWriteMany`.
RWO volumes should omit `storageClassName` (cluster default = Cinder).

### Development Workflow

1. Create feature branch, make YAML changes
2. `devenv shell` → pre-commit hooks (shellcheck, treefmt/prettier/nixfmt)
3. Validate: `kustomize build clusters/production/`
4. Commit, push, open a PR to main, rebase on `origin/main`
5. Merge with `gh pr merge <pr> --rebase` — directly for small changes, **only after the user's approval for big changes** (§1)
6. Force a sync when needed: `flux reconcile source git atlas -n flux-system && flux reconcile kustomization atlas -n flux-system`

---

## 5. Important Notes for AI Agents

### Git & Deploy Policy

Agents may commit, push, open/rebase PRs, merge to `main` and `flux reconcile`
on their own. **Big changes: wait for the user's approval before merging** (§1).

### File Safety

- Do NOT commit secrets — everything sensitive flows through Vault/ESO
- Do NOT delete `crossplane-resources` objects casually: `prune: false` means
  Git deletion does NOT clean up the live Zitadel apps; and the shared org/
  projects belong to argus
- Do NOT change PVC `storageClassName`/`accessModes` on live volumes — PVC
  spec is immutable; media-library PVCs hold real data
- The `media` namespace has `prune: disabled` — deleting an app dir does not
  delete the namespace or surviving PVCs (intentional)

### Cluster Safety

- Kubeconfig: `~/.kube/configs/rpcu/kubernetes-admin@production.kubeconfig`
- Remember the split-brain with argus: platform failures (Gateway missing,
  vault-backend not Ready, StorageClass absent) are fixed in **argus**, app
  failures here
- `kustomize build clusters/production/` must succeed before pushing
- Verify reconciliation: `flux get kustomizations -A` on the production cluster
- **Resource sizing policy** (3rd pass, 2026-09-28, 72h Mimir): mem request ≈
  72h p95, mem limit ≈ 2× 72h max (≥1.25× max), CPU request ≈ p95, **no CPU
  limits** — EXCEPT Dragonfly (`zot/dragonfly.yaml`): Dragonfly derives its thread count from the
  CPU quota and maxmemory from the mem limit (≥256MiB/thread), so it keeps
  500m/512Mi limits or refuses to boot. palworld's mem request sits at ~72h max
  (player-join spikes). Kamaji tenant apiservers (kcp-*) are sized in argus
  (`cluster-api-templates`), not here. Both workers fit all requests alone
  (N-1 OK, ~14Gi of 14.6Gi — tight).

### Helpful Commands

```bash
# Flux status (production cluster)
flux get kustomizations -A
flux get helmreleases -A
flux reconcile kustomization atlas -n flux-system --with-source

# App health
kubectl -n media get pods,pvc
kubectl get gateway,httproute -A

# Crossplane OIDC apps
kubectl get oidc -A
kubectl -n media get secret jellyfin-oidc radarr-oidc prowlarr-oidc qbittorrent-oidc

# Storage
kubectl get storageclass
```

---

## 6. Summary

Atlas is the **application layer** for RPCU's production cluster:

✅ Media stack (jellyfin, radarr, prowlarr, qbittorrent) declared as plain manifests
✅ OIDC SSO for every app via Crossplane-managed Zitadel clients (+ oauth2-proxy for the arrs)
✅ Public (`*.rpcu.io`, Cloudflare/Let's Encrypt) and internal (`*.production.rpcu.lan`, Vault PKI/Designate) ingress split across two Gateways
✅ All secrets via Vault + External Secrets Operator (read AND push-back)
✅ RWO storage from Cinder, single RWX `media` PVC on CephFS-over-NFS (`ceph-cephfs`) — drivers delivered by argus/Sveltos
✅ Platform substrate (cluster, CNI, Flux, kgateway, cert-manager, CSI) owned by the argus repo
✅ Private OCI registry (**zot**, ns `registry`, `zot.rpcu.io`) — blobs in argus Ceph S3, Zitadel OIDC web login + htpasswd CLI login, group-based ACL

---

**Last Updated**: 2027-01-02 **HolyArrs** (`clusters/production/holyarrs/`) on trial, read-only: public requests-only port at `holyarrs.rpcu.io`, whole app internal. Earlier: 2026-12-31 **Ente Photos** (`clusters/production/ente/`): public, own Garage, sign-up codes on `photos-code.rpcu.io` behind Zitadel, 200 GB per person. Earlier: 2026-12-30 Second copy of the backups on Google Drive (`backups/offsite/`). Earlier: 2026-12-30 Renovate automerges small apps. Earlier: 2026-12-30 Renovate tracks Don't Starve Together builds and Paperless' test pod. Earlier: 2026-12-29 Komga's page to add books can send manga to Omnibus. Earlier: Komga's page to add books fills in missing details, and updates books that are there. Earlier: Komga has a page to add books. Earlier: Chaptarr is connected to Prowlarr and qBittorrent. Earlier: Chaptarr manages the books Komga shows. Earlier: Komga has a Books library (EPUB). Earlier: Paperless reads Vietnamese too (init container `languages`). Earlier: Paperless: "Make a dossier" puts papers found with search and filters in a zip. Earlier: Jellyfin's artwork is left out of its backup. Earlier: Paperless has the RPCU look and Lock/Unlock buttons, checked by `infrastructure/paperless/test/check.sh`. Earlier: The lock page can also unlock a copy of a PDF. Earlier: The shared Paperless is gone; its address shows the portal. Earlier: One Paperless per person (`PaperlessServer`), portal, page that locks PDFs in the browser. Earlier: Paperless-ngx (internal), with its own export every 6 hours. Earlier: Jellyfin's home page has a Leaving soon row with Keep buttons (Jellysweep `50eb8649`, `GET /plugin/leaving`), Party bridge `dd8d8e04` (player test, reactions in Jellyfin's apps, closer sync). Earlier: Party bridge: apps that can't play in a SyncPlay group (Jellyfin for Android TV, Swiftfin) are driven like with a remote; closing the film pauses the party. Earlier: Party bridge: an MPV Shim that joined with its mpv closed is told of its group again, instead of playing on its own. Earlier: Party bridge: tells the language of tracks and the series, so that a choice is kept for a show. Earlier: kamaji-etcd keeps its database in memory (`--memory-mlock`): page reads from Ceph during compaction stalled the platform apiserver. Earlier: Party bridge: a party waits for an app that reopens the film, and one's own audio and subtitles can be changed from Party. Earlier: Party bridge: apps that fall behind in a party are put back in place, stuck ones reopen the film, and Moonfin opens it afresh when a party starts. Earlier: Jellyfin: tidier buttons, reload offer after a restart. Earlier: Jellysweep tells Jellyfin the answer to one's own request. Earlier: Vaultwarden restore tested; Jellyfin: "Ask to keep", party banner. Earlier: Jellyfin: "Watch together" and "Ask to delete" buttons. Earlier: RPCU Jobs volume backed up. Earlier: RPCU Jobs (`jobs.rpcu.io`, hestia): sign-in and homepage entry. Earlier: Omnibus pack-grabber closes lost requests whose volume arrived. Earlier: Jellyfin: party-bridge also makes paired (MSFP) titles play in Moonfin (its `PairedFiles` filter). Earlier: Omnibus `pack-grabber`: exactly all volumes also proves the right series. Earlier: Omnibus `pack-grabber`: a request Omnibus lost (PENDING without a job, after a restart) no longer blocks its series. Earlier: Omnibus `pack-grabber`: searches a series under all its names (AniList), more release types, logs why releases are refused. Earlier: Jellyfin: "mark as played" button on posters (`branding/rpcu.css`; ElegantFin hides it). Earlier: Jellysweep `d4043e55`: ignores titles of federated Jellyfin servers. Earlier: Public gateway offers post-quantum key exchange (`kgateway.dev/ecdh-curves` on the `https` listener, falls back to X25519/P-256). Earlier: Omnibus: Discord message when a requested volume is available. Earlier: Omnibus `pack-grabber`: ignores spin-offs inside packs, reuses a pack for later volumes. Earlier: Omnibus: `pack-grabber` sidecar downloads packs and French releases for requests Omnibus gives up on. Earlier: Jellysweep `c8e0933e`: lighter pages, lazy loading. Earlier: Jellysweep `fe644889`: RPCU branding (built into the fork, `input.css`), users can ask to keep a title forever. Earlier: Jellysweep `67b18ff3`: admins can keep a title forever. Earlier: SparkyFitness: no more blank page after an upgrade. Earlier: Party's Zitadel app may refresh tokens (hourly account check). Earlier: Jellysweep `0f4b5c47`: friendlier pages. Earlier: Jellyfin: Party plugin `d756c531` (libraries checked per person). Earlier: Backups UI allowed to run Vaultwarden's database Jobs (`backups/postgres/policy.yaml`: add each new database there). Earlier: Jellysweep: keep requests from the library, Discord links use `jellysweep.rpcu.io` (the `.lan` name is not routed). Earlier: **ntfy removed** (nixbook's mesh was its only user; last backup kept on Garage, `rpcu-backups/ntfy-data`). Earlier: RPCU Party plugin in Jellyfin (init container `party-bridge`). Earlier: Jellyfin 10.11.11 → 12.4 (one-way database migration, previous layout kept), Renovate reads its new version format. Earlier: RPCU Party on the homepage (`party.rpcu.io/healthz`) and in the backups (06:15 UTC). Earlier: sign-in and Jellyfin key for RPCU Party (`party.rpcu.io`, repo `RPCU/party`, deployed by hestia). Earlier: new app `vaultwarden` (passwords, `vaultwarden.rpcu.io`). Earlier: (Actual portal lists the existing servers live from the Kubernetes API (Caddy only, no more name form or `/go`). — Prior: Actual server `vhang` created, nightly backup 23:15 UTC. — Prior: Actual portal links the docs page on getting a server. — Prior: Actual server `aamoyel` created, nightly backup 23:00 UTC. — Prior: Old shared Actual server's volume, Zitadel client, Vault path and Garage backup deleted. — Prior: `ActualBudget`: no instance for now (`aamoyel` deleted), `kro.run/allow-breaking-changes` annotation removed. — Prior: `ActualBudget`: no more `owner` email field nor one-server-per-person Kyverno policy, the name is the user's pseudo; `aamoyel` backs up at 23:00 UTC. — Prior: First per-user Actual server: `aamoyel`, nightly backup 05:57 UTC. — Prior: Shared Actual server `actual.production.rpcu.lan` removed from git, replaced by the per-user servers and a portal on the apex that asks for the server name and redirects (301) to `<name>.actual.production.rpcu.lan`; the old PVC, Zitadel client, Vault path and Garage backup are left until deleted by hand; the hostname policy allows the apex only in namespace `actual`. — Prior: Per-user Actual servers: kro RGD `actualbudget` (`infrastructure/actual-budget/`), one namespace, Zitadel client, ListenerSet and volume per user at `<name>.actual.production.rpcu.lan`, hostname admission policy, required `owner` email unique per person (Kyverno), `kubectl get` columns. — Prior: 2026-12-25 Actual Budget: Zitadel users get a Basic account at first login (`ACTUAL_USER_CREATION_MODE=login`). Prior: Twenty CRM at `twenty.production.rpcu.lan`: Zitadel-only login through its open-source Google login, nightly backups. Prior: Actual Budget at `actual.production.rpcu.lan` (NetBird): native Zitadel OpenID only, one replica on a 5Gi Cinder volume, nightly VolSync backup; new `Apps` section on the home page's Internal tab (Actual, Tally). — Prior: Postgres 19 for Dawarich, SparkyFitness and Jellystat; every CNPG cluster now names its image. A major bump runs `pg_upgrade`: the database is down for 1-3 min and the second copy is rebuilt, so back up first (`kubectl create job --from=cronjob/postgres-backup`) and move the backup image to the same major. — Prior: Renovate: also tracks images without a registry prefix, and refreshes its own open PRs again. — Prior: AirTrail and SparkyFitness: RPCU branding. — Prior: Glance: two copies. — Prior: Second copy of the four Postgres databases. — Prior: zot web pages: RPCU branding. — Prior: Maintenance page on the public gateway. — Prior: Announcements: homepage banner, nightly backup. — Prior: zot: no longer hangs on a dead S3 connection. — Prior: Announcements app: Zitadel login. — Prior: `volsync-ui-jobs` no longer refuses other Jobs. — Prior: Nightly backup of Tally. — Prior: Tally: Zitadel login, Glance link. — Prior: volsync-ui's Jobs can't set pod labels. — Prior: Postgres restore template and its admission policy, for volsync-ui. — Prior: VolSync web UI: Zitadel login, Glance link. — Prior: Off-site backups for every app volume, VolSync metrics. — Prior: Glance: Garage link on the Internal page. — Prior: SSO-fronted Garage web UI. — Prior: Daily off-site pg_dump backups of the four CNPG clusters. — Prior: VolSync + daily off-site backup of seerr to Garage on sunraku. — Prior: Komga login page SSO-only. — Prior: RPCU branding on seerr, komga, dawarich; Jellyfin login page SSO-only. — Prior: Jellyfin: RPCU branding matching the homepage. — Prior: Glance: Ko-fi donation card and footer link. — Prior: Omnibus qbit-helper: public torrents removed after ratio 1 / 24h. — Prior: Omnibus: Nyaa.si (Manga) + Knaben indexers, bulk packs; Prowlarr app sync scoped by tag `arr`. — Prior: Omnibus downloads through qBittorrent + Prowlarr (C411/Nyaa/Tokyo Toshokan), whole media share mounted at /media. — Prior: Omnibus init container creates /config/cache, logs, backups. — Prior: Omnibus ComicVine key from Vault, seeded into its DB at start. — Prior: Omnibus + Komga for manga, native Zitadel OIDC, library on the media share under `manga/`. — Prior: Jellysweep fork: library browser sorts by size on disk. — Prior: 2026-12-22 (Jellysweep: `cleanup_delay` 45 → 7 days; fork posts new deletion requests to Discord. — Prior: Jellysweep fork: deletion requests resolve the library from the item path. — Prior: Glance: "Downloading" widget on the RPCU tab (live Sonarr/Radarr queues, requester from Seerr). — Prior: qBittorrent: OOMKill loop fixed, memory limit 1Gi → 2Gi (default mmap disk I/O kept). — Prior: Jellysweep fork: admin panel lists recent deletion requests. — Prior: Jellysweep fork: deletion requests record the right library. — Prior: Jellysweep fork: library browser in the deletion-request tab. — Prior: Jellysweep: switched to the RPCU fork image from zot, which adds user deletion requests. — Prior: zot startup probe ~5 → ~10 min after the chart 0.2.2 rollout killed the first start; chart 0.2.2. — Prior: Jellysweep: weekly Discord digest CronJob, `cleanup_delay` 60 → 45 days. — Prior: Jellysweep deletions feed sidecar + Glance "Leaving soon" widget. — Prior: Glance: GitHub RPCU repositories bookmark on the Internal tab. — Prior: Glance: admin/internal sections and Hypervisors moved to an `Internal` tab. — Prior: Glance: VPN indicator as a pill under the logo + badges/dimming on the internal sections. — Prior: Glance: browser-side VPN indicator for the internal sections. — Prior: Glance: internal services sections (OpenStack, Ceph, mgmt/platform UIs, media admin). — Prior: Glance: RPCU branding and theme (logo, favicon, navy/sky-blue theme + light/violet presets). — Prior: Glance: NetBird and docs links. — Prior: Glance: Zitadel console link. — Prior: Glance: Hypervisors widget (lucy/makise/quinn CPU/RAM//var + Ceph raw usage from Mimir). — Prior: Glance: weather removed. — Prior: Glance: clock for Paris, Tokyo, Hanoi, New York. — Prior: Glance: Bordeaux weather replaces Hanoi. — Prior: Glance: weather for Paris, Tokyo, Hanoi. — Prior: Added **Glance** app directory at `home.rpcu.io` (ns `glance`, stateless, one `monitor` widget listing the public apps); new public URLs must be added to `glance/glance.yml`. — Prior: 2026-12-21 Dawarich flight arcs: untimed connecting flights are scheduled as one journey. — Prior: Dawarich: Wrapped shares the instance link (initializer patch from ConfigMap `dawarich-patches`). — Prior: Dawarich flight arcs: flights without a GPS fix at an airport are anchored on the airports. — Prior: Dawarich flight arcs share the real tracker (no overlapping duplicate tracks), stray in-flight fixes > 25 km off route flagged. — Prior: Dawarich flight arcs: real in-flight GPS wins, only holes > 100 km are filled. — Prior: Dawarich: nightly `dawarich-flight-arcs` CronJob adds synthetic in-flight points for AirTrail flights. — Prior: AirTrail: route on the HTTPS listener only, so plain HTTP is redirected. — Prior: AirTrail: OIDC auto-registration on. — Prior: Added **AirTrail** (ns `airtrail`, public `airtrail.rpcu.io`, native Zitadel OIDC on the public project, CNPG Postgres, secrets generated in-cluster and backed up to Vault, `/setup` redirected at the gateway and the owner created in-cluster). — Prior: 2026-12-20 Dawarich: ChibiGeo reverse geocoding, key from Vault `secrets-production/dawarich/geocoding`. — Prior: Dawarich: gateway workaround for upstream #4150, API-key/QR page 422 on `Origin: null`. — Prior: Added **Dawarich** (ns `dawarich`, public `dawarich.rpcu.io`, native Zitadel OIDC on the public project, CNPG PostGIS, plain Redis, secrets generated in-cluster and backed up to Vault, `/setup` closed at DB bootstrap; TREK integration is per-user in the apps). — Prior: zot startup probe raised to ~5 min after the 2.1.24 rollout was killed twice during metadata parsing; zot pin refreshed to chart 0.1.137 / v2.1.24. — Prior: 2026-12-05 `upgrades-external` `HTTPListenerPolicy` → `ListenerPolicy` ahead of kgateway 2.5. — Prior: SparkyFitness server CPU request 300m and burst-tolerant probes (readiness on `/api/health`, 3–5 min thresholds). — Prior: SparkyFitness CPU requests raised (server 20m → 150m, Postgres 15m → 100m) and readiness tolerance to 60s after 502s under load. — Prior: SparkyFitness HTTPRoute timeouts 15s → 300s for mobile history imports. — Prior: Added **SparkyFitness** (ns `fitness`, public `fit.rpcu.io`, native Zitadel OIDC on the public project with `public-admin` as admin group, CNPG Postgres, secrets generated in-cluster and backed up to Vault). — Prior: November 2026 (ntfy keeps messages and the mesh's files a year: 10G per file, 50G total, 60Gi volume, 6h HTTPRoute timeouts. — Prior: ntfy keeps messages 3 months (`cache-duration: 2160h`), attachments still 72h. — Prior: ntfy: no ACL lines — members are invited through ntfy's admin API from nixbook-shell; Vault holds only the admin. — Prior: Added **ntfy** (ns `ntfy`, `ntfy.rpcu.io`, deny-all, users/tokens from Vault `secrets-production/ntfy/config`, ACL `mesh-*` in git) for nixbook-shell's mesh between desktops. — Prior: 2026-09-30 (`openchoreo.rpcu.io`: public route exposing only
OpenChoreo's `POST /api/v1alpha1/autobuild` GitHub webhook endpoint → platform
cluster `gateway-default` `172.16.255.118:80`.) — Prior: 2026-09-28 (Third requests/limits pass from 72h Mimir
p95/max across 26 files — media apps, oauth2-proxies 5m/16Mi, palworld
750m/2Gi→300m/1536Mi, qbittorrent limit 3Gi→1Gi, zot, dragonflies, open-webui
512→768Mi, agentgateway, cnpg operator + jellystat postgres, external-dns (was
BestEffort), kamaji-etcd 50m/256Mi→85m/384Mi+1Gi limit; CPU limits removed
except Dragonfly; see "Resource sizing policy" in §5.) — Prior: September 2026 (Fixed Open WebUI's model picker after the
Gemini swap: `GET /v1/models` fell through `backends.yaml`'s `*` → `Passthrough`
catch-all, which forwards the **client path unchanged**, so it hit Google's
**native** `generativelanguage.googleapis.com/v1/models` — an endpoint that
authenticates with `x-goog-api-key` while agentgateway injects the credential as
`Authorization: Bearer` (it only relocates `AIza…` keys to `x-goog-api-key` for
native `GenerateContent`/`GeminiCountTokens` routes). Every model-list call
returned `401 UNAUTHENTICATED / CREDENTIALS_MISSING /
google.ai.generativelanguage.v1.ModelService.ListModels`. Verified directly
against Google with the live key: `Bearer AIza…` → 401 on `/v1/models`, 200 on
`/v1beta/openai/models`; `x-goog-api-key` → 200 on `/v1/models`.
`RouteType: Models` is a dead end (proxy answers 501 "not implemented"), so the
fix is a new `AgentgatewayPolicy` `llm-models` (`policy-models.yaml`) doing a
`:path` `traffic.transformation` rewrite `/v1/models` →
`/v1beta/openai/models` (OpenAI-compat, accepts `Bearer AIza…`, returns
`{"object":"list","data":[…]}`) with `request.pathAndQuery` preserved for
everything else. Verified live: models 200/61 entries, chat still 200 with
token usage. Added to `kustomization.yaml`. — Prior: Swapped the LLM backend
from Anthropic to
**Google Gemini**. `backends.yaml`: `AgentgatewayBackend anthropic` → `gemini`,
`provider.gemini.model: gemini-2.5-flash` pin (was `claude-opus-4-8`), auth
re-enabled on `gemini-credentials`, Anthropic-native routes (`/v1/messages`,
`/v1/messages/count_tokens`) dropped and `/v1/chat/completions` → `Completions`
restored — HEAD had it commented out onto `*` → `Passthrough`, which per the
upstream docs applies NO policies and therefore silently disabled prompt
enrichment and token counting for `unit: Tokens` rate limits.
`secrets.yaml`: ExternalSecret `anthropic-credentials` → `gemini-credentials`,
Vault `secrets-production/agentgateway/gemini` key `apiKey` (**populate out of
band**: Google AI Studio key, BEFORE the sync, or every request 401s; the old
`secrets-production/agentgateway/anthropic` path is left in Vault for flipping
back). `policy-claude-code.yaml` is now **disabled** (removed from
`kustomization.yaml`, file kept on disk) and its Claude Code identity
`prepend` was removed from `policy-prompt.yaml` (house preamble only).
`httproute.yaml` backendRef → `gemini`; comment-only updates in `gateway.yaml`,
`policy-ratelimit.yaml`, `open-webui.yaml`. This file: LLM Gateway section,
Vault path list and out-of-band prereqs rewritten.)

**Last Updated**: September 2026 (Corrected the LLM chat UI auth architecture.
**Key discovery: agentgateway's native OIDC browser login is standalone-mode
ONLY — it does NOT exist in the Kubernetes controller path.** The
AgentgatewayPolicy CRD has no `traffic.oidc`, and the deployed proxy (v0.12.0 /
chart v2.2.1) rejects `oidc` in `rawConfig.policies` ("unknown field `oidc`").
No chart version (2.2.x, 1.x, main) adds it to the controller path. The prior
attempts to put OIDC in `rawConfig.policies` (`llm-oidc`) crashed the proxy.
**Fix: front `chat.rpcu.io` with oauth2-proxy** (same pattern as
radarr/prowlarr) for the Zitadel OIDC browser login, and keep JWT auth +
group authorization + per-group token-budget rate limiting as a proper
**CRD `AgentgatewayPolicy`** (`policy-gateway.yaml`, `llm`, targets the
Gateway). New `clusters/production/agentgateway/oauth2-proxy/` (HelmRelease
`chat-oauth2-proxy` chart 10.7.0, `pass_access_token`/`set_authorization_header`
→ upstream `llm:15000`; helmrepo + cookie-secret ExternalSecret reusing
`secrets-production/oauth2-proxy/config`). `chat-httproute.yaml` now points at
`chat-oauth2-proxy:80` instead of `llm:15000`. JWT validation needs a reachable
JWKS backend, so `backends.yaml` gained a `static` `AgentgatewayBackend`
`zitadel-jwks` (host `rpcu-gabeck.eu1.zitadel.cloud:443`, TLS SNI set), referenced
by `policy-gateway.yaml`'s `jwtAuthentication.providers[].jwks.remote.backendRef`.
`policy-gateway.yaml` rewritten as CRD: `jwtAuthentication` (Strict, Zitadel
JWKS via backendRef) + `authorization` (Allow, group check) + `rateLimit.global`
(backendRef `ratelimit:8081`, per-group `[group,user_id]` + `[group_total]`
descriptors, `unit: Tokens`) — all CRD-native and accepted by proxy v0.12.0.
`gateway.yaml` rawConfig REMOVED entirely (no more OIDC/JWT/rateLimit there).
Deleted `oidc-secrets.yaml` (native-OIDC cookie secret no longer needed;
oauth2-proxy uses the shared oauth2-proxy cookie secret). `oidc-agentgateway.yaml`
redirect URI `/oauth/callback` → `/oauth2/callback` (oauth2-proxy's callback);
`accessTokenType: OIDC_TOKEN_TYPE_JWT` kept so the access token is a JWT the
Gateway can validate. `policy-gateway.yaml` is back IN kustomization.yaml.
Verified: `kustomize build` passes, server-side dry-run clean, the llm proxy
pod stays healthy with the CRD policy (no crash). — Prior: September 2026 (Fixed proxy v0.12.0 config parse error.
The Kubernetes proxy config only accepts top-level keys `config`, `binds`,
`frontendPolicies`, `policies`, `workloads`, `services`, `backends` — the
standalone keys (`gateways`, `ui`, `routes`, `llm`, `mcp`) are NOT valid
because the controller generates those from Gateway API resources. Moved
OIDC and JWT auth from the invalid `rawConfig.gateways`/`rawConfig.ui`
keys to `rawConfig.policies` as `LocalPolicy` items targeting the `llm`
Gateway. Then discovered that proxy v0.12.0's `FilterOrPolicy` schema does
not include `oidc` (only `jwtAuth`, `authorization`, `basicAuth`, `apiKey`,
`extAuthz`, `extProc`, `transformations`, `csrf`, `timeout`, `retry`, etc.).
Removed OIDC browser auth — the built-in chat UI is now protected by JWT
auth + network isolation (ClusterIP, `allowedRoutes: Same`) instead.
`policy-gateway.yaml` retains `traffic.authorization` +
`traffic.rateLimit` (CRD fields). — Prior: September 2026 (Fixed CRD
v2.2.1 compatibility for the built-in chat UI. The AgentgatewayPolicy CRD
does not have `traffic.oidc`, `traffic.jwtAuthentication.jwks.remote.url`,
or `frontend.metrics`. Moved UI OIDC login and Gateway-level JWT auth to
`rawConfig` on the `AgentgatewayParameters`. Added `oidc-secrets.yaml`
(Secret `agentgateway-ui-secrets` with `OIDC_COOKIE_SECRET` — populate out
of band). Updated `AGENTS.md` to document the CRD limitations. — Prior:
September 2026 (Replaced Open WebUI
with agentgateway's built-in chat UI at `chat.rpcu.io`. The built-in UI runs on port 15000 of the
proxy pod and handles its own Zitadel OIDC browser login via
`traffic.oidc` on the `llm` Gateway — no oauth2-proxy, no Open WebUI
Deployment. Security model is now JWT auth + network isolation: the `llm`
Gateway enforces `jwtAuthentication` (Strict, Zitadel JWKS) +
`authorization` (group-based allow via `jwt.groups`) + per-group tiered
token budgets (`ratelimit.yaml` restored to the nested group→user_id
descriptors: rpcu-admin 5M/user/day + 20M ceiling, public-admin 1M/5M,
public-user 100k/1M) + `frontend.metrics` labels for chargeback.
`chat-httproute.yaml` routes `chat.rpcu.io` from `https-external` (kgateway)
→ `llm:15000` with 1800s idle timeout. `gateway.yaml` adds port 15000
listener on the `llm` Gateway and `service.spec.ports` merge patch on the
deployer's Service. `policy-claude-code.yaml` moved Claude Code identity
headers from `backends.yaml` `requestHeaders` (not in shipped CRD v1.5.0) to
`traffic.transformation.request.set` on an `AgentgatewayPolicy` targeting
the HTTPRoute. Zitadel Oidc app `oidc-agentgateway.yaml` redirect URI
updated to `/oauth/callback` (was Open WebUI's `/oauth/oidc/callback`).
Deleted `open-webui.yaml`, `open-webui-secrets.yaml`, `open-webui-httproute.yaml`;
Vault `secrets-production/openwebui/config` no longer needed. **Manual
cleanup**: `kubectl delete AgentgatewayBackend/ollama -n agentgateway-system`
(stale). Renovate: removed `ollama/ollama` rule.
`kustomize build clusters/production/agentgateway/` passes; prettier clean.
AGENTS.md: rewrote LLM Gateway section (built-in UI, OIDC, per-group rate
limits), removed Open WebUI env-var table and traps.
from Version Pins. — Prior: Pivoted the LLM stack from Anthropic API
to local CPU inference: added **Ollama** (`ollama/ollama:0.33.3`) as the sole
inference backend (`clusters/production/agentgateway/ollama.yaml`, model
`qwen3:4b`, PVC-backed, initContainer pre-pulls weights); added **Open WebUI**
(`ghcr.io/open-webui/open-webui:v0.11.3`) as the authenticated chat frontend
at `chat.rpcu.io` (`clusters/production/agentgateway/open-webui.yaml`,
OIDC via Zitadel, role management via `OAUTH_ROLES_CLAIM=groups`,
`ENABLE_PERSISTENT_CONFIG=false` to keep env authoritative). Removed
Anthropic backend, `secrets.yaml` (Vault `secrets-production/agentgateway/anthropic`),
`httproute-external.yaml` (`llm.rpcu.io`), `policy-prerouting.yaml` (PreRouting
model extraction). Gateway-level JWT auth/authorization removed from
`policy-gateway.yaml` — security model is now network position (ClusterIP
`llm` Gateway, no public HTTPRoute) not a token. Rate limiting simplified
to a single global descriptor (`20M tokens/day`). The Zitadel `Oidc` app
(`agentgateway`) was rewritten in place: redirect URIs changed from
`llm.rpcu.io` to `chat.rpcu.io`; `appType` (OIDC_APP_TYPE_WEB) is immutable
in Zitadel and was NOT changed. Renovate: added `ollama/ollama` rule
excluding `-rc*` tags. AGENTS.md: rewrote LLM Gateway section, updated
cross-repo coupling table (groupsClaim row), added `oidc-agentgateway.yaml`
to crossplane section, added `secrets-production/openwebui/config`, added
ollama/open-webui to Version Pins. — Prior: August 2026 (Cluster-wide
requests/limits pass: pulled 8h of real usage from Mimir — `X-Scope-OrgID: anonymous` tenant, `mimir-query-frontend` in the mgmt cluster's `monitoring` namespace, metrics tagged `cluster="production"` — cross-checked against `kubectl top` on the production cluster (`~/.kube/configs/rpcu/kubernetes-admin@production.kubeconfig`). Finding: small worker nodes (~3.9Gi allocatable) were already at 88% memory _requests_ before any usage, mostly from six oauth2-proxy sidecars each reserving 300Mi (limits totaled 493% overcommitted). Re-sized every app in `media`/`gaming` to observed p50 (requests) / observed max + headroom (limits): oauth2-proxy 300Mi→32Mi request/64Mi limit ×6; the `*arr` stack + bazarr + seerr + jellystat + jellysweep 800Mi/1cpu→200-300Mi/50m request, 400-600Mi limit; prowlarr's `flaresolverr` sidecar (headless-browser, spiky) got a 900Mi limit added (had none); qbittorrent 1800Mi/250m→500Mi/100m request, 1500Mi limit. **No CPU limits set anywhere** (CPU is compressible — a limit only throttles, it doesn't protect memory-pressured nodes, so only memory got capped). jellyfin and palworld are the two workloads marked **important**: requests only, no limits at all, sized to their observed steady-state (jellyfin 750Mi/250m baseline despite a 3.3-core transcode spike in the sample window; palworld 2Gi/750m, down from an unjustified 4Gi/2-core request — no more 12Gi/4-core limit either) so a transcode or a full lobby can never be throttled or OOM-killed. Also gave palworld's `playit` sidecar its first-ever resources block (64Mi/10m request, 128Mi limit — it had none) and the jellystat CNPG `Cluster` its first-ever `spec.resources` (256Mi/100m request, 512Mi limit per instance — all 3 Postgres instances had **zero** requests/limits before this, unbounded on the same pressured nodes). Caveat: Mimir's retention only went back ~8h at the time of this pass (`prometheus_tsdb_lowest_timestamp_seconds` / earliest queryable sample), so these are a single window, not a multi-day p95 — worth revisiting once more history accumulates, particularly for the `*arr` apps' periodic library-scan spikes which may not have fired in that window. — Prior: Bumped the palworld `exporter` sidecar to `docker.io/banhcanh/palworld-exporter:v0.0.2`, which fixes the save-directory resolution described below — `SAVE_DIRECTORY=/palworld` now resolves `Pal/Saved/SaveGames/0/<worldguid>/` (excluding `backup/` snapshots) and reports `palworld_level_save_size_bytes` plus one series per file in `Players/`, so the Saves row of the argus Grafana dashboard populates. Verified end-to-end against the live pod before the bump: `Level.sav` 2.49 MB, 11 player saves, zero backup files counted. — Prior: Swapped the palworld `exporter` sidecar from the Python `docker.io/bostrt/palworld-exporter:v1.3.1` to the Go rewrite `docker.io/banhcanh/palworld-exporter:v0.0.1` ([Banh-Canh/palworld-exporter-go](https://github.com/Banh-Canh/palworld-exporter-go)). Metric names/labels are unchanged (drop-in for the argus Grafana dashboard), but the **config is not**: it scrapes the server's REST API instead of RCON, so `RCON_HOST`/`RCON_PORT`/`RCON_PASSWORD` were replaced by `SCRAPE_URI=http://127.0.0.1:8212/v1/api` + `HTTP_USER=admin` / `HTTP_PASSWORD` ← `palworld-secrets`.`ADMIN_PASSWORD`, and `LISTEN_PORT=9877` by `LISTEN_ADDRESS=:18212` (the Go exporter's default port). `SAVE_DIRECTORY=/palworld` is unchanged. Follow-on edits: `service.yaml` `metrics` port 9877 → 18212, and `cm.yaml` gained `ENABLE_GAMEDATA_API: "true"` so the server exposes `/v1/api/game-data` (source of the pal/guild/character metrics; that collector silently no-ops without it). The `metrics` port **name** is unchanged so `servicemonitor.yaml` needed no change. Version Pins row updated. Follow-up in **argus**: `infrastructure/grafana/dashboards/palworld-dashboard.yaml` was rewritten from scratch (the grafana.com 20421 import only covered the old Python exporter's handful of metrics) — 37 panels / 6 rows against the Go exporter's full metric set plus kube-prometheus-stack pod/PVC panels, uid `palworld-server` kept. Note `SAVE_DIRECTORY=/palworld` emits no `Level.sav`/player-save metrics **on image `v0.0.1`**: that build's save collector does a flat `os.ReadDir` of `SAVE_DIRECTORY` (its `findSaveDir` helper is dead code) while the real paths are `/palworld/Pal/Saved/SaveGames/0/<worldguid>/Level.sav` and that directory's `Players/` subdir. Fixed upstream in `internal/collector/save.go` (the world save dir is now resolved below the configured root, skipping `backup/`) — the Saves row of the Grafana dashboard stays blank until a new exporter tag is cut and the `image:` pin here is bumped. — Prior: Added the **palworld-exporter** Prometheus exporter (`docker.io/bostrt/palworld-exporter:v1.3.1`, [palworldlol/palworld-exporter](https://github.com/palworldlol/palworld-exporter)) as an `exporter` sidecar in `clusters/production/palworld/deploy.yaml`: it RCONs the game over localhost (`RCON_HOST=127.0.0.1`, `RCON_PORT=25575`, `RCON_PASSWORD` ← `palworld-secrets`.`ADMIN_PASSWORD`; RCON already enabled in `cm.yaml`) and reads save-file metrics from the `data` PVC mounted read-only at `/palworld` (`SAVE_DIRECTORY=/palworld`). Metrics on port 9877, exposed via a new `metrics` port on the palworld `Service`. Added `clusters/production/palworld/servicemonitor.yaml` (`ServiceMonitor` labeled `release: kube-prometheus-stack` so the Sveltos-pushed kube-prometheus-stack Prometheus on production actually scrapes it — `serviceMonitorSelectorNilUsesHelmValues: true`); metrics `remote_write` to central Mimir on mgmt tagged `cluster="production"`. The matching **Grafana dashboard lives in the argus repo** (`infrastructure/grafana/dashboards/palworld-dashboard.yaml`, grafana.com id 20421, datasource UID rewritten to `Mimir`, registered in argus `infrastructure/grafana/kustomization.yaml`) because Grafana is mgmt-only. The exporter mounts the RWO `palworld-data` PVC read-only — fine, since it's a sidecar in the same Pod (RWO = single node, and strategy is `Recreate`). Added palworld-exporter to the Version Pins table. — Prior: Moved ALL palworld secrets to Vault/ESO: the `clusters/production/palworld/secrets.yaml` ESO `ExternalSecret` now targets `palworld-secrets` and pulls `ADMIN_PASSWORD`/`SERVER_PASSWORD`/`PLAYIT_SECRET_KEY`/`DISCORD_WEBHOOK_URL` from Vault `secrets-production/palworld/config` (via `vault-backend`). Retired the separate `palworld-discord` ExternalSecret and the manually-managed direct `palworld-secrets` Secret — every palworld env secret is now GitOps/Vault-managed. `deploy.yaml` reads all four keys from the single `palworld-secrets` Secret. — Prior: Added Discord integration to Palworld (`DISCORD_WEBHOOK_URL` env; image posts server start/shutdown/update/backup events to the webhook by default; player join/leave stays off since `ENABLE_PLAYER_LOGGING=false`). — Prior: Renovate coverage audit: the only untracked dependency was `ghcr.io/playit-cloud/playit-agent:latest` (moving `latest` tag, unpinnable) — pinned it to the current stable semver `1.0.8` so the docker datasource / regex manager #4 tracks it like every other image. Also refreshed the Version Pins table to match live manifests (oauth2-proxy 10.7.0, radarr 6.4.1, sonarr 4.0.19, prowlarr 2.6.1, bazarr 1.6.1, palworld v2.7.1; added sonarr/bazarr/seerr/playit-agent rows). Verified: all `image:` tags, the 6 oauth2-proxy + external-dns + cnpg HelmReleases, and byparr/seerr digest pins are all covered; crossplane/cnpg/cert-manager/kgateway Flux Kustomizations source the argus GitRepository so have no versioned artifact to pin. — Prior: Scaled the jellystat CNPG `Cluster` from 1 to 3 instances — 1 primary + 2 streaming replicas, each with its own 10Gi Cinder PVC. — Prior: Added Palworld dedicated game server in new `gaming` namespace — NodePort for UDP game/query ports, HTTPRoute for REST API on `palworld.rpcu.io`, direct K8s Secret for passwords, 25Gi Cinder PVC. — Prior: Pinned byparr to `main` with digest on GHCR (was `latest`-only, Renovate tracks `main` tag via `pinDigests: true`). — Prior: Closed Renovate coverage gaps: pinned `binhex/arch-qbittorrentvpn:5.2.3-1-01` and external-dns chart `1.21.1`, added a `renovate.json5` `packageRules` entry setting `pinDigests: true` for the two no-semver images — all container images + charts are now trackable. — Prior: Consolidated media storage: merged 4 separate RWX PVCs into a single `media` PVC (900Gi) to enable hardlinks, updated all 5 app deployments to `subPath` mounts.)
**Last Updated**: 2026-11-09 (DST: removed the Caves shard (overworld only, `shard_enabled = false`) to cut load on the saturated workers; master request 250m/1536Mi. Earlier the same day: Added the Don't Starve Together server `clusters/production/dst/` (Master + Caves in one Pod, playit tunnel, Vault `secrets-production/dst/config`) in the `gaming` namespace. Earlier: 2026-10-29 — Jellyfin probes: added a 5-min `startupProbe`, relaxed readiness/liveness timeouts (1s → 5s/10s) and raised the grace period 10s → 30s. The 1s liveness probe was killing Jellyfin during its 40-90s startup on the saturated r5frw worker, which put it in a restart loop. Also fixed the AGENTS.md entry that wrongly said Jellyfin was suspended. Earlier: 2026-10-22 — kamaji-etcd CPU request 85m→250m in `clusters/production/kamaji.yaml`: at 85m the members lost CPU contention on the busy workers, apply p99 ~6s. argus sets 500m on mgmt; 250m is what fits on r5frw. Earlier: 2026-10-21 — Removed the agentgateway LLM stack and its Oidc app; namespace + `open-webui-data` PVC kept via prune: disabled. Earlier the same day: Palworld suspended, `replicas: 0`: the production workers were CPU-saturated and the Kamaji tenant control planes kept getting OOMKilled. Earlier, September 2026: Second resource-sizing pass: metrics server
not available, sized against node allocation and app behavior knowledge.
Reduced requests across 11 workloads: jellyfin 250m/2Gi→100m/1Gi, qbittorrent
200m/2Gi→100m/1Gi, the five arr-stack apps (radarr/sonarr/prowlarr/bazarr/seerr)
50m/200-300Mi→25m/128Mi each, flaresolverr 200Mi→256Mi request (headless
browser), jellystat 50m/200Mi→25m/128Mi, jellysweep 50m/64Mi→25m/48Mi,
open-webui 100m/512Mi→50m/256Mi. Total savings: ~1100m CPU, ~4.5GB memory.
Limits unchanged where they exist. jellyfin/palworld/ollama left as-is
(important workloads or CPU-bound inference). — Prior: August 2026 (Switched zot's dedup cache to a **remote Redis
cache** backed by a **Dragonfly** instance instead of a local PVC: added
`clusters/production/zot/dragonfly.yaml` (`Dragonfly zot-dragonfly`, Service
`:6379`), set `config.json` `remoteCache: true` + `cacheDriver.name: redis`
(`url redis://zot-dragonfly:6379`), and dropped the 10Gi cache PVC
(`persistence: false`, `/var/lib/registry` now an emptyDir) so zot is stateless.
The DragonflyDB **operator** is delivered by a new **argus** Sveltos add-on
(`sveltos.argus.rpcu.io/dragonfly: enabled`, pre-set on the production Cluster
CR); the operator is NOT in this repo (see the cross-repo coupling table). Prior
substantive change: Added the **zot** OCI registry as a new app under
`clusters/production/zot/` in a dedicated `registry` namespace (prune disabled).
Chart `project-zot/zot` 0.1.122, image `ghcr.io/project-zot/zot:v2.1.19`
(full-featured, ui/search/metrics extensions). **Blob storage is the argus
openstack Ceph `CephObjectStore rpcu-store` over the internal VPN** —
`config.json` `storageDriver.name: s3`, `regionendpoint: https://s3.rpcu.vpn`,
`bucket: zot`, `forcepathstyle: true`; only the BoltDB dedup cache is local on a
10Gi Cinder PVC `zot-cache`. **Auth is dual**: htpasswd (`/secret/htpasswd`, for
`docker/podman login`) + Zitadel **OIDC social login** for the web UI (issuer
`https://rpcu-gabeck.eu1.zitadel.cloud`, `externalUrl: https://zot.rpcu.io`,
callback `/zot/auth/callback/oidc`, credentials file `/secret-oidc/…`).
`accessControl` grants the Zitadel `admin` group full RW, other authed users
push, anonymous read-only. New files: `zot/{namespace,helmrepo,configmap
(name MUST be zot-config),helmrelease,secrets,pushsecret-oidc,httproute,
kustomization}.yaml` + `crossplane/oidc-zot.yaml` (native OIDC `Oidc` app, project
"administration", role assertion on, connection secret `zot-oidc` → ns registry).
Wired into `clusters/production/kustomization.yaml` (+ `zot`) and
`crossplane/kustomization.yaml` (+ `oidc-zot.yaml`). Public HTTPRoute
`zot.rpcu.io` on `https-external`. New Vault paths (populate out of band):
`secrets-production/zot/htpasswd` (bcrypt), `secrets-production/zot/s3`
(access-key/secret-key from argus `rook-ceph-object-user-rpcu-rpcu`); `zot/oidc`
is push-then-read-back for the templated credentials file. Prereqs: create a
Zitadel `admin` role/group; the `zot` S3 bucket is created on first push by the
argus `CephObjectStoreUser rpcu` keys. `kustomize build clusters/production/`
passes; prettier clean. — Prior: Bumped the palworld `exporter` sidecar to `docker.io/banhcanh/palworld-exporter:v0.0.2`, which fixes the save-directory resolution described below — `SAVE_DIRECTORY=/palworld` now resolves `Pal/Saved/SaveGames/0/<worldguid>/` (excluding `backup/` snapshots) and reports `palworld_level_save_size_bytes` plus one series per file in `Players/`, so the Saves row of the argus Grafana dashboard populates. Verified end-to-end against the live pod before the bump: `Level.sav` 2.49 MB, 11 player saves, zero backup files counted. — Prior: Swapped the palworld `exporter` sidecar from the Python `docker.io/bostrt/palworld-exporter:v1.3.1` to the Go rewrite `docker.io/banhcanh/palworld-exporter:v0.0.1` ([Banh-Canh/palworld-exporter-go](https://github.com/Banh-Canh/palworld-exporter-go)). Metric names/labels are unchanged (drop-in for the argus Grafana dashboard), but the **config is not**: it scrapes the server's REST API instead of RCON, so `RCON_HOST`/`RCON_PORT`/`RCON_PASSWORD` were replaced by `SCRAPE_URI=http://127.0.0.1:8212/v1/api` + `HTTP_USER=admin` / `HTTP_PASSWORD` ← `palworld-secrets`.`ADMIN_PASSWORD`, and `LISTEN_PORT=9877` by `LISTEN_ADDRESS=:18212` (the Go exporter's default port). `SAVE_DIRECTORY=/palworld` is unchanged. Follow-on edits: `service.yaml` `metrics` port 9877 → 18212, and `cm.yaml` gained `ENABLE_GAMEDATA_API: "true"` so the server exposes `/v1/api/game-data` (source of the pal/guild/character metrics; that collector silently no-ops without it). The `metrics` port **name** is unchanged so `servicemonitor.yaml` needed no change. Version Pins row updated. Follow-up in **argus**: `infrastructure/grafana/dashboards/palworld-dashboard.yaml` was rewritten from scratch (the grafana.com 20421 import only covered the old Python exporter's handful of metrics) — 37 panels / 6 rows against the Go exporter's full metric set plus kube-prometheus-stack pod/PVC panels, uid `palworld-server` kept. Note `SAVE_DIRECTORY=/palworld` emits no `Level.sav`/player-save metrics **on image `v0.0.1`**: that build's save collector does a flat `os.ReadDir` of `SAVE_DIRECTORY` (its `findSaveDir` helper is dead code) while the real paths are `/palworld/Pal/Saved/SaveGames/0/<worldguid>/Level.sav` and that directory's `Players/` subdir. Fixed upstream in `internal/collector/save.go` (the world save dir is now resolved below the configured root, skipping `backup/`) — the Saves row of the Grafana dashboard stays blank until a new exporter tag is cut and the `image:` pin here is bumped. — Prior: Added the **palworld-exporter** Prometheus exporter (`docker.io/bostrt/palworld-exporter:v1.3.1`, [palworldlol/palworld-exporter](https://github.com/palworldlol/palworld-exporter)) as an `exporter` sidecar in `clusters/production/palworld/deploy.yaml`: it RCONs the game over localhost (`RCON_HOST=127.0.0.1`, `RCON_PORT=25575`, `RCON_PASSWORD` ← `palworld-secrets`.`ADMIN_PASSWORD`; RCON already enabled in `cm.yaml`) and reads save-file metrics from the `data` PVC mounted read-only at `/palworld` (`SAVE_DIRECTORY=/palworld`). Metrics on port 9877, exposed via a new `metrics` port on the palworld `Service`. Added `clusters/production/palworld/servicemonitor.yaml` (`ServiceMonitor` labeled `release: kube-prometheus-stack` so the Sveltos-pushed kube-prometheus-stack Prometheus on production actually scrapes it — `serviceMonitorSelectorNilUsesHelmValues: true`); metrics `remote_write` to central Mimir on mgmt tagged `cluster="production"`. The matching **Grafana dashboard lives in the argus repo** (`infrastructure/grafana/dashboards/palworld-dashboard.yaml`, grafana.com id 20421, datasource UID rewritten to `Mimir`, registered in argus `infrastructure/grafana/kustomization.yaml`) because Grafana is mgmt-only. The exporter mounts the RWO `palworld-data` PVC read-only — fine, since it's a sidecar in the same Pod (RWO = single node, and strategy is `Recreate`). Added palworld-exporter to the Version Pins table. — Prior: Moved ALL palworld secrets to Vault/ESO: the `clusters/production/palworld/secrets.yaml` ESO `ExternalSecret` now targets `palworld-secrets` and pulls `ADMIN_PASSWORD`/`SERVER_PASSWORD`/`PLAYIT_SECRET_KEY`/`DISCORD_WEBHOOK_URL` from Vault `secrets-production/palworld/config` (via `vault-backend`). Retired the separate `palworld-discord` ExternalSecret and the manually-managed direct `palworld-secrets` Secret — every palworld env secret is now GitOps/Vault-managed. `deploy.yaml` reads all four keys from the single `palworld-secrets` Secret. — Prior: Added Discord integration to Palworld (`DISCORD_WEBHOOK_URL` env; image posts server start/shutdown/update/backup events to the webhook by default; player join/leave stays off since `ENABLE_PLAYER_LOGGING=false`). — Prior: Renovate coverage audit: the only untracked dependency was `ghcr.io/playit-cloud/playit-agent:latest` (moving `latest` tag, unpinnable) — pinned it to the current stable semver `1.0.8` so the docker datasource / regex manager #4 tracks it like every other image. Also refreshed the Version Pins table to match live manifests (oauth2-proxy 10.7.0, radarr 6.4.1, sonarr 4.0.19, prowlarr 2.6.1, bazarr 1.6.1, palworld v2.7.1; added sonarr/bazarr/seerr/playit-agent rows). Verified: all `image:` tags, the 6 oauth2-proxy + external-dns + cnpg HelmReleases, and byparr/seerr digest pins are all covered; crossplane/cnpg/cert-manager/kgateway Flux Kustomizations source the argus GitRepository so have no versioned artifact to pin. — Prior: Scaled the jellystat CNPG `Cluster` from 1 to 3 instances — 1 primary + 2 streaming replicas, each with its own 10Gi Cinder PVC. — Prior: Added Palworld dedicated game server in new `gaming` namespace — NodePort for UDP game/query ports, HTTPRoute for REST API on `palworld.rpcu.io`, direct K8s Secret for passwords, 25Gi Cinder PVC. — Prior: Pinned byparr to `main` with digest on GHCR (was `latest`-only, Renovate tracks `main` tag via `pinDigests: true`). — Prior: Closed Renovate coverage gaps: pinned `binhex/arch-qbittorrentvpn:5.2.3-1-01` and external-dns chart `1.21.1`, added a `renovate.json5` `packageRules` entry setting `pinDigests: true` for the two no-semver images — all container images + charts are now trackable. — Prior: Consolidated media storage: merged 4 separate RWX PVCs into a single `media` PVC (900Gi) to enable hardlinks, updated all 5 app deployments to `subPath` mounts.)
**Repository**: <https://github.com/RPCU/atlas.git>
**Main Branch**: main
**Cluster**: production (CAPI workload cluster, managed from argus mgmt)
