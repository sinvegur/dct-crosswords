import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { CheckCheck, ChevronLeft, ChevronRight, ZoomIn, ZoomOut } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { Puzzle } from './types';
import { findClueLinkGroup, sanitizeClueLinks } from './types';
import { type Direction, type Entry, computeEntries } from './engine';
import {
  getAttemptRank,
  getLeaderboard,
  submitAttempt,
  type LeaderboardEntry,
} from '@/lib/storage';
import { useIsMobile } from '@/lib/useIsMobile';

const SOLVER_NAME_KEY = 'dct-crosswords:solverName';
const TIMER_HIDDEN_KEY = 'dct-crosswords:timerHidden';

// JS timers freeze in the background. iOS Safari often never reports the
// page as hidden when you swipe to the home screen — it may fire pagehide
// then an immediate pageshow for the app-switcher snapshot, then freeze.
// A gap bigger than two 1s ticks (or a stale lastAliveAt after reload) is
// the reliable signal that away time should be skipped.
const AWAY_GAP_MS = 2000;

const QWERTY_ROWS = [
  ['Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P'],
  ['A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L'],
  ['Z', 'X', 'C', 'V', 'B', 'N', 'M'],
] as const;

const TURKISH_EXTRA_LETTERS = ['Ç', 'Ğ', 'İ', 'Ö', 'Ş', 'Ü'] as const;

function idxOf(size: number, row: number, col: number) {
  return row * size + col;
}

function posOf(size: number, index: number) {
  return { row: Math.floor(index / size), col: index % size };
}

function keyOf(row: number, col: number) {
  return `${row},${col}`;
}

function clueKey(direction: Direction, number: number) {
  return `${direction}:${number}`;
}

function normalizeLetter(raw: string) {
  const trimmed = raw.replace(/\s+/g, '');
  if (!trimmed) return '';
  const ch = trimmed[trimmed.length - 1];
  // A physical (EN) keyboard can only ever send plain ASCII "i"/"I" - there's
  // no way to type the Turkish dotless "ı" or dotted "İ" directly, same as
  // every other Turkish-specific letter. Turkish-locale uppercasing turns
  // lowercase "i" into "İ" (correct for real Turkish text, but not what
  // someone pressing the plain "I" key expects). Map straight to dotless "I"
  // instead; typing the actual "İ" stays only reachable via the on-screen
  // keyboard's dedicated key, consistent with Ç/Ğ/Ö/Ş/Ü.
  if (ch === 'i' || ch === 'I') return 'I';
  return ch.toLocaleUpperCase('tr-TR');
}

// Solvers reach the grid from whatever keyboard they happen to have, and an
// English one cannot produce İ Ç Ğ Ö Ş Ü at all. A Turkish letter and its
// plain ASCII counterpart therefore have to satisfy each other when checking
// an answer - in both directions, since older puzzles were built with plain I
// where Turkish spelling wants İ. This is a comparison rule only: what the
// solver typed is still what gets displayed while solving.
const LETTER_FOLD: Record<string, string> = {
  İ: 'I', ı: 'I', i: 'I',
  Ç: 'C', ç: 'C',
  Ğ: 'G', ğ: 'G',
  Ö: 'O', ö: 'O',
  Ş: 'S', ş: 'S',
  Ü: 'U', ü: 'U',
};

function foldLetter(ch: string) {
  return LETTER_FOLD[ch] ?? ch;
}

// Matching ASCII/Turkish forms snap to the builder's spelling as soon as
// they are typed. That does confirm the letter is correct. Accepted: Check
// already marks every right/wrong cell for free with no penalty, and
// attempts only store name and time.
function storedLetterForCell(typed: string, solution: string | undefined) {
  if (!typed) return '';
  if (solution && solution !== '#' && foldLetter(typed) === foldLetter(solution)) {
    return solution;
  }
  return typed;
}

function snapFilledToBuilderSpelling(filled: string[], solutionChars: string[]) {
  return filled.map((ch, i) => storedLetterForCell(ch, solutionChars[i]));
}

export function formatElapsedMs(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${min}:${sec.toString().padStart(2, '0')}`;
}

export { SOLVER_NAME_KEY };

function SolverTimer({
  startAtMs,
  solved,
  elapsedMs,
  pausedAt,
  onAway,
  hidden,
  onToggleHidden,
}: {
  startAtMs: number;
  solved: boolean;
  elapsedMs: number | null;
  pausedAt: number | null;
  onAway: (gapMs: number) => void;
  hidden: boolean;
  onToggleHidden: () => void;
}) {
  // Isolated so the once-a-second tick only re-renders this small display,
  // not the whole CrosswordPlayer (and its full cell grid) every second.
  const [now, setNow] = useState(() => Date.now());
  const lastTickRef = useRef(Date.now());

  useEffect(() => {
    const t = Date.now();
    setNow(t);
    lastTickRef.current = t;
    if (solved || pausedAt != null) return;
    const id = window.setInterval(() => {
      const next = Date.now();
      const gap = next - lastTickRef.current;
      lastTickRef.current = next;
      if (gap > AWAY_GAP_MS) onAway(gap);
      setNow(next);
    }, 1000);
    return () => window.clearInterval(id);
  }, [startAtMs, solved, pausedAt, onAway]);

  const liveElapsedMs = solved ? elapsedMs : (pausedAt ?? now) - startAtMs;
  const text = formatElapsedMs(liveElapsedMs ?? now - startAtMs);

  // Finishing always reveals the time. Hiding it is about pressure while
  // solving; the time you finished on is the part worth seeing.
  if (solved) {
    return (
      <div className="solverTimer" aria-live="polite">
        {text}
      </div>
    );
  }

  // The digits are the toggle. There is no room for a separate button in this
  // row on mobile - Check is already down to an icon there - and reusing the
  // digits costs no layout at either width.
  return (
    <button
      type="button"
      className={`solverTimer solverTimerToggle ${hidden ? 'isHidden' : ''}`}
      aria-pressed={hidden}
      aria-label={hidden ? 'Show timer' : 'Hide timer'}
      title={hidden ? 'Show timer' : 'Hide timer'}
      onClick={onToggleHidden}
    >
      {/* The real digits always size the box, so hiding them cannot move
          anything beside it - at any duration, at either font size. The
          placeholder is laid over the top rather than swapped in. */}
      <span className="solverTimerValue" aria-live="polite">
        {text}
      </span>
      {hidden ? (
        <span className="solverTimerMask" aria-hidden="true">
          –:––
        </span>
      ) : null}
    </button>
  );
}

// Returns a function with a stable identity that always calls the latest
// `fn` passed in. Lets event handlers stay fresh (correct closures) while
// letting memoized children (GridCell) treat the handler prop as unchanged
// across renders, instead of busting memoization every render.
function useStableCallback<Args extends unknown[]>(fn: (...args: Args) => void) {
  const fnRef = useRef(fn);
  useEffect(() => {
    fnRef.current = fn;
  });
  return useCallback((...args: Args) => {
    fnRef.current(...args);
  }, []);
}

type GridCellProps = {
  cellIndex: number;
  value: string;
  numAtCell: number | null;
  showNumber: boolean;
  isActiveCell: boolean;
  isCurrentCell: boolean;
  isLocked: boolean;
  isWrong: boolean;
  isCircled: boolean;
  isLinked: boolean;
  isMobile: boolean;
  renderStaticText?: boolean;
  fontSizePx: number | null;
  inputsRef: React.RefObject<Array<HTMLInputElement | null>>;
  onMouseDownCell: (cellIndex: number) => void;
  onPickCell: (cellIndex: number, opts?: { fromClick?: boolean }) => void;
  onFocusCell: (cellIndex: number) => void;
  onChangeCell: (cellIndex: number, raw: string) => void;
  onKeyDownCell: (cellIndex: number, e: React.KeyboardEvent<HTMLInputElement>) => void;
};

const GridCell = memo(function GridCell({
  cellIndex,
  value,
  numAtCell,
  showNumber,
  isActiveCell,
  isCurrentCell,
  isLocked,
  isWrong,
  isLinked,
  isCircled,
  isMobile,
  renderStaticText,
  fontSizePx,
  inputsRef,
  onMouseDownCell,
  onPickCell,
  onFocusCell,
  onChangeCell,
  onKeyDownCell,
}: GridCellProps) {
  return (
    <div
      className={`cell ${isLinked ? 'cellLinked' : ''} ${isActiveCell ? 'cellActive' : ''} ${
        isCurrentCell ? 'cellCurrent' : ''
      } ${isLocked ? 'cellLocked' : ''} ${isWrong ? 'cellWrong' : ''} ${
        isCircled ? 'cellCircled' : ''
      }`}
      onMouseDown={() => onMouseDownCell(cellIndex)}
      onClick={() => onPickCell(cellIndex, { fromClick: true })}
    >
      {showNumber && numAtCell != null ? <div className="cellNumber">{numAtCell}</div> : null}
      {renderStaticText ? (
        <span
          className="cellValue"
          style={fontSizePx != null ? { fontSize: `${fontSizePx}px` } : undefined}
        >
          {value}
        </span>
      ) : (
        <input
          ref={(el) => {
            inputsRef.current[cellIndex] = el;
          }}
          value={value}
          maxLength={1}
          inputMode={isMobile ? 'none' : undefined}
          autoCorrect="off"
          spellCheck={false}
          style={fontSizePx != null ? { fontSize: `${fontSizePx}px` } : undefined}
          onFocus={() => onFocusCell(cellIndex)}
          onClick={
            isMobile
              ? undefined
              : (e) => {
                  // A mouse click leaves an unselected caret in a maxLength=1
                  // input, and a full input silently rejects the next keystroke
                  // unless its character is selected - so a clicked cell could
                  // not be overwritten without deleting first. Selecting here,
                  // on click (after mouseup, so the browser cannot collapse it
                  // again), makes typing replace the letter like every other
                  // navigation path already does via focusCell.
                  e.currentTarget.select();
                }
          }
          onChange={(e) => onChangeCell(cellIndex, e.target.value)}
          onKeyDown={(e) => onKeyDownCell(cellIndex, e)}
        />
      )}
    </div>
  );
});

function progressKey(puzzleId: string) {
  return `dct-crosswords:progress:${puzzleId}`;
}

function parseTimestamp(value: unknown, min: number) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min) return null;
  return value;
}

function loadProgress(
  puzzleId: string,
  cellCount: number,
): {
  filled: string[];
  startAtMs: number;
  locked: number[];
  pausedAt: number | null;
  lastAliveAt: number | null;
  solved: boolean;
  elapsedMs: number | null;
  attemptId: string | null;
} | null {
  try {
    const raw = localStorage.getItem(progressKey(puzzleId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as {
      filled?: unknown;
      startAtMs?: unknown;
      locked?: unknown;
      pausedAt?: unknown;
      lastAliveAt?: unknown;
      solved?: unknown;
      elapsedMs?: unknown;
      attemptId?: unknown;
    };
    if (!Array.isArray(parsed.filled) || parsed.filled.length !== cellCount) return null;
    if (!parsed.filled.every((c) => typeof c === 'string')) return null;
    if (
      typeof parsed.startAtMs !== 'number' ||
      !Number.isFinite(parsed.startAtMs) ||
      parsed.startAtMs <= 0
    ) {
      return null;
    }
    let locked: number[] = [];
    if (Array.isArray(parsed.locked)) {
      const valid = parsed.locked.every(
        (i) => typeof i === 'number' && Number.isInteger(i) && i >= 0 && i < cellCount,
      );
      if (valid) locked = parsed.locked as number[];
    }
    const pausedAt = parseTimestamp(parsed.pausedAt, parsed.startAtMs);
    const lastAliveAt = parseTimestamp(parsed.lastAliveAt, parsed.startAtMs);
    // A finished record is only trustworthy with a time attached - restoring a
    // results screen that has no time to show would be worse than starting over.
    const elapsedMs =
      typeof parsed.elapsedMs === 'number' &&
      Number.isFinite(parsed.elapsedMs) &&
      parsed.elapsedMs >= 0
        ? parsed.elapsedMs
        : null;
    const solved = parsed.solved === true && elapsedMs != null;
    const attemptId =
      solved && typeof parsed.attemptId === 'string' && parsed.attemptId ? parsed.attemptId : null;
    return {
      filled: parsed.filled as string[],
      startAtMs: parsed.startAtMs,
      locked,
      pausedAt,
      lastAliveAt,
      solved,
      elapsedMs: solved ? elapsedMs : null,
      attemptId,
    };
  } catch {
    return null;
  }
}

function adjustStartAtMs(
  startAtMs: number,
  pausedAt: number | null | undefined,
  lastAliveAt: number | null | undefined,
) {
  if (pausedAt != null) return startAtMs + Math.max(0, Date.now() - pausedAt);
  if (lastAliveAt != null && Date.now() - lastAliveAt > AWAY_GAP_MS) {
    return startAtMs + (Date.now() - lastAliveAt);
  }
  return startAtMs;
}

function saveProgress(
  puzzleId: string,
  filled: string[],
  startAtMs: number,
  locked: Iterable<number>,
  pausedAt: number | null,
  lastAliveAt: number | null,
) {
  localStorage.setItem(
    progressKey(puzzleId),
    JSON.stringify({
      filled,
      startAtMs,
      locked: Array.from(locked),
      ...(pausedAt != null ? { pausedAt } : {}),
      ...(lastAliveAt != null ? { lastAliveAt } : {}),
    }),
  );
}

// Finishing used to delete the record, which left a returning solver with a
// blank grid and no sign they had ever played. Same key, same shape, plus what
// the results screen needs to come back: the time, and the leaderboard row id.
function saveSolved(
  puzzleId: string,
  filled: string[],
  startAtMs: number,
  locked: Iterable<number>,
  elapsedMs: number,
) {
  localStorage.setItem(
    progressKey(puzzleId),
    JSON.stringify({
      filled,
      startAtMs,
      locked: Array.from(locked),
      solved: true,
      elapsedMs,
    }),
  );
}

// The attempt id only exists once the insert comes back, after saveSolved has
// already written the record. Merge it in rather than rewriting from state.
function storeAttemptId(puzzleId: string, attemptId: string) {
  try {
    const raw = localStorage.getItem(progressKey(puzzleId));
    if (!raw) return;
    const parsed = JSON.parse(raw) as { solved?: unknown };
    if (parsed?.solved !== true) return;
    localStorage.setItem(progressKey(puzzleId), JSON.stringify({ ...parsed, attemptId }));
  } catch {
    /* A record we cannot parse is one the next load discards anyway. */
  }
}

type Props = {
  puzzle: Puzzle;
  solverName: string;
};

export function CrosswordPlayer({ puzzle, solverName }: Props) {
  const isMobile = useIsMobile();
  const size = puzzle.size;
  const isLargeGrid = size > 15;
  const isZoomableGrid = size >= 15;
  const cellCount = size * size;
  const computed = useMemo(() => computeEntries(puzzle.solutionGrid), [puzzle.id]);
  const circledCells = useMemo(
    () => new Set(puzzle.clues.circles ?? []),
    [puzzle.id, puzzle.clues.circles],
  );
  const solutionChars = useMemo(() => puzzle.solutionGrid.flatMap((r) => r.split('')), [puzzle.solutionGrid]);

  const blockSet = useMemo(() => {
    const set = new Set<number>();
    for (let i = 0; i < solutionChars.length; i++) {
      if (solutionChars[i] === '#') set.add(i);
    }
    return set;
  }, [solutionChars]);

  const [filled, setFilled] = useState<string[]>(() => {
    const saved = loadProgress(puzzle.id, cellCount);
    const raw = saved?.filled ?? Array.from({ length: cellCount }, () => '');
    return snapFilledToBuilderSpelling(raw, solutionChars);
  });

  // Guards the results pipeline, not the insert specifically: a restored solve
  // runs it to refresh the leaderboard while deliberately skipping the insert.
  const resultsStartedRef = useRef(false);

  const inputsRef = useRef<Array<HTMLInputElement | null>>([]);
  const clueRowRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const clickStartedOnActiveCellRef = useRef(false);
  const skipNextFocusPickRef = useRef(false);

  // Mobile grid sizing is measured directly in JS (ResizeObserver) rather
  // than relying on CSS container queries (container-type/cqw/cqi) - can't
  // confirm those behave identically on every real device, and a plain
  // pixel measurement has no such ambiguity. Desktop keeps its existing
  // cqmin-based CSS sizing, which hasn't shown this problem.
  const gridSlotRef = useRef<HTMLDivElement | null>(null);
  const [gridSlotPx, setGridSlotPx] = useState<number | null>(null);

  useEffect(() => {
    if (!isMobile) return;
    const el = gridSlotRef.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width;
      if (width) setGridSlotPx(width);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [isMobile]);

  const cellPx = !isLargeGrid && isMobile && gridSlotPx ? (gridSlotPx - 24) / size : null;
  // Grids >= 15x15 support a zoomed + auto-panning mobile viewport on phones.
  // 21x21 uses 1px shared grid lines and opens zoomed in by default; 15x15
  // keeps its standard full-fit default and offers 1-tap zoom in.
  const zoomGridGap = isLargeGrid ? 1 : 2;
  const zoomGridBorder = isLargeGrid ? 1 : 0;
  const zoomGridOverhead = (size - 1) * zoomGridGap + zoomGridBorder * 2;
  const mobileViewportPx =
    isZoomableGrid && isMobile && gridSlotPx
      ? isLargeGrid
        ? Math.min(Math.max(240, gridSlotPx - 12), 560)
        : Math.max(240, gridSlotPx - 24)
      : null;
  const overviewCellPx =
    mobileViewportPx != null ? (mobileViewportPx - zoomGridOverhead) / size : null;
  const zoomCellPx =
    mobileViewportPx != null
      ? isLargeGrid
        ? Math.max(26, Math.min(32, Math.floor((mobileViewportPx - zoomGridOverhead) / 11.5)))
        : Math.max(28, Math.min(34, Math.floor((mobileViewportPx - zoomGridOverhead) / 10)))
      : null;

  const [mobileZoomed, setMobileZoomed] = useState(() => size > 15);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isDraggingPan, setIsDraggingPan] = useState(false);
  const panDragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    moved: boolean;
  } | null>(null);
  const suppressNextCellClickRef = useRef(false);

  const [activeDirection, setActiveDirection] = useState<Direction>('across');
  const [activeEntryNumber, setActiveEntryNumber] = useState<number | null>(null);
  const [activeCellIndex, setActiveCellIndex] = useState<number | null>(null);

  const activeEntry = useMemo(() => {
    if (activeEntryNumber == null) return undefined;
    return computed.entryByNumberDirection(activeDirection, activeEntryNumber);
  }, [computed, activeDirection, activeEntryNumber]);

  const activeEntryCellIndices = useMemo(() => {
    if (!activeEntry) return new Set<number>();
    return new Set(activeEntry.cells.map((c) => idxOf(size, c.row, c.col)));
  }, [activeEntry, size]);

  const validLinks = useMemo(
    () => sanitizeClueLinks(puzzle.clues.links, computed.allEntries),
    [puzzle.clues.links, computed],
  );

  const [startAtMs, setStartAtMs] = useState(() => {
    const saved = loadProgress(puzzle.id, cellCount);
    return adjustStartAtMs(saved?.startAtMs ?? Date.now(), saved?.pausedAt, saved?.lastAliveAt);
  });
  const [elapsedMs, setElapsedMs] = useState<number | null>(
    () => loadProgress(puzzle.id, cellCount)?.elapsedMs ?? null,
  );
  const [solved, setSolved] = useState(() => loadProgress(puzzle.id, cellCount)?.solved ?? false);
  const [pausedAt, setPausedAt] = useState<number | null>(null);
  const pausedAtRef = useRef<number | null>(null);
  const lastAliveRef = useRef(Date.now());
  const lastPageHideAtRef = useRef(0);
  const solvedRef = useRef(false);
  const puzzleIdRef = useRef(puzzle.id);
  const filledRef = useRef(filled);
  const startAtMsRef = useRef(startAtMs);
  const [resultsView, setResultsView] = useState<'leaderboard' | 'grid'>('leaderboard');
  const [lockedCells, setLockedCells] = useState<Set<number>>(() => {
    const saved = loadProgress(puzzle.id, cellCount);
    return new Set(saved?.locked ?? []);
  });
  const lockedCellsRef = useRef(lockedCells);
  const [wrongCells, setWrongCells] = useState<Set<number>>(new Set());

  const linkedCellIndices = useMemo(() => {
    const set = new Set<number>();
    if (solved || activeEntryNumber == null) return set;
    const group = findClueLinkGroup(validLinks, activeDirection, activeEntryNumber);
    if (!group) return set;
    for (const member of group) {
      if (member.direction === activeDirection && member.number === activeEntryNumber) continue;
      const entry = computed.entryByNumberDirection(member.direction, member.number);
      if (!entry) continue;
      for (const cell of entry.cells) {
        const idx = idxOf(size, cell.row, cell.col);
        if (activeEntryCellIndices.has(idx)) continue;
        set.add(idx);
      }
    }
    return set;
  }, [
    solved,
    computed,
    validLinks,
    activeDirection,
    activeEntryNumber,
    activeEntryCellIndices,
    size,
  ]);

  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [userRank, setUserRank] = useState<number | null>(null);
  const [attemptId, setAttemptId] = useState<string | null>(
    () => loadProgress(puzzle.id, cellCount)?.attemptId ?? null,
  );
  const attemptIdRef = useRef<string | null>(attemptId);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [resultsLoading, setResultsLoading] = useState(false);
  const youRowRef = useRef<HTMLLIElement | null>(null);

  const [timerHidden, setTimerHidden] = useState(() => {
    try {
      return localStorage.getItem(TIMER_HIDDEN_KEY) === '1';
    } catch {
      return false;
    }
  });
  const [bestTimeMs, setBestTimeMs] = useState<number | null>(null);
  const [showTurkishKeys, setShowTurkishKeys] = useState(false);

  const zoomThresholdPx = isLargeGrid ? 25 : 26;
  const canZoomMobile =
    isMobile &&
    isZoomableGrid &&
    !solved &&
    overviewCellPx != null &&
    overviewCellPx < zoomThresholdPx;
  const isZoomedMobile = canZoomMobile && mobileZoomed && zoomCellPx != null;
  const mobileRenderedGridPx =
    isZoomableGrid && isMobile && mobileViewportPx != null
      ? isZoomedMobile && zoomCellPx != null
        ? zoomCellPx * size + zoomGridOverhead
        : mobileViewportPx
      : null;
  const renderStaticTextOnMobile = isMobile && (isLargeGrid || isZoomedMobile);
  const fontSizePx = !isMobile
    ? null
    : isZoomedMobile && zoomCellPx != null
      ? Math.max(17, Math.round(zoomCellPx * 0.64))
      : isLargeGrid
        ? overviewCellPx != null
          ? Math.max(9, Math.floor(overviewCellPx * 0.64))
          : null
        : cellPx
          ? Math.max(16, cellPx * 0.6)
          : null;
  const showCellNumbers = !isMobile
    ? true
    : isZoomedMobile && zoomCellPx != null
      ? zoomCellPx >= 26
      : !isLargeGrid && (cellPx == null || cellPx >= 30);

  const clampPan = useCallback(
    (x: number, y: number) => {
      if (mobileViewportPx == null || mobileRenderedGridPx == null) return { x: 0, y: 0 };
      const minPan = Math.min(0, mobileViewportPx - mobileRenderedGridPx);
      return {
        x: Math.max(minPan, Math.min(0, x)),
        y: Math.max(minPan, Math.min(0, y)),
      };
    },
    [mobileViewportPx, mobileRenderedGridPx],
  );

  // Auto-pan the zoomed mobile grid so the active word (or active cell with
  // look-ahead for long entries) stays smoothly framed.
  useEffect(() => {
    if (!isZoomedMobile || activeCellIndex == null || mobileViewportPx == null || zoomCellPx == null) {
      setPan({ x: 0, y: 0 });
      return;
    }
    const stride = zoomCellPx + zoomGridGap;
    const { row, col } = posOf(size, activeCellIndex);
    const cellCenterX = zoomGridBorder + col * stride + zoomCellPx / 2;
    const cellCenterY = zoomGridBorder + row * stride + zoomCellPx / 2;

    let targetX = mobileViewportPx / 2 - cellCenterX;
    let targetY = mobileViewportPx / 2 - cellCenterY;

    if (activeEntry) {
      const wordSpan = activeEntry.length * stride - zoomGridGap;
      if (activeDirection === 'across') {
        if (wordSpan <= mobileViewportPx - stride) {
          const wordCenterX =
            zoomGridBorder + (activeEntry.start.col + activeEntry.length / 2) * stride - zoomGridGap / 2;
          targetX = mobileViewportPx / 2 - wordCenterX;
        } else {
          targetX = mobileViewportPx * 0.42 - cellCenterX;
        }
      } else {
        if (wordSpan <= mobileViewportPx - stride) {
          const wordCenterY =
            zoomGridBorder + (activeEntry.start.row + activeEntry.length / 2) * stride - zoomGridGap / 2;
          targetY = mobileViewportPx / 2 - wordCenterY;
        } else {
          targetY = mobileViewportPx * 0.42 - cellCenterY;
        }
      }
    }

    setPan(clampPan(targetX, targetY));
  }, [
    isZoomedMobile,
    activeCellIndex,
    activeEntry,
    activeDirection,
    mobileViewportPx,
    zoomCellPx,
    zoomGridGap,
    zoomGridBorder,
    size,
    clampPan,
  ]);

  const handleViewportPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!isZoomedMobile) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    panDragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      originX: pan.x,
      originY: pan.y,
      moved: false,
    };
  };

  const handleViewportPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = panDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (!drag.moved) {
      if (Math.hypot(dx, dy) < 8) return;
      drag.moved = true;
      setIsDraggingPan(true);
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        /* Synthetic/unpaired pointer events can reject capture; tracking still works. */
      }
    }
    setPan(clampPan(drag.originX + dx, drag.originY + dy));
  };

  const finishViewportDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = panDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    panDragRef.current = null;
    if (drag.moved) {
      suppressNextCellClickRef.current = true;
      setIsDraggingPan(false);
      window.setTimeout(() => {
        suppressNextCellClickRef.current = false;
      }, 80);
    }
  };

  const handleViewportClickCapture = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!suppressNextCellClickRef.current) return;
    suppressNextCellClickRef.current = false;
    e.stopPropagation();
    e.preventDefault();
  };

  useEffect(() => {
    const saved = loadProgress(puzzle.id, cellCount);
    const nextFilled = snapFilledToBuilderSpelling(
      saved?.filled ?? Array.from({ length: cellCount }, () => ''),
      solutionChars,
    );
    setFilled(nextFilled);
    const firstAcross = computed.entriesAcross[0];
    if (firstAcross) {
      const entryIndices = firstAcross.cells.map((c) => idxOf(size, c.row, c.col));
      const targetCell = entryIndices.find((idx) => !nextFilled[idx]) ?? entryIndices[0]!;
      setActiveDirection('across');
      setActiveEntryNumber(firstAcross.number);
      setActiveCellIndex(targetCell);
      focusCell(targetCell);
    } else {
      setActiveDirection('across');
      setActiveEntryNumber(null);
      setActiveCellIndex(null);
    }
    const nextStart = adjustStartAtMs(
      saved?.startAtMs ?? Date.now(),
      saved?.pausedAt,
      saved?.lastAliveAt,
    );
    setStartAtMs(nextStart);
    startAtMsRef.current = nextStart;
    lastAliveRef.current = Date.now();
    setLockedCells(new Set(saved?.locked ?? []));
    setWrongCells(new Set());
    const restoredSolved = saved?.solved ?? false;
    setSolved(restoredSolved);
    solvedRef.current = restoredSolved;
    if (document.hidden) {
      const now = Date.now();
      pausedAtRef.current = now;
      setPausedAt(now);
    } else {
      pausedAtRef.current = null;
      setPausedAt(null);
    }
    setResultsView('leaderboard');
    setElapsedMs(restoredSolved ? saved!.elapsedMs : null);
    setLeaderboard([]);
    setUserRank(null);
    const restoredAttemptId = restoredSolved ? (saved!.attemptId ?? null) : null;
    setAttemptId(restoredAttemptId);
    attemptIdRef.current = restoredAttemptId;
    setSubmitError(null);
    setMobileZoomed(size > 15);
    setPan({ x: 0, y: 0 });
    resultsStartedRef.current = false;
  }, [puzzle.id, cellCount, computed, size, solutionChars]);

  // Re-select the focused cell's letter after every edit. The inputs are
  // maxLength=1, so once one holds a character an unselected caret sits
  // *after* it and the browser silently rejects the next keystroke.
  // focusCell selects on every move, which covered this while typing always
  // advanced - but on a word's last square the cursor now deliberately stays
  // put, so without this a second letter there would do nothing at all.
  useEffect(() => {
    // Desktop only. On mobile, letters come from the on-screen keyboard via
    // handleKeyboardLetter, which calls onCellInputChange directly and never
    // touches the DOM input - so maxLength can't block anything and there is
    // nothing to work around. Selecting there only makes iOS paint its own
    // selection box over the letter, which ::selection can't suppress.
    if (isMobile) return;
    const el = document.activeElement as HTMLInputElement | null;
    if (!el || el.tagName !== 'INPUT') return;
    if (!inputsRef.current.includes(el)) return;
    el.select();
  }, [filled, isMobile]);

  puzzleIdRef.current = puzzle.id;
  filledRef.current = filled;
  startAtMsRef.current = startAtMs;
  lockedCellsRef.current = lockedCells;
  solvedRef.current = solved;
  attemptIdRef.current = attemptId;

  useEffect(() => {
    if (solved) return;
    saveProgress(
      puzzle.id,
      filled,
      startAtMs,
      lockedCells,
      pausedAtRef.current,
      lastAliveRef.current,
    );
  }, [filled, startAtMs, lockedCells, puzzle.id, solved, pausedAt]);

  const persistProgress = (pausedAt: number | null) => {
    if (solvedRef.current) return;
    lastAliveRef.current = pausedAt ?? Date.now();
    saveProgress(
      puzzleIdRef.current,
      filledRef.current,
      startAtMsRef.current,
      lockedCellsRef.current,
      pausedAt,
      lastAliveRef.current,
    );
  };

  const skipGap = (gapMs: number) => {
    if (solvedRef.current || gapMs <= 0) return;
    const next = startAtMsRef.current + gapMs;
    startAtMsRef.current = next;
    setStartAtMs(next);
  };

  const onAway = useStableCallback((gapMs: number) => {
    skipGap(gapMs);
    persistProgress(pausedAtRef.current);
  });

  // Pause while the tab/app is not displayed (desktop hidden tab or mobile
  // background). Window blur is ignored on purpose: a still-visible window
  // on another monitor should keep running.
  //
  // iOS swipe-to-home often never sets document.hidden. It may fire pagehide
  // then an immediate pageshow for the app-switcher snapshot, then freeze
  // JS. Ignore that fake resume; a 1s heartbeat unpauses once the page is
  // actually visible again, and SolverTimer skips any frozen gap.
  useEffect(() => {
    const pause = () => {
      if (solvedRef.current || pausedAtRef.current != null) return;
      const now = Date.now();
      lastPageHideAtRef.current = now;
      pausedAtRef.current = now;
      setPausedAt(now);
      persistProgress(now);
    };

    const resume = () => {
      if (document.hidden) return;
      if (Date.now() - lastPageHideAtRef.current < 500) return;
      const paused = pausedAtRef.current;
      if (paused == null) return;
      pausedAtRef.current = null;
      setPausedAt(null);
      skipGap(Date.now() - paused);
      persistProgress(null);
    };

    const onVisibility = () => {
      if (document.hidden) pause();
      else resume();
    };

    const beat = () => {
      if (solvedRef.current || document.hidden) return;
      if (pausedAtRef.current != null) {
        resume();
        return;
      }
      persistProgress(null);
    };

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', pause);
    window.addEventListener('pageshow', resume);
    window.addEventListener('focus', resume);
    const beatId = window.setInterval(beat, 1000);
    if (document.hidden) pause();

    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', pause);
      window.removeEventListener('pageshow', resume);
      window.removeEventListener('focus', resume);
      window.clearInterval(beatId);
    };
  }, []);

  useEffect(() => {
    const key = `dct-crosswords:bestTime:${puzzle.id}`;
    const raw = localStorage.getItem(key);
    if (!raw) return;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed <= 0) return;
    setBestTimeMs(parsed);
  }, [puzzle.id]);

  useEffect(() => {
    if (activeEntryNumber == null) return;
    const el = clueRowRefs.current.get(clueKey(activeDirection, activeEntryNumber));
    el?.scrollIntoView({ block: 'nearest' });
  }, [activeDirection, activeEntryNumber]);

  useEffect(() => {
    if (!solved || elapsedMs == null || resultsStartedRef.current) return;
    resultsStartedRef.current = true;

    let cancelled = false;
    setResultsLoading(true);
    setSubmitError(null);

    void (async () => {
      try {
        // A restored solve is already on the leaderboard. This ref resets on
        // every mount, so without the stored id each revisit would insert
        // another row for the same solve. A solve with no id never reached the
        // server (offline at the finish) and does still get submitted here.
        let id = attemptIdRef.current;
        if (id == null) {
          id = await submitAttempt({
            puzzleId: puzzle.id,
            solverName,
            elapsedMs,
          });
          if (!cancelled) {
            setAttemptId(id);
            storeAttemptId(puzzle.id, id);
          }
        }
        const [board, rank] = await Promise.all([
          // The whole board, not a top 10: a solver who finishes 12th should
          // see their own row and the people around them, not just a rank.
          getLeaderboard(puzzle.id, 200),
          getAttemptRank(puzzle.id, elapsedMs),
        ]);
        if (cancelled) return;
        setLeaderboard(board);
        setUserRank(rank);
      } catch (err) {
        if (cancelled) return;
        resultsStartedRef.current = false;
        setSubmitError(err instanceof Error ? err.message : String(err));
      } finally {
        if (!cancelled) setResultsLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [solved, elapsedMs, puzzle.id, solverName]);

  const checkSolved = (nextFilled: string[]) => {
    for (let i = 0; i < solutionChars.length; i++) {
      if (blockSet.has(i)) continue;
      if (!nextFilled[i]) return false;
      if (foldLetter(nextFilled[i]!) !== foldLetter(solutionChars[i]!)) return false;
    }
    return true;
  };

  const focusCell = (cellIndex: number | null) => {
    if (cellIndex == null) return;
    const el = inputsRef.current[cellIndex];
    if (!el) return;
    skipNextFocusPickRef.current = true;
    el.focus({ preventScroll: isMobile && (isLargeGrid || isZoomedMobile) });
    // Without this, a programmatic focus on a cell that already has a
    // letter leaves the cursor positioned to insert rather than replace -
    // with maxLength=1 already at capacity, the browser just rejects the
    // next keystroke instead of overwriting. Selecting the (0 or 1 char)
    // content means typing immediately replaces it, same as any normal
    // text input.
    // Desktop only: mobile input bypasses the DOM input entirely (see the
    // re-select effect), and selecting there just makes iOS draw a grey
    // selection box over the letter.
    if (!isMobile) el.select();
    if (!(isMobile && (isLargeGrid || isZoomedMobile))) {
      el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  };

  const handlePickCell = (cellIndex: number, opts?: { fromClick?: boolean }) => {
    if (blockSet.has(cellIndex)) return;
    const { row, col } = posOf(size, cellIndex);

    const acrossNum = computed.acrossEntryNumberByCell.get(keyOf(row, col));
    const downNum = computed.downEntryNumberByCell.get(keyOf(row, col));

    if (
      opts?.fromClick &&
      clickStartedOnActiveCellRef.current &&
      cellIndex === activeCellIndex
    ) {
      if (activeDirection === 'across' && downNum != null) {
        setActiveDirection('down');
        setActiveEntryNumber(downNum);
        setActiveCellIndex(cellIndex);
        return;
      }
      if (activeDirection === 'down' && acrossNum != null) {
        setActiveDirection('across');
        setActiveEntryNumber(acrossNum);
        setActiveCellIndex(cellIndex);
        return;
      }
    }

    if (activeDirection === 'across' && acrossNum != null) {
      setActiveEntryNumber(acrossNum);
    } else if (activeDirection === 'down' && downNum != null) {
      setActiveEntryNumber(downNum);
    } else if (acrossNum != null) {
      setActiveDirection('across');
      setActiveEntryNumber(acrossNum);
    } else if (downNum != null) {
      setActiveDirection('down');
      setActiveEntryNumber(downNum);
    } else {
      setActiveEntryNumber(null);
    }

    setActiveCellIndex(cellIndex);
  };

  const resolveEntryAtCell = (cellIndex: number, direction: Direction): Entry | undefined => {
    const { row, col } = posOf(size, cellIndex);
    const acrossNum = computed.acrossEntryNumberByCell.get(keyOf(row, col));
    const downNum = computed.downEntryNumberByCell.get(keyOf(row, col));

    let resolvedDirection = direction;
    let entryNumber: number | undefined;

    if (direction === 'across' && acrossNum != null) {
      entryNumber = acrossNum;
    } else if (direction === 'down' && downNum != null) {
      entryNumber = downNum;
    } else if (acrossNum != null) {
      resolvedDirection = 'across';
      entryNumber = acrossNum;
    } else if (downNum != null) {
      resolvedDirection = 'down';
      entryNumber = downNum;
    }

    if (entryNumber == null) return undefined;
    return computed.entryByNumberDirection(resolvedDirection, entryNumber);
  };

  const moveInResolvedEntry = (entry: Entry, from: number, delta: 1 | -1, grid: string[] = filled) => {
    const indices = entry.cells.map((c) => idxOf(size, c.row, c.col));
    const pos = indices.indexOf(from);
    if (pos === -1) return;

    let nextPos = pos + delta;
    // Skip over cells already filled (e.g. from crossing a solved entry in the
    // other direction) until an empty one, or the entry's end, is reached.
    while (nextPos >= 0 && nextPos < indices.length - 1 && grid[indices[nextPos]!]) {
      nextPos += delta;
    }

    const next = indices[nextPos];
    if (next == null) {
      // End of the entry: jump to the next clue, same as Tab. This used to
      // stay put so the last square could be overwritten in place, but in
      // real solving the finished word means "next", and retyping a letter
      // is done by clicking it (which selects it for overwrite).
      if (delta === 1) stepEntry(1, grid);
      return;
    }
    handlePickCell(next);
    focusCell(next);
    setActiveCellIndex(next);
  };

  // Plain one-step move within an entry: no skipping over filled cells, no
  // auto-jump to the next entry at the boundary. Used when overwriting a
  // cell that was already filled (correcting an answer), where the smarter
  // forward-progress behavior of moveInResolvedEntry would blow through the
  // rest of an already-fully-filled entry after a single keystroke.
  const moveOneWithinEntry = (entry: Entry, from: number, delta: 1 | -1, grid: string[] = filled) => {
    const indices = entry.cells.map((c) => idxOf(size, c.row, c.col));
    const pos = indices.indexOf(from);
    if (pos === -1) return;
    const next = indices[pos + delta];
    if (next == null) {
      // Same rule as the fresh-typing path: the end of the entry means
      // "next clue", not "keep replacing the last letter".
      if (delta === 1) stepEntry(1, grid);
      return;
    }
    handlePickCell(next);
    focusCell(next);
    setActiveCellIndex(next);
  };

  const backspaceEmptyCell = (cellIndex: number) => {
    handlePickCell(cellIndex);
    let direction: Direction = activeDirection;
    let entry = resolveEntryAtCell(cellIndex, direction);
    if (!entry) return;
    direction = entry.direction;

    let indices = entry.cells.map((c) => idxOf(size, c.row, c.col));
    let pos = indices.indexOf(cellIndex);

    if (pos === -1) {
      direction = direction === 'across' ? 'down' : 'across';
      entry = resolveEntryAtCell(cellIndex, direction);
      if (!entry) return;
      direction = entry.direction;
      indices = entry.cells.map((c) => idxOf(size, c.row, c.col));
      pos = indices.indexOf(cellIndex);
      if (pos === -1) return;
      handlePickCell(cellIndex);
    }

    // Already at the entry's first square - stop here rather than jumping
    // into the previous clue.
    if (pos === 0) return;

    // Backspace stops at a wall rather than travelling: the start of the
    // entry, or a locked (checked-correct) square. It never crosses into
    // another clue and never skips over a locked square to find something
    // deletable further back.
    const prevPos = pos - 1;
    if (prevPos < 0) return;

    const prev = indices[prevPos]!;
    if (lockedCells.has(prev)) return;

    const nextFilled = filled.slice();
    nextFilled[prev] = '';
    setFilled(nextFilled);
    setWrongCells((w) => {
      if (!w.has(prev)) return w;
      const next = new Set(w);
      next.delete(prev);
      return next;
    });
    handlePickCell(prev);
    focusCell(prev);
    setActiveCellIndex(prev);
  };

  const focusEntry = (direction: Direction, entryNumber: number, grid: string[] = filled) => {
    const entry = computed.entryByNumberDirection(direction, entryNumber);
    if (!entry || solved) return;
    const entryIndices = entry.cells.map((c) => idxOf(size, c.row, c.col));
    const targetCell = entryIndices.find((idx) => !grid[idx]) ?? entryIndices[0]!;
    setActiveDirection(direction);
    setActiveEntryNumber(entryNumber);
    setActiveCellIndex(targetCell);
    focusCell(targetCell);
  };

  // Mobile hides the separate Across/Down clue lists (no room), so the
  // compact clue bar's tap-to-toggle-direction is the only way to switch
  // direction on a cell shared by both an across and a down entry, mirroring
  // the equivalent "tap the already-active cell" behavior on desktop.
  const toggleActiveDirection = () => {
    if (activeCellIndex == null || solved) return;
    const { row, col } = posOf(size, activeCellIndex);
    const acrossNum = computed.acrossEntryNumberByCell.get(keyOf(row, col));
    const downNum = computed.downEntryNumberByCell.get(keyOf(row, col));
    if (activeDirection === 'across' && downNum != null) {
      setActiveDirection('down');
      setActiveEntryNumber(downNum);
    } else if (activeDirection === 'down' && acrossNum != null) {
      setActiveDirection('across');
      setActiveEntryNumber(acrossNum);
    } else {
      return;
    }
    focusCell(activeCellIndex);
  };

  const moveByArrow = (direction: Direction, delta: 1 | -1) => {
    if (solved || activeCellIndex == null) return;
    const { row, col } = posOf(size, activeCellIndex);

    let r = row;
    let c = col;
    for (;;) {
      if (direction === 'across') c += delta;
      else r += delta;
      if (r < 0 || r >= size || c < 0 || c >= size) return;
      if (!blockSet.has(idxOf(size, r, c))) break;
    }

    const target = idxOf(size, r, c);
    const acrossNum = computed.acrossEntryNumberByCell.get(keyOf(r, c));
    const downNum = computed.downEntryNumberByCell.get(keyOf(r, c));
    const useDown = direction === 'down' ? downNum != null : downNum != null && acrossNum == null;

    setActiveDirection(useDown ? 'down' : 'across');
    setActiveEntryNumber(useDown ? (downNum ?? null) : (acrossNum ?? null));
    setActiveCellIndex(target);
    focusCell(target);
  };

  const isEntryFilled = (entry: Entry, grid: string[] = filled) =>
    entry.cells.every((c) => Boolean(grid[idxOf(size, c.row, c.col)]));

  // stepEntry takes the grid as an argument because its auto-advance caller
  // runs right after setFilled - React state is still one keystroke behind,
  // and judging "which entries are complete" against the stale grid could
  // jump into an entry this very letter just finished, landing back on the
  // same cell.
  const stepEntry = (delta: 1 | -1, grid: string[] = filled) => {
    const combined = [
      ...computed.entriesAcross.map((entry) => ({ direction: 'across' as const, entry })),
      ...computed.entriesDown.map((entry) => ({ direction: 'down' as const, entry })),
    ];
    if (combined.length === 0) return;

    const currentIdx =
      activeEntryNumber == null
        ? -1
        : combined.findIndex(
            (item) =>
              item.direction === activeDirection && item.entry.number === activeEntryNumber,
          );

    let nextIdx: number;
    if (currentIdx === -1) {
      nextIdx = delta === 1 ? 0 : combined.length - 1;
    } else {
      nextIdx = currentIdx + delta;
      if (nextIdx < 0) nextIdx = combined.length - 1;
      if (nextIdx >= combined.length) nextIdx = 0;
    }

    const fallbackIdx = nextIdx;

    for (let steps = 0; steps < combined.length; steps++) {
      const item = combined[nextIdx]!;
      if (!isEntryFilled(item.entry, grid)) {
        focusEntry(item.direction, item.entry.number, grid);
        return;
      }
      nextIdx += delta;
      if (nextIdx < 0) nextIdx = combined.length - 1;
      if (nextIdx >= combined.length) nextIdx = 0;
    }

    // Every entry is already filled in (grid complete but not "solved" -
    // some answers may be wrong). There's no unfilled entry to skip to, but
    // navigation shouldn't just stop - fall back to the plain next/previous
    // entry so the solver can keep moving and overwrite a wrong answer.
    // focusEntry already lands on an entry's first cell when it has no
    // empty cells left, so this naturally does the right thing here too.
    const fallback = combined[fallbackIdx]!;
    focusEntry(fallback.direction, fallback.entry.number, grid);
  };

  const toggleDirectionForActiveCell = () => {
    if (activeCellIndex == null) return;
    const { row, col } = posOf(size, activeCellIndex);
    const acrossNum = computed.acrossEntryNumberByCell.get(keyOf(row, col));
    const downNum = computed.downEntryNumberByCell.get(keyOf(row, col));

    if (activeDirection === 'across') {
      if (downNum != null) {
        setActiveDirection('down');
        setActiveEntryNumber(downNum);
      }
      return;
    }

    if (acrossNum != null) {
      setActiveDirection('across');
      setActiveEntryNumber(acrossNum);
    }
  };

  const finishIfSolved = (nextFilled: string[]) => {
    if (solved) return;
    if (!checkSolved(nextFilled)) return;

    const snapped = nextFilled.slice();
    for (let i = 0; i < solutionChars.length; i++) {
      if (blockSet.has(i)) continue;
      snapped[i] = solutionChars[i]!;
    }
    setFilled(snapped);

    const now = pausedAtRef.current ?? Date.now();
    const stale =
      pausedAtRef.current == null && now - lastAliveRef.current > AWAY_GAP_MS
        ? now - lastAliveRef.current
        : 0;
    const elapsed = now - startAtMs - stale;
    solvedRef.current = true;
    setSolved(true);
    setElapsedMs(elapsed);
    saveSolved(puzzle.id, snapped, startAtMs, lockedCells, elapsed);

    const key = `dct-crosswords:bestTime:${puzzle.id}`;
    const prevRaw = localStorage.getItem(key);
    const prev = prevRaw ? Number(prevRaw) : null;
    if (prev == null || !Number.isFinite(prev) || elapsed < prev) {
      localStorage.setItem(key, String(elapsed));
      setBestTimeMs(elapsed);
    }
  };

  const toggleTimerHidden = () => {
    setTimerHidden((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(TIMER_HIDDEN_KEY, next ? '1' : '0');
      } catch {
        /* Private browsing can refuse the write; the toggle still works for this session. */
      }
      return next;
    });
  };

  const runCheck = () => {
    if (solved) return;
    const nextLocked = new Set(lockedCells);
    const nextWrong = new Set<number>();
    for (let i = 0; i < solutionChars.length; i++) {
      if (blockSet.has(i)) continue;
      const letter = filled[i];
      if (!letter) continue;
      if (foldLetter(letter) === foldLetter(solutionChars[i]!)) {
        nextLocked.add(i);
      } else {
        nextWrong.add(i);
      }
    }
    setLockedCells(nextLocked);
    setWrongCells(nextWrong);
  };

  const onCellInputChange = (cellIndex: number, raw: string) => {
    if (solved) return;
    if (blockSet.has(cellIndex)) return;
    if (lockedCells.has(cellIndex)) return;
    handlePickCell(cellIndex);

    const wasEmpty = !filled[cellIndex];
    const letter = normalizeLetter(raw);
    const next = filled.slice();

    if (!letter) {
      next[cellIndex] = '';
    } else {
      next[cellIndex] = storedLetterForCell(letter, solutionChars[cellIndex]);
    }

    setFilled(next);
    setWrongCells((prev) => {
      if (!prev.has(cellIndex)) return prev;
      const nextWrong = new Set(prev);
      nextWrong.delete(cellIndex);
      return nextWrong;
    });
    finishIfSolved(next);

    if (!letter) return;

    const entry = resolveEntryAtCell(cellIndex, activeDirection);
    if (!entry) return;

    // Skipping over already-filled cells (and auto-jumping to the next entry
    // once this one's full) only makes sense when typing forward through new
    // progress. If the cell just typed into was already filled, this is a
    // correction/review pass (e.g. the whole grid is filled but wrong) - in
    // that mode, jumping past other filled cells or out of the entry entirely
    // after a single keystroke is surprising, not helpful. Just move one cell
    // over instead.
    if (wasEmpty) {
      moveInResolvedEntry(entry, cellIndex, 1, next);
    } else {
      moveOneWithinEntry(entry, cellIndex, 1, next);
    }
  };

  const handleKeyboardBackspace = () => {
    if (activeCellIndex == null || solved) return;
    // Same as the physical-keyboard path: from a locked cell, walk back to
    // the nearest deletable one rather than doing nothing at all.
    if (lockedCells.has(activeCellIndex)) {
      backspaceEmptyCell(activeCellIndex);
      return;
    }
    if (filled[activeCellIndex]) {
      onCellInputChange(activeCellIndex, '');
    } else {
      backspaceEmptyCell(activeCellIndex);
    }
  };

  const handleKeyboardLetter = (letter: string) => {
    if (activeCellIndex == null || solved) return;
    onCellInputChange(activeCellIndex, letter);
  };

  const preventKeyboardFocusSteal = (e: { preventDefault: () => void }) => {
    e.preventDefault();
  };

  // Stable-identity versions of the per-cell handlers, so GridCell's
  // React.memo can actually skip re-rendering cells whose own props didn't
  // change, instead of every cell re-rendering on every keystroke.
  const stableMouseDownCell = useStableCallback((cellIndex: number) => {
    clickStartedOnActiveCellRef.current = activeCellIndex === cellIndex;
  });
  const stablePickCell = useStableCallback(
    (cellIndex: number, opts?: { fromClick?: boolean }) => {
      if (panDragRef.current?.moved || suppressNextCellClickRef.current) return;
      handlePickCell(cellIndex, opts);
    },
  );
  const stableFocusCell = useStableCallback((cellIndex: number) => {
    if (panDragRef.current?.moved || suppressNextCellClickRef.current) return;
    if (skipNextFocusPickRef.current) {
      skipNextFocusPickRef.current = false;
      return;
    }
    handlePickCell(cellIndex);
  });
  const stableChangeCell = useStableCallback((cellIndex: number, raw: string) => {
    onCellInputChange(cellIndex, raw);
  });
  const stableKeyDownCell = useStableCallback(
    (cellIndex: number, e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.key === 'Tab') {
        e.preventDefault();
        if (solved) return;
        stepEntry(e.shiftKey ? -1 : 1);
        return;
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        if (solved) return;
        moveByArrow('across', -1);
        return;
      }
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        if (solved) return;
        moveByArrow('across', 1);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (solved) return;
        moveByArrow('down', -1);
        return;
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (solved) return;
        moveByArrow('down', 1);
        return;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        toggleDirectionForActiveCell();
        return;
      }
      if (e.key === 'Backspace' || e.key === 'Delete') {
        // Always handled explicitly, never left to the native edit: native
        // Backspace removes the character before the caret, and a mouse
        // click can leave the caret on either side of the letter - which
        // made deleting work or silently do nothing depending on which half
        // of the cell was clicked.
        e.preventDefault();
        if (lockedCells.has(cellIndex)) {
          // Don't just swallow the key: a locked cell can't be cleared, so
          // sitting here doing nothing leaves the cursor visibly stuck.
          // Fall back to the walk-back, which skips locked cells and lands
          // on the first one that can actually be deleted.
          if (e.key === 'Backspace') backspaceEmptyCell(cellIndex);
          return;
        }
        if (filled[cellIndex]) {
          onCellInputChange(cellIndex, '');
          return;
        }
        if (e.key === 'Backspace') backspaceEmptyCell(cellIndex);
        return;
      }
      if (e.key === 'Escape') {
        (e.target as HTMLInputElement).blur();
      }
    },
  );

  // With a long board the solver's own row can sit well below the fold, so
  // centre it once the results land. On desktop only the board scrolls -
  // scrollIntoView would also scroll the panel, taking the "Solved!" header
  // with it. On mobile the board grows with its rows rather than scrolling,
  // so the page scrolls instead and the header goes off the top.
  useEffect(() => {
    if (resultsLoading || resultsView !== 'leaderboard') return;
    const row = youRowRef.current;
    const board = row?.closest<HTMLElement>('.solverResults');
    if (!row || !board) return;
    if (board.scrollHeight <= board.clientHeight) {
      row.scrollIntoView({ block: 'center' });
      return;
    }
    const rowBox = row.getBoundingClientRect();
    const boardBox = board.getBoundingClientRect();
    board.scrollTop += rowBox.top - boardBox.top - (boardBox.height - rowBox.height) / 2;
  }, [resultsLoading, resultsView, leaderboard, attemptId]);

  const userOnLeaderboard = attemptId != null && leaderboard.some((e) => e.id === attemptId);
  const showRankOutsideTop =
    userRank != null && leaderboard.length > 0 && !userOnLeaderboard;

  const activeClueText =
    activeEntry == null
      ? ''
      : activeDirection === 'across'
        ? (puzzle.clues.across[activeEntry.number] ?? '')
        : (puzzle.clues.down[activeEntry.number] ?? '');

  return (
    <div className={`layout layoutSolver ${isLargeGrid ? 'layoutLargeGrid' : ''}`}>
      <div className="panel solverCluePanel">
        <div className="panelHeader">Across</div>
        <div className="clues cluesScroll">
          {computed.entriesAcross.map((e) => {
            const isActive = activeDirection === 'across' && activeEntryNumber === e.number;
            const clue = puzzle.clues.across[e.number] ?? '';
            return (
              <div
                key={`across:${e.number}`}
                ref={(el) => {
                  const key = clueKey('across', e.number);
                  if (el) clueRowRefs.current.set(key, el);
                  else clueRowRefs.current.delete(key);
                }}
                className={`clueItem clueItemClickable ${isActive ? 'clueActive' : ''}`}
                onClick={() => focusEntry('across', e.number)}
              >
                <div className="clueNum">{e.number}</div>
                <div className="clueText">{clue}</div>
              </div>
            );
          })}
        </div>
      </div>

      <div className="panel solverCluePanel">
        <div className="panelHeader">Down</div>
        <div className="clues cluesScroll">
          {computed.entriesDown.map((e) => {
            const isActive = activeDirection === 'down' && activeEntryNumber === e.number;
            const clue = puzzle.clues.down[e.number] ?? '';
            return (
              <div
                key={`down:${e.number}`}
                ref={(el) => {
                  const key = clueKey('down', e.number);
                  if (el) clueRowRefs.current.set(key, el);
                  else clueRowRefs.current.delete(key);
                }}
                className={`clueItem clueItemClickable ${isActive ? 'clueActive' : ''}`}
                onClick={() => focusEntry('down', e.number)}
              >
                <div className="clueNum">{e.number}</div>
                <div className="clueText">{clue}</div>
              </div>
            );
          })}
        </div>
      </div>

      <div className="panel solverGridPanel">
        <div className={`controlsRow ${isMobile ? 'controlsRowCompact' : ''}`}>
          {!isMobile ? (
            <div>
              <div className="title" style={{ fontSize: 16 }}>
                {puzzle.title}
              </div>
              <div className="subtle solverMeta">
                <span>
                  Solving as <strong>{solverName}</strong>
                </span>
              </div>
            </div>
          ) : (
            <>
              <Link className="controlsRowLogoLink" to="/puzzles" aria-label="All puzzles">
                <img
                  src="/dct_crosswords_transparent.png"
                  alt="DCT Crosswords"
                  className="controlsRowLogo"
                />
              </Link>
              <div className="title controlsRowCompactTitle" style={{ fontSize: 16 }}>
                {puzzle.title}
              </div>
            </>
          )}
          <div
            style={{
              marginLeft: 'auto',
              flexShrink: 0,
              display: 'flex',
              gap: 8,
              flexWrap: 'wrap',
              alignItems: 'center',
              justifyContent: 'flex-end',
            }}
          >
            <SolverTimer
              startAtMs={startAtMs}
              solved={solved}
              elapsedMs={elapsedMs}
              pausedAt={pausedAt}
              onAway={onAway}
              hidden={timerHidden}
              onToggleHidden={toggleTimerHidden}
            />
            {!solved ? (
              isMobile ? (
                <>
                  {canZoomMobile ? (
                    <button
                      type="button"
                      className="toolbarControl"
                      aria-label={isZoomedMobile ? 'Zoom out to full grid' : 'Zoom in on active clue'}
                      title={isZoomedMobile ? 'Full grid overview' : 'Zoom in'}
                      aria-pressed={isZoomedMobile}
                      onClick={() => setMobileZoomed((z) => !z)}
                    >
                      {isZoomedMobile ? (
                        <ZoomOut size={16} aria-hidden />
                      ) : (
                        <ZoomIn size={16} aria-hidden />
                      )}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="toolbarControl"
                    aria-label="Check puzzle"
                    title="Check puzzle"
                    onClick={runCheck}
                  >
                    <CheckCheck size={16} aria-hidden />
                  </button>
                </>
              ) : (
                <button type="button" className="btn" onClick={runCheck}>
                  Check
                </button>
              )
            ) : null}
          </div>
        </div>

        {solved ? (
          <>
            <div className="solverResultsHeader">
              <div className="title">Solved! 🎉</div>
              <div className="subtle">
                Your time: <strong>{elapsedMs != null ? formatElapsedMs(elapsedMs) : '—'}</strong>
                {bestTimeMs != null && elapsedMs != null && bestTimeMs < elapsedMs ? (
                  <> · Your best: <strong>{formatElapsedMs(bestTimeMs)}</strong></>
                ) : null}
              </div>
              <Link className="resultsMoreLink" to="/puzzles">
                All puzzles →
              </Link>
              <div className="resultsViewSwitch" role="group" aria-label="Results view">
                <button
                  type="button"
                  className={`resultsViewSwitchBtn ${resultsView === 'leaderboard' ? 'isActive' : ''}`}
                  aria-pressed={resultsView === 'leaderboard'}
                  onClick={() => setResultsView('leaderboard')}
                >
                  Leaderboard
                </button>
                <button
                  type="button"
                  className={`resultsViewSwitchBtn ${resultsView === 'grid' ? 'isActive' : ''}`}
                  aria-pressed={resultsView === 'grid'}
                  onClick={() => setResultsView('grid')}
                >
                  Puzzle
                </button>
              </div>
            </div>

            {resultsView === 'leaderboard' ? (
              <div className="solverResults">
                {submitError ? <p className="loginError">{submitError}</p> : null}

                <div className="panelHeader" style={{ borderTop: '1px solid var(--border)' }}>
                  Leaderboard
                </div>

                {resultsLoading ? (
                  <div className="emptyState">
                    <p className="subtle">Loading results…</p>
                  </div>
                ) : leaderboard.length === 0 ? (
                  <div className="emptyState">
                    <p className="subtle">No times yet — you&apos;re first!</p>
                  </div>
                ) : (
                  <ol className="leaderboardList">
                    {leaderboard.map((entry, index) => {
                      const isYou = entry.id === attemptId;
                      return (
                        <li
                          key={entry.id}
                          ref={isYou ? youRowRef : undefined}
                          className={`leaderboardRow ${isYou ? 'leaderboardRowYou' : ''}`}
                        >
                          <span className="leaderboardRank">{index + 1}</span>
                          <span className="leaderboardName">
                            {entry.solverName}
                            {isYou ? ' (you)' : ''}
                          </span>
                          <span className="leaderboardTime">{formatElapsedMs(entry.elapsedMs)}</span>
                        </li>
                      );
                    })}
                  </ol>
                )}

                {showRankOutsideTop && elapsedMs != null ? (
                  <div className="leaderboardYouOutside subtle">
                    You: {formatElapsedMs(elapsedMs)} · Rank #{userRank}
                  </div>
                ) : null}
              </div>
            ) : null}
          </>
        ) : null}

        {!solved || resultsView === 'grid' ? (
          <div className="gridWrap">
            {!solved ? (
            <div className="clueBar">
              <button
                type="button"
                className="clueBarNav"
                onClick={() => stepEntry(-1)}
                disabled={!activeEntry || solved}
                aria-label="Previous clue"
              >
                <ChevronLeft size={20} aria-hidden />
              </button>
              <div
                className="clueBarBody"
                onClick={activeEntry ? toggleActiveDirection : undefined}
                role={activeEntry ? 'button' : undefined}
                aria-label={activeEntry ? 'Switch direction' : undefined}
              >
                {activeEntry ? (
                  <>
                    <span className="clueBarLabel">
                      {activeEntry.number}
                      {activeDirection === 'across' ? 'A' : 'D'}
                    </span>
                    <span className="clueBarText">{activeClueText}</span>
                  </>
                ) : (
                  <span className="clueBarText clueBarPlaceholder">Select a clue to begin</span>
                )}
              </div>
              <button
                type="button"
                className="clueBarNav"
                onClick={() => stepEntry(1)}
                disabled={!activeEntry || solved}
                aria-label="Next clue"
              >
                <ChevronRight size={20} aria-hidden />
              </button>
            </div>
            ) : null}
            <div className="gridSlot" ref={gridSlotRef}>
              {isZoomableGrid && isMobile ? (
                <div
                  className={`gridViewport ${isLargeGrid ? 'isLarge' : ''} ${
                    isZoomedMobile ? 'isZoomed' : ''
                  } ${isDraggingPan ? 'isDragging' : ''}`}
                  style={
                    mobileViewportPx != null
                      ? { width: `${mobileViewportPx}px`, height: `${mobileViewportPx}px` }
                      : undefined
                  }
                  onPointerDown={handleViewportPointerDown}
                  onPointerMove={handleViewportPointerMove}
                  onPointerUp={finishViewportDrag}
                  onPointerCancel={finishViewportDrag}
                  onClickCapture={handleViewportClickCapture}
                >
                  <div
                    className={`gridPanLayer ${isDraggingPan ? 'isDragging' : ''}`}
                    style={{
                      transform: isZoomedMobile
                        ? `translate3d(${Math.round(pan.x)}px, ${Math.round(pan.y)}px, 0)`
                        : 'translate3d(0, 0, 0)',
                    }}
                  >
                    <div
                      className={`grid ${isLargeGrid ? 'gridLarge' : ''}`}
                      tabIndex={0}
                      style={
                        {
                          '--grid-size': size,
                          ...(mobileRenderedGridPx != null
                            ? {
                                width: `${mobileRenderedGridPx}px`,
                                height: `${mobileRenderedGridPx}px`,
                              }
                            : null),
                        } as CSSProperties
                      }
                      onKeyDown={(e) => {
                        if (e.code === 'Space') {
                          e.preventDefault();
                          toggleDirectionForActiveCell();
                        }
                      }}
                    >
                      {Array.from({ length: size * size }, (_, cellIndex) => {
                        const { row, col } = posOf(size, cellIndex);
                        const char = solutionChars[cellIndex];
                        const numAtCell = computed.cellNumber[row][col];
                        if (char === '#') {
                          return <div key={cellIndex} className="cell block" />;
                        }

                        return (
                          <GridCell
                            key={cellIndex}
                            cellIndex={cellIndex}
                            value={filled[cellIndex] ?? ''}
                            numAtCell={numAtCell}
                            showNumber={showCellNumbers}
                            isActiveCell={!solved && activeEntryCellIndices.has(cellIndex)}
                            isCurrentCell={!solved && activeCellIndex === cellIndex}
                            isLocked={!solved && lockedCells.has(cellIndex)}
                            isWrong={!solved && wrongCells.has(cellIndex)}
                            isLinked={!solved && linkedCellIndices.has(cellIndex)}
                            isCircled={circledCells.has(cellIndex)}
                            isMobile={isMobile}
                            renderStaticText={renderStaticTextOnMobile}
                            fontSizePx={fontSizePx}
                            inputsRef={inputsRef}
                            onMouseDownCell={stableMouseDownCell}
                            onPickCell={stablePickCell}
                            onFocusCell={stableFocusCell}
                            onChangeCell={stableChangeCell}
                            onKeyDownCell={stableKeyDownCell}
                          />
                        );
                      })}
                    </div>
                  </div>
                </div>
              ) : (
                <div
                  className={`grid ${isLargeGrid ? 'gridLarge' : ''}`}
                  tabIndex={0}
                  style={
                    {
                      '--grid-size': size,
                      ...(isMobile && cellPx
                        ? {
                            width: `${cellPx * size}px`,
                            height: `${cellPx * size}px`,
                          }
                        : null),
                    } as CSSProperties
                  }
                  onKeyDown={(e) => {
                    if (e.code === 'Space') {
                      e.preventDefault();
                      toggleDirectionForActiveCell();
                    }
                  }}
                >
                  {Array.from({ length: size * size }, (_, cellIndex) => {
                    const { row, col } = posOf(size, cellIndex);
                    const char = solutionChars[cellIndex];
                    const numAtCell = computed.cellNumber[row][col];
                    if (char === '#') {
                      return <div key={cellIndex} className="cell block" />;
                    }

                    return (
                      <GridCell
                        key={cellIndex}
                        cellIndex={cellIndex}
                        value={filled[cellIndex] ?? ''}
                        numAtCell={numAtCell}
                        showNumber={showCellNumbers}
                        // Once solved, the grid is a finished artifact people
                        // may want to screenshot - no active word, no cursor
                        // square, nothing but the completed puzzle.
                        isActiveCell={!solved && activeEntryCellIndices.has(cellIndex)}
                        isCurrentCell={!solved && activeCellIndex === cellIndex}
                        isLocked={!solved && lockedCells.has(cellIndex)}
                        isWrong={!solved && wrongCells.has(cellIndex)}
                        isLinked={!solved && linkedCellIndices.has(cellIndex)}
                        isCircled={circledCells.has(cellIndex)}
                        isMobile={isMobile}
                        fontSizePx={fontSizePx}
                        inputsRef={inputsRef}
                        onMouseDownCell={stableMouseDownCell}
                        onPickCell={stablePickCell}
                        onFocusCell={stableFocusCell}
                        onChangeCell={stableChangeCell}
                        onKeyDownCell={stableKeyDownCell}
                      />
                    );
                  })}
                </div>
              )}
            </div>
            {isMobile && !solved ? (
              <div className="solverKeyboard" role="group" aria-label="On-screen keyboard">
                {showTurkishKeys ? (
                  <div className="solverKeyboardRow">
                    {TURKISH_EXTRA_LETTERS.map((letter) => (
                      <button
                        key={letter}
                        type="button"
                        className="solverKey"
                        onMouseDown={preventKeyboardFocusSteal}
                        onClick={() => {
                          handleKeyboardLetter(letter);
                          setShowTurkishKeys(false);
                        }}
                      >
                        {letter}
                      </button>
                    ))}
                    <button
                      type="button"
                      className="solverKey solverKeyWide"
                      aria-label="Back to letters"
                      onMouseDown={preventKeyboardFocusSteal}
                      onClick={() => setShowTurkishKeys(false)}
                    >
                      ABC
                    </button>
                  </div>
                ) : (
                  QWERTY_ROWS.map((row, rowIndex) => (
                    <div key={rowIndex} className="solverKeyboardRow">
                      {rowIndex === QWERTY_ROWS.length - 1 ? (
                        <button
                          type="button"
                          className="solverKey solverKeyWide"
                          aria-label="Turkish letters"
                          onMouseDown={preventKeyboardFocusSteal}
                          onClick={() => setShowTurkishKeys(true)}
                        >
                          TR
                        </button>
                      ) : null}
                      {row.map((letter) => (
                        <button
                          key={letter}
                          type="button"
                          className="solverKey"
                          onMouseDown={preventKeyboardFocusSteal}
                          onClick={() => handleKeyboardLetter(letter)}
                        >
                          {letter}
                        </button>
                      ))}
                      {rowIndex === QWERTY_ROWS.length - 1 ? (
                        <button
                          type="button"
                          className="solverKey solverKeyWide"
                          aria-label="Backspace"
                          onMouseDown={preventKeyboardFocusSteal}
                          onClick={handleKeyboardBackspace}
                        >
                          ⌫
                        </button>
                      ) : null}
                    </div>
                  ))
                )}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
