import { NextResponse, type NextRequest } from 'next/server';
import { runQuery } from '@/lib/db';
import { cachedViewerPayload } from '../_shared/payloadCache';
import { withRequestProfile } from '../_shared/withProfile';
import {
  buildSamplesSql, MUTATIONS_SQL, EXPERIMENT_SCOPE_SQL, buildAllExperimentsSql,
  REGISTRY_COUNTS_SQL, OD_MEASUREMENTS_SQL, ROBOTIC_OD_SQL, COPY_NUMBERS_SQL,
  buildSampleRegistriesSql, REGISTRY_REFERENCES_SQL,
} from './_lib/sql';
import {
  assembleMutationDataset,
  type SeqSampleRow, type MutationRawRow, type RegistrySummary,
  type OdMeasurementRow, type RoboticOdRow, type CopyNumberRow,
} from './_lib/aggregate';
export type { MutationSample, MutationRow, MutationDetail, RegistrySummary, MutationDataset, CoordinateReferenceKey, CoordinateReferenceSpec } from './_lib/aggregate';

/* ---------- Route ---------- */

// Phase 2.6 (E26/P0): viewer payload cache. The body is produced by the exact
// same code below (produceMutations) and only its serialized bytes are cached,
// keyed by route + full query string, invalidated by sqlite file stat
// (path+mtimeMs+size), with ETag/304 revalidation. Response contract is
// byte-identical (sha256 parity per commit). NOTE: `?limit=` is intentionally
// NOT honored — the historical route ignores it and honoring it would change
// the payload (contract fact, E26 §2).
export async function GET(req: NextRequest) {
  return withRequestProfile(req, () => cachedViewerPayload('mutations', req, () => produceMutations(req)));
}

async function produceMutations(req: NextRequest) {
  const warnings: string[] = [];
  const url = new URL(req.url);
  const experimentFilter = url.searchParams.get('experiment')?.trim() || null;
  const registryParam = url.searchParams.get('registry')?.trim() || null;

  try {
    let hasBarcodeTable = false;
    try {
      await runQuery<{ n: number }>('SELECT COUNT(*) AS n FROM verAB_barcodes WHERE 1 = 0');
      hasBarcodeTable = true;
    } catch {
      hasBarcodeTable = false;
    }
    let hasDgoATable = false;
    try {
      await runQuery<{ n: number }>('SELECT COUNT(*) AS n FROM dgoA_lib_variants WHERE 1 = 0');
      hasDgoATable = true;
    } catch {
      hasDgoATable = false;
    }

    // First pass: enumerate the breseq registries present for this (experiment-filtered)
    // dataset so we can validate the requested registry and pick a default when
    // the caller doesn't specify one. The Mutations table currently has up to 4
    // registries per Seq_sample (different breseq parameter runs); silently
    // merging them — what the original API did — hides genuine call differences.
    const regCountsSql = experimentFilter
      ? `${REGISTRY_COUNTS_SQL} AND (${EXPERIMENT_SCOPE_SQL}) GROUP BY m."Breseq_registry_ID", r."polymorphism_frequency_cutoff", r."limit_fold_coverage", r."reference" ORDER BY count DESC`
      : `${REGISTRY_COUNTS_SQL} GROUP BY m."Breseq_registry_ID", r."polymorphism_frequency_cutoff", r."limit_fold_coverage", r."reference" ORDER BY count DESC`;
    const regParams: (string | number | null)[] = experimentFilter ? [experimentFilter, experimentFilter] : [];
    const registries = await runQuery<RegistrySummary>(regCountsSql, regParams);

    // Flag registries that mutations reference but Breseq_registry has no row for:
    // params + reference all come back NULL because the LEFT JOIN found nothing.
    // These are runs not yet synced into the registry table (Natascha's pipeline
    // op for TFMN4). Surface it honestly so the params panel reads "not registered
    // yet" instead of silently blank.
    for (const r of registries) {
      r.unregistered = r.reference === null
        && r.polymorphism_frequency_cutoff === null
        && r.limit_fold_coverage === null;
    }
    const unregisteredCount = registries.filter(r => r.unregistered).length;
    if (unregisteredCount > 0) {
      warnings.push(
        `${unregisteredCount} breseq run${unregisteredCount === 1 ? '' : 's'} ${unregisteredCount === 1 ? 'is' : 'are'} referenced by mutations but not yet in the Breseq_registry table, so their parameters and reference genome are not shown. The calls are real; the run metadata just has not been synced yet.`
      );
    }

    // Resolve the registry to filter by:
    //  - if caller passed ?registry=X and X is in the dataset, use it
    //  - if caller passed ?registry=X but X isn't there (typo / wrong experiment), warn + fall back to modal
    //  - if caller didn't pass one, default to the modal registry (registries[0])
    let selectedRegistry: string | null = null;
    if (registries.length > 0) {
      if (registryParam) {
        const match = registries.find(r => r.id === registryParam);
        if (match) {
          selectedRegistry = match.id;
        } else {
          warnings.push(
            `Requested registry "${registryParam}" has no calls in this dataset — showing the most common registry (${registries[0].id}) instead.`
          );
          selectedRegistry = registries[0].id;
        }
      } else {
        selectedRegistry = registries[0].id;
        if (registries.length > 1) {
          warnings.push(
            `Default view: each sample shows calls from its own primary breseq run. ${registries.length} registry sets exist across the dataset. Use the Registry selector or pick an experiment to pin one run.`
          );
        }
      }
    }

    // The mutation CALLS are correctly scoped to (experiment?, registry?) — a
    // different breseq run yields different SNP calls, so the selected registry
    // matters for what mutations we show.
    //
    // DEFAULT-VIEW REGISTRY TRAP (fixed): when NO experiment and NO explicit
    // registry are given, restricting the mutation pull to the single global
    // top-count registry (registries[0]) showed TFMN1/TFMN4 samples against a
    // reference they weren't called on, so each appeared with ~1 mutation
    // instead of ~220 (a silent ~200x undercount). In that default view we now
    // pull calls across ALL registries and keep, per seq_sample, only that
    // sample's dominant (most-calls) registry — so every sample shows its true
    // call set against its own reference. An explicit ?registry= or ?experiment=
    // still scopes normally (the per-experiment best registry is correct there).
    const usePerSampleRegistry = !experimentFilter && !registryParam;
    const mutParams: (string | number | null)[] = [];
    if (experimentFilter) mutParams.push(experimentFilter, experimentFilter);
    if (selectedRegistry && !usePerSampleRegistry) mutParams.push(selectedRegistry);

    // The SAMPLE LIST must NOT be silently scoped to a single breseq registry.
    // A sample's existence in the picker should not depend on which parameter
    // run you happen to be viewing: doing so made entire experiments (TFMN1 /
    // TFMN4, whose calls live under a different default registry than the modal
    // one) disappear from Sample Selection. We only apply the registry filter to
    // the sample list when the caller EXPLICITLY asked for a registry; in the
    // default view we list samples across all registries so every experiment is
    // selectable. The experiment filter still applies to both.
    const scopeSamplesByRegistry = !!registryParam && !!selectedRegistry;
    const sampleParams: (string | number | null)[] = [];
    if (experimentFilter) sampleParams.push(experimentFilter, experimentFilter);
    if (scopeSamplesByRegistry) sampleParams.push(selectedRegistry);
    if (hasBarcodeTable && experimentFilter) sampleParams.push(experimentFilter);
    if (hasDgoATable && experimentFilter) sampleParams.push(experimentFilter);

    const sampleSql = buildSamplesSql({
      experiment: !!experimentFilter,
      registry: scopeSamplesByRegistry,
      barcodeSamples: hasBarcodeTable,
      dgoaSamples: hasDgoATable,
    });
    const mutSql = MUTATIONS_SQL
      + (experimentFilter ? ` AND (${EXPERIMENT_SCOPE_SQL})` : '')
      + ((selectedRegistry && !usePerSampleRegistry) ? ' AND "Breseq_registry_ID" = ?' : '');

    // gh issue #19 A1/A2: every breseq run each sample has calls in (NOT
    // registry-scoped, so all runs stay visible/selectable) plus the reference
    // genome per run from Breseq_registry. Both are carried additively.
    const sampleRegistrySql = buildSampleRegistriesSql(!!experimentFilter);
    const sampleRegistryParams: (string | number | null)[] = experimentFilter ? [experimentFilter, experimentFilter] : [];

    const [sampleRows, mutRows, allExperiments, odRows, curveRows, cnRows, sampleRegistryRows, registryRefs] = await Promise.all([
      runQuery<SeqSampleRow>(sampleSql, sampleParams),
      runQuery<MutationRawRow>(mutSql, mutParams),
      runQuery<{ name: string }>(buildAllExperimentsSql(hasBarcodeTable)),
      runQuery<{ seq_sample: string; od_type: string; od_source: string }>(OD_MEASUREMENTS_SQL),
      runQuery<{ sample_name: string; transfer: number | null; reading: string | null; od: number | null; timepoint: number | null; datetime: string | null }>(ROBOTIC_OD_SQL),
      runQuery<{ seq_sample: string; region_name: string | null; region_cn: number | null }>(COPY_NUMBERS_SQL),
      runQuery<{ seq_sample: string; breseq_registry_id: string; n: number }>(sampleRegistrySql, sampleRegistryParams),
      runQuery<{ id: string; reference: string | null }>(REGISTRY_REFERENCES_SQL),
    ]);
    const dataset = await assembleMutationDataset({
      sampleRows, mutRows, allExperiments, odRows, curveRows, cnRows, registries, selectedRegistry, usePerSampleRegistry, warnings,
      sampleRegistryRows, registryRefs,
    });
    return NextResponse.json(dataset);
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'Failed to query mutation dataset';
    return NextResponse.json({ error: msg, samples: [], mutations: [], experiments: [] }, { status: 500 });
  }
}
