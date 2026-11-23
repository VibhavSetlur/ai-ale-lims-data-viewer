-- ops/proposed-indexes-phase26.sql — Phase 2.6 (E26 §1/§3, P4)
-- PROPOSED INDEXES ONLY. The development mirror data/lims_indexed.db is READ-ONLY
-- and was NOT modified; these statements are text proposals for ops to review and
-- apply (if at all) against the real LIMS database. Do not run them against the
-- viewer mirror.
--
-- Evidence (tmp/phase26/explain.txt, EXPLAIN QUERY PLAN run read-only against
-- data/lims_indexed.db on 2026-11-23): the viewer payload routes full-scan
-- Seq_samples (7,278 rows, NO index — every (Sequencing_sample, deleted) lookup
-- builds an automatic index per query), Seq_orders (101, none on
-- Poplar_Seqorder_Name), Samples (2,188, none on Name), Experiments (70, none on
-- Name), verAB_barcodes (75,624, only ix_vab_deleted(deleted) — the barcode UNION
-- scans the whole table), and dgoA_lib_variants (9,620, NO index at all).
-- Mutations itself has ix_mut_seqsample(Seq_sample,deleted) +
-- ix_mut_exp_reg(Experiment,Breseq_registry_ID,deleted); the default unfiltered
-- pull is an unavoidable full scan of 360,437 rows (6.5–7.5 s dominant cost).
--
-- Expected effect: removes per-query automatic-index builds and the verAB/dgoA
-- full scans in the samples mega-query (buildSamplesSql). The default
-- /api/mutations full scan is NOT expected to improve much — the 29-column
-- projection makes every row expensive; that cost is now amortized by the
-- payload cache (P0–P2), not by indexes.
--
-- Naming follows the existing ix_* convention. IF NOT EXISTS keeps the script
-- idempotent; run inside a transaction on the real DB.

BEGIN;

CREATE INDEX IF NOT EXISTS ix_seq_samples_seqsample_deleted
  ON Seq_samples("Sequencing_sample", deleted);

CREATE INDEX IF NOT EXISTS ix_seq_samples_experiment_deleted
  ON Seq_samples("Experiment", deleted);

CREATE INDEX IF NOT EXISTS ix_seq_orders_poplar_name_deleted
  ON Seq_orders("Poplar_Seqorder_Name", deleted);

CREATE INDEX IF NOT EXISTS ix_samples_name_deleted
  ON Samples("Name", deleted);

CREATE INDEX IF NOT EXISTS ix_experiments_name_deleted
  ON Experiments("Name", deleted);

CREATE INDEX IF NOT EXISTS ix_verab_barcodes_seqsample_deleted
  ON verAB_barcodes("Seqsample", deleted);

CREATE INDEX IF NOT EXISTS ix_dgoa_lib_variants_seqsample_deleted
  ON dgoA_lib_variants("Seqsample", deleted);

COMMIT;

-- OPTIONAL (lineage-restricted Robotic_OD pull, E26 §1 note): restricting
-- ROBOTIC_OD_SQL server-side to the selected sample lineages is byte-identical in
-- output because the JS aggregation only keeps curves whose (lineage, transfer)
-- key matches a selected sample. It was NOT applied in P4; it is a route-code
-- change gated on a parity hash, kept here as a note for ops/review only.
