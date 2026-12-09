/**
 * Published-dataset metadata and artifact loading.
 *
 * Datasets are plain files under `public/data/project_information/<dataset>/`:
 * a manifest describing the supplementary tables, one CSV per table, and a
 * `paper.json` with citation metadata. Nothing here touches SQL, so the same
 * code path works in dynamic mode and in the static export (where `public/` is
 * served from the deploy base path).
 */
import { parseCsv } from './csv';

/** Deploy prefix so the same build works under /annotation/projects/aiale/. */
const BASE_PATH = process.env.NEXT_PUBLIC_BASE_PATH || '';

const PROJECT_INFORMATION_DIR = `${BASE_PATH}/data/project_information`;

export const NARRATIVE_URL = 'https://narrative.kbase.us/narrative/275692#';

export interface DatasetTableMeta {
  /** Short id used for tabs and deep links, e.g. "s1". */
  id: string;
  /** Display label, e.g. "Table S1 · A. baylyi strains". */
  label: string;
  caption?: string;
  /** Source page range in the supporting information, e.g. "8-14". */
  pages?: string;
  /** CSV path relative to the dataset directory. */
  file: string;
  columns?: string[];
  rows?: number;
}

export interface DatasetWgsMeta {
  label?: string;
  file: string;
  columns?: string[];
  rows?: number;
  narrativeUrl?: string;
}

export interface DatasetManifest {
  datasetId: string;
  title?: string;
  sourceDocument?: string;
  generatedFrom?: string;
  tables: DatasetTableMeta[];
  wgs?: DatasetWgsMeta;
}

export interface DatasetPaper {
  title?: string;
  authors?: string[];
  affiliations?: string[];
  journal?: string | null;
  abstract?: string;
  keywords?: string[];
  doi?: string | null;
  status?: string;
  citationPlaceholder?: string;
}

export interface DatasetDefinition {
  /** Directory name under public/data/project_information/. */
  slug: string;
  /** Short name used on the card and in the breadcrumb. */
  name: string;
  /** One-line description of what the dataset covers. */
  summary: string;
  /** Tag shown on the card, e.g. "In review". */
  status: string;
  /** Supporting-information PDF, relative to the dataset directory. */
  supportingInformation?: string;
}

export const DATASETS: DatasetDefinition[] = [
  {
    slug: 'dgoa-2026',
    name: 'dgoA gene dosage',
    summary:
      'Adaptive laboratory evolution of Acinetobacter baylyi ADP1 on a phosphoenolpyruvate-limited substrate, '
      + 'with whole-genome sequencing of the evolved isolates and characterization of the dgoA alleles that bypass '
      + 'the DAHP synthase requirement.',
    status: 'In review',
    supportingInformation: 'Chanty_dgoA_SUPP.pdf',
  },
];

export function datasetDir(slug: string): string {
  return `${PROJECT_INFORMATION_DIR}/${slug}`;
}

/** Absolute (deploy-relative) URL for a file inside a dataset directory. */
export function datasetFileUrl(slug: string, file: string): string {
  return `${datasetDir(slug)}/${file.replace(/^\/+/, '')}`;
}

async function fetchJson<T>(url: string): Promise<T> {
  // `reload` bypasses any cached body. A cached 404 from a build that predates
  // the dataset files would otherwise keep the page stuck on "being prepared".
  const response = await fetch(url, { cache: 'reload' });
  if (!response.ok) throw new Error(`${url} → HTTP ${response.status}`);
  return (await response.json()) as T;
}

const manifestCache = new Map<string, Promise<DatasetManifest>>();
const paperCache = new Map<string, Promise<DatasetPaper>>();

export function loadManifest(slug: string): Promise<DatasetManifest> {
  let pending = manifestCache.get(slug);
  if (!pending) {
    pending = fetchJson<DatasetManifest>(`${datasetDir(slug)}/manifest.json`).catch(error => {
      manifestCache.delete(slug);
      throw error;
    });
    manifestCache.set(slug, pending);
  }
  return pending;
}

export function loadPaper(slug: string): Promise<DatasetPaper> {
  let pending = paperCache.get(slug);
  if (!pending) {
    pending = fetchJson<DatasetPaper>(`${datasetDir(slug)}/paper.json`).catch(error => {
      paperCache.delete(slug);
      throw error;
    });
    paperCache.set(slug, pending);
  }
  return pending;
}

const tableCache = new Map<string, Promise<{ header: string[]; rows: string[][] }>>();

/** Load and parse one table CSV. Results are cached per URL. */
export function loadTableCsv(slug: string, file: string): Promise<{ header: string[]; rows: string[][] }> {
  const url = datasetFileUrl(slug, file);
  let pending = tableCache.get(url);
  if (!pending) {
    pending = fetch(url, { cache: 'reload' })
      .then(response => {
        if (!response.ok) throw new Error(`${url} → HTTP ${response.status}`);
        return response.text();
      })
      .then(parseCsv)
      .catch(error => {
        tableCache.delete(url);
        throw error;
      });
    tableCache.set(url, pending);
  }
  return pending;
}

/** "Duscent-Maitland, Lian, Kuatsjah, … Neidle" for compact card display. */
export function shortAuthorList(authors: string[] | undefined, max = 3): string {
  if (!authors || authors.length === 0) return '';
  if (authors.length <= max + 1) return authors.join(', ');
  return `${authors.slice(0, max).join(', ')}, … ${authors[authors.length - 1]}`;
}

/** APA-ish citation; the volume/pages are placeholders until publication. */
export function citationLine(paper: DatasetPaper): string {
  if (paper.citationPlaceholder) return paper.citationPlaceholder;
  const authors = paper.authors?.length
    ? paper.authors.length > 6
      ? `${paper.authors.slice(0, 6).join(', ')}, et al.`
      : paper.authors.join(', ')
    : 'Author list pending';
  const year = 'in review';
  const title = paper.title ? `${paper.title}.` : 'Title pending.';
  const journal = paper.journal ?? 'Journal pending';
  return `${authors} (${year}). ${title} ${journal}.`;
}
