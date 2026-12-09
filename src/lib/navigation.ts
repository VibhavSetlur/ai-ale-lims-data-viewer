import type { LucideIcon } from 'lucide-react';
import {
  BookOpen, Database, Dna, FlaskConical, Grid3X3, Microscope,
  Sparkles, Table2, TrendingUp,
} from 'lucide-react';

// Header shows the short title (with the full name on hover); the document
// <title> keeps the full string. The long "A : B" form was truncating and hard
// to scan in the top bar (reviewer feedback).
export const PROJECT_TITLE_SHORT = 'AI-ALE Project Homepage';
export const PROJECT_SUBTITLE = 'AI Driven Evolutionary Engineering of Acinetobacter baylyi ADP1';
export const PROJECT_TITLE = `${PROJECT_TITLE_SHORT} : ${PROJECT_SUBTITLE}`;

export type MutationTab = 'samples' | 'compare' | 'growth' | 'libraryVariants' | 'dgoaAlleles' | 'copynumber';
export type ActiveView =
  | 'projectOverview' | 'projectTeam' | 'publishedDatasets' | 'tables'
  | 'viewer:samples' | 'viewer:compare' | 'viewer:growth' | 'viewer:verAB'
  | 'viewer:dgoA' | 'viewer:copyNumber' | 'plateDesign';

export interface NavigationItem {
  id: string;
  label: string;
  icon: LucideIcon;
  view: ActiveView;
  tab?: MutationTab;
  /** One-line description shown in the icon-rail tooltip. */
  description?: string;
}

export interface NavigationSection {
  label: string;
  items: NavigationItem[];
}

const knownViews = new Set<ActiveView>([
  'projectOverview', 'projectTeam', 'publishedDatasets', 'tables',
  'viewer:samples', 'viewer:compare', 'viewer:growth', 'viewer:verAB',
  'viewer:dgoA', 'viewer:copyNumber', 'plateDesign',
]);

/** Migrate legacy persisted values and fail closed to the project landing page. */
export function migrateActiveView(value: string | null): ActiveView {
  if (value === 'mutations') return 'viewer:samples';
  if (value === 'tables' || value === 'plateDesign') return value;
  return knownViews.has(value as ActiveView) ? value as ActiveView : 'projectOverview';
}

/** Restore the old plate tab only when no top-level destination was persisted. */
export function restoreActiveView(value: string | null, legacyTab: string | null): ActiveView {
  if (value === null && legacyTab === 'plateDesign') return 'plateDesign';
  return migrateActiveView(value);
}

/** Source table required by each data-dependent assay viewer. */
export const ASSAY_TABLE_BY_VIEW: Partial<Record<ActiveView, string>> = {
  'viewer:verAB': 'verAB_barcodes',
  'viewer:dgoA': 'dgoA_lib_variants',
};

/**
 * Remove destinations whose source table is absent from the active snapshot.
 * A null inventory means the profile is still unknown; fail closed so trim data
 * never exposes an assay viewer that would only render an empty page.
 */
export function navigationSectionsForTables(
  sections: NavigationSection[],
  tables: readonly string[] | null,
): NavigationSection[] {
  const available = new Set(tables ?? []);
  return sections
    .map(section => ({
      ...section,
      items: section.items.filter(item => {
        const required = ASSAY_TABLE_BY_VIEW[item.view];
        return required ? available.has(required) : true;
      }),
    }))
    .filter(section => section.items.length > 0);
}

/** Canonical navigation model shared by expanded and collapsed sidebar views. */
export const navigationSections: NavigationSection[] = [
  {
    label: 'Project Information',
    items: [
      { id: 'projectOverview', label: 'Project Overview', icon: BookOpen, view: 'projectOverview', description: 'What the project is and where its data lives' },
      { id: 'projectTeam', label: 'Project Team', icon: Microscope, view: 'projectTeam', description: 'People and roles on the AI-ALE team' },
      { id: 'publishedDatasets', label: 'Published Datasets', icon: Database, view: 'publishedDatasets', description: 'Publications and released datasets' },
    ],
  },
  {
    label: 'Project Databases',
    items: [{ id: 'tables', label: 'Database Tables', icon: Table2, view: 'tables', description: 'Browse raw LIMS database tables (full view)' }],
  },
  {
    label: 'Project Viewers',
    items: [
      { id: 'viewer:samples', label: 'Sample Selection', icon: FlaskConical, view: 'viewer:samples', tab: 'samples', description: 'Pick an experiment and select sequencing samples' },
      { id: 'viewer:compare', label: 'Mutations / Comparative Mutations', icon: Dna, view: 'viewer:compare', tab: 'compare', description: 'Compare mutation calls across selected samples' },
      { id: 'viewer:growth', label: 'Growth Curves', icon: TrendingUp, view: 'viewer:growth', tab: 'growth', description: 'Growth curves (robotic OD) per selected sample' },
      { id: 'viewer:verAB', label: 'verAB Variants', icon: Sparkles, view: 'viewer:verAB', tab: 'libraryVariants', description: 'verA/verB barcode variant composition' },
      { id: 'viewer:dgoA', label: 'dgoA Alleles', icon: Dna, view: 'viewer:dgoA', tab: 'dgoaAlleles', description: 'dgoA allele abundances and alignments' },
      { id: 'viewer:copyNumber', label: 'Copy Numbers', icon: Dna, view: 'viewer:copyNumber', tab: 'copynumber', description: 'Plasmid copy numbers per sample' },
      { id: 'plateDesign', label: 'Plate Design', icon: Grid3X3, view: 'plateDesign', description: 'Design assay plates and assign conditions' },
    ],
  },
];
