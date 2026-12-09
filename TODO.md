# TODO — open items & improvement backlog

Read this first (referenced from `AGENTS.md`). Checked entries are historical completion records on the branch/run named in the entry. Open items follow the current Gen2 public-portal direction; older phase headings and run logs are preserved as history, not as the current authorization model.

## Phase 3 — Gen2 public portal (owners: user + David/KBase)

- [ ] Open one AI-ALE PR into `ui-reorg` (not `main` or `static`) with server authorization, client session states, packaging, tests, docs, and rollback; obtain user/Dr. Henry and David/KBase review. Do not push or deploy intermediate increments without explicit authorization.
- [ ] KBase owners decide/record the exact slug, ingress/service port, health path, registry, full-data hosting and mount paths, auth2 egress/latency/rate limits, 15-second positive-cache acceptance, replica count, ingress/gallery owners, and an unapproved test account. Verify real cookie forwarding and stale primary/backup behavior.
- [ ] Build/deploy first as `aiale-dev` only after explicit authorization: exact `NEXT_PUBLIC_BASE_PATH=/portals/<slug>`, non-root image with verified trimmed `public/data`, distinct read-only full/public DB mounts, `VIEWER_PAYLOAD_DISK=0`, `AIALE_WARMUP=0`, dev tokens unset unless explicitly enabled, and `AIALE_INTERNAL_FULL_TOKEN` unset in the portal runtime. Run the anonymous/unapproved/`vibhavsetlur`/logout/auth-outage/cache/base-path/container matrix in `docs/gen2-portal.md`.
- [ ] Verify the server-side boundary: `src/config/approvedUsers.json` is server-only and contains `vibhavsetlur`; absent/malformed profile is public; anonymous/unapproved `profile=full` is 403 and auth outage is 503 before handler/DB/cache; no client import, manual approval, badge, or localStorage value is authorization.
- [ ] Owner decision for `aiale-dev`: enable the constrained dev path only with both `AIALE_DEV_ACCESS_ENABLED=1` and a high-entropy `AIALE_DEV_ACCESS_TOKEN`; verify `?dev=1`, 15-minute HttpOnly path-scoped session, logout/expiry, and 404 when unset. Public production leaves both unset; this is single-process/single-replica only.
- [ ] Verify dynamic deploy/ops full reads use explicit `profile=full` plus `x-aiale-internal-token` from `AIALE_INTERNAL_FULL_TOKEN`, and fail rather than silently reading public data. `ops/deploy.sh` validates both DBs directly; authenticated full HTTP checks require an approved session or explicit build/ops token. The public portal runtime leaves the internal token unset. Static release/prebake token flows belong to the static lineage, not this branch's ops surface.
- [ ] KBase-side human PR/config: add the prefix-preserving ingress route and change the gallery from the external ModelSEED URL to the same-origin `https://gen2.kbase.us/portals/<slug>/`; verify cookies/auth2 egress and no shared caching of auth/full responses.
- [ ] Optional KIND companion only (not the public portal): open the human PR adding `kind/aiale-viewer.json` as `plugins/aiale-viewer.json` in `kbaseincubator/kb2-kind-singleuser`, then run `kind install aiale-viewer` on the hub if owners still want it. Resulting URL: `https://hub.berdl.kbase.us/user/<you>/proxy/<port>/`. Do NOT push from the agent.

## Improvements (next batch — keep the current look & usage; no semantic color changes)

- [x] Help & Learning rework (Natascha's feedback) — done run 41 (H1): the sidebar bottom is now a single "Help & Learning" entry opening one consolidated panel (`HelpCenter.tsx`) with searchable step-by-step sections, plus quick actions inside the panel for the guided tour (`Tutorial.tsx`), the Guide (`GuideAssistant.tsx`, dynamic-only as before), the changelog, and the issue link. Esc closes and focus returns (useModalDialog); `?` reopens it (H3).
- [ ] Evaluate Natascha's suggestion: make Help & Learning a sub-selection of Project Viewers instead of the sidebar bottom. (Evaluated run 41 / m0134: skipped — it would change the navigation + persistence model in `navigation.ts` / `lims:activeView`; the consolidated sidebar panel from H1 covers the need.)
- [x] Plate Design visual polish without changing how it works (`PlateDesignWorkspace.tsx`) — done run 41 (H2): larger wells/labels (44px cols, h-11, 11px leading-tight), faint semibold axis headers, hover ring on wells, hover bg + rounded-md + transition on navigator/palette cards, ringed condition chips, softer badge text. Class-only changes via existing CSS tokens — no hex/semantic color changes (guard diff empty), no interaction, data, or layout-structure changes.
- [x] Small researcher-focused interactivity — run 41 (H3): header "Copy shareable link" button (current view + mutation tab + selected sample ids encoded in the URL hash only, applied once on load; no new or changed storage keys) and a ? shortcut that toggles Help & Learning. Deferred: side-by-side compare split (single sticky-header table — invasive), pinned heatmap cell (C3 cell-click detail modal already covers it), density/chart presets. Semantic viz colors stay byte-identical (guard: `tmp/phase25/semantic-baseline.txt`).

## Ops / hygiene

- [ ] `ops/proposed-indexes-phase26.sql` may be applied to the real DB by ops only. The DB file is read-only in this repo; indexes were never applied here.
- [ ] Re-run the full `npm run build` gate before any release (last full green was at P5; V1/V2/P3 commits after that were verified with tsc+tests+diffcheck+parity+probe per the fast style).
- [ ] Server for local inspection: `http://127.0.0.1:4096` (start with `SQLITE_PATH=$PWD/data/full/lims_indexed.db SQLITE_PATH_PUBLIC=$PWD/data/public/lims_TFMN1_indexed.db npm run dev -- -p 4096 -H 127.0.0.1`). It is public by default; for local full access, inject both `AIALE_DEV_ACCESS_*` variables from a protected environment and open `?dev=1` (see `docs/gen2-portal.md`).
- [x] m0179 data refresh run (2026-12-02, historical static-lineage record): full DB refreshed from `/scratch1/fliu/hub_scratch/synbio/lims_mirror.backup.db` (sha `7ffa6ee1…`, 487,129,088 B; Seq_samples 7378, Samples 2199, Experiments 71, Copy_numbers 3378, 33 tables incl. Robotic_transfers/dgoA_alleles) and trimmed from the canonical TFMN1 mirror; 4096 viewer restarted on the new DB (a running server keeps its old DB inode); the then-current `--base` / `--bake-only` flow re-prepared `public/db` and re-baked `public/data`. That static bake flow is not part of the current `ops/data-refresh.sh` interface. Verified at the time: health 200 on new DB, live /api counts + 33 tables, trim payload via /data has new experiments, cache parity 9/9 byte-identical + ETag 304, run9 gate all-true (1392 rows), run44 14/14 core checks, reject-unknown-user probe PASS, semantic hex guard identical, tsc 0, 96/96 tests, diff-check clean.

## Known limitations (accepted, on record)

- [ ] Live browser hover-probe of the growth/verAB/copyNumber/plate chart surfaces is covered by code anchors + screenshots, not a scripted hover pass.
- [ ] Run-26 parity report had 4 probe-side timeout rows (slow mutations API) carried as PENDING; resolved by the P0–P7 payload cache (warm ≤0.16s).

## Phase 3 — manual full-view workaround (m0139, runs 42–43; historical, superseded)

This is the historical implementation record. The manual approve control, browser-persisted approved user, and client-side full/public switch are not the current architecture; the current server-enforced Gen2 work is tracked at the top. The then-open entries are retained below as history rather than deleted.

- [x] Snapshot button (top-right) + popover (dataset date, db driver/size, Full view area) — header UI run 43 (E34 item 3)
- [x] Approve dialog (KBase username or `dev` any case) vs src/config/approvedUsers.json, list never revealed — run 43 (E34 item 3)
- [x] localStorage persistence `lims:ui:dataMode` + `lims:ui:approvedUser` (additive), cross-tab sync — lib run 42, wiring run 43
- [x] trim = prebaked public/data snapshot; full = live /api (both in branch) — fetchDataMode in all viewer components + dataModeEpoch refetch, Database Tables nav hidden in trim (E34 item 2, run 43)
- [x] docs/README.md entry for the snapshot/full-view control (E34 item 5, run 43)
- Historical open item, superseded: USER: populate src/config/approvedUsers.json (edit yourself; bundled at deploy). The list is now server-only and contains `vibhavsetlur`; it is not a browser gate.
- Historical open item, superseded: Later: replace workaround with real KBase token auth (E33; /api/V2/me credentials:'include', CORS verified for hub.berdl.kbase.us). Current auth is same-origin server cookie validation against auth2, not a browser auth2 call.
- Historical open item, superseded: Later: server-side trim/full data scoping (ADR-0024); client-side gate is NOT a security boundary. Current API authorization runs server-side before handler/DB/cache.
- Historical open item, carried forward as optional KIND companion work above: USER: open PR adding kind/aiale-viewer.json as plugins/aiale-viewer.json in kbaseincubator/kb2-kind-singleuser, then `kind install aiale-viewer`.
- Historical open item, carried into current KBase/David review: David: Monday update on robust app deployments; test account for devtools cookie inspection.
- Historical open item, still required before release: full `npm run build` gate (skipped during fast iterations per m0091).

## Approvals (new UI sign-off, m0176)

- [ ] Review package for Chris Henry + Natascha Spahr: live viewer on poplar at http://127.0.0.1:4096 (server must be running, recipe in Ops section), fresh screenshot set (workspace tmp/phase28/shots, tmp/phase25), one-page "what changed" summary (Phase 1 IA reorg, Phase 2 UI, 2.5 viewer enrichment, 2.6 perf/cache + export presets, 2.7 layout fixes + V1 replace behavior + V2 instant loads, Phase 3: Gen2 public-default/server-auth portal, constrained dev access, and optional KIND companion), and this TODO.md.
- [ ] Sender = user. Collect feedback from both; fix rounds land on ui-reorg with the usual checks. No deploy/release until BOTH approve.
- [ ] Gen2 portal review/deployment still needs David/KBase: ingress/gallery, cookie forwarding, auth2 egress, cache/replica policy, full-data hosting, and a test account. The optional KIND companion PR is separate (see the current Phase 3 section above).
