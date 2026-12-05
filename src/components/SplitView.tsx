// Split view: any number of boards side by side (the same board may be open
// twice). Each pane has its own pan and zoom; the active pane (outlined) is
// the one the toolbar, keys and menus act on. Cards dragged from one pane to
// another are moved (Shift), copied (Ctrl) or linked (Ctrl Shift); with no key
// held a small menu asks, the way a file manager does.
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { boardPath, closePane, getState, openInPane, setActivePane, setPaneBoard, toggleMaximize, useStore, type Pane } from '../store';
import { ROOT_ID } from '../types';
import { t } from '../i18n';
import type { TransferMode } from '../actions';
import { Canvas } from './Canvas';
import { closePicker, getDropMenu, getPaneDrop, modeOf, openPicker, pickerOpen, pickerCount, showDropMenu, subscribe } from '../paneDrop';

// ---------------------------------------------------------------- drag feedback

const MODE_LABEL: Record<TransferMode, string> = { move: 'Move here', copy: 'Copy here', link: 'Link here' };

function DragFeedback() {
  const drop = useSyncExternalStore(subscribe, getPaneDrop);
  const menu = useSyncExternalStore(subscribe, getDropMenu);
  const ref = useRef<HTMLDivElement>(null);
  // Live modifier keys while dragging, so the label follows Shift / Ctrl as they're pressed.
  const [keys, setKeys] = useState<TransferMode | null>(null);
  useEffect(() => {
    if (!drop) return;
    const on = (e: KeyboardEvent) => setKeys(modeOf(e));
    window.addEventListener('keydown', on);
    window.addEventListener('keyup', on);
    return () => {
      window.removeEventListener('keydown', on);
      window.removeEventListener('keyup', on);
      setKeys(null);
    };
  }, [!!drop]);

  useEffect(() => {
    if (!menu) return;
    const close = () => showDropMenu(null);
    const onKey = (e: KeyboardEvent) => {
      const pick = ({ m: 'move', c: 'copy', l: 'link' } as Record<string, TransferMode>)[e.key.toLowerCase()];
      if (e.key === 'Escape' || pick) {
        e.preventDefault();
        e.stopPropagation();
        close();
        if (pick) menu.onPick(pick);
      }
    };
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) close();
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('pointerdown', onDown, true);
    ref.current?.querySelector<HTMLButtonElement>('button')?.focus();
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('pointerdown', onDown, true);
    };
  }, [menu]);

  const mode = drop ? (keys ?? drop.mode) : null;
  return (
    <>
      {drop && (
        <div className="pane-drop-chip" style={{ left: drop.x + 16, top: drop.y + 18 }}>
          <span className="pane-drop-count">{drop.n}</span>
          {mode ? t(MODE_LABEL[mode]) : t('Drop for options · Shift move · Ctrl copy')}
        </div>
      )}
      {menu && (
        <div
          ref={ref}
          className="menu drop-menu"
          role="menu"
          style={{ left: Math.min(menu.x, innerWidth - 220), top: Math.min(menu.y, innerHeight - 190) }}
          onContextMenu={(e) => e.preventDefault()}
        >
          {(['move', 'copy', 'link'] as TransferMode[]).map((m) => (
            <button
              key={m}
              role="menuitem"
              onClick={() => {
                showDropMenu(null);
                menu.onPick(m);
              }}
            >
              <span>{t(MODE_LABEL[m])}</span>
              <kbd>{m === 'move' ? 'Shift' : m === 'copy' ? 'Ctrl' : 'Ctrl Shift'}</kbd>
            </button>
          ))}
          <div className="menu-sep" />
          <button role="menuitem" onClick={() => showDropMenu(null)}>
            <span>{t('Cancel')}</span>
            <kbd>Esc</kbd>
          </button>
        </div>
      )}
    </>
  );
}

// ---------------------------------------------------------------- board picker

function BoardPicker({ pane }: { pane: Pane }) {
  const [query, setQuery] = useState('');
  const boardsKey = useStore((s) =>
    Object.values(s.elements)
      .filter((el) => el.type === 'board' && el.section === 'canvas')
      .map((el) => `${el.id}\u0000${el.type === 'board' ? el.content.title : ''}`)
      .join('\u0001'),
  );
  const boards = useMemo(() => {
    const list = boardsKey
      ? boardsKey.split('\u0001').map((row) => {
          const [id, title] = row.split('\u0000');
          const path = boardPath(id);
          return { id, title: title || t('Untitled board'), where: path.slice(0, -1).map((b) => b.title).join(' / ') };
        })
      : [];
    // Only boards reachable from Home (not inside the trash or a deleted board).
    const reachable = list.filter((b) => b.where.startsWith(t('Home')));
    reachable.sort((a, b) => `${a.where}/${a.title}`.localeCompare(`${b.where}/${b.title}`));
    return [{ id: ROOT_ID, title: t('Home'), where: '' }, ...reachable];
  }, [boardsKey]);
  const q = query.trim().toLowerCase();
  const shown = q ? boards.filter((b) => `${b.title} ${b.where}`.toLowerCase().includes(q)) : boards;
  return (
    <div className="board-picker" data-pane-picker={pane.id}>
      <h2>{t('Open a board here')}</h2>
      <input
        className="board-picker-search"
        placeholder={t('Search boards')}
        value={query}
        autoFocus
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && shown[0]) choose(pane.id, shown[0].id);
          if (e.key === 'Escape' && getState().panes.length > 1) closePane(pane.id);
          e.stopPropagation();
        }}
      />
      <div className="board-picker-list">
        {shown.map((b) => (
          <button key={b.id} className="board-picker-item" onClick={() => choose(pane.id, b.id)}>
            <span className="board-picker-icon" aria-hidden>
              {b.id === ROOT_ID ? '⌂' : '▦'}
            </span>
            <span className="board-picker-title">{b.title}</span>
            {b.where && <span className="board-picker-where">{b.where}</span>}
          </button>
        ))}
        {shown.length === 0 && <p className="board-picker-empty">{t('No boards match')}</p>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- panes

function PaneHeader({ pane, index, active, maximized }: { pane: Pane; index: number; active: boolean; maximized: boolean }) {
  const title = useStore(() => {
    if (!pane.boardId) return t('Choose a board');
    const path = boardPath(pane.boardId);
    return path[path.length - 1].title;
  });
  return (
    <div className="pane-header" onPointerDown={() => setActivePane(pane.id)} onDoubleClick={() => toggleMaximize(pane.id)}>
      <span className="pane-number" title={t('Alt {n} focuses this pane', { n: index + 1 })}>
        {index + 1}
      </span>
      <button
        className="pane-title"
        title={t('Open another board in this pane')}
        onClick={(e) => {
          e.stopPropagation();
          openPicker(pane.id);
        }}
      >
        {title}
        <span aria-hidden> ▾</span>
      </button>
      <span className="pane-spacer" />
      {active && <span className="pane-active-dot" title={t('Active pane')} />}
      <button
        className="icon-btn pane-btn"
        onClick={(e) => {
          e.stopPropagation();
          toggleMaximize(pane.id);
        }}
        title={maximized ? t('Show all panes (Ctrl Alt Enter)') : t('Fill the window (Ctrl Alt Enter)')}
        aria-label={maximized ? t('Show all panes (Ctrl Alt Enter)') : t('Fill the window (Ctrl Alt Enter)')}
      >
        {maximized ? (
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
            <path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" />
          </svg>
        ) : (
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
            <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
          </svg>
        )}
      </button>
      <button
        className="icon-btn pane-btn"
        onClick={(e) => {
          e.stopPropagation();
          closePane(pane.id);
        }}
        title={t('Close this pane')}
        aria-label={t('Close this pane')}
      >
        ✕
      </button>
    </div>
  );
}

export function SplitView({ localeVersion }: { localeVersion: number }) {
  const panes = useStore((s) => s.panes);
  const activePane = useStore((s) => s.activePane);
  const maxPane = useStore((s) => s.maxPane);
  const presenting = useStore((s) => s.presenting);
  useSyncExternalStore(subscribe, pickerCount);
  const split = panes.length > 1 && !presenting;
  // Presenting, or one pane filling the window: only that pane is mounted.
  const shown = presenting ? panes.filter((p) => p.id === activePane) : maxPane ? panes.filter((p) => p.id === maxPane) : panes;
  const cols = Math.ceil(Math.sqrt(shown.length));
  const rows = Math.ceil(shown.length / cols);
  return (
    <div
      className={`split ${split ? 'is-split' : ''} ${maxPane && split ? 'is-max' : ''}`}
      style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))` }}
    >
      {shown.map((pane) => {
        const index = panes.indexOf(pane);
        const active = pane.id === activePane;
        const picking = !pane.boardId || pickerOpen(pane.id);
        return (
          <section key={pane.id} data-pane={pane.id} className={`pane ${active ? 'pane-active' : ''}`} aria-label={t('Pane {n}', { n: index + 1 })}>
            {split && <PaneHeader pane={pane} index={index} active={active} maximized={maxPane === pane.id} />}
            <div className="pane-body">
              {picking ? (
                <PickerHost pane={pane} />
              ) : (
                <PaneCanvas pane={pane} localeVersion={localeVersion} />
              )}
            </div>
            <PaneDropHighlight id={pane.id} />
          </section>
        );
      })}
      <DragFeedback />
    </div>
  );
}

function PickerHost({ pane }: { pane: Pane }) {
  return (
    <div className="pane-picker-wrap">
      <BoardPicker pane={pane} />
      {pane.boardId && (
        <button className="board-picker-back" onClick={() => closePicker(pane.id)}>
          {t('Cancel')}
        </button>
      )}
    </div>
  );
}

function choose(paneId: string, boardId: string) {
  closePicker(paneId);
  openInPane(paneId, boardId);
}

function PaneDropHighlight({ id }: { id: string }) {
  const on = useSyncExternalStore(subscribe, () => getPaneDrop()?.pane === id);
  return on ? <div className="pane-drop-target" aria-hidden /> : null;
}

// A board moved to the Trash (or deleted elsewhere) while open in a pane: the pane goes Home.
function PaneCanvas({ pane, localeVersion }: { pane: Pane; localeVersion: number }) {
  const gone = useStore((s) => {
    const b = pane.boardId!;
    if (!s.loaded || b === ROOT_ID || b === s.publicRoot) return false;
    const el = s.elements[b];
    return !el || el.type !== 'board' || el.section !== 'canvas';
  });
  useEffect(() => {
    if (gone) setPaneBoard(pane.id, getState().publicRoot ?? ROOT_ID);
  }, [gone, pane.id]);
  if (gone) return null;
  return <Canvas key={`${pane.id}:${pane.boardId}:${localeVersion}`} paneId={pane.id} boardId={pane.boardId!} />;
}
