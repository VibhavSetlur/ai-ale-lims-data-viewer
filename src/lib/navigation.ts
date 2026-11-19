import type { LucideIcon } from 'lucide-react';
import {
  BookOpen, Database, Dna, FlaskConical, Grid3X3, Microscope,
  Sparkles, Table2, TrendingUp,
} from 'lucide-react';

export const PROJECT_TITLE = 'AI-ALE Project Homepage : AI Driven Evolutionary Engineering of Acinetobacter baylyi ADP1';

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

/** Canonical navigation model shared by expanded and collapsed sidebar views. */
export const navigationSections: NavigationSection[] = [
  {
    label: 'Project Information',
    items: [
      { id: 'projectOverview', label: 'Project Overview', icon: BookOpen, view: 'projectOverview' },
      { id: 'projectTeam', label: 'Project Team', icon: Microscope, view: 'projectTeam' },
      { id: 'publishedDatasets', label: 'Published Datasets', icon: Database, view: 'publishedDatasets' },
    ],
  },
  {
    label: 'Project Databases',
    items: [{ id: 'tables', label: 'Database Tables', icon: Table2, view: 'tables' }],
  },
  {
    label: 'Project Viewers',
    items: [
      { id: 'viewer:samples', label: 'Sample Selection', icon: FlaskConical, view: 'viewer:samples', tab: 'samples' },
      { id: 'viewer:compare', label: 'Mutations / Comparative Mutations', icon: Dna, view: 'viewer:compare', tab: 'compare' },
      { id: 'viewer:growth', label: 'Growth Curves', icon: TrendingUp, view: 'viewer:growth', tab: 'growth' },
      { id: 'viewer:verAB', label: 'verAB Variants', icon: Sparkles, view: 'viewer:verAB', tab: 'libraryVariants' },
      { id: 'viewer:dgoA', label: 'dgoA Alleles', icon: Dna, view: 'viewer:dgoA', tab: 'dgoaAlleles' },
      { id: 'viewer:copyNumber', label: 'Copy Numbers', icon: Dna, view: 'viewer:copyNumber', tab: 'copynumber' },
      { id: 'plateDesign', label: 'Plate Design', icon: Grid3X3, view: 'plateDesign' },
    ],
  },
];
