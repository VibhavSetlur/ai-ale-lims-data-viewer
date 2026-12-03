/**
 * _lib/sql.ts — SQL builders for the /api/mutations viewer payload.
 * Moved VERBATIM from route.ts in Phase 2.6 (E26/P3, pure refactor; the
 * response contract is unchanged — sha256 parity is gated per commit).
 */

/* ---------- SQL ----------
   Drive mutation-bearing samples FROM the Mutations table so the experiment
   label is whatever breseq tagged the call with (not what the wet-lab folks
   happened to type in Seq_samples). Also union in positive verAB barcode samples:
   amplicon-only barcode rows do not have Mutations rows, but researchers still
   need to select them for verAB library comparisons.
*/

// Build SAMPLES SQL on demand so the registry/experiment filters can be pushed
// inside the CTE — a sample only appears if it had calls under the selected
// registry/experiment. Params are appended in (direct experiment?, associated
// experiment?, registry?, barcode experiment?) order.
export function buildSamplesSql(opts: { experiment: boolean; registry: boolean; barcodeSamples: boolean; dgoaSamples: boolean }): string {
  const inner: string[] = ['deleted = 0'];
  if (opts.experiment) inner.push(`(
    ("Experiment" IS NOT NULL AND "Experiment" != '' AND "Experiment" = ?)
    OR (
      ("Experiment" IS NULL OR "Experiment" = '')
      AND EXISTS (
        SELECT 1
        FROM Seq_samples ss_scope
        WHERE ss_scope."Sequencing_sample" = Mutations."Seq_sample"
          AND ss_scope.deleted = 0
          AND ss_scope."Experiment" = ?
      )
    )
  )`);
  if (opts.registry)   inner.push('"Breseq_registry_ID" = ?');
  const barcodeWhere: string[] = ['v.deleted = 0', 'COALESCE(v."Count", 0) > 0'];
  if (opts.experiment) barcodeWhere.push('ss_filter."Experiment" = ?');
  const barcodeUnion = opts.barcodeSamples ? `
        UNION ALL
        SELECT
          v."Seqsample" AS seq_sample,
          NULL AS experiment,
          MIN(v."Seqorder") AS seqorder,
          'barcode' AS source,
          1 AS has_barcodes,
          SUM(COALESCE(v."Count", 0)) AS barcode_read_count,
          COUNT(DISTINCT v."Candidate") AS verab_combinations
        FROM verAB_barcodes v
        LEFT JOIN Seq_samples ss_filter
          ON ss_filter."Sequencing_sample" = v."Seqsample" AND ss_filter.deleted = 0
        WHERE ${barcodeWhere.join(' AND ')}
        GROUP BY v."Seqsample"` : '';
  const dgoaWhere: string[] = ['v.deleted = 0', 'COALESCE(v."Count", 0) > 0'];
  if (opts.experiment) dgoaWhere.push('ss_filter."Experiment" = ?');
  const dgoaUnion = opts.dgoaSamples ? `
        UNION ALL
        SELECT
          v."Seqsample" AS seq_sample,
          NULL AS experiment,
          MIN(v."Seqorder") AS seqorder,
          'dgoa' AS source,
          0 AS has_barcodes,
          0 AS barcode_read_count,
          0 AS verab_combinations
        FROM dgoA_lib_variants v
        LEFT JOIN Seq_samples ss_filter
          ON ss_filter."Sequencing_sample" = v."Seqsample" AND ss_filter.deleted = 0
        WHERE ${dgoaWhere.join(' AND ')}
        GROUP BY v."Seqsample"` : '';
  return `
    SELECT
      ms.seq_sample                              AS seq_sample,
      ms.experiment                              AS experiment_from_mutations,
      ms.seqorder                                AS seqorder,
      ms.seqorders                               AS seqorders,
      ms.has_barcodes                            AS has_barcodes,
      ms.barcode_read_count                      AS barcode_read_count,
      ms.verab_combinations                      AS verab_combinations,
      ss."Experiment"                            AS experiment_from_seq,
      ss."Sample_Name"                           AS sample_name,
      ss."Population_or_Single_colony?"          AS pop_or_colony_raw,
      e."Type"                                   AS experiment_type,
      s."Condition"                              AS condition,
      s."Strain_name"                            AS strain,
      s."Transforming_DNA"                       AS transforming_dna,
      s."Notes"                                  AS notes
    FROM (
      SELECT
        seq_sample,
        MAX(CASE WHEN source = 'mutation' THEN experiment END) AS experiment,
        COALESCE(
          MAX(CASE WHEN source = 'mutation' THEN seqorder END),
          MAX(CASE WHEN source = 'barcode' THEN seqorder END)
        ) AS seqorder,
        GROUP_CONCAT(DISTINCT seqorder) AS seqorders,
        MAX(has_barcodes) AS has_barcodes,
        SUM(barcode_read_count) AS barcode_read_count,
        MAX(verab_combinations) AS verab_combinations
      FROM (
        SELECT
          "Seq_sample" AS seq_sample,
          MIN("Experiment") AS experiment,
          MIN("Seqorder") AS seqorder,
          'mutation' AS source,
          0 AS has_barcodes,
          0 AS barcode_read_count,
          0 AS verab_combinations
        FROM Mutations
        WHERE ${inner.join(' AND ')}
        GROUP BY "Seq_sample"
        ${barcodeUnion}
        ${dgoaUnion}
      ) sample_sources
      GROUP BY seq_sample
    ) ms
    JOIN (
      -- A handful of samples were re-sequenced under two Seqorders, so the same
      -- Sequencing_sample has >1 live Seq_samples row (and Database_ID is blank
      -- in this mirror, so we can't pick a "latest"). The duplicated rows carry
      -- identical Sample_Name / Experiment / selection metadata, so we collapse
      -- to exactly one row per Sequencing_sample to stop the sample list from
      -- fanning out into phantom duplicates.
      --
      -- Per nspahr: the CANONICAL row for mutation viewing is the WGS seqorder,
      -- not the amplicon one (mutations are only called from WGS runs). We pick
      -- the canonical row by ranking each Sequencing_sample's live rows so that
      -- a WGS seqorder (Seq_orders.Type LIKE 'WGS%') beats an amplicon seqorder.
      -- Ties (e.g. two WGS orders, or no Seq_orders match) fall back to Seqorder
      -- name so the choice is deterministic.
      SELECT
        "Sequencing_sample",
        "Experiment",
        "Sample_Name",
        "Population_or_Single_colony?"
      FROM (
        SELECT
          sq."Sequencing_sample"                 AS "Sequencing_sample",
          sq."Experiment"                        AS "Experiment",
          sq."Sample_Name"                       AS "Sample_Name",
          sq."Population_or_Single_colony?"      AS "Population_or_Single_colony?",
          ROW_NUMBER() OVER (
            PARTITION BY sq."Sequencing_sample"
            ORDER BY
              CASE WHEN so."Type" LIKE 'WGS%' THEN 0 ELSE 1 END,
              sq."Seqorder"
          ) AS rn
        FROM Seq_samples sq
        LEFT JOIN Seq_orders so
          ON so."Poplar_Seqorder_Name" = sq."Seqorder" AND so.deleted = 0
        WHERE sq.deleted = 0
      )
      WHERE rn = 1
    ) ss
      ON ss."Sequencing_sample" = ms.seq_sample
    LEFT JOIN Samples s
      ON s."Name" = ss."Sample_Name" AND s.deleted = 0
    LEFT JOIN Experiments e
      ON e."Name" = COALESCE(ms.experiment, ss."Experiment") AND e.deleted = 0
  `;
}

export const MUTATIONS_SQL = `
  SELECT
    "Seq_sample"          AS seq_sample,
    "Experiment"          AS experiment,
    "Breseq_registry_ID"  AS breseq_registry_id,
    "type"              AS type,
    "snp_type"          AS snp_type,
    "mutation_category" AS mutation_category,
    "gene_name"         AS gene_name,
    "gene_name_curated" AS gene_name_curated,
    "ncbi_gene_name"    AS ncbi_gene_name,
    "neidle_gene_name"  AS neidle_gene_name,
    "gene_product"      AS gene_product,
    "locus_tag"         AS locus_tag,
    "position"          AS position,
    "ref_seq"           AS ref_seq,
    "new_seq"           AS new_seq,
    "aa_ref_seq"        AS aa_ref_seq,
    "aa_position"       AS aa_position,
    "aa_new_seq"        AS aa_new_seq,
    "frequency"         AS frequency,
    "size"              AS size,
    "seq_id"            AS seq_id,
    "position_start"    AS position_start,
    "position_end"      AS position_end,
    "ncbi_seq_id"         AS ncbi_seq_id,
    "ncbi_position"       AS ncbi_position,
    "ncbi_position_start" AS ncbi_position_start,
    "ncbi_position_end"   AS ncbi_position_end,
    "neidle_seq_id"         AS neidle_seq_id,
    "neidle_position"       AS neidle_position,
    "neidle_position_start" AS neidle_position_start,
    "neidle_position_end"   AS neidle_position_end,
    "gene_strand"       AS gene_strand,
    "gene_position"     AS gene_position,
    "codon_ref_seq"     AS codon_ref_seq,
    "codon_new_seq"     AS codon_new_seq,
    "codon_number"      AS codon_number,
    "repeat_seq"        AS repeat_seq,
    "repeat_ref_copies" AS repeat_ref_copies,
    "repeat_new_copies" AS repeat_new_copies,
    "genes_inactivated" AS genes_inactivated,
    "genes_overlapping" AS genes_overlapping,
    "genes_promoter"    AS genes_promoter
  FROM Mutations m
  WHERE deleted = 0
`;

// gh issue #19 A1: EVERY breseq run a seq sample has mutation calls in, NOT
// scoped to the selected registry (the sample list must not depend on which
// run you are viewing). Optionally experiment-scoped like the rest of the
// payload so the runs match the loaded experiment.
export function buildSampleRegistriesSql(experiment: boolean): string {
  return `
    SELECT
      m."Seq_sample"          AS seq_sample,
      m."Breseq_registry_ID"  AS breseq_registry_id,
      COUNT(*)                AS n
    FROM Mutations m
    WHERE m.deleted = 0
      AND m."Breseq_registry_ID" IS NOT NULL
      AND m."Breseq_registry_ID" != ''
      ${experiment ? `AND (${EXPERIMENT_SCOPE_SQL})` : ''}
    GROUP BY m."Seq_sample", m."Breseq_registry_ID"
  `;
}

// gh issue #19 A2: reference genome per breseq run, straight from the
// registry table (raw strings like 'ADP1_Neidle_CDM.gbk').
export const REGISTRY_REFERENCES_SQL = `
  SELECT
    r."ID"        AS id,
    r."reference" AS reference
  FROM Breseq_registry r
  WHERE r.deleted = 0
    AND r."ID" IS NOT NULL
    AND r."ID" != ''
`;

export const EXPERIMENT_SCOPE_SQL = `
  (m."Experiment" IS NOT NULL AND m."Experiment" != '' AND m."Experiment" = ?)
  OR (
    (m."Experiment" IS NULL OR m."Experiment" = '')
    AND EXISTS (
      SELECT 1
      FROM Seq_samples ss_scope
      WHERE ss_scope."Sequencing_sample" = m."Seq_sample"
        AND ss_scope.deleted = 0
        AND ss_scope."Experiment" = ?
    )
  )
`;

export function buildAllExperimentsSql(hasBarcodeTable: boolean): string {
  // The experiment picker must describe the sample universe, not orphaned
  // mutation rows. Trimmed publication snapshots retain historical Mutations
  // rows for transfers whose Seq_samples were removed, so selecting directly
  // from Mutations makes TFMN2/TFMN3/TFMN4 appear in a TFMN1-only snapshot.
  return `
    SELECT DISTINCT name
    FROM (
      SELECT ss."Experiment" AS name
      FROM Seq_samples ss
      WHERE ss.deleted = 0
        AND ss."Experiment" IS NOT NULL
        AND ss."Experiment" != ''
      ${hasBarcodeTable ? `
      UNION
      SELECT ss."Experiment" AS name
      FROM verAB_barcodes v
      JOIN Seq_samples ss
        ON ss."Sequencing_sample" = v."Seqsample" AND ss.deleted = 0
      WHERE v.deleted = 0
        AND COALESCE(v."Count", 0) > 0
        AND ss."Experiment" IS NOT NULL
        AND ss."Experiment" != ''` : ''}
    ) experiments
    ORDER BY name
  `;
}

// Registry breakdown for the (optionally experiment-filtered) Mutations subset,
// joined with Breseq_registry so the UI can show meaningful params alongside
// the opaque ID. Ordered by row count desc so the modal registry is index 0.
export const REGISTRY_COUNTS_SQL = `
  SELECT
    m."Breseq_registry_ID"             AS id,
    COUNT(*)                           AS count,
    r."polymorphism_frequency_cutoff"  AS polymorphism_frequency_cutoff,
    r."limit_fold_coverage"            AS limit_fold_coverage,
    r."reference"                      AS reference
  FROM Mutations m
  LEFT JOIN Breseq_registry r
    ON r."ID" = m."Breseq_registry_ID" AND r.deleted = 0
  WHERE m.deleted = 0
    AND m."Breseq_registry_ID" IS NOT NULL
    AND m."Breseq_registry_ID" != ''
`;

// OD measurements tracked against each seq sample's parent sample. The
// numeric series isn't in the mirror — the Data column carries a filename or
// short reference. We still want to surface which samples have OD data
// captured upstream and where to look for the file.
//
// NOTE: This is the FALLBACK. The real numeric growth curves now live in the
// Robotic_OD table (see ROBOTIC_OD_SQL below) and are preferred whenever a
// matching curve exists. od_sources is only attached to samples that have no
// numeric curve, so researchers still see where to find the raw file.
export const OD_MEASUREMENTS_SQL = `
  SELECT DISTINCT
    ss."Sequencing_sample" AS seq_sample,
    m."Type"               AS od_type,
    m."Data"               AS od_source
  FROM Seq_samples ss
  JOIN Measurements m
    ON m."Sample_ID" = ss."Sample_Name"
   AND m.deleted = 0
   AND m."Type" IN ('OD_series_robot', 'OD_series_flask')
   AND m."Data" IS NOT NULL
   AND m."Data" != ''
  WHERE ss.deleted = 0
    AND ss."Sequencing_sample" IN (
      SELECT DISTINCT "Seq_sample" FROM Mutations WHERE deleted = 0
    )
`;

// Real robotic OD growth curves. Each row is one OD reading of one ALE culture
// at one timepoint. A growth curve = all readings sharing (sample_name,
// transfer), ordered in time. sample_name is the ALE LINEAGE (e.g.
// "TFMN1.fba.1"); explorer seq_sample IDs are "<lineage>.T<transfer>.<sel>",
// so we join a curve to a seq sample by (lineage, transfer). Every selection
// (P / S1 / L1 …) of the same transfer shares the same population-plate curve.
//
//   reading: 'contam' (pre-inoculation contamination check), then 'T0'..'T24'
//            or bare '0'..'12'. We turn this into an ordinal index for the
//            x-axis when the numeric timepoint (hours) is missing.
//   timepoint: hours since inoculation (FLOAT, preferred x-axis when present).
//   od: optical density.
//
// We pull only the sample-bearing rows (sample_name set, Blank not a blank
// well, od present) and let the route group them into per-curve series.
export const ROBOTIC_OD_SQL = `
  SELECT
    "sample_name" AS sample_name,
    "transfer"    AS transfer,
    "reading"     AS reading,
    "od"          AS od,
    "timepoint"   AS timepoint,
    "datetime"    AS datetime
  FROM Robotic_OD
  WHERE deleted = 0
    AND "sample_name" IS NOT NULL
    AND "sample_name" != ''
    AND "od" IS NOT NULL
    AND ("Blank" IS NULL OR "Blank" = 0)
`;

// dgoA-star and verC copy numbers per sequenced sample. Seqsample maps DIRECTLY
// onto the explorer's seq_sample IDs (verified: 100% overlap with Mutations).
// Region_CN is the estimated copy number of the amplified region. We emit one
// comparative row per region so the Comparative view can show copy number
// alongside SNP frequencies.
export const COPY_NUMBERS_SQL = `
  SELECT
    "Seqsample"   AS seq_sample,
    "Region_name" AS region_name,
    "Region_CN"   AS region_cn
  FROM Copy_numbers
  WHERE deleted = 0
    AND "Region_CN" IS NOT NULL
`;
