import { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, EyeOff, Link2, PencilLine, Play, Trash2, Trophy } from 'lucide-react';
import {
  BrowserRouter,
  Link,
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useParams,
} from 'react-router-dom';
import { CrosswordPlayer, SOLVER_NAME_KEY } from '@/crossword/CrosswordPlayer';
import { PuzzleDesigner } from '@/crossword/PuzzleDesigner';
import { StartingGridModal } from '@/components/StartingGridModal';
import { DeletePuzzleConfirmModal } from '@/components/DeletePuzzleConfirmModal';
import { UnpublishConfirmModal } from '@/components/UnpublishConfirmModal';
import { PuzzleLeaderboardModal } from '@/components/PuzzleLeaderboardModal';
import { PublishSuccessModal } from '@/components/PublishSuccessModal';
import {
  AuthProvider,
  CreatorLogin,
  RequireAuth,
  useAuth,
} from '@/components/CreatorLogin';
import type { Puzzle } from '@/crossword/types';
import type { Template } from '@/data/templates';
import {
  deletePuzzle,
  getPuzzle,
  getPuzzleBySlug,
  listPublishedPuzzles,
  listPuzzles,
  savePuzzle,
  setPuzzleStatus,
} from '@/lib/storage';
import { runGuarded } from '@/lib/navigationGuard';
import { Wrapped2026Page } from '@/pages/Wrapped2026';

const ROW_ACTION_ICON_SIZE = 16;

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

function formatHumanPuzzleListDate(iso: string, status: Puzzle['status']): string {
  const date = new Date(iso);
  let formatted: string;
  try {
    // Some environments don't support `dateStyle`/`timeStyle` in `toLocaleString`.
    formatted = date.toLocaleString('en-US', {
      dateStyle: 'long',
      timeStyle: 'short',
      timeZoneName: 'short',
    });
  } catch {
    formatted = date.toLocaleString('en-US', {
      month: 'long',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  }

  return status === 'published' ? `Published on ${formatted}` : `Created on ${formatted}`;
}

function formatPublicPuzzleDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  });
}

function AppShell() {
  const navigate = useNavigate();
  const location = useLocation();
  const { session, signOut } = useAuth();
  const [puzzles, setPuzzles] = useState<Puzzle[]>([]);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  const [startingTemplate, setStartingTemplate] = useState<Template | undefined>(undefined);
  const [gridModalOpen, setGridModalOpen] = useState(false);
  const [publishSuccess, setPublishSuccess] = useState<{
    title: string;
    shareUrl: string;
  } | null>(null);

  const refresh = useCallback(async () => {
    setListError(null);
    try {
      const next = await listPuzzles();
      setPuzzles(next);
    } catch (err) {
      setListError(errorMessage(err));
      throw err;
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    setListLoading(true);
    listPuzzles()
      .then((next) => {
        if (!cancelled) setPuzzles(next);
      })
      .catch((err) => {
        if (!cancelled) setListError(errorMessage(err));
      })
      .finally(() => {
        if (!cancelled) setListLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [session?.user?.id]);

  const isHome = location.pathname === '/';
  const isSolverRoute = location.pathname.startsWith('/p/');
  // Public pages get a plain logo rather than the home button. /puzzles also
  // drops the creator nav, so a signed-in creator sees what solvers see.
  const isPuzzlesListRoute = location.pathname === '/puzzles';
  const isWrappedRoute = location.pathname === '/2026wrapped';
  const isPublicRoute = isSolverRoute || isPuzzlesListRoute || isWrappedRoute;
  const isNewDesign =
    location.pathname === '/design' || (gridModalOpen && !location.pathname.startsWith('/design/'));

  const goHome = () => {
    runGuarded(() => {
      setStartingTemplate(undefined);
      setGridModalOpen(false);
      void refresh().finally(() => navigate('/'));
    });
  };

  const openNewPuzzleModal = useCallback(() => {
    runGuarded(() => {
      setStartingTemplate(undefined);
      setGridModalOpen(true);
      navigate('/design');
    });
  }, [navigate]);

  const handleSaved = async (puzzle: Puzzle, action: 'draft' | 'published') => {
    try {
      const saved = await savePuzzle(puzzle);
      await refresh();
      // Leave design before clearing template — otherwise DesignNewPage's
      // "no template" effect would reopen the starting-grid modal.
      navigate('/');
      setStartingTemplate(undefined);
      setGridModalOpen(false);
      if (action === 'published' && saved.slug) {
        setPublishSuccess({
          title: saved.title,
          shareUrl: `${window.location.origin}/p/${saved.slug}`,
        });
      }
    } catch (err) {
      alert(`Could not save puzzle: ${errorMessage(err)}`);
      throw err;
    }
  };

  return (
    <div className="page">
      <div className={`header ${isSolverRoute ? 'headerSolverRoute' : ''}`}>
        {isPublicRoute ? (
          <Link className="logoButton" to="/puzzles" aria-label="All puzzles">
            <img
              className="logoImg"
              src="/dct_crosswords_transparent.png"
              alt="DCT Crosswords"
            />
          </Link>
        ) : (
          <button type="button" className="logoButton" onClick={goHome} aria-label="Home">
            <img
              className="logoImg"
              src="/dct_crosswords_transparent.png"
              alt="DCT Crosswords"
            />
          </button>
        )}
        <div className="nav">
          {session && !isPuzzlesListRoute && !isWrappedRoute ? (
            <>
              <button
                type="button"
                className={`btn ${isHome ? 'btnPrimary' : ''}`}
                onClick={goHome}
              >
                Puzzles
              </button>
              <button
                type="button"
                className={`btn ${isNewDesign ? 'btnPrimary' : ''}`}
                onClick={openNewPuzzleModal}
              >
                New puzzle
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  runGuarded(async () => {
                    await signOut();
                    navigate('/login');
                  });
                }}
              >
                Sign out
              </button>
            </>
          ) : null}
        </div>
      </div>

      <Routes>
        <Route
          path="/"
          element={
            <RequireAuth>
              <HomePage
                puzzles={puzzles}
                loading={listLoading}
                error={listError}
                onRefresh={() => void refresh()}
                onNewPuzzle={openNewPuzzleModal}
              />
            </RequireAuth>
          }
        />
        <Route path="/login" element={<CreatorLogin />} />
        <Route
          path="/design"
          element={
            <RequireAuth>
              <DesignNewPage
                startingTemplate={startingTemplate}
                setGridModalOpen={setGridModalOpen}
                setStartingTemplate={setStartingTemplate}
                onCancel={goHome}
                onSaved={handleSaved}
              />
            </RequireAuth>
          }
        />
        <Route
          path="/design/:id"
          element={
            <RequireAuth>
              <DesignEditPage
                puzzles={puzzles}
                listLoading={listLoading}
                onCancel={goHome}
                onSaved={handleSaved}
              />
            </RequireAuth>
          }
        />
        <Route path="/puzzles" element={<PublicPuzzlesPage />} />
        <Route path="/2026wrapped" element={<Wrapped2026Page />} />
        <Route path="/p/:slug" element={<PlayPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>

      <StartingGridModal
        open={gridModalOpen && !!session}
        onClose={() => {
          setGridModalOpen(false);
          if (location.pathname === '/design' && !startingTemplate) {
            navigate('/');
          }
        }}
        onCreate={(template) => {
          setStartingTemplate(template);
          setGridModalOpen(false);
          navigate('/design');
        }}
      />

      <PublishSuccessModal
        open={publishSuccess != null}
        puzzleTitle={publishSuccess?.title ?? ''}
        shareUrl={publishSuccess?.shareUrl ?? ''}
        onClose={() => setPublishSuccess(null)}
      />
    </div>
  );
}

function HomePage({
  puzzles,
  loading,
  error,
  onRefresh,
  onNewPuzzle,
}: {
  puzzles: Puzzle[];
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
  onNewPuzzle: () => void;
}) {
  const navigate = useNavigate();
  const [actionError, setActionError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Puzzle | null>(null);
  const [unpublishTarget, setUnpublishTarget] = useState<Puzzle | null>(null);
  const [leaderboardTarget, setLeaderboardTarget] = useState<Puzzle | null>(null);
  const [copiedPuzzleId, setCopiedPuzzleId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [unpublishing, setUnpublishing] = useState(false);

  const copyPuzzleLink = async (puzzle: Puzzle) => {
    if (!puzzle.slug) return;
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/p/${puzzle.slug}`);
      setCopiedPuzzleId(puzzle.id);
      window.setTimeout(() => {
        setCopiedPuzzleId((current) => (current === puzzle.id ? null : current));
      }, 2000);
    } catch {
      setCopiedPuzzleId(null);
    }
  };

  const confirmUnpublish = async () => {
    if (!unpublishTarget) return;
    setActionError(null);
    setUnpublishing(true);
    try {
      await setPuzzleStatus(unpublishTarget.id, 'draft');
      setUnpublishTarget(null);
      onRefresh();
    } catch (err) {
      setActionError(errorMessage(err));
    } finally {
      setUnpublishing(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setActionError(null);
    setDeleting(true);
    try {
      await deletePuzzle(deleteTarget.id);
      setDeleteTarget(null);
      onRefresh();
    } catch (err) {
      setActionError(errorMessage(err));
    } finally {
      setDeleting(false);
    }
  };

  if (loading) {
    return (
      <div className="panel">
        <div className="panelHeader">Saved puzzles</div>
        <div className="emptyState">
          <p className="subtle">Loading puzzles…</p>
        </div>
      </div>
    );
  }

  return (
    <div className="panel">
      <div className="panelHeader">Saved puzzles</div>
      {error || actionError ? (
        <div className="emptyState">
          <p className="loginError">{error || actionError}</p>
          <button type="button" className="btn" onClick={onRefresh}>
            Retry
          </button>
        </div>
      ) : puzzles.length === 0 ? (
        <div className="emptyState">
          <p>No puzzles yet.</p>
          <button type="button" className="btn btnPrimary" onClick={onNewPuzzle}>
            Create your first puzzle
          </button>
        </div>
      ) : (
        <ul className="puzzleList">
          {puzzles.map((p) => (
            <li key={p.id} className="puzzleRow">
              <div>
                <div className="puzzleTitleRow">
                  <button
                    type="button"
                    className="puzzleTitle"
                    onClick={() => navigate(`/design/${p.id}`)}
                  >
                    {p.title}
                  </button>
                  <span
                    className={`puzzleStatus ${p.status === 'published' ? 'isPublished' : 'isDraft'}`}
                  >
                    {p.status === 'published' ? 'Published' : 'Draft'}
                  </span>
                  {p.status === 'published' && p.slug ? (
                    <button
                      type="button"
                      className="copyPuzzleLink"
                      aria-label={copiedPuzzleId === p.id ? 'Copied!' : 'Copy solver link'}
                      title={copiedPuzzleId === p.id ? 'Copied!' : 'Copy solver link'}
                      onClick={() => void copyPuzzleLink(p)}
                    >
                      {copiedPuzzleId === p.id ? (
                        <Check size={14} aria-hidden />
                      ) : (
                        <Link2 size={14} aria-hidden />
                      )}
                    </button>
                  ) : null}
                </div>
                <div className="subtle">
                  {p.meta?.createdAtISO
                    ? formatHumanPuzzleListDate(p.meta.createdAtISO, p.status)
                    : p.slug}
                </div>
              </div>
              <div className="puzzleActions">
                <button
                  type="button"
                  className="toolbarControl"
                  aria-label="Edit"
                  title="Edit"
                  onClick={() => navigate(`/design/${p.id}`)}
                >
                  <PencilLine size={ROW_ACTION_ICON_SIZE} aria-hidden />
                </button>
                <button
                  type="button"
                  className="toolbarControl"
                  aria-label="Unpublish"
                  title={
                    p.status === 'published'
                      ? 'Unpublish'
                      : 'Publish this puzzle to enable Unpublish'
                  }
                  disabled={p.status !== 'published'}
                  onClick={() => setUnpublishTarget(p)}
                >
                  <EyeOff size={ROW_ACTION_ICON_SIZE} aria-hidden />
                </button>
                <button
                  type="button"
                  className="toolbarControl"
                  aria-label="Delete"
                  title="Delete"
                  onClick={() => setDeleteTarget(p)}
                >
                  <Trash2 size={ROW_ACTION_ICON_SIZE} aria-hidden />
                </button>
                <button
                  type="button"
                  className="toolbarControl"
                  aria-label="Play"
                  title={
                    p.status === 'published'
                      ? 'Play'
                      : 'Publish this puzzle to enable Play'
                  }
                  disabled={p.status !== 'published' || !p.slug}
                  onClick={() => navigate(`/p/${p.slug}`)}
                >
                  <Play size={ROW_ACTION_ICON_SIZE} aria-hidden />
                </button>
                <button
                  type="button"
                  className="toolbarControl"
                  aria-label="Leaderboard"
                  title={
                    p.status === 'published'
                      ? 'Leaderboard'
                      : 'Publish this puzzle to enable Leaderboard'
                  }
                  disabled={p.status !== 'published'}
                  onClick={() => setLeaderboardTarget(p)}
                >
                  <Trophy size={ROW_ACTION_ICON_SIZE} aria-hidden />
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <PuzzleLeaderboardModal
        open={leaderboardTarget != null}
        puzzle={leaderboardTarget}
        onClose={() => setLeaderboardTarget(null)}
      />

      <UnpublishConfirmModal
        open={unpublishTarget != null}
        puzzleTitle={unpublishTarget?.title ?? ''}
        unpublishing={unpublishing}
        onClose={() => {
          if (!unpublishing) setUnpublishTarget(null);
        }}
        onConfirm={() => void confirmUnpublish()}
      />

      <DeletePuzzleConfirmModal
        open={deleteTarget != null}
        puzzleTitle={deleteTarget?.title ?? ''}
        deleting={deleting}
        onClose={() => {
          if (!deleting) setDeleteTarget(null);
        }}
        onConfirm={() => void confirmDelete()}
      />
    </div>
  );
}

function DesignNewPage({
  startingTemplate,
  setGridModalOpen,
  setStartingTemplate,
  onCancel,
  onSaved,
}: {
  startingTemplate: Template | undefined;
  setGridModalOpen: (open: boolean) => void;
  setStartingTemplate: (t: Template | undefined) => void;
  onCancel: () => void;
  onSaved: (puzzle: Puzzle, action: 'draft' | 'published') => void | Promise<void>;
}) {
  // Open the template picker once when entering new-design without a template.
  // Do NOT depend on startingTemplate/gridModalOpen — clearing the template on
  // save would otherwise re-trigger and pop the modal on the puzzles list.
  useEffect(() => {
    if (!startingTemplate) {
      setGridModalOpen(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount-only
  }, []);

  if (!startingTemplate) {
    return null;
  }

  return (
    <PuzzleDesigner
      key={`${startingTemplate.size}-${startingTemplate.id}`}
      startingTemplate={startingTemplate}
      onCancel={() => {
        setStartingTemplate(undefined);
        onCancel();
      }}
      onSaved={onSaved}
    />
  );
}

function DesignEditPage({
  puzzles,
  listLoading,
  onCancel,
  onSaved,
}: {
  puzzles: Puzzle[];
  listLoading: boolean;
  onCancel: () => void;
  onSaved: (puzzle: Puzzle, action: 'draft' | 'published') => void | Promise<void>;
}) {
  const { id } = useParams<{ id: string }>();
  const fromList = useMemo(() => puzzles.find((p) => p.id === id), [puzzles, id]);
  const [fetched, setFetched] = useState<Puzzle | undefined>(undefined);
  const [fetching, setFetching] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);

  useEffect(() => {
    if (!id || fromList || listLoading) return;
    let cancelled = false;
    setFetching(true);
    getPuzzle(id)
      .then((p) => {
        if (!cancelled) setFetched(p);
      })
      .catch((err) => {
        if (!cancelled) setFetchError(errorMessage(err));
      })
      .finally(() => {
        if (!cancelled) setFetching(false);
      });
    return () => {
      cancelled = true;
    };
  }, [id, fromList, listLoading]);

  const puzzle = fromList ?? fetched;

  if (listLoading || fetching) {
    return (
      <div className="panel">
        <div className="emptyState">
          <p className="subtle">Loading puzzle…</p>
        </div>
      </div>
    );
  }

  if (fetchError || !puzzle) {
    return (
      <div className="panel">
        <div className="emptyState">
          <p>{fetchError ?? 'Puzzle not found.'}</p>
          <button type="button" className="btn" onClick={onCancel}>
            Back
          </button>
        </div>
      </div>
    );
  }

  return (
    <PuzzleDesigner
      key={puzzle.id}
      initial={puzzle}
      onCancel={onCancel}
      onSaved={onSaved}
    />
  );
}

function PublicPuzzlesPage() {
  const navigate = useNavigate();
  const [puzzles, setPuzzles] = useState<Puzzle[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [leaderboardTarget, setLeaderboardTarget] = useState<Puzzle | null>(null);

  useEffect(() => {
    let cancelled = false;
    listPublishedPuzzles()
      .then((next) => {
        if (!cancelled) setPuzzles(next);
      })
      .catch((err) => {
        if (!cancelled) setError(errorMessage(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="panel">
      <div className="panelHeader">Puzzles</div>
      {loading ? (
        <div className="emptyState">
          <p className="subtle">Loading puzzles…</p>
        </div>
      ) : error ? (
        <div className="emptyState">
          <p className="loginError">{error}</p>
        </div>
      ) : puzzles.length === 0 ? (
        <div className="emptyState">
          <p className="subtle">No puzzles yet.</p>
        </div>
      ) : (
        <ul className="puzzleList">
          {puzzles.map((p) => (
            <li key={p.id} className="puzzleRow">
              <div>
                <button
                  type="button"
                  className="puzzleTitle"
                  onClick={() => navigate(`/p/${p.slug}`)}
                >
                  {p.title}
                </button>
                {p.meta?.createdAtISO ? (
                  <div className="subtle">{formatPublicPuzzleDate(p.meta.createdAtISO)}</div>
                ) : null}
              </div>
              <div className="puzzleActions">
                <button
                  type="button"
                  className="toolbarControl"
                  aria-label="Play"
                  title="Play"
                  onClick={() => navigate(`/p/${p.slug}`)}
                >
                  <Play size={ROW_ACTION_ICON_SIZE} aria-hidden />
                </button>
                <button
                  type="button"
                  className="toolbarControl"
                  aria-label="Leaderboard"
                  title="Leaderboard"
                  onClick={() => setLeaderboardTarget(p)}
                >
                  <Trophy size={ROW_ACTION_ICON_SIZE} aria-hidden />
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <PuzzleLeaderboardModal
        open={leaderboardTarget != null}
        puzzle={leaderboardTarget}
        onClose={() => setLeaderboardTarget(null)}
      />
    </div>
  );
}

function PlayPage() {
  const { slug } = useParams<{ slug: string }>();
  const navigate = useNavigate();
  const [playing, setPlaying] = useState<Puzzle | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [solverName, setSolverName] = useState<string | null>(() => {
    const stored = localStorage.getItem(SOLVER_NAME_KEY);
    return stored?.trim() ? stored.trim() : null;
  });
  const [showNameGate, setShowNameGate] = useState(() => {
    const stored = localStorage.getItem(SOLVER_NAME_KEY);
    return !stored?.trim();
  });
  const [nameDraft, setNameDraft] = useState('');

  useEffect(() => {
    if (!slug) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    getPuzzleBySlug(slug)
      .then((p) => {
        if (!cancelled) setPlaying(p);
      })
      .catch((err) => {
        if (!cancelled) setError(errorMessage(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [slug]);

  const beginWithName = () => {
    const trimmed = nameDraft.trim();
    if (!trimmed) return;
    localStorage.setItem(SOLVER_NAME_KEY, trimmed);
    setSolverName(trimmed);
    setShowNameGate(false);
    setNameDraft('');
  };

  if (loading) {
    return (
      <div className="panel">
        <div className="emptyState">
          <p className="subtle">Loading puzzle…</p>
        </div>
      </div>
    );
  }

  if (playing && showNameGate) {
    return (
      <div className="panel solverGate">
        <div className="emptyState">
          <div className="title" style={{ fontSize: 20, marginBottom: 8 }}>
            {playing.title}
          </div>
          <p className="subtle" style={{ marginBottom: 16 }}>
            Enter your name to start the timer and join the leaderboard.
          </p>
          <form
            className="solverGateForm"
            onSubmit={(e) => {
              e.preventDefault();
              beginWithName();
            }}
          >
            <label className="loginField">
              <span className="fieldLabel">Your name</span>
              <input
                type="text"
                value={nameDraft}
                onChange={(e) => setNameDraft(e.target.value)}
                autoFocus
                maxLength={64}
                placeholder="e.g. Alex"
              />
            </label>
            <button type="submit" className="btn btnPrimary" disabled={!nameDraft.trim()}>
              Start
            </button>
          </form>
        </div>
      </div>
    );
  }

  if (playing && solverName) {
    return (
      <CrosswordPlayer puzzle={playing} solverName={solverName} />
    );
  }

  return (
    <div className="panel">
      <div className="emptyState">
        <p>{error ?? 'Puzzle not found.'}</p>
        <button type="button" className="btn" onClick={() => navigate('/')}>
          Back
        </button>
      </div>
    </div>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <AppShell />
      </AuthProvider>
    </BrowserRouter>
  );
}
