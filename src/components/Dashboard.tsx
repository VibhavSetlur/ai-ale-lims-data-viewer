'use client';

import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import dynamic from 'next/dynamic';
import { IS_STATIC, BASE_PATH } from '../lib/dataSource';
import {
  AUTH_ERROR_EVENT,
  applyViewerSession,
  fetchDataMode,
  getDataMode,
  onDataModeChange,
  type AuthErrorDetail,
  type DataMode,
} from '../lib/dataMode';
import { fetchViewerSession, type ViewerSession } from '../lib/viewerSession';
import { DEPLOYMENT_CHANNELS, type BuildInfo, type DeploymentChannel } from '../lib/buildInfo';
import { releaseNotes } from '../lib/releaseNotes';
import { PROJECT_TITLE, PROJECT_TITLE_SHORT, PROJECT_SUBTITLE, migrateActiveView, restoreActiveView, navigationSections, navigationSectionsForTables, type ActiveView, type MutationTab } from '../lib/navigation';
import {
  Sun, Moon,
  Server, HardDrive, Info, RefreshCw, AlertCircle,
  ChevronLeft, ChevronRight, X, GitBranch,
  BookOpen, ScrollText, Link, Check, Bug,
} from 'lucide-react';
import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
import HelpCenter from './HelpCenter';
import Tutorial, { type TourStep } from './Tutorial';
import type { GuideAction } from './GuideAssistant';
import { useModalDialog } from './viewers/useModalDialog';
import DevAccessDialog from './DevAccessDialog';
import Tooltip from './viewers/Tooltip';

function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

const ISSUES_NEW_URL = 'https://github.com/VibhavSetlur/ai-ale-lims-data-viewer/issues/new/choose';

interface TableInfo {
  name: string;
  rowCount: number;
}

interface DashboardProps {
  initialTables: string[];
  buildInfo: BuildInfo;
}

type DbType = 'sqlite' | 'mysql';

const ACTIVE_TABLE_KEY = 'lims:activeTable';
// v2: the old key defaulted to collapsed, so a stored '1' cannot distinguish
// an explicit user collapse from the old icon-rail default.
const SIDEBAR_COLLAPSED_KEY = 'lims:sidebarCollapsed:v2';
const ACTIVE_VIEW_KEY = 'lims:activeView';

/**
 * Development-only data-source switch: five consecutive clicks on the header
 * mode badge flip between the public and full projections. Production builds
 * keep the server-driven auto-full behavior.
 */
// Interactive mode badge (five clicks toggles public/full). Enabled in static
// builds (both snapshots ship in the bundle) and in development; in server
// production the badge stays read-only until the dev mode is enabled there.
const MODE_SWITCH = IS_STATIC || process.env.NODE_ENV === 'development';

const MutationExplorer = dynamic(() => import('./MutationExplorer'), { ssr: false, loading: () => <div className="p-4 text-sm text-[var(--text-soft)]">Loading Mutation Explorer…</div> });
const ProjectOverview = dynamic(() => import('./projectInfo/ProjectOverview'), { ssr: false });
const ProjectTeam = dynamic(() => import('./projectInfo/ProjectTeam'), { ssr: false });
const PublishedDatasets = dynamic(() => import('./projectInfo/PublishedDatasets'), { ssr: false });
const PlateDesignWorkspace = dynamic(() => import('./PlateDesignWorkspace'), { ssr: false, loading: () => <div className="p-4 text-sm text-[var(--text-soft)]">Loading Plate Design…</div> });
const GuideAssistant = !IS_STATIC ? dynamic(() => import('./GuideAssistant'), { ssr: false }) : null;
const DatabaseTablesWorkspace = dynamic(() => import('./DatabaseTablesWorkspace'), { ssr: false, loading: () => <div className="p-4 text-sm text-[var(--text-soft)]">Loading table browser…</div> });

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
  profile?: 'trimmed' | 'public' | 'full';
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

export default function Dashboard({ initialTables, buildInfo }: DashboardProps) {
  const [activeTable, setActiveTable] = useState<string>('');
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
  // Sequence guard: mode switches can overlap refetches; only the newest
  // response may write table/config state.
  const tablesRequestRef = useRef(0);
  const [dbType, setDbType] = useState<DbType>('sqlite');
  const [dbConnected, setDbConnected] = useState(true);
  const [dbPath, setDbPath] = useState<string>('');
  const [mysqlHost, setMysqlHost] = useState('localhost');
  const [mysqlPort, setMysqlPort] = useState('3306');
  const [mysqlUser, setMysqlUser] = useState('root');
  const [mysqlPassword, setMysqlPassword] = useState('');
  const [mysqlDatabase, setMysqlDatabase] = useState('lims');
  const [, setSwitching] = useState(false);
  const [switchError, setSwitchError] = useState<string | null>(null);
  // Expanded by default; only an explicit user collapse is remembered.
  const [collapsed, setCollapsed] = useState(false);
  const [sidebarPreferenceReady, setSidebarPreferenceReady] = useState(false);
  // Public-default until the server session resolves. `checking` renders a
  // neutral loading surface so an approved initial load goes straight to full
  // without flashing public data.
  const [activeView, setActiveView] = useState<ActiveView>('viewer:samples');
  const [mutationTab, setMutationTab] = useState<MutationTab>('samples');
  const [mutationExplorerEpoch, setMutationExplorerEpoch] = useState(0);
  const [viewerSession, setViewerSession] = useState<ViewerSession | 'checking'>('checking');
  const [authUnavailable, setAuthUnavailable] = useState(false);
  const [devDialogOpen, setDevDialogOpen] = useState(false);
  const [dbConfigAllowed, setDbConfigAllowed] = useState(false);
  const [dataMode, setMode] = useState<DataMode>(() => getDataMode());
  const [dataModeEpoch, setDataModeEpoch] = useState(0);
  // Table inventory for the active data profile. Drives which assay viewers are
  // offered at all: trim snapshots omit verAB/dgoA, so their sidebar
  // destinations must not appear there. The epoch is stored with the response
  // so a config fetched for the previous profile cannot keep stale destinations
  // visible during a switch.
  const [configInventory, setConfigInventory] = useState<{ epoch: number; tables: string[] | null } | null>(null);
  const configTables = configInventory?.epoch === dataModeEpoch ? configInventory.tables : null;
  const dataModeRef = useRef(dataMode);
  const [mirrorInfo, setMirrorInfo] = useState<MirrorInfo | null>(null);
  const [healthInfo, setHealthInfo] = useState<{ driver?: string; bytes?: number } | null>(null);
  const mirrorRequestRef = useRef(0);
  const healthRequestRef = useRef(0);
  const sessionCheckInFlightRef = useRef(false);
  const lastSessionCheckRef = useRef(0);
  const lastAuthErrorAtRef = useRef(0);
  const mountedRef = useRef(true);
  const initialSessionResolvedRef = useRef(false);
  const modeClickRef = useRef<{ count: number; last: number }>({ count: 0, last: 0 });
  // Single header "Details" menu: snapshot + database + mirror + version folded into one
  // dropdown (Henry's feedback — the separate popover buttons crowded the top bar).
  const [showDetails, setShowDetails] = useState(false);
  const detailsRef = useRef<HTMLDivElement>(null);
  const [showChangesPanel, setShowChangesPanel] = useState(false);
  const changesRef = useRef<HTMLDivElement>(null);
  const [manifestInfo, setManifestInfo] = useState<ManifestInfo | null>(null);
  const [manifestError, setManifestError] = useState(false);
  const channelInfo = DEPLOYMENT_CHANNELS[buildInfo.channel];

  const sessionReady = viewerSession !== 'checking';
  const sessionApproved = viewerSession !== 'checking' && viewerSession.status === 'approved';
  const canConfigureDb = dbConfigAllowed
    && viewerSession !== 'checking'
    && viewerSession.status === 'approved'
    && viewerSession.actor === 'dev';

  const resetTableInventory = useCallback(() => {
    // Prevent an in-flight response for the previous profile from repopulating
    // this page while the active profile is loading.
    tablesRequestRef.current += 1;
    setTables([]);
    setTablesLoading(true);
    setActiveTable('');
    setConfigInventory(null);
  }, []);

  const clearFullState = useCallback(() => {
    // Drop private derived state when leaving the full profile.
    setMirrorInfo(null);
    setHealthInfo(null);
    setDbPath('');
    setDbConfigAllowed(false);
    setSwitchError(null);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useEffect(() => {
    return onDataModeChange(() => {
      const next = getDataMode();
      const previous = dataModeRef.current;
      dataModeRef.current = next;
      setMode(next);
      setManifestInfo(null);
      setManifestError(false);
      if (previous === next) return;
      setDataModeEpoch(epoch => epoch + 1);
      resetTableInventory();
      if (next === 'trim' && !IS_STATIC) {
        clearFullState();
      }
    });
  }, [clearFullState, resetTableInventory]);

  const revalidateSession = useCallback(async (options?: { force?: boolean }) => {
    if (sessionCheckInFlightRef.current) return;
    const now = Date.now();
    if (!options?.force && now - lastSessionCheckRef.current < 30_000) return;
    sessionCheckInFlightRef.current = true;
    lastSessionCheckRef.current = now;
    try {
      const session = await fetchViewerSession();
      if (!mountedRef.current) return;
      // Developer builds start public and only enter full when the header
      // badge asks for it; production keeps the server-driven auto-full path.
      // Revalidations preserve whichever projection is already active.
      const forceFull = MODE_SWITCH && getDataMode() === 'full';
      const activateFull = MODE_SWITCH ? false : session.status === 'approved';
      applyViewerSession(session, { activateFull, forceFull });
      // Keep mode and session in the same render so full starts without a
      // public data request/flash.
      setMode(getDataMode());
      setViewerSession(session);
      setAuthUnavailable(session.status === 'unavailable');
      if (!initialSessionResolvedRef.current) {
        initialSessionResolvedRef.current = true;
        if (!IS_STATIC) {
          setActiveView(view => getDataMode() === 'full'
            ? 'tables'
            : view === 'tables' ? 'projectOverview' : view);
        }
      }
    } finally {
      sessionCheckInFlightRef.current = false;
    }
  }, []);

  // Mode switch: engage the full LIMS profile. Used by the five-click
  // badge and by the "Load full data" action on assay-unavailable pages.
  const requestFullData = useCallback(() => {
    if (!MODE_SWITCH) return;
    const session = viewerSession === 'checking' ? { status: 'anonymous' as const } : viewerSession;
    applyViewerSession(session, { forceFull: true });
  }, [viewerSession]);

  // Developer-only: five consecutive clicks on the header mode badge switch
  // between the public and full data projections.
  const handleModeBadgeClick = useCallback(() => {
    if (!MODE_SWITCH) return;
    const now = Date.now();
    const clicks = modeClickRef.current;
    if (now - clicks.last > 1500) clicks.count = 0;
    clicks.count += 1;
    clicks.last = now;
    if (clicks.count < 5) return;
    clicks.count = 0;

    if (dataMode === 'full') {
      const session = viewerSession === 'checking' ? { status: 'anonymous' as const } : viewerSession;
      applyViewerSession(session, { activateFull: false });
      return;
    }
    requestFullData();
  }, [dataMode, viewerSession, requestFullData]);

  useEffect(() => {
    void revalidateSession({ force: true });
    const onFocus = () => { void revalidateSession(); };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void revalidateSession();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [revalidateSession]);

  // A full-profile API refused/misreported the session: drop to public (or the
  // honest unavailable state) and ask the server again.
  useEffect(() => {
    const onAuthError = (event: Event) => {
      const detail = (event as CustomEvent<AuthErrorDetail>).detail;
      if (!detail || (detail.status !== 403 && detail.status !== 503)) return;
      if (detail.status === 403) {
        applyViewerSession({ status: 'anonymous' });
        setMode(getDataMode());
        setViewerSession({ status: 'anonymous' });
        setAuthUnavailable(false);
      } else {
        applyViewerSession({ status: 'unavailable' });
        setMode(getDataMode());
        setViewerSession({ status: 'unavailable' });
        setAuthUnavailable(true);
      }
      void revalidateSession({ force: true });
    };
    window.addEventListener(AUTH_ERROR_EVENT, onAuthError);
    return () => window.removeEventListener(AUTH_ERROR_EVENT, onAuthError);
  }, [revalidateSession]);

  // Hidden developer entry point: the token itself is never placed in the URL.
  useEffect(() => {
    try {
      if (new URLSearchParams(window.location.search).get('dev') === '1') {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- Opens the explicitly requested dev dialog after mount.
        setDevDialogOpen(true);
      }
    } catch {}
  }, []);
  // Static builds bake two snapshots (data/ = public trim, data-full/ = full);
  // the manifest and the snapshot the page reads both follow the mode badge.
  const manifestUrl = useMemo(() => `${BASE_PATH}/${dataMode === 'full' ? 'data-full' : 'data'}/manifest.json`, [dataMode]);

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
    // eslint-disable-next-line react-hooks/set-state-in-effect -- One-time browser storage hydration.
    try {
      const stored = localStorage.getItem(ACTIVE_VIEW_KEY);
      const oldTab = localStorage.getItem('lims:mutation:tab');
      const restored = restoreActiveView(stored, oldTab);
      if (oldTab === 'plateDesign') localStorage.setItem('lims:mutation:tab', 'samples');
      // eslint-disable-next-line react-hooks/set-state-in-effect -- One-time browser storage hydration.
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
      // eslint-disable-next-line react-hooks/set-state-in-effect -- Navigation entries own their tab projection.
      setMutationTab(item.tab);
      try { localStorage.setItem('lims:mutation:tab', item.tab); } catch {}
      setMutationExplorerEpoch(epoch => epoch + 1);
    }
  }, [activeView]);

  // Assay viewers are data-driven: verAB Variants and dgoA Alleles are only
  // offered when the active profile actually has their source tables. The trim
  // snapshot omits both, so showing those destinations led to dead pages that
  // silently fell back to Comparative Mutations. Project Databases stays
  // visible in every profile; the table directory itself reports what the
  // active profile contains.
  const visibleSections = useMemo(
    () => navigationSectionsForTables(navigationSections, configTables),
    [configTables],
  );

  // Sidebar is expanded by default. Restore an explicit collapse once, then
  // persist only user-driven changes.
  useEffect(() => {
    if (!sidebarPreferenceReady) {
      try {
        if (localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === '1') {
          // eslint-disable-next-line react-hooks/set-state-in-effect -- Restores an explicit user collapse after mount.
          setCollapsed(true);
        }
      } catch {}
      // eslint-disable-next-line react-hooks/set-state-in-effect -- Marks the one-time preference read complete.
      setSidebarPreferenceReady(true);
      return;
    }
    try { localStorage.setItem(SIDEBAR_COLLAPSED_KEY, collapsed ? '1' : '0'); } catch {}
  }, [collapsed, sidebarPreferenceReady]);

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

  // Load tables + counts + db config once the session has resolved.
  const refreshTables = async () => {
    if (!sessionReady) return;
    const seq = ++tablesRequestRef.current;
    setTablesLoading(true);
    try {
      const [cfgRes, tblRes] = await Promise.all([
        fetchDataMode('/api/config'),
        fetchDataMode('/api/tables?withCounts=1'),
      ]);
      const cfg = await cfgRes.json();
      const tbl = await tblRes.json();
      if (seq !== tablesRequestRef.current) return;
      setDbType(cfg.type);
      setConfigInventory({
        epoch: dataModeEpoch,
        tables: Array.isArray(cfg.tables) ? cfg.tables as string[] : null,
      });
      setDbConnected(!cfg.error && !tbl.error);
      setDbConfigAllowed(cfg?.capabilities?.dbConfig === true);
      if (cfg.mysqlHost) setMysqlHost(cfg.mysqlHost);
      if (cfg.mysqlPort) setMysqlPort(String(cfg.mysqlPort));
      if (cfg.mysqlDatabase) setMysqlDatabase(cfg.mysqlDatabase);
      if (cfg.sqlitePath) setDbPath(cfg.sqlitePath);
      if (Array.isArray(tbl.tables)) {
        setTables(tbl.tables as TableInfo[]);
      }
    } catch {
      if (seq === tablesRequestRef.current) setDbConnected(false);
    } finally {
      if (seq === tablesRequestRef.current) setTablesLoading(false);
    }
  };

  useEffect(() => {
    if (!sessionReady) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Refetches tables when the data profile changes.
    refreshTables();

  }, [dataModeEpoch, sessionReady]);

  const refreshMirror = async () => {
    if (!sessionReady) return;
    try {
      const r = await fetchDataMode('/api/mirror-info');
      if (!r.ok) return;
      const j: MirrorInfo = await r.json();
      setMirrorInfo(j);
    } catch {}
  };
  useEffect(() => {
    if (!sessionReady) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Refetches mirror metadata when the profile changes.
    refreshMirror();
  }, [dbType, dataModeEpoch, sessionReady]);

  // Close the header Details menu on outside click.
  useEffect(() => {
    if (!showDetails) return;
    const handler = (e: MouseEvent) => {
      if (detailsRef.current && !detailsRef.current.contains(e.target as Node)) setShowDetails(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [showDetails]);

  useEffect(() => {
    if (!showChangesPanel) return;
    const handler = (e: MouseEvent) => {
      if (changesRef.current && !changesRef.current.contains(e.target as Node)) setShowChangesPanel(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [showChangesPanel]);

  useModalDialog(showDetails, () => setShowDetails(false));
  // Dynamic-only: db driver + bytes for the snapshot popover, from /api/health.
  useEffect(() => {
    if (IS_STATIC || !sessionReady) return;
    let cancelled = false;
    fetchDataMode('/api/health')
      .then(async r => (r.ok ? r.json() : null))
      .then(j => {
        if (!cancelled && j && j.db) setHealthInfo({ driver: j.db.driver, bytes: j.db.size_bytes });
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [dataModeEpoch, sessionReady]);

  useEffect(() => {
    if (!sessionReady) return;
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
  }, [manifestUrl, sessionReady]);

  const toggleTheme = () => {
    const next = !dark;
    setDark(next);
    document.documentElement.classList.toggle('dark', next);
    try { localStorage.setItem('theme', next ? 'dark' : 'light'); } catch {}
  };

  const switchDatabase = async (type: DbType) => {
    // The server also enforces this: only an approved dev actor with the
    // AIALE_ALLOW_DB_CONFIG capability may repoint the private database.
    if (!canConfigureDb) {
      setSwitchError('Database configuration requires an approved developer session.');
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
        setShowDetails(false);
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

  const session = viewerSession === 'checking' ? null : viewerSession;
  const fullActive = dataMode === 'full';
  const fullAvailable = MODE_SWITCH && (IS_STATIC || session?.status === 'approved');
  const modeToggleHint = MODE_SWITCH
    ? fullActive
      ? ' (five clicks for public)'
      : ' (five clicks for full)'
    : '';
  const authBadgeLabel = IS_STATIC
    ? fullActive ? 'Full · static snapshot' : 'Public · static snapshot'
    : MODE_SWITCH
      ? (fullActive ? 'Full' : 'Public')
      : fullActive && session?.status === 'approved'
        ? `Full · ${session.user}${session.actor === 'dev' ? ' (dev)' : ''}`
        : fullActive
          ? 'Full'
          : session?.status === 'authenticated-unapproved'
            ? `Public · ${session.user}`
            : session?.status === 'unavailable'
              ? 'Public · auth unavailable'
              : 'Public';
  const authBadgeTitle = IS_STATIC
    ? fullActive
      ? 'Full dataset baked into this static site (five clicks for public)'
      : 'Public trimmed snapshot baked into this static site (five clicks for full)'
    : fullActive && session?.status === 'approved'
      ? `Full view — ${session.user} (${session.actor}) authorized by the server${modeToggleHint}`
      : fullActive
        ? `Full view${modeToggleHint}`
        : session?.status === 'authenticated-unapproved'
          ? `Signed in as ${session.user} — not approved for full view${modeToggleHint}`
          : session?.status === 'unavailable'
            ? `Sign-in service unavailable — showing public data${modeToggleHint}`
            : fullAvailable
              ? `Public view — full access is available${modeToggleHint}`
              : `Not signed in — public view${modeToggleHint}`;

  // Neutral session-resolution surface: no data requests or data workspaces
  // mount until the server has answered.
  if (viewerSession === 'checking') {
    return (
      <div className="flex h-full w-full items-center justify-center bg-[var(--surface-2)] text-[var(--text-soft)] text-sm" role="status" aria-live="polite">
        <div className="flex items-center gap-2">
          <RefreshCw className="w-4 h-4 animate-spin" />
          <span>Checking viewer session…</span>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full w-full">
      {/* Top header. z-50 keeps the Details popover above content-level sticky
          table headers (z-30/z-40), which otherwise paint over it. Modal
          overlays are later siblings at the same level, so they still win. */}
      <header className="bg-[var(--surface)] border-b border-[var(--border)] px-4 py-2 flex items-center justify-between gap-3 shrink-0 z-50" style={{ boxShadow: 'var(--shadow-sm)' }}>
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          <div className="w-7 h-7 rounded-md bg-[var(--accent-600)] flex items-center justify-center text-white font-bold text-[13px] tracking-tight shrink-0" style={{ boxShadow: 'var(--shadow-sm)' }}>Æ</div>
          <div className="leading-tight min-w-0">
            <h1 className="text-[13px] font-semibold text-[var(--text)] tracking-tight truncate" title={PROJECT_TITLE}>{PROJECT_TITLE_SHORT}</h1>
            <p className="hidden xl:block text-[10px] leading-tight text-[var(--text-faint)] truncate">{PROJECT_SUBTITLE}</p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-shrink-0">
          {/* Auth/data badge. In static builds and development, five consecutive clicks switch between the public (trim) and full projections. */}
          <span
            role={MODE_SWITCH ? 'button' : 'status'}
            aria-live={MODE_SWITCH ? undefined : 'polite'}
            tabIndex={MODE_SWITCH ? 0 : undefined}
            onClick={MODE_SWITCH ? handleModeBadgeClick : undefined}
            onKeyDown={MODE_SWITCH ? (event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                handleModeBadgeClick();
              }
            } : undefined}
            aria-label={MODE_SWITCH ? `${authBadgeLabel} data view` : undefined}
            className={cn('lims-toolbtn', MODE_SWITCH ? 'cursor-pointer select-none' : 'cursor-default')}
            data-mode={dataMode}
            title={authBadgeTitle}
          >
            {authBadgeLabel}
          </span>

          {/* Single details menu — snapshot, database connection, mirror and version
              details folded into one dropdown (reviewer suggestion: the separate
              popover buttons crowded the top bar). */}
          <div className="relative" ref={detailsRef}>
            <button
              onClick={() => setShowDetails(s => !s)}
              className="lims-toolbtn"
              data-on={showDetails}
              aria-haspopup="dialog"
              aria-expanded={showDetails}
              title="Snapshot, database, mirror & version details"
            >
              <Info className="w-3.5 h-3.5 text-[var(--text-faint)]" />
              <span className="text-[11px] font-medium text-[var(--text-soft)]">Details</span>
            </button>
            {showDetails && (
              <div role="dialog" aria-modal="true" aria-label="Viewer details" className="absolute right-0 top-full mt-1 w-96 max-h-[80vh] overflow-y-auto bg-[var(--surface)] rounded-lg border border-[var(--border)] z-50 p-3 text-[11.5px] text-[var(--text)] lims-popover">
                {/* Read-only session/mode state; authorization is server-derived. */}
                <div className="lims-label mb-1">View mode</div>
                <div className="flex items-center gap-2 mb-1">
                  <span className="lims-chip lims-chip-accent" data-mode={dataMode}>{dataMode === 'full' ? 'Full' : 'Public'}</span>
                  <span className="text-[var(--text-soft)]">{IS_STATIC ? (dataMode === 'full' ? 'Prebaked full snapshot (data-full/*.json)' : 'Prebaked public snapshot (data/*.json)') : (dataMode === 'full' ? 'Live LIMS database via /api/*' : 'Live public database via /api/*')}</span>
                </div>
                <p className="text-[11px] text-[var(--text-soft)]">
                  {IS_STATIC
                    ? 'Static build — ships both snapshots; the badge switches between them (no server, no sign-in).'
                    : session?.status === 'approved'
                      ? `Full view active for ${session.user} (${session.actor}).`
                      : session?.status === 'authenticated-unapproved'
                        ? `Signed in as ${session.user}; this account is not approved for full view.`
                        : session?.status === 'unavailable'
                          ? 'Sign-in is unavailable; showing public data with a retry notice.'
                          : 'Public view active — sign in through KBase to request full access.'}
                </p>

                {/* Data snapshot */}
                <div className="mt-3 pt-2 border-t border-[var(--border)]">
                  <div className="lims-label mb-1">Data snapshot</div>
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
                </div>

                {/* Database connection — server capability AND approved dev actor only. */}
                {!IS_STATIC && canConfigureDb && (
                  <div className="mt-3 pt-2 border-t border-[var(--border)]">
                    <div className="lims-label mb-1 flex items-center gap-1.5">
                      Database connection
                      <span className={cn("inline-block w-1.5 h-1.5 rounded-full", dbConnected ? "bg-[var(--data-grow)]" : "bg-red-500")} />
                    </div>
                    <div className="text-[11px] text-[var(--text-soft)] mb-2 break-all">
                      {dbType === 'sqlite'
                        ? <>Current: <span className="lims-id">{dbPath || '(not set)'}</span></>
                        : <>Current: <span className="lims-id">{mysqlHost}:{mysqlPort}/{mysqlDatabase}</span></>}
                    </div>
                    <div className="flex gap-2 mb-2">
                      <button onClick={() => switchDatabase('sqlite')}
                        className={cn("flex-1 flex items-center justify-center gap-2 px-3 py-2 rounded-md text-xs font-medium border transition-colors disabled:cursor-not-allowed disabled:opacity-50",
                          dbType === 'sqlite' && dbConnected
                            ? "bg-[var(--accent-50)] border-[var(--accent-300)] text-[var(--accent-700)]"
                            : "bg-[var(--surface)] border-[var(--border-strong)] text-[var(--text-soft)] hover:bg-[var(--surface-3)]")}>
                        <HardDrive className="w-3.5 h-3.5" /> SQLite
                      </button>
                      <button onClick={() => switchDatabase('mysql')}
                        className={cn("flex-1 flex items-center justify-center gap-2 px-3 py-2 rounded-md text-xs font-medium border transition-colors disabled:cursor-not-allowed disabled:opacity-50",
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

                {/* LIMS mirror snapshot */}
                {mirrorInfo && (
                  <div className="mt-3 pt-2 border-t border-[var(--border)]">
                    <div className="lims-label mb-1">LIMS mirror</div>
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
                  </div>
                )}

                {/* Viewer version */}
                <div className="mt-3 pt-2 border-t border-[var(--border)]">
                  <div className="flex items-center justify-between mb-1">
                    <span className="lims-label">Viewer version</span>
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
                  <div className="mt-2 space-y-1">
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
              </div>
            )}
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

      {!IS_STATIC && authUnavailable && (
        <div className="shrink-0 flex items-center justify-center gap-2 px-3 py-1.5 text-[11.5px] bg-amber-50 text-amber-900 border-b border-amber-200 dark:bg-amber-900/20 dark:text-amber-200 dark:border-amber-800" role="status">
          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
          <span>Sign-in is temporarily unavailable; showing public data.</span>
          <button type="button" className="underline font-medium" onClick={() => void revalidateSession({ force: true })}>Retry</button>
        </div>
      )}

      {/* Main area */}
      <div className="flex flex-1 min-h-0">
        {/* Sidebar */}
        <aside className={cn(
          "bg-[var(--surface)] border-r border-[var(--border)] flex flex-col shrink-0 overflow-hidden z-10 transition-all duration-200",
          collapsed ? "w-10" : "w-64"
        )}>
          {!collapsed ? (
            <>
              {/* Project navigation fills the expanded sidebar so the sections are not
                  squeezed above an empty workspace-navigation placeholder. */}
              <div className="p-2 border-b border-[var(--border)] min-h-0 overflow-y-auto flex-1">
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
                          title={item.description ? `${item.label} — ${item.description}` : item.label}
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



              {/* Help & Learning — pinned to the bottom of the expanded sidebar,
                  followed by a direct link to the GitHub issue tracker. */}
              <div className="mt-auto p-2 border-t border-[var(--border)] shrink-0">
                <h2 className="lims-label mb-1.5 px-1">Help &amp; Learning</h2>
                <button onClick={() => setShowHelp(true)} data-tour="help-guide" data-active={showHelp} className="lims-nav" title="Docs, how-do-I Guide, guided tour, changelog, and issue tracker — all in one panel (or press ?)">
                  <BookOpen className="w-4 h-4 shrink-0 text-[var(--accent-600)]" />
                  <span className="flex-1 text-left">Help &amp; Learning</span>
                </button>
                <a
                  href={ISSUES_NEW_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="lims-nav mt-0.5"
                  title="Report an Issue on GitHub"
                  aria-label="Report an Issue on GitHub (opens in a new tab)"
                >
                  <Bug className="w-4 h-4 shrink-0 text-[var(--accent-600)]" />
                  <span className="flex-1 text-left">Report an Issue</span>
                </a>
              </div>
            </>
          ) : (
            <div className="flex flex-col items-center pt-2 gap-1 h-full overflow-y-auto">
              <Tooltip side="right" portal content="Expand sidebar">
                <button onClick={() => setCollapsed(false)} className="lims-btn lims-btn-ghost p-1.5" aria-label="Expand sidebar">
                  <ChevronRight className="w-4 h-4" />
                </button>
              </Tooltip>
              {visibleSections.flatMap(section => section.items).filter(item => item.view).map(item => {
                const Icon = item.icon;
                const isActive = item.view === activeView;
                return (
                  <Tooltip key={item.id} side="right" portal content={`${item.label}${item.description ? ` — ${item.description}` : ''}`}>
                    <button
                      type="button"
                      onClick={() => item.view && setActiveView(item.view)}
                      data-active={isActive}
                      data-tour={item.id === 'tables' || item.id === 'viewer:samples' ? `nav-${item.id === 'viewer:samples' ? 'mutations' : item.id}` : undefined}
                      aria-label={item.label}
                      aria-current={isActive ? 'page' : undefined}
                      className={cn("p-1.5 rounded-md", isActive ? "text-[var(--accent-700)] bg-[var(--accent-50)]" : "text-[var(--text-faint)] hover:bg-[var(--surface-3)]")}
                    >
                      <Icon className="w-4 h-4" />
                    </button>
                  </Tooltip>
                );
              })}
              <div className="mt-auto flex flex-col items-center gap-1 pb-2">
                <Tooltip side="right" portal content="Help & Learning — docs, guide, tour, changelog, issues (or press ?)">
                  <button onClick={() => setShowHelp(true)} data-tour="help-guide" className="p-1.5 rounded-md text-[var(--text-faint)] hover:bg-[var(--surface-3)]" aria-label="Help & Learning"><BookOpen className="w-4 h-4" /></button>
                </Tooltip>
                <Tooltip side="right" portal content="Report an Issue on GitHub">
                  <a href={ISSUES_NEW_URL} target="_blank" rel="noopener noreferrer" className="p-1.5 rounded-md text-[var(--text-faint)] hover:bg-[var(--surface-3)]" aria-label="Report an Issue on GitHub"><Bug className="w-4 h-4" /></a>
                </Tooltip>
              </div>
            </div>
          )}
        </aside>

        <div className="flex-1 min-w-0 p-3 flex flex-col overflow-hidden bg-[var(--surface-2)] relative">
          <div className="flex-1 min-h-0">
            {activeView.startsWith('viewer:') ? (
              <MutationExplorer key={`${mutationExplorerEpoch}:${dataModeEpoch}`} dataModeEpoch={dataModeEpoch} initialTab={mutationTab} showInternalTabs={false} onRequestFullData={MODE_SWITCH ? requestFullData : undefined} />
            ) : activeView === 'plateDesign' && PlateDesignWorkspace ? <PlateDesignWorkspace key={`plate:${dataModeEpoch}`} />
              : activeView === 'projectOverview' ? <ProjectOverview />
              : activeView === 'projectTeam' ? <ProjectTeam />
              : activeView === 'publishedDatasets' ? <PublishedDatasets />
              : (
                <DatabaseTablesWorkspace
                  tables={tables}
                  activeTable={activeTable}
                  onSelectTable={setActiveTable}
                  tablesLoading={tablesLoading}
                  dbConnected={dbConnected}
                  dataModeEpoch={dataModeEpoch}
                  profileLabel={dataMode === 'full' ? 'Full data' : 'Public data'}
                />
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
                        <span className="text-[var(--text-soft)]">Profile</span><span>{manifestInfo.profile || 'not recorded'}</span>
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

      {devDialogOpen && (
        <DevAccessDialog
          onClose={() => setDevDialogOpen(false)}
          onSessionChanged={() => void revalidateSession({ force: true })}
        />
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
