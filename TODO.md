# TODO — open items & improvement backlog

Read this first (referenced from `AGENTS.md`). Checked = done and verified on `feat/ui-reorg-phase1`.

## Phase 3 — KBase KIND deployment (owner: user + David, see `evidence` in team workspace E33)

- [ ] Open a PR adding `kind/aiale-viewer.json` as `plugins/aiale-viewer.json` in `kbaseincubator/kb2-kind-singleuser` (that `plugins/` dir is the default app set), then run `kind install aiale-viewer` on the hub. Resulting URL: `https://hub.berdl.kbase.us/user/<you>/proxy/<port>/`. Do NOT push from the agent; the PR is a human action.
- [ ] Populate `src/config/approvedUsers.json` with the approved KBase usernames before any release (viewer shows "Public view" badge until then; identity via `kbase.us/services/auth/api/V2/me` with `credentials:'include'`, CORS-verified for the hub origin, fail-closed).
- [ ] Real full-vs-public **data** scoping needs server-side enforcement (KIND ADR-0024). Current gating is client-side view-level only — the static bundle contains the public dataset; treat the approved list as a UX gate, not a security boundary, until server-side scoping lands.
- [ ] David: more robust app-deployment advice expected "by Monday"; still open: a test account / devtools inspection of the logged-in cookie state; "under whose permissions do apps pull data" (ADR-0010: apps act as the server's own user with their token).

## Improvements (next batch — keep the current look & usage; no semantic color changes)

- [x] Help & Learning rework (Natascha's feedback) — done run 41 (H1): the sidebar bottom is now a single "Help & Learning" entry opening one consolidated panel (`HelpCenter.tsx`) with searchable step-by-step sections, plus quick actions inside the panel for the guided tour (`Tutorial.tsx`), the Guide (`GuideAssistant.tsx`, dynamic-only as before), the changelog, and the issue link. Esc closes and focus returns (useModalDialog); `?` reopens it (H3).
- [ ] Evaluate Natascha's suggestion: make Help & Learning a sub-selection of Project Viewers instead of the sidebar bottom. (Evaluated run 41 / m0134: skipped — it would change the navigation + persistence model in `navigation.ts` / `lims:activeView`; the consolidated sidebar panel from H1 covers the need.)
- [x] Plate Design visual polish without changing how it works (`PlateDesignWorkspace.tsx`) — done run 41 (H2): larger wells/labels (44px cols, h-11, 11px leading-tight), faint semibold axis headers, hover ring on wells, hover bg + rounded-md + transition on navigator/palette cards, ringed condition chips, softer badge text. Class-only changes via existing CSS tokens — no hex/semantic color changes (guard diff empty), no interaction, data, or layout-structure changes.
- [x] Small researcher-focused interactivity — run 41 (H3): header "Copy shareable link" button (current view + mutation tab + selected sample ids encoded in the URL hash only, applied once on load; no new or changed storage keys) and a ? shortcut that toggles Help & Learning. Deferred: side-by-side compare split (single sticky-header table — invasive), pinned heatmap cell (C3 cell-click detail modal already covers it), density/chart presets. Semantic viz colors stay byte-identical (guard: `tmp/phase25/semantic-baseline.txt`).

## Ops / hygiene

- [ ] `ops/proposed-indexes-phase26.sql` may be applied to the real DB by ops only. The DB file is read-only in this repo; indexes were never applied here.
- [ ] Re-run the full `npm run build` gate before any release (last full green was at P5; V1/V2/P3 commits after that were verified with tsc+tests+diffcheck+parity+probe per the fast style).
- [ ] Server for local inspection: `http://127.0.0.1:4096` (start with `SQLITE_PATH=$PWD/data/lims_indexed.db npm run dev -- -p 4096 -H 127.0.0.1`).
- [x] m0179 data refresh run (2026-12-02): full DB refreshed from `/scratch1/fliu/hub_scratch/synbio/lims_mirror.backup.db` (sha `7ffa6ee1…`, 487,129,088 B; Seq_samples 7378, Samples 2199, Experiments 71, Copy_numbers 3378, 33 tables incl. Robotic_transfers/dgoA_alleles) and trimmed from the canonical TFMN1 mirror; 4096 viewer restarted on the new DB (a running server keeps its old DB inode); then `ops/data-refresh.sh --profile full --bake-only --base http://127.0.0.1:4096` re-prepared `public/db` (httpvfs) and re-baked `public/data` (10 artifacts, new experiments LTA_4MXB_04142026/04282026, TFMN2/3/4; stale per-experiment files pruned). `ops/data-refresh.sh` now covers both surfaces via `--base` / `--bake-only` (docs/README.md §4). Verified: health 200 on new DB, live /api counts + 33 tables, trim payload via /data has new experiments, cache parity 9/9 byte-identical + ETag 304, run9 gate all-true (1392 rows), run44 14/14 core checks, reject-unknown-user probe PASS, semantic hex guard identical, tsc 0, 96/96 tests, diff-check clean.

## Known limitations (accepted, on record)

- [ ] Live browser hover-probe of the growth/verAB/copyNumber/plate chart surfaces is covered by code anchors + screenshots, not a scripted hover pass.
- [ ] Run-26 parity report had 4 probe-side timeout rows (slow mutations API) carried as PENDING; resolved by the P0–P7 payload cache (warm ≤0.16s).

## Phase 3 — manual full-view workaround (m0139, runs 42–43)
- [x] Snapshot button (top-right) + popover (dataset date, db driver/size, Full view area) — header UI run 43 (E34 item 3)
- [x] Approve dialog (KBase username or `dev` any case) vs src/config/approvedUsers.json, list never revealed — run 43 (E34 item 3)
- [x] localStorage persistence `lims:ui:dataMode` + `lims:ui:approvedUser` (additive), cross-tab sync — lib run 42, wiring run 43
- [x] trim = prebaked public/data snapshot; full = live /api (both in branch) — fetchDataMode in all viewer components + dataModeEpoch refetch, Database Tables nav hidden in trim (E34 item 2, run 43)
- [x] docs/README.md entry for the snapshot/full-view control (E34 item 5, run 43)
- [ ] USER: populate src/config/approvedUsers.json (edit yourself; bundled at deploy)
- [ ] Later: replace workaround with real KBase token auth (E33; /api/V2/me credentials:'include', CORS verified for hub.berdl.kbase.us)
- [ ] Later: server-side trim/full data scoping (ADR-0024); client-side gate is NOT a security boundary
- [ ] USER: open PR adding kind/aiale-viewer.json as plugins/aiale-viewer.json in kbaseincubator/kb2-kind-singleuser, then `kind install aiale-viewer`
- [ ] David: Monday update on robust app deployments; test account for devtools cookie inspection
- [ ] Before any release: full `npm run build` gate (skipped during fast iterations per m0091)

## Approvals (new UI sign-off, m0176)

- [ ] Review package for Chris Henry + Natascha Spahr: live viewer on poplar at http://127.0.0.1:4096 (server must be running, recipe in Ops section), fresh screenshot set (workspace tmp/phase28/shots, tmp/phase25), one-page "what changed" summary (Phase 1 IA reorg, Phase 2 UI, 2.5 viewer enrichment, 2.6 perf/cache + export presets, 2.7 layout fixes + V1 replace behavior + V2 instant loads, Phase 3 partly: snapshot popover + manual full view + kind/ package), and this TODO.md.
- [ ] Sender = user. Collect feedback from both; fix rounds land on feat/ui-reorg-phase1 with the usual checks. No deploy/release until BOTH approve.
- [ ] KIND deployment still needs David: PR merge of plugins/aiale-viewer.json, test account, his Monday deployment update (see Phase 3 section above).
