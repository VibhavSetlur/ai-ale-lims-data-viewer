'use client';

import React, { useState, useEffect, useMemo, useRef } from 'react';
import dynamic from 'next/dynamic';
import { fetchData, IS_STATIC, BASE_PATH } from '../lib/dataSource';
import { fetchDataMode } from '../lib/dataMode';
import { getDataMode, setDataMode, getApprovedUser, setApprovedUser, onDataModeChange, validateApproval, defaultDataMode, type DataMode } from '../lib/dataMode';
import { DEPLOYMENT_CHANNELS, type BuildInfo, type DeploymentChannel } from '../lib/buildInfo';
import { releaseNotes } from '../lib/releaseNotes';
import { PROJECT_TITLE, migrateActiveView, restoreActiveView, navigationSections, type ActiveView, type MutationTab } from '../lib/navigation';
import { APPROVED_USERS, detectKbaseUser, viewerModeFor, type KbaseIdentity } from '../lib/kbaseAuth';
import {
  Database, Search, Sun, Moon, Table2,
  Server, HardDrive, RefreshCw, AlertCircle,
  ChevronLeft, ChevronRight, X, Clock, GitBranch,
  BookOpen, ScrollText, Link, Check,
} from 'lucide-react';
import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
import HelpCenter from './HelpCenter';
import Tutorial, { type TourStep } from './Tutorial';
import type { GuideAction } from './GuideAssistant';
import { useModalDialog } from './viewers/useModalDialog';

function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

const ISSUES_NEW_URL = 'https://github.com/VibhavSetlur/ai-ale-lims-data-viewer/issues/new/choose';

interface TableInfo {
  name: string;
  rowCount: number;
}

// Legacy / superseded tables. These are older mirrors that are strict subsets of
// (or have been replaced by) a canonical table, and are a common source of
// "I picked the wrong table and the data looked off" confusion. We keep them
// reachable but push them to the bottom of the list and tag them so the
// canonical table is the obvious choice.
//   Seqsamples   -> superseded by Seq_samples (strict subset, missing newer orders)
//   Seqorders    -> superseded by Seq_orders
//   dgoA_alleles_old -> superseded by dgoA_alleles_new
const LEGACY_TABLES = new Set<string>(['Seqsamples', 'Seqorders', 'dgoA_alleles_old']);
const isLegacyTable = (name: string) => LEGACY_TABLES.has(name);

interface DashboardProps {
  initialTables: string[];
  buildInfo: BuildInfo;
}

type DbType = 'sqlite' | 'mysql';

const ACTIVE_TABLE_KEY = 'lims:activeTable';
const SIDEBAR_COLLAPSED_KEY = 'lims:sidebarCollapsed';
const ACTIVE_VIEW_KEY = 'lims:activeView';

const MutationExplorer = dynamic(() => import('./MutationExplorer'), { ssr: false, loading: () => <div className="p-4 text-sm text-[var(--text-soft)]">Loading Mutation Explorer…</div> });
const ProjectOverview = dynamic(() => import('./projectInfo/ProjectOverview'), { ssr: false });
const ProjectTeam = dynamic(() => import('./projectInfo/ProjectTeam'), { ssr: false });
const PublishedDatasets = dynamic(() => import('./projectInfo/PublishedDatasets'), { ssr: false });
const PlateDesignWorkspace = dynamic(() => import('./PlateDesignWorkspace'), { ssr: false, loading: () => <div className="p-4 text-sm text-[var(--text-soft)]">Loading Plate Design…</div> });
const GuideAssistant = !IS_STATIC ? dynamic(() => import('./GuideAssistant'), { ssr: false }) : null;
const DataTable = dynamic(() => import('./DataTable'), { ssr: false, loading: () => <div className="p-4 text-sm text-[var(--text-soft)]">Loading table browser…</div> });

interface MirrorInfo {
  driver: 'sqlite' | 'mysql';
  path?: string;
  snapshot_at?: string;
  mtime?: string;
  table_counts: Record<string, number>;
}

interface ManifestInfo {
  generatedAt?: string;
  source?: string;
  snapshot?: {
    path?: string;
    at?: string;
    sha256?: string;
    bytes?: number;
    tableCounts?: Record<string, number>;
  };
  files?: Record<string, { file?: string; gz?: string; bytes?: number; gzBytes?: number; hash?: string }>;
}

function formatSnapshot(iso?: string): string {
  if (!iso) return '—';
  // Render YYYY-MM-DD HH:MM (UTC-agnostic — just show what's in the string).
  const cleaned = iso.replace('T', ' ').replace(/\.\d+$/, '').replace(/Z$/, '');
  return cleaned.length >= 16 ? cleaned.slice(0, 16) : cleaned;
}

function formatCount(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1) + 'M';
  if (n >= 1_000) return (n / 1_000).toFixed(n >= 10_000 ? 0 : 1) + 'k';
  return n.toLocaleString();
}

export default function Dashboard({ initialTables, buildInfo }: DashboardProps) {
  const [activeTable, setActiveTable] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState('');
  const [dark, setDark] = useState(false);
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Initial browser theme hydration.
    setMounted(true);
    setDark(document.documentElement.classList.contains('dark'));
  }, []);
  const [tables, setTables] = useState<TableInfo[]>(
    initialTables.map(name => ({ name, rowCount: 0 }))
  );
  const [tablesLoading, setTablesLoading] = useState(false);
  const [dbType, setDbType] = useState<DbType>('sqlite');
  const [dbConnected, setDbConnected] = useState(true);
  const [dbPath, setDbPath] = useState<string>('');
  const [showDbSwitcher, setShowDbSwitcher] = useState(false);
  const dbSwitcherRef = useRef<HTMLDivElement>(null);
  const [mysqlHost, setMysqlHost] = useState('localhost');
  const [mysqlPort, setMysqlPort] = useState('3306');
  const [mysqlUser, setMysqlUser] = useState('root');
  const [mysqlPassword, setMysqlPassword] = useState('');
  const [mysqlDatabase, setMysqlDatabase] = useState('lims');
  const [, setSwitching] = useState(false);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  // Public-default (m0157): open the curated sample viewer unless Full view is already approved; full mode in server mode opens database tables.
  const [activeView, setActiveView] = useState<ActiveView>(getDataMode() === 'trim' ? 'viewer:samples' : 'tables');
  const [mutationTab, setMutationTab] = useState<MutationTab>('samples');
  const [mutationExplorerEpoch, setMutationExplorerEpoch] = useState(0);
  // Manual full-view data mode (E34/m0139): 'full' = live /api routes, 'trim' =
  // the prebaked public snapshot. React state mirrors localStorage so every open
  // tab syncs via onDataModeChange (storage + custom event); dataModeEpoch mirrors
  // mutationExplorerEpoch so viewers refetch through the mapped URLs on a switch.
  const [dataMode, setDataModeState] = useState<DataMode>(() => defaultDataMode());
  const [dataModeEpoch, setDataModeEpoch] = useState(0);
  const [approvedUser, setApprovedUserState] = useState<string | null>(null);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Hydrates the persisted mode after mount (SSR-safe init above).
    setDataModeState(getDataMode());
    setApprovedUserState(getApprovedUser());
    const unsubscribe = onDataModeChange(() => {
      setDataModeState(getDataMode());
      setApprovedUserState(getApprovedUser());
      setDataModeEpoch(epoch => epoch + 1);
    });
    return unsubscribe;
  }, []);
  const [mirrorInfo, setMirrorInfo] = useState<MirrorInfo | null>(null);
  const [showMirror, setShowMirror] = useState(false);
  const mirrorRef = useRef<HTMLDivElement>(null);
  const [showVersionInfo, setShowVersionInfo] = useState(false);
  const versionRef = useRef<HTMLDivElement>(null);
  const [showChangesPanel, setShowChangesPanel] = useState(false);
  const changesRef = useRef<HTMLDivElement>(null);
  const [manifestInfo, setManifestInfo] = useState<ManifestInfo | null>(null);
  const [manifestError, setManifestError] = useState(false);
  // KBase identity (client-side, fail-closed): header badge + viewer mode only in
  // this increment — no tab or feature is gated or removed. Mode lives in React
  // state only; persistence (additive lims:ui:viewerMode) is deferred until the
  // key-enum probe stays all-true. The probe targets kbase.us, not our API, so it
  // also runs in IS_STATIC (the KIND deployment); on non-KBase origins CORS fails
  // -> null -> public badge, no breakage.
  const [kbaseIdentity, setKbaseIdentity] = useState<KbaseIdentity | null>(null);
  useEffect(() => {
    let cancelled = false;
    detectKbaseUser().then(id => {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- Async identity probe result.
      if (!cancelled) setKbaseIdentity(id);
    });
    return () => { cancelled = true; };
  }, []);
  const viewerMode = viewerModeFor(kbaseIdentity, APPROVED_USERS);
  const channelInfo = DEPLOYMENT_CHANNELS[buildInfo.channel];
  const displayChannel = channelInfo.label;
  const manifestUrl = useMemo(() => `${BASE_PATH}/data/manifest.json`, []);

  // Help system: Guide (how-do-I + prompt builder), full Help center, and the
  // Changelog. All live at the Dashboard level so they can navigate across both
  // workspaces and report provenance consistently.
  const [showHelp, setShowHelp] = useState(false);
  const [showGuide, setShowGuide] = useState(false);
  const [showTour, setShowTour] = useState(false);
  const [linkCopied, setLinkCopied] = useState(false);
  // Guide actions converge on the same canonical destination state as the sidebar.
  const navigate = (a: GuideAction) => {
    if (a.view) setActiveView(migrateActiveView(a.view));
    if (a.tab) {
      const destination = navigationSections.flatMap(section => section.items).find(item => item.tab === a.tab);
      if (destination) setActiveView(destination.view);
    }
  };

  // Guided tour launched from the Help & Learning panel. Steps spotlight live
  // data-tour anchors; when a target is not on screen (collapsed sidebar, empty
  // selection) Tutorial falls back to a centered card, so the tour never dead-ends.
  const tourSteps: TourStep[] = useMemo(() => [
    {
      title: 'Welcome to the AI-ALE LIMS viewer',
      body: 'This short tour spotlights the real controls — each step highlights a live element you can click, then press Next. Press Esc at any time to exit.',
      tryIt: 'Press Next, or click anywhere dimmed to explore the app freely and resume later.',
    },
    {
      target: 'nav-mutations',
      before: () => setActiveView('viewer:samples'),
      title: 'Project Viewers in the sidebar',
      body: 'The left sidebar switches workspaces: Sample Selection, Comparative View, Growth Curves, verAB Variants, dgoA Alleles, Copy Numbers, and Plate Design.',
      look: 'The active view is highlighted with a clay accent bar.',
    },
    {
      target: 'experiment-controls',
      title: 'Pick an experiment, then filter',
      body: 'In Sample Selection, choose an experiment and narrow with the metadata chips, then tick the samples you want — every other view acts on exactly that selection.',
      tryIt: 'Tick one sample checkbox in the table.',
    },
    {
      target: 'stats-strip',
      title: 'The stats strip',
      body: 'A quiet strip under the tabs summarizes the current selection — samples, mutations, coverage. Counts are always labeled (for example "12 of 246 samples").',
    },
    {
      target: 'compare-controls',
      before: () => setActiveView('viewer:compare'),
      title: 'Compare mutations',
      body: 'Comparative View lines your selected samples up as columns of one heatmap. Frequency cells use a fixed 0–100% scale; copy-number rows use their own per-row min/max.',
      tryIt: 'Hover a heatmap cell to read its exact value.',
    },
    {
      target: 'help-guide',
      title: 'Help & Learning',
      body: 'One sidebar entry opens everything help-related: searchable docs, the how-do-I Guide, this tour, the changelog, and the issue tracker. Press ? anywhere to reopen it.',
    },
  ], []);

  // Shareable link (H3, additive): current view + mutation tab + selected sample
  // ids encoded in the URL hash only. No storage key is added or changed; on load
  // the hash is applied once (see the restore effect below).
  const copyShareLink = async () => {
    const h = new URLSearchParams();
    h.set('v', activeView);
    if (activeView.startsWith('viewer:') && mutationTab) h.set('tab', mutationTab);
    try {
      const raw = localStorage.getItem('lims:mutation:selected');
      const arr = raw ? JSON.parse(raw) : null;
      if (Array.isArray(arr) && arr.length) h.set('sel', arr.join(','));
    } catch {}
    const hash = h.toString();
    try { history.replaceState(null, '', `#${hash}`); } catch {}
    try { await navigator.clipboard.writeText(`${window.location.origin}${window.location.pathname}#${hash}`); } catch {}
    setLinkCopied(true);
    window.setTimeout(() => setLinkCopied(false), 1600);
  };

  // "?" toggles Help & Learning from anywhere outside a text field.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '?' || e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      e.preventDefault();
      setShowHelp(s => !s);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // The persisted top-level destination is authoritative, including legacy views.
  // Only sessions without a top-level destination may restore the old plate tab.
  useEffect(() => {
    try {
      const c = localStorage.getItem(SIDEBAR_COLLAPSED_KEY);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- Restores browser-local sidebar state.
      if (c === '1') setCollapsed(true);
      const stored = localStorage.getItem(ACTIVE_VIEW_KEY);
      const oldTab = localStorage.getItem('lims:mutation:tab');
      const restored = restoreActiveView(stored, oldTab);
      if (oldTab === 'plateDesign') localStorage.setItem('lims:mutation:tab', 'samples');
      setActiveView(restored);
      // Share-link restore (H3, additive): a URL hash #v=...&tab=...&sel=... is
      // applied once on load and wins over stored state. It writes only existing
      // keys (lims:activeView persists via the effect below; lims:mutation:selected
      // keeps its established JSON-array format) — no new storage keys.
      const hp = new URLSearchParams(window.location.hash.replace(/^#/, ''));
      const hv = hp.get('v');
      if (hv) setActiveView(migrateActiveView(hv));
      const hsel = hp.get('sel');
      if (hsel) {
        const ids = hsel.split(',').map(s => s.trim()).filter(Boolean);
        if (ids.length) localStorage.setItem('lims:mutation:selected', JSON.stringify(ids));
      }
    } catch {}
  }, []);

  useEffect(() => {
    try { localStorage.setItem(ACTIVE_VIEW_KEY, activeView); } catch {}
  }, [activeView]);

  useEffect(() => {
    const item = navigationSections.flatMap(section => section.items).find(entry => entry.view === activeView);
    if (item?.tab) {
      setMutationTab(item.tab);
      try { localStorage.setItem('lims:mutation:tab', item.tab); } catch {}
      setMutationExplorerEpoch(epoch => epoch + 1);
    }
  }, [activeView]);

  // In trim mode the raw Database Tables section is hidden (server-only surface
  // with no prebaked equivalent). Static builds keep it: there both modes serve
  // the same prebaked data and the mode control is badge-only (E34).
  const visibleSections = useMemo(
    () => (IS_STATIC || dataMode !== 'trim')
      ? navigationSections
      : navigationSections.filter(section => section.label !== 'Project Databases'),
    [dataMode],
  );

  // Never strand the user on the hidden tables view when trim engages.
  useEffect(() => {
    if (!IS_STATIC && dataMode === 'trim' && activeView === 'tables') {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- Trim mode hides the raw table surface; leave it.
      setActiveView('projectOverview');
    }
  }, [dataMode, activeView]);

  // Persist sidebar state
  useEffect(() => {
    try { localStorage.setItem(SIDEBAR_COLLAPSED_KEY, collapsed ? '1' : '0'); } catch {}
  }, [collapsed]);

  // Restore previously selected table once tables arrive
  useEffect(() => {
    if (tables.length === 0) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- Clears an invalid table selection after its source changes.
      setActiveTable(''); return; }
    try {
      const saved = localStorage.getItem(ACTIVE_TABLE_KEY);
      if (saved && tables.some(t => t.name === saved)) {
        setActiveTable(saved);
        return;
      }
    } catch {}
    setActiveTable(prev => prev && tables.some(t => t.name === prev) ? prev : tables[0].name);
  }, [tables]);

  // Persist active table
  useEffect(() => {
    if (!activeTable) return;
    try { localStorage.setItem(ACTIVE_TABLE_KEY, activeTable); } catch {}
  }, [activeTable]);

  // Load tables + counts + db config
  const refreshTables = async () => {
    setTablesLoading(true);
    try {
      const [cfgRes, tblRes] = await Promise.all([
        fetchDataMode('/api/config'),
        fetchDataMode('/api/tables?withCounts=1'),
      ]);
      const cfg = await cfgRes.json();
      const tbl = await tblRes.json();
      setDbType(cfg.type);
      setDbConnected(!cfg.error && !tbl.error);
      if (cfg.mysqlHost) setMysqlHost(cfg.mysqlHost);
      if (cfg.mysqlPort) setMysqlPort(String(cfg.mysqlPort));
      if (cfg.mysqlDatabase) setMysqlDatabase(cfg.mysqlDatabase);
      if (cfg.sqlitePath) setDbPath(cfg.sqlitePath);
      if (Array.isArray(tbl.tables)) {
        setTables(tbl.tables as TableInfo[]);
      }
    } catch {
      setDbConnected(false);
    } finally {
      setTablesLoading(false);
    }
  };

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Refetches tables when the data profile changes.
    refreshTables();

  }, [dataModeEpoch]);

  const refreshMirror = async () => {
    try {
      const r = await fetchDataMode('/api/mirror-info');
      if (!r.ok) return;
      const j: MirrorInfo = await r.json();
      setMirrorInfo(j);
    } catch {}
  };
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Refetches mirror metadata when the profile changes.
    refreshMirror();
  }, [dbType, dataModeEpoch]);

  useEffect(() => {
    if (!showMirror) return;
    const handler = (e: MouseEvent) => {
      if (mirrorRef.current && !mirrorRef.current.contains(e.target as Node)) setShowMirror(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [showMirror]);

  useEffect(() => {
    if (!showVersionInfo) return;
    const handler = (e: MouseEvent) => {
      if (versionRef.current && !versionRef.current.contains(e.target as Node)) setShowVersionInfo(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [showVersionInfo]);

  useEffect(() => {
    if (!showChangesPanel) return;
    const handler = (e: MouseEvent) => {
      if (changesRef.current && !changesRef.current.contains(e.target as Node)) setShowChangesPanel(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [showChangesPanel]);

  // Snapshot popover + full-view approve dialog (E34/m0139 manual workaround).
  // Esc/focus contract rides useModalDialog; outside-click close mirrors the
  // mirror/version popovers above.
  const [showSnapshot, setShowSnapshot] = useState(false);
  const snapshotRef = useRef<HTMLDivElement>(null);
  const [showApprove, setShowApprove] = useState(false);
  const [approvePassword, setApprovePassword] = useState('');
  const [approveError, setApproveError] = useState<string | null>(null);
  const [healthInfo, setHealthInfo] = useState<{ driver?: string; bytes?: number } | null>(null);
  useModalDialog(showSnapshot, () => setShowSnapshot(false));
  useModalDialog(showApprove, () => setShowApprove(false));
  useEffect(() => {
    if (!showSnapshot) return;
    const handler = (e: MouseEvent) => {
      if (snapshotRef.current && !snapshotRef.current.contains(e.target as Node)) setShowSnapshot(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [showSnapshot]);
  // Dynamic-only: db driver + bytes for the snapshot popover, from /api/health.
  useEffect(() => {
    if (IS_STATIC) return;
    let cancelled = false;
    fetchDataMode('/api/health')
      .then(async r => (r.ok ? r.json() : null))
      .then(j => {
        if (!cancelled && j && j.db) setHealthInfo({ driver: j.db.driver, bytes: j.db.size_bytes });
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [dataModeEpoch]);

  const openApprove = () => {
    setApproveError(null);
    setShowSnapshot(false);
    setShowApprove(true);
  };
  const approve = () => {
    const result = validateApproval(approvePassword, APPROVED_USERS);
    if (!result.ok) {
      // The approved list is never revealed — the only failure signal is this line.
      setApproveError('Password not recognized.');
      return;
    }
    setApprovedUser(result.as);
    setDataMode('full'); // dispatches the mode event -> epoch bump -> refetch
    setShowApprove(false);
    setApprovePassword('');
    setApproveError(null);
  };

  useEffect(() => {
    // Small manifest; the snapshot control needs it in every build/mode to name
    // the prebaked dataset (the Changes panel is static-only but reuses it).
    let cancelled = false;
    fetch(manifestUrl)
      .then(async (res) => {
        if (!res.ok) throw new Error(`Manifest request failed: ${res.status}`);
        return res.json();
      })
      .then((json: ManifestInfo) => {
        if (!cancelled) {
          setManifestInfo(json);
          setManifestError(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setManifestError(true);
          setManifestInfo(null);
        }
      });
    return () => { cancelled = true; };
  }, [manifestUrl]);

  // Close db switcher on outside click
  useEffect(() => {
    if (!showDbSwitcher) return;
    const handler = (e: MouseEvent) => {
      if (dbSwitcherRef.current && !dbSwitcherRef.current.contains(e.target as Node)) {
        setShowDbSwitcher(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [showDbSwitcher]);

  const toggleTheme = () => {
    const next = !dark;
    setDark(next);
    document.documentElement.classList.toggle('dark', next);
    try { localStorage.setItem('theme', next ? 'dark' : 'light'); } catch {}
  };

  const switchDatabase = async (type: DbType) => {
    // The database switcher configures the private, full view's server
    // connection. Public mode is a fixed prebaked snapshot and must not be able
    // to repoint the server at the full DB.
    if (dataMode !== 'full') {
      setSwitchError('Switch to full view before changing the server database.');
      return;
    }
    setSwitching(true);
    setSwitchError(null);
    try {
      const body: Record<string, unknown> = { type };
      if (type === 'mysql') {
        body.mysqlHost = mysqlHost;
        body.mysqlPort = parseInt(mysqlPort, 10);
        body.mysqlUser = mysqlUser;
        body.mysqlPassword = mysqlPassword;
        body.mysqlDatabase = mysqlDatabase;
      }
      const res = await fetchDataMode('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (data.error) {
        setSwitchError(data.error);
        setDbConnected(false);
      } else {
        setDbType(data.type);
        setShowDbSwitcher(false);
        setDbConnected(true);
        await refreshTables();
      }
    } catch (e: unknown) {
      setSwitchError(e instanceof Error ? e.message : String(e));
      setDbConnected(false);
    } finally {
      setSwitching(false);
    }
  };

  const filteredTables = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const base = q ? tables.filter(t => t.name.toLowerCase().includes(q)) : tables;
    // Canonical tables first, legacy/superseded ones grouped at the bottom.
    return [...base].sort((a, b) => {
      const al = isLegacyTable(a.name) ? 1 : 0;
      const bl = isLegacyTable(b.name) ? 1 : 0;
      if (al !== bl) return al - bl;
      return 0;
    });
  }, [tables, searchQuery]);

  const totalRows = useMemo(() => tables.reduce((acc, t) => acc + (t.rowCount || 0), 0), [tables]);
  const manifestFiles = manifestInfo?.files ?? {};
  const dataVersion = mirrorInfo?.snapshot_at || mirrorInfo?.mtime;
  const publicSnapshot = manifestInfo?.snapshot;
  // The snapshot control must name the data the selected mode actually serves:
  // public mode reads the prebaked trimmed snapshot, full mode reads the live
  // full mirror. Showing the full mirror path/date while Public is selected was
  // misleading (gh issue user report: public/private snapshot switch).
  const showingPublic = !IS_STATIC && dataMode === 'trim';
  const activeDataset = IS_STATIC
    ? (manifestInfo?.source || 'prebaked static snapshot')
    : showingPublic
      ? (publicSnapshot?.path || manifestInfo?.source || 'prebaked public snapshot')
      : (mirrorInfo?.path || 'live LIMS mirror');
  const snapshotDate = showingPublic
    ? (publicSnapshot?.at || manifestInfo?.generatedAt)
    : (dataVersion || publicSnapshot?.at || manifestInfo?.generatedAt);

  return (
    <div className="flex flex-col h-full w-full">
      {/* Top header */}
      <header className="bg-[var(--surface)] border-b border-[var(--border)] px-4 py-2 flex items-center justify-between shrink-0 z-20" style={{ boxShadow: 'var(--shadow-sm)' }}>
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-7 h-7 rounded-md bg-[var(--accent-600)] flex items-center justify-center text-white font-bold text-[13px] tracking-tight" style={{ boxShadow: 'var(--shadow-sm)' }}>Æ</div>
            <div className="leading-none min-w-0">
              <h1 className="text-[13px] font-semibold text-[var(--text)] tracking-tight truncate max-w-[600px]" title={PROJECT_TITLE}>{PROJECT_TITLE}</h1>
            </div>
          </div>
              <div className="relative shrink-0" ref={versionRef}>
                <button
                  onClick={() => setShowVersionInfo(s => !s)}
                  className="lims-toolbtn"
                  data-on={showVersionInfo}
                  title={`${channelInfo.label} ${buildInfo.version}`}
                >
                  <span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-[var(--accent-700)]">{displayChannel}</span>
                  <span className="text-[11px] font-semibold text-[var(--text)] tabular-nums">v{buildInfo.version}</span>
                </button>
                {showVersionInfo && (
                  <div className="absolute left-0 top-full mt-1 w-[22rem] bg-[var(--surface)] rounded-lg border border-[var(--border)] z-50 p-3 text-[11.5px] text-[var(--text)] lims-popover">
                    <div className="flex items-start justify-between gap-3 mb-2">
                      <div>
                        <h3 className="text-xs font-semibold text-[var(--text)]">Viewer version</h3>
                        <p className="text-[10.5px] text-[var(--text-soft)] mt-0.5">Deployment branch and data snapshot are tracked separately.</p>
                      </div>
                      <span className="lims-id text-[11px] tabular-nums">v{buildInfo.version}</span>
                    </div>
                    <div className="grid grid-cols-[5.5rem_1fr] gap-x-2 gap-y-1 lims-id">
                      <span className="text-[var(--text-soft)]">Channel</span><span>{channelInfo.label}</span>
                      <span className="text-[var(--text-soft)]">Branch</span><span>{buildInfo.branch}</span>
                      <span className="text-[var(--text-soft)]">Commit</span><span>{buildInfo.commit.slice(0, 12)}</span>
                      <span className="text-[var(--text-soft)]">Mode</span><span>{buildInfo.mode}</span>
                      {buildInfo.basePath && <><span className="text-[var(--text-soft)]">Base path</span><span>{buildInfo.basePath}</span></>}
                      <span className="text-[var(--text-soft)]">Database</span><span>{channelInfo.database}</span>
                      <span className="text-[var(--text-soft)]">Barcodes</span><span>{channelInfo.barcodePolicy}</span>
                    </div>
                    <div className="mt-3 pt-2 border-t border-[var(--border)] space-y-1">
                      {(Object.keys(DEPLOYMENT_CHANNELS) as DeploymentChannel[]).map(channel => (
                        <div key={channel} className={cn('flex items-start gap-2 rounded px-1.5 py-1', channel === buildInfo.channel ? 'bg-[var(--accent-50)]' : '')}>
                          <GitBranch className="w-3.5 h-3.5 mt-0.5 text-[var(--text-faint)] shrink-0" />
                          <div className="min-w-0">
                            <div className="font-semibold text-[var(--text)]">{DEPLOYMENT_CHANNELS[channel].label}</div>
                            <div className="text-[10.5px] text-[var(--text-soft)] truncate">{DEPLOYMENT_CHANNELS[channel].branch} · {DEPLOYMENT_CHANNELS[channel].database}</div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
        </div>

        <div className="flex items-center gap-2 flex-shrink-0">
          {/* KBase identity badge — fail-closed; view state only, nothing is gated on it yet */}
          <span
            role="status"
            aria-live="polite"
            className="lims-toolbtn cursor-default"
            title={kbaseIdentity
              ? `KBase user ${kbaseIdentity.user} — ${viewerMode === 'full' ? 'on the approved list: full view' : 'not on the approved list: public view'}`
              : 'Not signed in to KBase — public view'}
          >
            {kbaseIdentity
              ? `Signed in as ${kbaseIdentity.user} · ${viewerMode === 'full' ? 'full view' : 'public view'}`
              : 'Public view'}
          </span>
          {/* Data mode chip + snapshot popover (E34/m0139 manual full-view workaround) */}
          <span
            role="status"
            className="lims-toolbtn cursor-default"
            data-mode={dataMode}
            title={dataMode === 'full' ? 'Full view — live LIMS database via /api/*' : 'Public view — prebaked snapshot (data/*.json)'}
          >
            {dataMode === 'full' ? 'Full' : 'Public'}
          </span>
          <div className="relative" ref={snapshotRef}>
            <button
              onClick={() => setShowSnapshot(s => !s)}
              className="lims-toolbtn"
              data-on={showSnapshot}
              aria-haspopup="dialog"
              aria-expanded={showSnapshot}
              title="Data snapshot and view mode"
            >
              <Clock className="w-3.5 h-3.5 text-[var(--text-faint)]" />
              <span className="text-[11px] font-medium text-[var(--text-soft)] tabular-nums">Snapshot {formatSnapshot(snapshotDate)}</span>
            </button>
            {showSnapshot && (
              <div role="dialog" aria-modal="true" aria-label="Data snapshot" className="absolute right-0 top-full mt-1 w-80 bg-[var(--surface)] rounded-lg border border-[var(--border)] z-50 p-3 text-[11.5px] text-[var(--text)] lims-popover">
                <h3 className="text-xs font-semibold text-[var(--text)] mb-2">Data snapshot</h3>
                <div className="space-y-1">
                  <div className="break-all"><span className="text-[var(--text-soft)]">Dataset:</span> <span className="lims-id">{activeDataset}</span></div>
                  <div><span className="text-[var(--text-soft)]">Snapshot:</span> <span className="lims-id tabular-nums">{formatSnapshot(snapshotDate)}</span></div>
                  {showingPublic ? (
                    <div className="break-all"><span className="text-[var(--text-soft)]">Prebaked:</span> <span className="lims-id">{typeof publicSnapshot?.bytes === 'number' ? `${(publicSnapshot.bytes / 1048576).toFixed(1)} MB` : '—'}{publicSnapshot?.sha256 ? ` · ${publicSnapshot.sha256.slice(0, 12)}` : ''}</span></div>
                  ) : !IS_STATIC && healthInfo && (
                    <div><span className="text-[var(--text-soft)]">Database:</span> <span className="lims-id">{healthInfo.driver}{typeof healthInfo.bytes === 'number' ? ` · ${(healthInfo.bytes / 1048576).toFixed(1)} MB` : ''}</span></div>
                  )}
                  <div><span className="text-[var(--text-soft)]">Mode:</span> <span className="font-semibold">{dataMode === 'full' ? 'Full' : 'Public'}</span></div>
                </div>
                <div className="mt-2 pt-2 border-t border-[var(--border)]">
                  <div className="lims-label mb-1">Full view</div>
                  {dataMode === 'full' ? (
                    <div className="space-y-1.5">
                      <p className="text-[11px] text-[var(--text-soft)]">Full view active — private dataset, this session only.</p>
                      <button type="button" className="lims-btn lims-btn-ghost w-full justify-center" onClick={() => { setDataMode('trim'); setShowSnapshot(false); }}>Switch to public view</button>
                    </div>
                  ) : approvedUser ? (
                    <div className="space-y-1.5">
                      <p className="text-[11px] text-[var(--text-soft)]">Public view active. Full view is unlocked for this session.</p>
                      <button type="button" className="lims-btn lims-btn-primary w-full justify-center" onClick={() => { setDataMode('full'); setShowSnapshot(false); }}>Resume full view</button>
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      <p className="text-[11px] text-[var(--text-soft)]">Public view active — prebaked snapshot. A password is required for full data.</p>
                      <button type="button" className="lims-btn lims-btn-primary w-full justify-center" onClick={openApprove}>Unlock full view…</button>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* System status cluster — quiet, right-aligned metadata */}
          <div className="hidden md:flex items-center gap-1.5 mr-1">
            <div className="relative" ref={dbSwitcherRef}>
              <button
                onClick={() => { if (dataMode === 'full') setShowDbSwitcher(!showDbSwitcher); }}
                disabled={dataMode !== 'full'}
                className="lims-toolbtn disabled:cursor-not-allowed disabled:opacity-50"
                title={dataMode !== 'full' ? 'Database connection is managed in full view' : (dbType === 'sqlite' ? dbPath : `${mysqlHost}:${mysqlPort}/${mysqlDatabase}`)}
              >
                {dbType === 'mysql'
                  ? <Server className={cn("w-3.5 h-3.5", dbConnected ? "text-[var(--accent-600)]" : "text-red-400")} />
                  : <HardDrive className={cn("w-3.5 h-3.5", dbConnected ? "text-[var(--accent-600)]" : "text-red-400")} />}
                <span className="text-[11px] font-medium text-[var(--text-soft)]">{dbType === 'mysql' ? 'MySQL' : 'SQLite'}</span>
                <span className={cn("w-1.5 h-1.5 rounded-full", dbConnected ? "bg-[var(--data-grow)]" : "bg-red-500")} />
              </button>

            {showDbSwitcher && (
              <div className="absolute right-0 top-full mt-1 w-96 bg-[var(--surface)] rounded-lg border border-[var(--border)] z-50 p-3" style={{ boxShadow: 'var(--shadow-md)' }}>
                <h3 className="text-xs font-semibold text-[var(--text)] mb-2">Database Connection</h3>
                <div className="text-[11px] text-[var(--text-soft)] mb-3 break-all">
                  {dbType === 'sqlite'
                    ? <>Current: <span className="lims-id">{dbPath || '(not set)'}</span></>
                    : <>Current: <span className="lims-id">{mysqlHost}:{mysqlPort}/{mysqlDatabase}</span></>}
                </div>
                <div className="flex gap-2 mb-3">
                  <button onClick={() => switchDatabase('sqlite')}
                    className={cn("flex-1 flex items-center justify-center gap-2 px-3 py-2 rounded-md text-xs font-medium border transition-colors",
                      dbType === 'sqlite' && dbConnected
                        ? "bg-[var(--accent-50)] border-[var(--accent-300)] text-[var(--accent-700)]"
                        : "bg-[var(--surface)] border-[var(--border-strong)] text-[var(--text-soft)] hover:bg-[var(--surface-3)]")}>
                    <HardDrive className="w-3.5 h-3.5" /> SQLite
                  </button>
                  <button onClick={() => switchDatabase('mysql')}
                    className={cn("flex-1 flex items-center justify-center gap-2 px-3 py-2 rounded-md text-xs font-medium border transition-colors",
                      dbType === 'mysql' && dbConnected
                        ? "bg-[var(--accent-50)] border-[var(--accent-300)] text-[var(--accent-700)]"
                        : "bg-[var(--surface)] border-[var(--border-strong)] text-[var(--text-soft)] hover:bg-[var(--surface-3)]")}>
                    <Server className="w-3.5 h-3.5" /> MySQL
                  </button>
                </div>
                {dbType === 'mysql' && (
                  <div className="grid grid-cols-2 gap-2 mb-2">
                    <input value={mysqlHost} onChange={e => setMysqlHost(e.target.value)} placeholder="Host" className="lims-input col-span-1" />
                    <input value={mysqlPort} onChange={e => setMysqlPort(e.target.value)} placeholder="Port" className="lims-input col-span-1" />
                    <input value={mysqlUser} onChange={e => setMysqlUser(e.target.value)} placeholder="User" className="lims-input col-span-1" />
                    <input type="password" value={mysqlPassword} onChange={e => setMysqlPassword(e.target.value)} placeholder="Password" className="lims-input col-span-1" />
                    <input value={mysqlDatabase} onChange={e => setMysqlDatabase(e.target.value)} placeholder="Database" className="lims-input col-span-2" />
                    <button onClick={() => switchDatabase('mysql')} className="lims-btn lims-btn-primary col-span-2 mt-1 justify-center">Connect MySQL</button>
                  </div>
                )}
                {switchError && (
                  <div className="flex items-center gap-1.5 text-xs text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-900/20 px-2 py-1.5 rounded">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" /><span className="break-all">{switchError}</span>
                  </div>
                )}
              </div>
            )}
            </div>

            {/* Mirror snapshot badge */}
            <div className="relative" ref={mirrorRef}>
              <button onClick={() => setShowMirror(s => !s)}
                className="lims-toolbtn"
                title={mirrorInfo?.path || 'LIMS mirror snapshot'}>
                <Clock className="w-3.5 h-3.5 text-[var(--text-faint)]" />
                <span className="font-medium text-[var(--text-soft)] tabular-nums">{mirrorInfo?.snapshot_at ? formatSnapshot(mirrorInfo.snapshot_at) : 'no snapshot'}</span>
              </button>
              {showMirror && mirrorInfo && (
                <div className="absolute right-0 top-full mt-1 w-80 bg-[var(--surface)] rounded-lg border border-[var(--border)] z-50 p-3 text-[11.5px] text-[var(--text)] lims-popover">
                  <h3 className="text-xs font-semibold text-[var(--text)] mb-2">LIMS Mirror Snapshot</h3>
                  <div className="space-y-1">
                    <div><span className="text-[var(--text-soft)]">Driver:</span> <span className="lims-id">{mirrorInfo.driver}</span></div>
                    <div className="break-all"><span className="text-[var(--text-soft)]">Source:</span> <span className="lims-id">{mirrorInfo.path}</span></div>
                    <div><span className="text-[var(--text-soft)]">Latest sync:</span> <span className="lims-id tabular-nums">{mirrorInfo.snapshot_at ? formatSnapshot(mirrorInfo.snapshot_at) : '—'}</span></div>
                    {mirrorInfo.mtime && <div><span className="text-[var(--text-soft)]">File mtime:</span> <span className="lims-id tabular-nums">{formatSnapshot(mirrorInfo.mtime)}</span></div>}
                  </div>
                  <div className="mt-2 pt-2 border-t border-[var(--border)]">
                    <div className="lims-label mb-1">Row counts</div>
                    <div className="grid grid-cols-2 gap-x-3 gap-y-0.5 lims-id tabular-nums">
                      {Object.entries(mirrorInfo.table_counts).map(([t, n]) => (
                        <div key={t} className="flex justify-between"><span className="truncate text-[var(--text-soft)]">{t}</span><span className="text-[var(--text-faint)]">{n.toLocaleString()}</span></div>
                      ))}
                    </div>
                  </div>
                  <p className="mt-2 text-[10.5px] text-[var(--text-soft)] leading-snug">
                    Read-only snapshot of the live LIMS mirror. Visualizations reflect the source DB at the timestamp above.
                  </p>
                </div>
              )}
            </div>
          </div>

          <div className="h-5 w-px bg-[var(--border)] mx-0.5" />

          <button onClick={copyShareLink} className="lims-btn lims-btn-ghost p-1.5" title="Copy a shareable link with the current view and sample selection" aria-label="Copy shareable link">
            {linkCopied ? <Check className="w-4 h-4 text-[var(--data-grow)]" /> : <Link className="w-4 h-4" />}
          </button>
          <button onClick={refreshTables} className="lims-btn lims-btn-ghost p-1.5" title="Refresh tables">
            <RefreshCw className={cn("w-4 h-4", tablesLoading && "animate-spin")} />
          </button>
          <button onClick={toggleTheme} className="lims-btn lims-btn-ghost p-1.5"
            title={mounted ? (dark ? 'Switch to light mode' : 'Switch to dark mode') : 'Toggle theme'}>
            {mounted ? (dark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />) : <div className="w-4 h-4" />}
          </button>
        </div>
      </header>

      {/* Main area */}
      <div className="flex flex-1 min-h-0">
        {/* Sidebar */}
        <aside className={cn(
          "bg-[var(--surface)] border-r border-[var(--border)] flex flex-col shrink-0 overflow-hidden z-10 transition-all duration-200",
          collapsed ? "w-10" : "w-64"
        )}>
          {!collapsed ? (
            <>
              {/* Three-section navigation shell; disabled information destinations are placeholders only. */}
              <div className="p-2 border-b border-[var(--border)] min-h-0 max-h-[25%] overflow-y-auto shrink">
                <div className="flex items-center justify-end mb-1.5 px-1">
                  <button onClick={() => setCollapsed(true)} className="lims-btn lims-btn-ghost p-1" title="Collapse sidebar" aria-label="Collapse sidebar">
                    <ChevronLeft className="w-3.5 h-3.5" />
                  </button>
                </div>
                {visibleSections.map(section => (
                  <section key={section.label} aria-label={section.label} className="mb-2 last:mb-0">
                    <h2 className="lims-label px-1 mb-1">{section.label}</h2>
                    {section.items.map(item => {
                      const Icon = item.icon;
                      const isActive = item.view === activeView;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => item.view && setActiveView(item.view)}
                          data-active={isActive}
                          data-tour={item.id === 'tables' || item.id === 'viewer:samples' ? `nav-${item.id === 'viewer:samples' ? 'mutations' : item.id}` : undefined}
                          aria-current={isActive ? 'page' : undefined}
                          title={item.label}
                          className="lims-nav mb-0.5 last:mb-0"
                        >
                          <Icon className="w-4 h-4 shrink-0" />
                          <span className="flex-1 text-left">{item.label}</span>
                        </button>
                      );
                    })}
                  </section>
                ))}
              </div>

              {activeView === 'tables' ? (
                <>
                  <div className="p-2.5 border-b border-[var(--border)]">
                    <div className="flex items-center gap-2 mb-2 px-1">
                      <div className="lims-label flex-1">Tables <span className="text-[var(--text-faint)] font-normal normal-case tracking-normal">· {tables.length}</span></div>
                    </div>
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-faint)] z-10" />
                      <input type="text" placeholder="Filter tables..." value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)} className="lims-input pl-8 pr-7" />
                      {searchQuery && (
                        <button onClick={() => setSearchQuery('')} className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-faint)] hover:text-[var(--text)]">
                          <X className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="flex-1 min-h-0 overflow-y-auto p-1">
                    {filteredTables.map((table) => {
                      const isActive = activeTable === table.name;
                      const legacy = isLegacyTable(table.name);
                      return (
                        <button key={table.name} onClick={() => setActiveTable(table.name)}
                          data-active={isActive} className="lims-nav !py-1.5"
                          title={legacy
                            ? `${table.name} — ${table.rowCount.toLocaleString()} rows (legacy / superseded table)`
                            : `${table.name} — ${table.rowCount.toLocaleString()} rows`}>
                          <Table2 className={clsx('w-3.5 h-3.5 shrink-0', legacy ? 'opacity-30' : 'opacity-60')} />
                          <span className={clsx('truncate flex-1 lims-id', legacy && 'text-[var(--text-faint)]')}>{table.name}</span>
                          {legacy && (
                            <span className="text-[8px] font-semibold uppercase tracking-wide px-1 py-px rounded bg-[var(--border)] text-[var(--text-faint)] shrink-0">legacy</span>
                          )}
                          <span className="text-[10px] font-medium tabular-nums shrink-0 text-[var(--text-faint)]">
                            {table.rowCount > 0 ? formatCount(table.rowCount) : ''}
                          </span>
                        </button>
                      );
                    })}
                    {filteredTables.length === 0 && (
                      <div className="text-center p-4 text-[12px] text-[var(--text-soft)]">
                        {tables.length === 0 ? 'No tables in database.' : 'No tables match filter.'}
                      </div>
                    )}
                  </div>
                  <div className="px-3 py-2 border-t border-[var(--border)] text-[10.5px] text-[var(--text-faint)] flex justify-between">
                    <span className="tabular-nums">{tables.length} tables</span>
                    <span className="tabular-nums">{totalRows > 0 ? `${formatCount(totalRows)} rows` : ''}</span>
                  </div>
                </>
              ) : (
                <div className="flex-1 min-h-0 overflow-y-auto p-2.5" aria-label="Workspace navigation">
                  <div className="sr-only">Choose a workspace above.</div>
                </div>
              )}

              {/* Help & Learning — one entry at the bottom of the expanded sidebar.
                  The consolidated panel links onward to the Guide (dynamic builds),
                  the guided tour, the changelog, and the issue tracker. */}
              <div className="mt-auto p-2 border-t border-[var(--border)]">
                <h2 className="lims-label mb-1.5 px-1">Help &amp; Learning</h2>
                <button onClick={() => setShowHelp(true)} data-tour="help-guide" data-active={showHelp} className="lims-nav" title="Docs, how-do-I Guide, guided tour, changelog, and issue tracker — all in one panel (or press ?)">
                  <BookOpen className="w-4 h-4 shrink-0 text-[var(--accent-600)]" />
                  <span className="flex-1 text-left">Help &amp; Learning</span>
                </button>
              </div>
            </>
          ) : (
            <div className="flex flex-col items-center pt-2 gap-1 h-full overflow-y-auto">
              <button onClick={() => setCollapsed(false)} className="lims-btn lims-btn-ghost p-1.5" title="Expand sidebar" aria-label="Expand sidebar">
                <ChevronRight className="w-4 h-4" />
              </button>
              {visibleSections.flatMap(section => section.items).filter(item => item.view).map(item => {
                const Icon = item.icon;
                const isActive = item.view === activeView;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => item.view && setActiveView(item.view)}
                    aria-label={item.label}
                    aria-current={isActive ? 'page' : undefined}
                    className={cn("p-1.5 rounded-md", isActive ? "text-[var(--accent-700)] bg-[var(--accent-50)]" : "text-[var(--text-faint)] hover:bg-[var(--surface-3)]")}
                    title={item.label}
                  >
                    <Icon className="w-4 h-4" />
                  </button>
                );
              })}
              <div className="mt-auto flex flex-col items-center gap-1 pb-2">
                <button onClick={() => setShowHelp(true)} className="p-1.5 rounded-md text-[var(--text-faint)] hover:bg-[var(--surface-3)]" title="Help & Learning" aria-label="Help & Learning"><BookOpen className="w-4 h-4" /></button>
              </div>
            </div>
          )}
        </aside>

        <div className="flex-1 min-w-0 p-3 flex flex-col overflow-hidden bg-[var(--surface-2)] relative">
          <div className="flex-1 min-h-0">
            {activeView.startsWith('viewer:') ? (
              <MutationExplorer key={`${mutationExplorerEpoch}:${dataModeEpoch}`} dataModeEpoch={dataModeEpoch} initialTab={mutationTab} showInternalTabs={false} />
            ) : activeView === 'plateDesign' && PlateDesignWorkspace ? <PlateDesignWorkspace key={`plate:${dataModeEpoch}`} />
              : activeView === 'projectOverview' ? <ProjectOverview />
              : activeView === 'projectTeam' ? <ProjectTeam />
              : activeView === 'publishedDatasets' ? <PublishedDatasets />
              : activeTable ? (
                <DataTable key={activeTable} tableName={activeTable} />
              ) : (
                <div className="flex flex-col items-center justify-center h-full bg-[var(--surface)] rounded-lg border border-[var(--border)] text-[var(--text-soft)] text-sm gap-2" style={{ boxShadow: 'var(--shadow-sm)' }}>
                  <Database className="w-10 h-10 text-[var(--ink-300)]" />
                  <p>
                    {tables.length === 0
                      ? 'No tables found. Check the database connection.'
                      : 'Select a table from the sidebar to view data.'}
                  </p>
                </div>
              )}
          </div>
        </div>
      </div>

      {showChangesPanel && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-black/45 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label="Changelog">
          <div ref={changesRef} className="w-full max-w-5xl max-h-[90vh] bg-[var(--surface)] rounded-xl border border-[var(--border)] text-[12px] text-[var(--text)] flex flex-col overflow-hidden" style={{ boxShadow: 'var(--shadow-md)' }}>
            <div className="px-4 sm:px-5 py-3 border-b border-[var(--border)] flex items-start justify-between gap-3 shrink-0">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <ScrollText className="w-4 h-4 text-[var(--accent-600)] shrink-0" />
                  <h2 className="text-[16px] font-semibold text-[var(--text)]">Changelog</h2>
                </div>
                <p className="text-[11px] text-[var(--text-soft)] mt-1">Viewer releases and data snapshot provenance are tracked separately.</p>
              </div>
              <button onClick={() => setShowChangesPanel(false)} className="p-1 rounded hover:bg-[var(--surface-3)]" title="Close"><X className="w-5 h-5" /></button>
            </div>
            <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-5">
              <section className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] p-3">
                  <div className="lims-label mb-1">Viewer version</div>
                  <div className="text-2xl font-semibold tabular-nums text-[var(--text)]">v{buildInfo.version}</div>
                  <div className="mt-2 grid grid-cols-[5.5rem_1fr] gap-x-2 gap-y-1 lims-id text-[11.5px]">
                    <span className="text-[var(--text-soft)]">Channel</span><span>{channelInfo.label} <span className="text-[var(--text-faint)]">({buildInfo.channel})</span></span>
                    <span className="text-[var(--text-soft)]">Branch</span><span>{buildInfo.branch}</span>
                    <span className="text-[var(--text-soft)]">Commit</span><span>{buildInfo.commit.slice(0, 12)}</span>
                    <span className="text-[var(--text-soft)]">Mode</span><span>{buildInfo.mode}</span>
                    {buildInfo.basePath && <><span className="text-[var(--text-soft)]">Base path</span><span className="break-all">{buildInfo.basePath}</span></>}
                  </div>
                </div>
                <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] p-3">
                  <div className="lims-label mb-1">Data version</div>
                  <div className="text-2xl font-semibold tabular-nums text-[var(--text)]">{dataVersion ? formatSnapshot(dataVersion) : 'not loaded'}</div>
                  <div className="mt-2 grid grid-cols-[5.5rem_1fr] gap-x-2 gap-y-1 lims-id text-[11.5px]">
                    <span className="text-[var(--text-soft)]">Expected DB</span><span>{channelInfo.database}</span>
                    <span className="text-[var(--text-soft)]">Snapshot</span><span>{mirrorInfo?.snapshot_at ? formatSnapshot(mirrorInfo.snapshot_at) : 'not available'}</span>
                    <span className="text-[var(--text-soft)]">File mtime</span><span>{mirrorInfo?.mtime ? formatSnapshot(mirrorInfo.mtime) : 'not available'}</span>
                    <span className="text-[var(--text-soft)]">Barcodes</span><span>{channelInfo.barcodePolicy}</span>
                  </div>
                </div>
              </section>

              <section>
                <div className="lims-label mb-2">Static data manifest</div>
                {IS_STATIC ? (
                  <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] p-3">
                    {manifestError && <div className="rounded-md border border-amber-200 bg-amber-50 px-2.5 py-2 text-[11px] text-amber-800">Data manifest unavailable</div>}
                    {manifestInfo ? (
                      <div className="grid grid-cols-[7rem_1fr] gap-x-2 gap-y-1 lims-id text-[11.5px]">
                        <span className="text-[var(--text-soft)]">Generated</span><span>{manifestInfo.generatedAt || 'not recorded'}</span>
                        <span className="text-[var(--text-soft)]">Snapshot</span><span>{manifestInfo.snapshot?.at ? formatSnapshot(manifestInfo.snapshot.at) : 'not recorded'}</span>
                        <span className="text-[var(--text-soft)]">SHA-256</span><span className="break-all">{manifestInfo.snapshot?.sha256 || 'not recorded'}</span>
                        <span className="text-[var(--text-soft)]">Bytes</span><span>{manifestInfo.snapshot?.bytes?.toLocaleString() || 'not recorded'}</span>
                        <span className="text-[var(--text-soft)]">Source</span><span className="break-all">{manifestInfo.source || 'not recorded'}</span>
                        <span className="text-[var(--text-soft)]">Files</span><span>{Object.keys(manifestFiles).length}</span>
                        <span className="text-[var(--text-soft)]">Table counts</span><span className="break-all">{manifestInfo.snapshot?.tableCounts ? Object.entries(manifestInfo.snapshot.tableCounts).map(([table, count]) => `${table}: ${count.toLocaleString()}`).join(', ') : 'not recorded'}</span>
                        <span className="text-[var(--text-soft)]">mutations__all</span><span className="break-all">{manifestFiles.mutations__all?.gz || manifestFiles.mutations__all?.file || 'not present'}</span>
                        <span className="text-[var(--text-soft)]">barcode-counts</span><span className="break-all">{manifestFiles['barcode-counts']?.gz || manifestFiles['barcode-counts']?.file || 'not present'}</span>
                      </div>
                    ) : !manifestError ? (
                      <div className="text-[11px] text-[var(--text-soft)]">Loading static manifest...</div>
                    ) : null}
                  </div>
                ) : (
                  <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] p-3 text-[11.5px] text-[var(--text-soft)]">Server mode serves live runtime data from the API and active database. A baked static manifest does not apply.</div>
                )}
              </section>

              <section>
                <div className="lims-label mb-2">Viewer release notes</div>
                <div className="space-y-2">
                  {releaseNotes.map((note: { version: string; date: string; summary: string }) => (
                    <div key={`${note.version}-${note.date}`} className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2.5">
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <div className="font-semibold text-[var(--text)]">v{note.version}</div>
                        <div className="text-[11px] text-[var(--text-faint)] tabular-nums">{note.date}</div>
                      </div>
                      <p className="text-[12px] leading-relaxed text-[var(--text-soft)]">{note.summary}</p>
                    </div>
                  ))}
                </div>
              </section>
            </div>
          </div>
        </div>
      )}

      {showApprove && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-black/45 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label="Unlock full view">
          <div className="w-full max-w-sm bg-[var(--surface)] rounded-xl border border-[var(--border)] p-4 text-[12px] text-[var(--text)]" style={{ boxShadow: 'var(--shadow-md)' }}>
            <h2 className="text-[14px] font-semibold text-[var(--text)] mb-1">Unlock full view</h2>
            <p className="text-[11px] text-[var(--text-soft)] mb-3">Enter the full-view password to load the private dataset in this browser session. The password is never stored or shown.</p>
            <input
              type="password"
              value={approvePassword}
              onChange={e => { setApprovePassword(e.target.value); setApproveError(null); }}
              onKeyDown={e => { if (e.key === 'Enter') approve(); }}
              placeholder="Password"
              aria-label="Full-view password"
              autoFocus
              autoComplete="current-password"
              className="lims-input w-full mb-2"
            />
            {approveError && (
              <div className="flex items-center gap-1.5 text-xs text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-900/20 px-2 py-1.5 rounded mb-2" role="alert">
                <AlertCircle className="w-3.5 h-3.5 shrink-0" /><span>{approveError}</span>
              </div>
            )}
            <div className="flex gap-2 justify-end">
              <button type="button" className="lims-btn lims-btn-ghost" onClick={() => { setShowApprove(false); setApprovePassword(''); setApproveError(null); }}>Cancel</button>
              <button type="button" className="lims-btn lims-btn-primary" onClick={approve}>Unlock</button>
            </div>
          </div>
        </div>
      )}

      {showHelp && (
        <HelpCenter
          onClose={() => setShowHelp(false)}
          onGuide={!IS_STATIC ? () => { setShowHelp(false); setShowGuide(true); } : undefined}
          onTour={() => { setShowHelp(false); setShowTour(true); }}
          onChangelog={() => { setShowHelp(false); setShowChangesPanel(true); }}
          issuesUrl={ISSUES_NEW_URL}
          guideUrl={`${BASE_PATH}/help/researcher-guide.md`}
        />
      )}
      {showTour && (
        <Tutorial steps={tourSteps} onClose={() => setShowTour(false)} title="Guided tour" />
      )}
      {!IS_STATIC && showGuide && GuideAssistant && (
        <GuideAssistant
          ctx={{ view: activeView.startsWith('viewer:') ? navigationSections.flatMap(section => section.items).find(item => item.view === activeView)?.label ?? 'Project Viewer' : activeView === 'plateDesign' ? 'Plate Design' : activeView === 'tables' ? 'Database Tables' : 'Project Information' }}
          onClose={() => setShowGuide(false)}
          onAction={navigate}
        />
      )}
    </div>
  );
}
