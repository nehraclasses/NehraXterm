import { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { check } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { getVersion } from "@tauri-apps/api/app";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import "@xterm/xterm/css/xterm.css";
import "./App.css";

type Protocol =
  | "SSH"
  | "TELNET"
  | "RSH"
  | "XDMCP"
  | "RDP"
  | "VNC"
  | "FTP"
  | "SFTP"
  | "SERIAL"
  | "FILE"
  | "LOCAL"
  | "BASH"
  | "BROWSER"
  | "MOSH"
  | "AWS_S3"
  | "WSL";

type ThemeMode = "dark" | "light";
type AuthMethod = "password" | "key";
type SidebarTab = "sessions" | "tools" | "macros" | "sftp";

const MACROS_STORAGE_KEY = "nehraxterm.macros.v1";

// Turns raw terminal keystrokes into clean command lines (handles Backspace, ignores
// arrow/function key escape sequences and control characters).
class MacroRecorder {
  private line = "";
  private lines: string[] = [];
  feed(data: string) {
    for (let i = 0; i < data.length; i++) {
      const ch = data[i];
      if (ch === "\x1b") {
        // skip an escape sequence (CSI / SS3 / alt-key)
        const next = data[i + 1];
        if (next === "[" || next === "O") {
          i += 2;
          while (i < data.length && !/[A-Za-z~]/.test(data[i])) i++;
        } else {
          i += 1;
        }
        continue;
      }
      if (ch === "\r" || ch === "\n") {
        if (ch === "\n" && data[i - 1] === "\r") continue;
        if (this.line.trim()) this.lines.push(this.line);
        this.line = "";
      } else if (ch === "\x7f" || ch === "\b") {
        this.line = this.line.slice(0, -1);
      } else if (ch === "\x03" || ch === "\x15") {
        this.line = ""; // Ctrl+C / Ctrl+U clear the current line
      } else if (ch >= " ") {
        this.line += ch;
      }
    }
  }
  reset() { this.line = ""; this.lines = []; }
  // Returns the recorded commands, each terminated by Enter, ready to be replayed.
  finish(): string {
    if (this.line.trim()) this.lines.push(this.line);
    const out = this.lines.map((l) => l + "\r").join("");
    this.reset();
    return out;
  }
}

const loadSavedMacros = (): MacroItem[] | null => {
  try {
    const raw = localStorage.getItem(MACROS_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.every((m) => m && typeof m.id === "string" && typeof m.name === "string" && typeof m.command === "string")) {
      return parsed as MacroItem[];
    }
  } catch { /* ignore corrupt storage */ }
  return null;
};

const makeId = () =>
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;

type SettingsTab = "General" | "Terminal" | "X11" | "SSH" | "Display" | "Toolbar" | "Misc";
type SplitLayout = "single" | "vertical" | "horizontal" | "quad";
type ModalType =
  | null
  | "session"
  | "servers"
  | "games"
  | "tunneling"
  | "packages"
  | "settings"
  | "help"
  | "docs"
  | "editor"
  | "diff"
  | "ascii"
  | "keygen";

interface SessionTab {
  id: string;
  title: string;
  protocol: Protocol;
  host?: string;
  port?: string;
  username?: string;
  password?: string;
  authMethod?: AuthMethod;
  keyFileName?: string;
  color?: string;
  pinned?: boolean;
}

interface TermActions {
  increaseFont: () => void;
  decreaseFont: () => void;
  getOutput: () => string;
  findText: (query: string) => boolean;
}

interface MacroItem {
  id: string;
  name: string;
  command: string;
}

interface SessionFolder {
  id: string;
  name: string;
  icon: string;
  items: { id: string; label: string; protocol: Protocol; host: string; user: string }[];
}

const PROTOCOLS: { id: Protocol; label: string; icon: string; defaultPort: string; desc: string }[] = [
  { id: "SSH", label: "SSH", icon: "🔑", defaultPort: "22", desc: "Secure Shell" },
  { id: "TELNET", label: "Telnet", icon: "🟣", defaultPort: "23", desc: "Telnet CLI" },
  { id: "RSH", label: "Rsh", icon: "⚙️", defaultPort: "514", desc: "Remote Shell" },
  { id: "XDMCP", label: "Xdmcp", icon: "✖️", defaultPort: "177", desc: "X Display Mgr" },
  { id: "RDP", label: "RDP", icon: "🖥️", defaultPort: "3389", desc: "Remote Desktop" },
  { id: "VNC", label: "VNC", icon: "🖵", defaultPort: "5900", desc: "VNC Viewer" },
  { id: "FTP", label: "FTP", icon: "🟢", defaultPort: "21", desc: "File Transfer" },
  { id: "SFTP", label: "SFTP", icon: "🟠", defaultPort: "22", desc: "Secure FTP" },
  { id: "SERIAL", label: "Serial", icon: "🔌", defaultPort: "9600", desc: "COM / tty port" },
  { id: "FILE", label: "File", icon: "📂", defaultPort: "", desc: "Local Folder" },
  { id: "LOCAL", label: "Shell", icon: "⬛", defaultPort: "", desc: "Local Shell" },
  { id: "BASH", label: "Bash", icon: "🐚", defaultPort: "", desc: "Local Bash" },
  { id: "BROWSER", label: "Browser", icon: "🌐", defaultPort: "443", desc: "Web URL" },
  { id: "MOSH", label: "Mosh", icon: "📡", defaultPort: "60000", desc: "Mobile Shell" },
  { id: "AWS_S3", label: "Aws S3", icon: "☁️", defaultPort: "443", desc: "S3 Bucket CLI" },
  { id: "WSL", label: "WSL", icon: "🐧", defaultPort: "", desc: "Windows Linux" },
];

const EXTERNAL_PROTOCOLS: Protocol[] = ["RDP", "VNC", "BROWSER", "FILE", "XDMCP"];

const DEFAULT_FOLDERS: SessionFolder[] = [
  {
    id: "linux",
    name: "Linux servers",
    icon: "🐧",
    items: [
      { id: "l1", label: "Ubuntu Prod", protocol: "SSH", host: "192.168.56.62", user: "root" },
      { id: "l2", label: "Debian Lab", protocol: "SSH", host: "192.168.1.15", user: "admin" },
    ],
  },
  {
    id: "dockers",
    name: "My dockers",
    icon: "🐳",
    items: [
      { id: "d1", label: "Docker Host 01", protocol: "SSH", host: "10.0.0.21", user: "docker" },
    ],
  },
  { id: "vms", name: "My Virtual Machines", icon: "🖥️", items: [] },
  {
    id: "windows",
    name: "Windows servers",
    icon: "🪟",
    items: [
      { id: "w1", label: "Win Server 2022", protocol: "RDP", host: "192.168.1.50", user: "Administrator" },
    ],
  },
  {
    id: "local",
    name: "Local Terminals",
    icon: "💻",
    items: [
      { id: "bash1", label: "Bash", protocol: "BASH", host: "", user: "" },
      { id: "wsl1", label: "WSL-Default", protocol: "WSL", host: "", user: "" },
    ],
  },
];

const DARK_TERM_THEME = {
  background: "#000000",
  foreground: "#f1f5f9",
  cursor: "#2db300",
  selectionBackground: "#1b8a0055",
  black: "#000000",
  red: "#ff5555",
  green: "#50fa7b",
  yellow: "#f1fa8c",
  blue: "#6272a4",
  magenta: "#ff79c6",
  cyan: "#8be9fd",
  white: "#f8f8f2",
};

const LIGHT_TERM_THEME = {
  background: "#ffffff",
  foreground: "#00084d",
  cursor: "#1b8a00",
  selectionBackground: "#1b8a0033",
};

const TERM_COLOR_PRESETS: Record<string, typeof DARK_TERM_THEME> = {
  "Pure Black (Default)": DARK_TERM_THEME,
  "Matrix Green": {
    ...DARK_TERM_THEME,
    background: "#020b02",
    foreground: "#33ff33",
    cursor: "#00ff00",
  },
  Dracula: {
    ...DARK_TERM_THEME,
    background: "#282a36",
    foreground: "#f8f8f2",
    cursor: "#ff79c6",
  },
  "Ubuntu Dark": {
    ...DARK_TERM_THEME,
    background: "#300a24",
    foreground: "#ffffff",
    cursor: "#e95420",
  },
  "Classic Light": {
    ...DARK_TERM_THEME,
    ...LIGHT_TERM_THEME,
  },
};

const FONT_FAMILIES = [
  "Consolas, 'Courier New', monospace",
  "'Courier New', monospace",
  "'Fira Code', monospace",
  "'JetBrains Mono', monospace",
  "'Lucida Console', monospace",
];

const TAB_COLORS = ["#1b8a00", "#0284c7", "#d97706", "#dc2626", "#7c3aed", "#db2777", ""];

const colorizeOutput = (raw: string) => raw; // Preserve terminal ANSI sequences and literal command output.

function SnakeGame() {
  const SIZE = 18;
  const [snake, setSnake] = useState<[number, number][]>([[9, 9], [8, 9]]);
  const [dir, setDir] = useState<[number, number]>([1, 0]);
  const [food, setFood] = useState<[number, number]>([13, 9]);
  const [score, setScore] = useState(0);
  const [over, setOver] = useState(false);

  const reset = () => {
    setSnake([[9, 9], [8, 9]]);
    setDir([1, 0]);
    setFood([Math.floor(Math.random() * SIZE), Math.floor(Math.random() * SIZE)]);
    setScore(0);
    setOver(false);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowUp" && dir[1] !== 1) setDir([0, -1]);
      if (e.key === "ArrowDown" && dir[1] !== -1) setDir([0, 1]);
      if (e.key === "ArrowLeft" && dir[0] !== 1) setDir([-1, 0]);
      if (e.key === "ArrowRight" && dir[0] !== -1) setDir([1, 0]);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dir]);

  useEffect(() => {
    if (over) return;
    const id = setInterval(() => {
      setSnake((prev) => {
        const head: [number, number] = [prev[0][0] + dir[0], prev[0][1] + dir[1]];
        if (
          head[0] < 0 || head[0] >= SIZE || head[1] < 0 || head[1] >= SIZE ||
          prev.some(([x, y]) => x === head[0] && y === head[1])
        ) {
          setOver(true);
          return prev;
        }
        const next = [head, ...prev];
        if (head[0] === food[0] && head[1] === food[1]) {
          setScore((s) => s + 10);
          setFood([Math.floor(Math.random() * SIZE), Math.floor(Math.random() * SIZE)]);
        } else {
          next.pop();
        }
        return next;
      });
    }, 120);
    return () => clearInterval(id);
  }, [dir, food, over]);

  return (
    <div className="game-box">
      <div className="game-hud">
        <span>Score: <strong>{score}</strong></span>
        {over && <span style={{ color: "#e5534b" }}>Game Over!</span>}
        <button className="btn-primary" onClick={reset}>↻ Restart</button>
      </div>
      <div className="snake-grid" style={{ gridTemplateColumns: `repeat(${SIZE}, 16px)` }}>
        {Array.from({ length: SIZE * SIZE }).map((_, idx) => {
          const x = idx % SIZE;
          const y = Math.floor(idx / SIZE);
          const isSnake = snake.some(([sx, sy]) => sx === x && sy === y);
          const isFood = food[0] === x && food[1] === y;
          return <div key={idx} className={`snake-cell ${isSnake ? "snake" : isFood ? "food" : ""}`} />;
        })}
      </div>
      <p className="hint">Use Arrow keys to move.</p>
    </div>
  );
}

function TetrisGame() {
  const W = 10, H = 16;
  const SHAPES = [
    [[1, 1, 1, 1]],
    [[1, 1], [1, 1]],
    [[0, 1, 0], [1, 1, 1]],
    [[1, 0, 0], [1, 1, 1]],
    [[0, 0, 1], [1, 1, 1]],
  ];
  const makeBoard = () => Array.from({ length: H }, () => Array(W).fill(0));
  const randShape = () => SHAPES[Math.floor(Math.random() * SHAPES.length)];

  const [board, setBoard] = useState<number[][]>(makeBoard);
  const [piece, setPiece] = useState<{ m: number[][]; x: number; y: number }>(() => ({
    m: randShape(), x: 3, y: 0,
  }));
  const [score, setScore] = useState(0);
  const [over, setOver] = useState(false);

  const collides = (b: number[][], m: number[][], ox: number, oy: number) =>
    m.some((row, r) =>
      row.some((val, c) => val && (oy + r >= H || ox + c < 0 || ox + c >= W || b[oy + r]?.[ox + c]))
    );

  const rotate = (m: number[][]) => m[0].map((_, i) => m.map((r) => r[i]).reverse());

  const stepDown = () => {
    if (over) return;
    if (!collides(board, piece.m, piece.x, piece.y + 1)) {
      setPiece((p) => ({ ...p, y: p.y + 1 }));
    } else {
      const next = board.map((r) => [...r]);
      piece.m.forEach((row, r) =>
        row.forEach((val, c) => {
          if (val && next[piece.y + r]) next[piece.y + r][piece.x + c] = 1;
        })
      );
      const cleared = next.filter((r) => r.some((v) => v === 0));
      const lines = H - cleared.length;
      if (lines > 0) setScore((s) => s + lines * 100);
      while (cleared.length < H) cleared.unshift(Array(W).fill(0));
      const np = { m: randShape(), x: 3, y: 0 };
      if (collides(cleared, np.m, np.x, np.y)) setOver(true);
      setBoard(cleared);
      setPiece(np);
    }
  };

  useEffect(() => {
    if (over) return;
    const id = setInterval(stepDown, 450);
    return () => clearInterval(id);
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (over) return;
      if (e.key === "ArrowLeft" && !collides(board, piece.m, piece.x - 1, piece.y))
        setPiece((p) => ({ ...p, x: p.x - 1 }));
      if (e.key === "ArrowRight" && !collides(board, piece.m, piece.x + 1, piece.y))
        setPiece((p) => ({ ...p, x: p.x + 1 }));
      if (e.key === "ArrowDown") stepDown();
      if (e.key === "ArrowUp") {
        const rm = rotate(piece.m);
        if (!collides(board, rm, piece.x, piece.y)) setPiece((p) => ({ ...p, m: rm }));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [board, piece, over]);

  const reset = () => {
    setBoard(makeBoard());
    setPiece({ m: randShape(), x: 3, y: 0 });
    setScore(0);
    setOver(false);
  };

  const display = board.map((r) => [...r]);
  piece.m.forEach((row, r) =>
    row.forEach((val, c) => {
      if (val && display[piece.y + r]?.[piece.x + c] !== undefined)
        display[piece.y + r][piece.x + c] = 2;
    })
  );

  return (
    <div className="game-box">
      <div className="game-hud">
        <span>Score: <strong>{score}</strong></span>
        {over && <span style={{ color: "#e5534b" }}>Game Over!</span>}
        <button className="btn-primary" onClick={reset}>↻ Restart</button>
      </div>
      <div className="tetris-grid" style={{ gridTemplateColumns: `repeat(${W}, 18px)` }}>
        {display.flat().map((v, i) => (
          <div key={i} className={`tetris-cell ${v === 1 ? "locked" : v === 2 ? "active" : ""}`} />
        ))}
      </div>
      <p className="hint">Left/Right: Move • Up: Rotate • Down: Drop</p>
    </div>
  );
}

function MinesweeperGame() {
  const SIZE = 8;
  const MINES = 10;
  const createBoard = () => {
    const mines = new Set<number>();
    while (mines.size < MINES) mines.add(Math.floor(Math.random() * SIZE * SIZE));
    return Array.from({ length: SIZE * SIZE }, (_, i) => ({
      mine: mines.has(i),
      revealed: false,
      flagged: false,
      count: 0,
    })).map((cell, i, arr) => {
      if (cell.mine) return cell;
      const r = Math.floor(i / SIZE), c = i % SIZE;
      let count = 0;
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          const nr = r + dr, nc = c + dc;
          if (nr >= 0 && nr < SIZE && nc >= 0 && nc < SIZE && arr[nr * SIZE + nc].mine) count++;
        }
      }
      return { ...cell, count };
    });
  };

  const [board, setBoard] = useState(createBoard);
  const [status, setStatus] = useState<"playing" | "lost" | "won">("playing");

  const reveal = (idx: number) => {
    if (status !== "playing" || board[idx].revealed || board[idx].flagged) return;
    const next = board.map((c) => ({ ...c }));
    if (next[idx].mine) {
      next.forEach((c) => { if (c.mine) c.revealed = true; });
      setBoard(next);
      setStatus("lost");
      return;
    }
    const flood = (i: number) => {
      if (next[i].revealed || next[i].mine) return;
      next[i].revealed = true;
      if (next[i].count === 0) {
        const r = Math.floor(i / SIZE), c = i % SIZE;
        for (let dr = -1; dr <= 1; dr++) {
          for (let dc = -1; dc <= 1; dc++) {
            const nr = r + dr, nc = c + dc;
            if (nr >= 0 && nr < SIZE && nc >= 0 && nc < SIZE) flood(nr * SIZE + nc);
          }
        }
      }
    };
    flood(idx);
    if (next.filter((c) => !c.revealed && !c.mine).length === 0) setStatus("won");
    setBoard(next);
  };

  const toggleFlag = (e: React.MouseEvent, idx: number) => {
    e.preventDefault();
    if (status !== "playing" || board[idx].revealed) return;
    setBoard((prev) => prev.map((c, i) => (i === idx ? { ...c, flagged: !c.flagged } : c)));
  };

  return (
    <div className="game-box">
      <div className="game-hud">
        <span>{status === "won" ? "🎉 You Won!" : status === "lost" ? "💥 Boom!" : `Mines: ${MINES}`}</span>
        <button className="btn-primary" onClick={() => { setBoard(createBoard()); setStatus("playing"); }}>
          ↻ Restart
        </button>
      </div>
      <div className="mines-grid" style={{ gridTemplateColumns: `repeat(${SIZE}, 28px)` }}>
        {board.map((cell, i) => (
          <button
            key={i}
            className={`mine-cell ${cell.revealed ? "revealed" : ""}`}
            onClick={() => reveal(i)}
            onContextMenu={(e) => toggleFlag(e, i)}
          >
            {cell.revealed ? (cell.mine ? "💣" : cell.count || "") : cell.flagged ? "🚩" : ""}
          </button>
        ))}
      </div>
      <p className="hint">Left-click: Reveal • Right-click: Flag mine</p>
    </div>
  );
}

function GuessGame() {
  const [target, setTarget] = useState(() => Math.floor(Math.random() * 100) + 1);
  const [guess, setGuess] = useState("");
  const [msg, setMsg] = useState("Guess a number between 1 and 100");
  const [tries, setTries] = useState(0);

  const check = (e: React.FormEvent) => {
    e.preventDefault();
    const n = parseInt(guess, 10);
    if (isNaN(n)) return;
    setTries((t) => t + 1);
    if (n === target) setMsg(`🎉 Correct! Found in ${tries + 1} tries.`);
    else if (n < target) setMsg(`⬆ Too low! Try higher than ${n}.`);
    else setMsg(`⬇ Too high! Try lower than ${n}.`);
    setGuess("");
  };

  return (
    <div className="game-box">
      <p style={{ fontSize: 13 }}>{msg}</p>
      <form onSubmit={check} style={{ display: "flex", gap: 6 }}>
        <input type="number" min={1} max={100} value={guess} onChange={(e) => setGuess(e.target.value)} placeholder="1-100" />
        <button type="submit" className="btn-primary">Guess</button>
        <button
          type="button"
          className="btn-secondary"
          onClick={() => {
            setTarget(Math.floor(Math.random() * 100) + 1);
            setTries(0);
            setMsg("Guess a number between 1 and 100");
          }}
        >
          ↻ Reset
        </button>
      </form>
      <p className="hint">Attempts: {tries}</p>
    </div>
  );
}

function GamesHub() {
  const [game, setGame] = useState<"snake" | "tetris" | "mines" | "guess">("snake");
  return (
    <div className="games-hub">
      <div className="auth-toggle" style={{ marginBottom: 12, width: "100%", flexWrap: "wrap" }}>
        <button className={`auth-btn ${game === "snake" ? "active" : ""}`} onClick={() => setGame("snake")}>🐍 Snake</button>
        <button className={`auth-btn ${game === "tetris" ? "active" : ""}`} onClick={() => setGame("tetris")}>🧱 Ctris</button>
        <button className={`auth-btn ${game === "mines" ? "active" : ""}`} onClick={() => setGame("mines")}>🚩 Mines</button>
        <button className={`auth-btn ${game === "guess" ? "active" : ""}`} onClick={() => setGame("guess")}>🎲 Guess</button>
      </div>
      {game === "snake" && <SnakeGame />}
      {game === "tetris" && <TetrisGame />}
      {game === "mines" && <MinesweeperGame />}
      {game === "guess" && <GuessGame />}
    </div>
  );
}

function TerminalView({
  isActive,
  theme,
  session,
  fontFamily,
  fontSize,
  termColorPreset,
  onRegisterActions,
  onRecordKey,
  rightClickPaste = true,
}: {
  isActive: boolean;
  theme: ThemeMode;
  session: SessionTab;
  fontFamily: string;
  fontSize: number;
  termColorPreset: string;
  onRegisterActions?: (id: string, actions: TermActions) => void;
  onRecordKey?: (data: string) => void;
  rightClickPaste?: boolean;
}) {
  const terminalRef = useRef<HTMLDivElement>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const isClosedRef = useRef(false);
  const onRecordKeyRef = useRef(onRecordKey);
  onRecordKeyRef.current = onRecordKey;
  const rightClickPasteRef = useRef(rightClickPaste);
  rightClickPasteRef.current = rightClickPaste;

  const launchSession = (term: Terminal) => {
    isClosedRef.current = false;
    invoke("start_terminal", {
      sessionId: session.id,
      rows: term.rows,
      cols: term.cols,
      protocol: session.protocol,
      host: session.host || null,
      port: session.port || null,
      username: session.username || null,
      password: session.password || null,
      keyPath: session.keyFileName || null,
    }).catch((err) => {
      term.writeln(`\r\n\x1b[1;31mError starting ${session.protocol}: ${err}\x1b[0m`);
      term.writeln("\x1b[33m[Press 'Enter' or 'Ctrl+R' to restart session]\x1b[0m");
      isClosedRef.current = true;
    });
  };

  useEffect(() => {
    const container = terminalRef.current;
    if (!container) return;

    const activeTermTheme =
      TERM_COLOR_PRESETS[termColorPreset] ||
      (theme === "dark" ? DARK_TERM_THEME : LIGHT_TERM_THEME);

    const term = new Terminal({
      cursorBlink: true,
      fontSize,
      fontFamily,
      theme: activeTermTheme,
    });

    const fitAddon = new FitAddon();
    termRef.current = term;
    fitAddonRef.current = fitAddon;
    term.loadAddon(fitAddon);
    term.open(container);
    fitAddon.fit();

    const syncSize = () => {
      fitAddon.fit();
      invoke("resize_terminal", {
        sessionId: session.id,
        rows: term.rows,
        cols: term.cols,
      }).catch(() => {});
    };

    onRegisterActions?.(session.id, {
      increaseFont: () => {
        const next = Math.min(36, (term.options.fontSize || 14) + 1);
        term.options.fontSize = next;
        syncSize();
      },
      decreaseFont: () => {
        const next = Math.max(8, (term.options.fontSize || 14) - 1);
        term.options.fontSize = next;
        syncSize();
      },
      getOutput: () => {
        const buf = term.buffer.active;
        const lines: string[] = [];
        for (let i = 0; i < buf.length; i++) {
          const line = buf.getLine(i)?.translateToString(true);
          if (line !== undefined) lines.push(line);
        }
        return lines.join("\n").trimEnd();
      },
      findText: (query: string) => {
        if (!query) return false;
        const buf = term.buffer.active;
        const q = query.toLowerCase();
        for (let i = buf.length - 1; i >= 0; i--) {
          const line = buf.getLine(i)?.translateToString(true) || "";
          const col = line.toLowerCase().indexOf(q);
          if (col !== -1) {
            term.scrollToLine(i);
            term.select(col, i, query.length);
            return true;
          }
        }
        return false;
      },
    });

    launchSession(term);

    let copyTimer: ReturnType<typeof setTimeout> | null = null;
    const selectionDisposable = term.onSelectionChange(() => {
      if (copyTimer) clearTimeout(copyTimer);
      copyTimer = setTimeout(() => {
        const selectedText = term.getSelection();
        if (selectedText && selectedText.length > 0) {
          navigator.clipboard.writeText(selectedText).catch(() => {});
        }
      }, 250);
    });

    const handleContextMenu = async (e: MouseEvent) => {
      e.preventDefault();
      if (isClosedRef.current || !rightClickPasteRef.current) return;
      try {
        const text = await navigator.clipboard.readText();
        if (text) {
          onRecordKeyRef.current?.(text);
          invoke("write_terminal", { sessionId: session.id, data: text }).catch(() => {});
        }
      } catch {
        // Clipboard permission denied or empty
      }
    };

    term.onData((data) => {
      onRecordKeyRef.current?.(data);
      if (isClosedRef.current) {
        if (data === "\r" || data === "\x12") {
          term.clear();
          term.writeln("\x1b[32m[Restarting session...]\x1b[0m\r\n");
          launchSession(term);
        }
        return;
      }
      invoke("write_terminal", { sessionId: session.id, data }).catch(() => {});
    });

    const unlistenOutput = listen<{ session_id: string; data: string }>(
      "term-output",
      (event) => {
        if (event.payload.session_id === session.id) {
          term.write(colorizeOutput(event.payload.data));
        }
      }
    );

    const unlistenClosed = listen<{ session_id: string }>("term-closed", (event) => {
      if (event.payload.session_id === session.id) {
        isClosedRef.current = true;
        term.writeln("\r\n\x1b[33m──────────────────────────────────────────────\x1b[0m");
        term.writeln("\x1b[33m[Session closed / timed out. Press 'Enter' or 'Ctrl+R' to restart]\x1b[0m");
        term.writeln("\x1b[33m──────────────────────────────────────────────\x1b[0m");
      }
    });

    const handleWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      const currentSize = term.options.fontSize || 14;
      const delta = e.deltaY < 0 ? 1 : -1;
      const nextSize = Math.min(36, Math.max(8, currentSize + delta));
      if (nextSize !== currentSize) {
        term.options.fontSize = nextSize;
        syncSize();
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (!e.ctrlKey) return;
      const currentSize = term.options.fontSize || 14;
      if (e.key === "=" || e.key === "+") {
        e.preventDefault();
        term.options.fontSize = Math.min(36, currentSize + 1);
        syncSize();
      } else if (e.key === "-") {
        e.preventDefault();
        term.options.fontSize = Math.max(8, currentSize - 1);
        syncSize();
      } else if (e.key === "0") {
        e.preventDefault();
        term.options.fontSize = 14;
        syncSize();
      }
    };

    container.addEventListener("contextmenu", handleContextMenu);
    container.addEventListener("wheel", handleWheel, { passive: false });
    container.addEventListener("keydown", handleKeyDown);
    window.addEventListener("resize", syncSize);

    return () => {
      if (copyTimer) clearTimeout(copyTimer);
      selectionDisposable.dispose();
      container.removeEventListener("contextmenu", handleContextMenu);
      container.removeEventListener("wheel", handleWheel);
      container.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("resize", syncSize);
      unlistenOutput.then((fn) => fn());
      unlistenClosed.then((fn) => fn());
      invoke("close_terminal", { sessionId: session.id }).catch(() => {});
      term.dispose();
    };
  }, []);

  useEffect(() => {
    if (termRef.current) {
      termRef.current.options.theme =
        TERM_COLOR_PRESETS[termColorPreset] ||
        (theme === "dark" ? DARK_TERM_THEME : LIGHT_TERM_THEME);
      termRef.current.options.fontFamily = fontFamily;
      termRef.current.options.fontSize = fontSize;
      fitAddonRef.current?.fit();
    }
  }, [theme, termColorPreset, fontFamily, fontSize]);

  useEffect(() => {
    if (isActive && fitAddonRef.current) {
      setTimeout(() => fitAddonRef.current?.fit(), 50);
    }
  }, [isActive]);

  return (
    <div
      ref={terminalRef}
      className="terminal-container"
      style={{ display: isActive ? "block" : "none" }}
    />
  );
}

function App() {
  const [theme, setTheme] = useState<ThemeMode>("dark");
  const [tabs, setTabs] = useState<SessionTab[]>([]);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  const [history, setHistory] = useState<SessionTab[]>([]);
  const [lastSearch, setLastSearch] = useState("");

  const termActionsRef = useRef<Record<string, TermActions>>({});
  const uploadInputRef = useRef<HTMLInputElement>(null);

  const [tabMenu, setTabMenu] = useState<{ x: number; y: number; tabId: string } | null>(null);
  const [showColorPicker, setShowColorPicker] = useState(false);

  const [sidebarTab, setSidebarTab] = useState<SidebarTab>("sessions");
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [quickConnect, setQuickConnect] = useState("");
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const [splitLayout, setSplitLayout] = useState<SplitLayout>("single");
  const [multiExec, setMultiExec] = useState(false);
  const [multiExecCmd, setMultiExecCmd] = useState("");

  // Auto-Updater Function & Startup Check
  const checkForUpdates = async (manual = false) => {
    try {
      const update = await check();
      if (update) {
        const ok = confirm(
          `NehraXterm v${update.version} is available!\n\n${update.body || "New features and bug fixes."}\n\nDownload and install now?`
        );
        if (ok) {
          await update.downloadAndInstall();
          alert("Update installed! NehraXterm will now restart.");
          await relaunch();
        }
      } else if (manual) {
        alert("You are running the latest version of NehraXterm.");
      }
    } catch (err) {
      if (manual) alert(`Update check failed: ${err}`);
    }
  };

  useEffect(() => {
    checkForUpdates(false);
  }, []);

  // Macro Recording State
  const [isRecording, setIsRecording] = useState(false);
  const isRecordingRef = useRef(false);
  const recorderRef = useRef(new MacroRecorder());

  // App version (read from the real app manifest so About is never out of sync)
  const [appVersion, setAppVersion] = useState("");
  useEffect(() => { getVersion().then(setAppVersion).catch(() => setAppVersion("")); }, []);

  // In-app text input dialog (window.prompt() is not reliable inside Tauri webviews)
  const [inputDialog, setInputDialog] = useState<{
    title: string; value: string; resolve: (v: string | null) => void;
  } | null>(null);
  const askInput = (title: string, defaultValue = ""): Promise<string | null> =>
    new Promise((resolve) => setInputDialog({ title, value: defaultValue, resolve }));
  const closeInputDialog = (result: string | null) => {
    setInputDialog((d) => { d?.resolve(result); return null; });
  };

  // Office & Network Tool States
  const [editorText, setEditorText] = useState("#!/bin/bash\necho 'Hello from NehraXterm'\n");
  const [diffA, setDiffA] = useState("line 1\nline 2\nline 3");
  const [diffB, setDiffB] = useState("line 1\nline two\nline 3");
  const [keyType, setKeyType] = useState<"ed25519" | "rsa">("ed25519");
  const [keyComment, setKeyComment] = useState("vikas@nehraclasses.in");

  // Servers Management State
  const [services, setServices] = useState([
    { name: "TFTP server", running: false },
    { name: "FTP server", running: false },
    { name: "HTTP server", running: false },
    { name: "SSH/SFTP server", running: false },
    { name: "Telnet server", running: false },
    { name: "NFS server", running: false },
    { name: "VNC server", running: false },
    { name: "Cron server", running: false },
    { name: "Iperf server", running: false },
  ]);

  // SSH Tunneling State
  const [tunnels, setTunnels] = useState<
    { id: string; name: string; type: string; running: boolean; localPort: string; dest: string; sshServer: string }[]
  >([]);

  // NehraApt Package Manager State
  const [pkgFilter, setPkgFilter] = useState("");
  const [packages, setPackages] = useState([
    { name: "git", desc: "Distributed version control system", ver: "2.45.2", installed: true },
    { name: "curl", desc: "Command line tool for transferring data", ver: "8.8.0", installed: true },
    { name: "htop", desc: "Interactive process viewer", ver: "3.3.0", installed: false },
    { name: "vim", desc: "Vi IMproved text editor", ver: "9.1", installed: false },
    { name: "nmap", desc: "Network exploration tool and security scanner", ver: "7.95", installed: false },
    { name: "tree", desc: "Display directory tree structure", ver: "2.1.1", installed: false },
    { name: "2048-cli", desc: "2048 game for terminal", ver: "0.9.1", installed: false },
  ]);

  // Settings Modal State (All 7 Tabs)
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("Terminal");
  const [homeDir, setHomeDir] = useState("_AppDataDir_\\NehraXterm\\home");
  const [defaultEditor, setDefaultEditor] = useState("NehraTextEditor");
  const [autoBackup, setAutoBackup] = useState(true);
  const [defaultFontSize, setDefaultFontSize] = useState(14);
  const [termFontFamily, setTermFontFamily] = useState("Consolas, 'Courier New', monospace");
  const [termColorPreset, setTermColorPreset] = useState("Pure Black (Default)");
  const [syntaxHighlight, setSyntaxHighlight] = useState("standard");
  const [rightClickPaste, setRightClickPaste] = useState(true);
  const [x11Forwarding, setX11Forwarding] = useState(true);
  const [x11DisplayOffset, setX11DisplayOffset] = useState(0);
  const [sshKeepalive, setSshKeepalive] = useState(true);
  const [sshCompression, setSshCompression] = useState(false);
  const [sshDefaultUser, setSshDefaultUser] = useState("root");
  const [sshDefaultPort, setSshDefaultPort] = useState("22");
  const [allowMultiInstances, setAllowMultiInstances] = useState(false);
  const [keepOpenOnLastClose, setKeepOpenOnLastClose] = useState(false);
  const [autoSwitchSftp] = useState(true);
  const [sidebarPos, setSidebarPos] = useState<"left" | "right">("left");
  const [showTabNumbers, setShowTabNumbers] = useState(true);
  const [showCloseBtns, setShowCloseBtns] = useState(true);
  const [roundedTabs] = useState(true);
  const [showMenubar, setShowMenubar] = useState(true);
  const [showRibbon, setShowRibbon] = useState(true);

  // GUI SFTP & Resource Monitor State
  const [sftpPath, setSftpPath] = useState("/root");
  const [sftpFiles, setSftpFiles] = useState<string[]>([]);
  const [sftpLoading, setSftpLoading] = useState(false);
  const [sftpError, setSftpError] = useState("");
  const [followFolder, setFollowFolder] = useState(true);
  const [showHidden, setShowHidden] = useState(true);
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [showMonitor, setShowMonitor] = useState(true);
  const [resStats, setResStats] = useState<{
    cpu: string;
    mem: string;
    disk: string;
    uptime: string;
  } | null>(null);

  const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>({
    linux: true,
    dockers: false,
    vms: false,
    windows: false,
    local: true,
  });

  const [macros, setMacros] = useState<MacroItem[]>(() => loadSavedMacros() ?? [
    { id: "m1", name: "System Info", command: "whoami; hostname; uname -a\r" },
    { id: "m2", name: "List Files", command: "ls -la\r" },
    { id: "m3", name: "Disk Usage", command: "df -h\r" },
  ]);
  useEffect(() => {
    try { localStorage.setItem(MACROS_STORAGE_KEY, JSON.stringify(macros)); } catch { /* storage unavailable */ }
  }, [macros]);
  const [newMacroName, setNewMacroName] = useState("");
  const [newMacroCmd, setNewMacroCmd] = useState("");

  const [activeModal, setActiveModal] = useState<ModalType>("session");
  const [selectedProto, setSelectedProto] = useState<Protocol>("SSH");
  const [host, setHost] = useState("");
  const [port, setPort] = useState("22");
  const [username, setUsername] = useState("root");
  const [password, setPassword] = useState("");
  const [authMethod, setAuthMethod] = useState<AuthMethod>("password");
  const [keyFileName, setKeyFileName] = useState<string>("");

  const activeTab = tabs.find((t) => t.id === activeTabId) || null;
  const activeSshSession =
    activeTab && (activeTab.protocol === "SSH" || activeTab.protocol === "SFTP")
      ? activeTab
      : tabs.find((t) => t.protocol === "SSH" || t.protocol === "SFTP") || null;

  const loadSftpFiles = async (session: SessionTab, dirPath: string) => {
    setSftpLoading(true);
    setSftpError("");
    try {
      const files = await invoke<string[]>("sftp_list_dir", {
        sessionId: session.id,
        path: dirPath,
      });
      setSftpFiles(files);
      setSftpPath(dirPath);
    } catch (err) {
      setSftpError(String(err));
      setSftpFiles([]);
    } finally {
      setSftpLoading(false);
    }
  };

  const handleSftpDownload = async () => {
    if (!activeSshSession) return;
    if (!selectedFile || selectedFile.endsWith("/")) {
      alert("Please select a file (not a folder) to download.");
      return;
    }
    const cleanName = selectedFile.replace(/\/$/, "");
    const remotePath = `${sftpPath.replace(/\/$/, "")}/${cleanName}`;
    try {
      const savedPath = await invoke<string>("sftp_download_to_local", {
        sessionId: activeSshSession.id,
        remotePath,
        fileName: cleanName,
      });
      alert(`Downloaded successfully to:\n${savedPath}`);
    } catch (err) {
      alert(`Download failed: ${err}`);
    }
  };

  const handleSftpUploadFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !activeSshSession) return;
    try {
      const arrayBuf = await file.arrayBuffer();
      const data = Array.from(new Uint8Array(arrayBuf));
      const remotePath = `${sftpPath.replace(/\/$/, "")}/${file.name}`;
      await invoke("sftp_upload_bytes", {
        sessionId: activeSshSession.id,
        remotePath,
        data,
      });
      await loadSftpFiles(activeSshSession, sftpPath);
    } catch (err) {
      alert(`Upload failed: ${err}`);
    } finally {
      e.target.value = "";
    }
  };

  useEffect(() => {
    if (activeSshSession && activeSshSession.host) {
      const defaultDir =
        activeSshSession.username === "root"
          ? "/root"
          : `/home/${activeSshSession.username || "root"}`;
      setSftpPath(defaultDir);
      if (sidebarTab === "sftp" && sidebarOpen) {
        const timer = setTimeout(() => loadSftpFiles(activeSshSession, defaultDir), 600);
        return () => clearTimeout(timer);
      }
    }
  }, [activeSshSession?.id, sidebarTab, sidebarOpen]);

  useEffect(() => {
    if (!showMonitor || !activeSshSession) {
      setResStats(null);
      return;
    }
    const fetchStats = () => {
      invoke<{ cpu: string; mem: string; disk: string; uptime: string }>("remote_monitor", {
        sessionId: activeSshSession.id,
      })
        .then((stats) => setResStats(stats))
        .catch(() => setResStats(null));
    };
    const initial = setTimeout(fetchStats, 1000);
    const timer = setInterval(fetchStats, 5000);
    return () => {
      clearTimeout(initial);
      clearInterval(timer);
    };
  }, [showMonitor, activeSshSession?.id]);

  const addSessionTab = (session: Omit<SessionTab, "id">) => {
    const id = makeId();
    const newTab: SessionTab = { id, ...session };
    setTabs((prev) => [...prev, newTab]);
    setHistory((prev) => [newTab, ...prev.slice(0, 14)]);
    setActiveTabId(id);

    if (session.protocol === "SSH" && autoSwitchSftp) {
      setSidebarOpen(true);
      setSidebarTab("sftp");
    }
  };

  const closeTab = (id: string) => {
    invoke("close_terminal", { sessionId: id }).catch(() => {});
    setTabs((prev) => {
      const remaining = prev.filter((t) => t.id !== id);
      if (activeTabId === id) {
        setActiveTabId(remaining.length > 0 ? remaining[remaining.length - 1].id : null);
      }
      return remaining;
    });
  };

  const closeMultipleTabs = (idsToClose: string[]) => {
    idsToClose.forEach((id) => invoke("close_terminal", { sessionId: id }).catch(() => {}));
    setTabs((prev) => {
      const remaining = prev.filter((t) => !idsToClose.includes(t.id));
      if (activeTabId && idsToClose.includes(activeTabId)) {
        setActiveTabId(remaining.length > 0 ? remaining[remaining.length - 1].id : null);
      }
      return remaining;
    });
  };

  const handleTabAction = (action: string, tabId: string) => {
    const idx = tabs.findIndex((t) => t.id === tabId);
    const target = tabs[idx];
    if (!target) return;
    switch (action) {
      case "rename": {
        askInput("Rename tab", target.title).then((nextTitle) => {
          if (nextTitle && nextTitle.trim()) {
            setTabs((prev) => prev.map((t) => (t.id === tabId ? { ...t, title: nextTitle.trim() } : t)));
          }
        });
        break;
      }
      case "duplicate":
        addSessionTab({
          title: `${target.title} (copy)`,
          protocol: target.protocol,
          host: target.host,
          port: target.port,
          username: target.username,
          password: target.password,
          authMethod: target.authMethod,
          keyFileName: target.keyFileName,
          color: target.color,
        });
        break;
      case "close":
        closeTab(tabId);
        break;
      case "close-left":
        closeMultipleTabs(tabs.slice(0, idx).filter((t) => !t.pinned).map((t) => t.id));
        break;
      case "close-right":
        closeMultipleTabs(tabs.slice(idx + 1).filter((t) => !t.pinned).map((t) => t.id));
        break;
      case "close-others":
        closeMultipleTabs(tabs.filter((t) => t.id !== tabId && !t.pinned).map((t) => t.id));
        break;
      case "close-all":
        closeMultipleTabs(tabs.filter((t) => !t.pinned).map((t) => t.id));
        break;
      case "pin":
        setTabs((prev) => {
          const updated = prev.map((t) => (t.id === tabId ? { ...t, pinned: !t.pinned } : t));
          return [...updated].sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)));
        });
        break;
      case "fullscreen":
        if (!document.fullscreenElement) document.documentElement.requestFullscreen().catch(() => {});
        else document.exitFullscreen().catch(() => {});
        break;
      case "save-output": {
        const text = termActionsRef.current[tabId]?.getOutput() || "";
        const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `${target.title.replace(/[^a-z0-9_-]/gi, "_")}.log`;
        a.click();
        URL.revokeObjectURL(url);
        break;
      }
      case "print-output": {
        const text = termActionsRef.current[tabId]?.getOutput() || "";
        const win = window.open("", "_blank");
        if (win) {
          win.document.write(
            `<pre style="font-family:Consolas,monospace;font-size:12px;">${text.replace(/</g, "&lt;")}</pre>`
          );
          win.document.close();
          win.print();
        }
        break;
      }
      case "font-inc":
        termActionsRef.current[tabId]?.increaseFont();
        break;
      case "font-dec":
        termActionsRef.current[tabId]?.decreaseFont();
        break;
    }
    setTabMenu(null);
    setShowColorPicker(false);
  };

  const handleSelectProtocol = (proto: Protocol) => {
    setSelectedProto(proto);
    const meta = PROTOCOLS.find((p) => p.id === proto);
    setPort(meta?.defaultPort || "");
  };

  const handleStartSession = () => {
    if (
      (selectedProto === "SSH" || selectedProto === "SFTP") &&
      authMethod === "password" &&
      !password.trim()
    ) {
      alert("Please enter your SSH password before connecting.");
      return;
    }
    if (
      (selectedProto === "SSH" || selectedProto === "SFTP") &&
      authMethod === "key" &&
      !keyFileName.trim()
    ) {
      alert("Please choose an SSH key file before connecting.");
      return;
    }

    const title =
      selectedProto === "LOCAL"
        ? "Local Shell"
        : selectedProto === "BASH"
        ? "Bash"
        : selectedProto === "WSL"
        ? "WSL"
        : `${selectedProto}: ${host || "session"}`;

    addSessionTab({
      title,
      protocol: selectedProto,
      host: host || undefined,
      port: port || undefined,
      username: username || undefined,
      password: password || undefined,
      authMethod: selectedProto === "SSH" || selectedProto === "SFTP" ? authMethod : undefined,
      keyFileName:
        (selectedProto === "SSH" || selectedProto === "SFTP") && authMethod === "key"
          ? keyFileName
          : undefined,
    });

    setActiveModal(null);
    setHost("");
    setPassword("");
  };

  const handleQuickConnect = (e: React.FormEvent) => {
    e.preventDefault();
    const raw = quickConnect.trim();
    if (!raw) return;
    const parts = raw.split("@");
    const targetUser = parts.length === 2 ? parts[0] : sshDefaultUser || "root";
    const targetHost = parts.length === 2 ? parts[1] : parts[0];
    setSelectedProto("SSH");
    setUsername(targetUser);
    setHost(targetHost);
    setPort(sshDefaultPort || "22");
    setActiveModal("session");
    setQuickConnect("");
  };

  const runMacro = (command: string) => {
    if (!activeTabId) return;
    const target = tabs.find((t) => t.id === activeTabId);
    if (!target || EXTERNAL_PROTOCOLS.includes(target.protocol)) {
      window.alert("Open a terminal tab (SSH / Local / Bash ...) first. Macros cannot run in RDP/VNC/Browser/File tabs.");
      return;
    }
    invoke("write_terminal", { sessionId: activeTabId, data: command }).catch(() => {});
  };

  const handleMultiExecSend = (e: React.FormEvent) => {
    e.preventDefault();
    if (!multiExecCmd.trim()) return;
    tabs.forEach((t) => {
      if (!EXTERNAL_PROTOCOLS.includes(t.protocol)) {
        invoke("write_terminal", { sessionId: t.id, data: multiExecCmd + "\r" }).catch(() => {});
      }
    });
    setMultiExecCmd("");
  };

  const handleAddMacro = () => {
    if (!newMacroName.trim() || !newMacroCmd.trim()) return;
    setMacros((prev) => [
      ...prev,
      { id: makeId(), name: newMacroName.trim(), command: newMacroCmd.replace(/\r?\n/g, "\r").replace(/\r*$/, "") + "\r" },
    ]);
    setNewMacroName("");
    setNewMacroCmd("");
  };

  const toggleRecording = async () => {
    if (!isRecordingRef.current) {
      recorderRef.current.reset();
      isRecordingRef.current = true;
      setIsRecording(true);
      return;
    }
    isRecordingRef.current = false;
    setIsRecording(false);
    const cmd = recorderRef.current.finish();
    if (!cmd.trim()) {
      window.alert("Nothing was recorded. Type commands inside a terminal while recording, then press Stop.");
      return;
    }
    const name = await askInput("Save recorded macro as", `Macro ${macros.length + 1}`);
    if (name && name.trim()) {
      setMacros((prev) => [...prev, { id: makeId(), name: name.trim(), command: cmd }]);
    }
  };

  const deleteMacro = (id: string) => {
    if (!window.confirm("Delete this macro?")) return;
    setMacros((prev) => prev.filter((m) => m.id !== id));
  };

  const renameMacro = async (id: string, current: string) => {
    const name = await askInput("Rename macro", current);
    if (name && name.trim()) setMacros((prev) => prev.map((m) => (m.id === id ? { ...m, name: name.trim() } : m)));
  };

  const toggleTheme = () => setTheme((prev) => (prev === "dark" ? "light" : "dark"));

  const MENUS: { name: string; items: { label: string; action: () => void }[] }[] = [
    {
      name: "Terminal",
      items: [
        { label: "➕ Open new tab", action: () => addSessionTab({ title: "Local Shell", protocol: "LOCAL" }) },
        { label: "🐚 Open local Bash", action: () => addSessionTab({ title: "Bash", protocol: "BASH" }) },
        { label: "⛔ Close current tab", action: () => { if (activeTabId) closeTab(activeTabId); } },
        { label: "📝 Set tab title", action: () => { if (activeTabId) handleTabAction("rename", activeTabId); } },
        { label: "💾 Save terminal text", action: () => { if (activeTabId) handleTabAction("save-output", activeTabId); } },
        { label: "🖨️ Print terminal text", action: () => { if (activeTabId) handleTabAction("print-output", activeTabId); } },
        {
          label: "🔍 Find in terminal",
          action: () => {
            if (!activeTabId) return;
            const tabId = activeTabId;
            askInput("Find in terminal", lastSearch).then((q) => {
              if (q && q.trim()) {
                setLastSearch(q.trim());
                const found = termActionsRef.current[tabId]?.findText(q.trim());
                if (!found) alert(`"${q.trim()}" not found.`);
              }
            });
          },
        },
        { label: "📄 Duplicate current tab", action: () => { if (activeTabId) handleTabAction("duplicate", activeTabId); } },
        { label: "⑂ Write commands on all terminals", action: () => setMultiExec((v) => !v) },
        { label: "⏻ Quit", action: () => window.close() },
      ],
    },
    {
      name: "Sessions",
      items: [
        { label: "➕ New Session...", action: () => setActiveModal("session") },
        { label: "🐚 Bash", action: () => addSessionTab({ title: "Bash", protocol: "BASH" }) },
        { label: "🐧 WSL-Default", action: () => addSessionTab({ title: "WSL-Default", protocol: "WSL" }) },
        { label: "🧹 Clear Session History", action: () => setHistory([]) },
      ],
    },
    {
      name: "View",
      items: [
        { label: `${splitLayout === "single" ? "✓ " : ""}Single terminal mode`, action: () => setSplitLayout("single") },
        { label: `${splitLayout === "vertical" ? "✓ " : ""}2 terminals mode (vertical split)`, action: () => setSplitLayout("vertical") },
        { label: `${splitLayout === "horizontal" ? "✓ " : ""}2 terminals mode (horizontal split)`, action: () => setSplitLayout("horizontal") },
        { label: `${splitLayout === "quad" ? "✓ " : ""}4 terminals mode`, action: () => setSplitLayout("quad") },
        { label: "⛶ Fullscreen mode", action: () => { if (!document.fullscreenElement) document.documentElement.requestFullscreen().catch(() => {}); else document.exitFullscreen().catch(() => {}); } },
        { label: `${showMenubar ? "✓ " : ""}Show menu bar`, action: () => setShowMenubar((v) => !v) },
        { label: `${showRibbon ? "✓ " : ""}Show buttons bar`, action: () => setShowRibbon((v) => !v) },
        { label: "🔍 Terminal zoom (+)", action: () => { if (activeTabId) termActionsRef.current[activeTabId]?.increaseFont(); } },
        { label: "🔎 Terminal unzoom (-)", action: () => { if (activeTabId) termActionsRef.current[activeTabId]?.decreaseFont(); } },
        { label: sidebarOpen ? "Hide sidebar" : "Show sidebar", action: () => setSidebarOpen((v) => !v) },
        { label: `${sidebarPos === "left" ? "✓ " : ""}Put sidebar on the left`, action: () => setSidebarPos("left") },
        { label: `${sidebarPos === "right" ? "✓ " : ""}Put sidebar on the right`, action: () => setSidebarPos("right") },
        { label: `${showTabNumbers ? "✓ " : ""}Show tab numbers`, action: () => setShowTabNumbers((v) => !v) },
        { label: `${showCloseBtns ? "✓ " : ""}Show close button`, action: () => setShowCloseBtns((v) => !v) },
        { label: theme === "dark" ? "Switch to Light theme" : "Switch to Dark theme", action: toggleTheme },
      ],
    },
    {
      name: "X server",
      items: [{ label: "X11 Status: Ready (Local)", action: () => alert("X11 Forwarding UI is enabled.") }],
    },
    {
      name: "Tools",
      items: [
        { label: "Open Tools Panel", action: () => { setSidebarOpen(true); setSidebarTab("tools"); } },
        { label: "Open SFTP Browser", action: () => { setSidebarOpen(true); setSidebarTab("sftp"); } },
      ],
    },
    { name: "Games", items: [{ label: "Open Games Hub", action: () => setActiveModal("games") }] },
    {
      name: "Settings",
      items: [
        { label: "Preferences", action: () => setActiveModal("settings") },
        { label: "Toggle Theme", action: toggleTheme },
      ],
    },
    {
      name: "Macros",
      items: [
        { label: isRecording ? "⏹ Stop Recording Macro" : "🔴 Start Recording New Macro", action: toggleRecording },
        { label: "Open Macros Panel", action: () => { setSidebarOpen(true); setSidebarTab("macros"); } },
      ],
    },
    {
      name: "Help",
      items: [
        { label: "📘 Documentation", action: () => setActiveModal("docs") },
        { label: "🌐 Check for updates", action: () => checkForUpdates(true) },
        { label: "📝 View NehraXterm log file", action: () => invoke<string>("get_log_path").then((p) => revealItemInDir(p).catch(() => window.alert(`Log file: ${p}`))).catch((e) => window.alert(String(e))) },
        { label: "🪄 Try NehraXterm Pro Customizer", action: () => setActiveModal("settings") },
        { label: "ℹ️ About NehraXterm", action: () => setActiveModal("help") },
      ],
    },
  ];

  const RIBBON_ITEMS = [
    { id: "session", label: "Session", icon: "🖥️", action: () => setActiveModal("session") },
    { id: "servers", label: "Servers", icon: "🕸️", action: () => setActiveModal("servers") },
    { id: "tools", label: "Tools", icon: "🛠️", action: () => { setSidebarOpen(true); setSidebarTab("tools"); } },
    { id: "games", label: "Games", icon: "🎮", action: () => setActiveModal("games") },
    { id: "sessions", label: "Sessions", icon: "⭐", action: () => { setSidebarOpen(true); setSidebarTab("sessions"); } },
    { id: "view", label: "View", icon: "👤", action: () => setSidebarOpen((v) => !v) },
    {
      id: "split",
      label: "Split",
      icon: "🪟",
      active: splitLayout !== "single",
      action: () =>
        setSplitLayout((cur) =>
          cur === "single" ? "vertical" : cur === "vertical" ? "horizontal" : cur === "horizontal" ? "quad" : "single"
        ),
    },
    { id: "multiexec", label: "MultiExec", icon: "⑂", active: multiExec, action: () => setMultiExec((v) => !v) },
    { id: "tunneling", label: "Tunneling", icon: "⇄", action: () => setActiveModal("tunneling") },
    { id: "packages", label: "Packages", icon: "📦", action: () => setActiveModal("packages") },
    { id: "settings", label: "Settings", icon: "⚙️", action: () => setActiveModal("settings") },
    { id: "help", label: "Help", icon: "❓", action: () => setActiveModal("help") },
  ];

  const contentSplitClass =
    splitLayout === "vertical"
      ? "split-vertical"
      : splitLayout === "horizontal"
      ? "split-horizontal"
      : splitLayout === "quad"
      ? "split-quad"
      : "";

  return (
    <div
      className="app-container"
      data-theme={theme}
      onClick={() => {
        setOpenMenu(null);
        setTabMenu(null);
        setShowColorPicker(false);
      }}
    >
      <div className="topbar">
        <div className="brand-group">
          <img
            src="/logo.png"
            alt="NehraXterm Logo"
            className="brand-logo"
            onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = "none"; }}
          />
          <span className="brand">
            <span className="brand-nehra">Nehra</span>
            <span className="brand-xterm">Xterm</span>
          </span>
        </div>

        <div className="toolbar-actions">
          <button className="btn-secondary" onClick={toggleTheme}>
            {theme === "dark" ? "Light Mode" : "Dark Mode"}
          </button>
          <button className="btn-secondary" onClick={() => addSessionTab({ title: "Bash", protocol: "BASH" })}>
            + Bash
          </button>
          <button className="btn-primary" onClick={() => addSessionTab({ title: "Local Shell", protocol: "LOCAL" })}>
            + Local Shell
          </button>
        </div>
      </div>

      {showMenubar && (
        <nav className="menubar" onClick={(e) => e.stopPropagation()}>
          {MENUS.map((menu) => (
            <div key={menu.name} className="menu-item-wrap">
              <button
                className={`menu-btn ${openMenu === menu.name ? "open" : ""}`}
                onClick={() => setOpenMenu((cur) => (cur === menu.name ? null : menu.name))}
              >
                {menu.name}
              </button>
              {openMenu === menu.name && (
                <div className="menu-dropdown">
                  {menu.items.map((item) => (
                    <button
                      key={item.label}
                      className="menu-dropdown-item"
                      onClick={() => {
                        item.action();
                        setOpenMenu(null);
                      }}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))}
        </nav>
      )}

      {showRibbon && (
        <div className="ribbon-bar">
          {RIBBON_ITEMS.map((item) => (
            <button
              key={item.id}
              className={`ribbon-btn ${item.active ? "active" : ""}`}
              onClick={item.action}
              title={item.label}
            >
              <span className="ribbon-icon">{item.icon}</span>
              <span className="ribbon-label">{item.label}</span>
            </button>
          ))}
        </div>
      )}

      {isRecording && (
        <div className="recording-bar">
          <div className="recording-pill">
            <span className="rec-dot" />
            <span>Recording terminal macro: everything you type inside a terminal is saved</span>
          </div>
          <button className="btn-secondary" onClick={toggleRecording}>
            ⏹ STOP
          </button>
        </div>
      )}

      {multiExec && (
        <form className="multiexec-bar" onSubmit={handleMultiExecSend}>
          <span className="multiexec-badge">MULTI-EXEC ON</span>
          <input
            type="text"
            placeholder="Type command to send to ALL open terminals..."
            value={multiExecCmd}
            onChange={(e) => setMultiExecCmd(e.target.value)}
          />
          <button type="submit" className="btn-primary">Send to All</button>
        </form>
      )}

      <div className="workspace" style={{ flexDirection: sidebarPos === "right" ? "row-reverse" : "row" }}>
        <div className="vertical-rail">
          <button
            className="rail-toggle"
            title={sidebarOpen ? "Collapse Sidebar" : "Expand Sidebar"}
            onClick={() => setSidebarOpen((v) => !v)}
          >
            {sidebarOpen ? "«" : "»"}
          </button>
          {(
            [
              { id: "sessions", label: "Sessions", icon: "⭐" },
              { id: "tools", label: "Tools", icon: "🛠️" },
              { id: "macros", label: "Macros", icon: "⚡" },
              { id: "sftp", label: "Sftp", icon: "📁" },
            ] as { id: SidebarTab; label: string; icon: string }[]
          ).map((t) => (
            <button
              key={t.id}
              className={`rail-tab ${sidebarTab === t.id && sidebarOpen ? "active" : ""}`}
              onClick={() => {
                if (sidebarTab === t.id && sidebarOpen) setSidebarOpen(false);
                else {
                  setSidebarTab(t.id);
                  setSidebarOpen(true);
                }
              }}
            >
              <span className="rail-icon">{t.icon}</span>
              <span className="rail-label">{t.label}</span>
            </button>
          ))}
        </div>

        {sidebarOpen && (
          <aside className="sidebar">
            <form className="quick-connect" onSubmit={handleQuickConnect}>
              <input
                type="text"
                placeholder="Quick connect..."
                value={quickConnect}
                onChange={(e) => setQuickConnect(e.target.value)}
              />
            </form>

            {sidebarTab === "sessions" && (
              <div className="sidebar-scroll">
                <div className="sidebar-section-title">User sessions</div>
                {DEFAULT_FOLDERS.map((folder) => (
                  <div key={folder.id} className="tree-folder">
                    <button
                      className="tree-folder-btn"
                      onClick={() => setExpandedFolders((p) => ({ ...p, [folder.id]: !p[folder.id] }))}
                    >
                      <span className="tree-arrow">{expandedFolders[folder.id] ? "▾" : "▸"}</span>
                      <span>{folder.icon}</span>
                      <span className="tree-name">{folder.name}</span>
                    </button>
                    {expandedFolders[folder.id] &&
                      folder.items.map((item) => (
                        <button
                          key={item.id}
                          className="tree-item-btn"
                          onClick={() => {
                            if (item.protocol === "SSH") {
                              setSelectedProto("SSH");
                              setHost(item.host);
                              setPort(sshDefaultPort || "22");
                              setUsername(item.user);
                              setActiveModal("session");
                            } else {
                              addSessionTab({
                                title: item.label,
                                protocol: item.protocol,
                                host: item.host || undefined,
                                port: PROTOCOLS.find((p) => p.id === item.protocol)?.defaultPort,
                                username: item.user || undefined,
                              });
                            }
                          }}
                        >
                          <span className={`proto-dot proto-${item.protocol.toLowerCase()}`} />
                          <span>{item.label}</span>
                        </button>
                      ))}
                  </div>
                ))}

                <div className="sidebar-section-title" style={{ marginTop: 12 }}>Session History</div>
                {history.length === 0 ? (
                  <p className="sidebar-empty">No recent sessions</p>
                ) : (
                  history.map((h) => (
                    <button
                      key={`hist-${h.id}`}
                      className="tree-item-btn"
                      onClick={() => {
                        if ((h.protocol === "SSH" || h.protocol === "SFTP") && !h.password && !h.keyFileName) {
                          setSelectedProto(h.protocol);
                          setHost(h.host || "");
                          setPort(h.port || sshDefaultPort || "22");
                          setUsername(h.username || sshDefaultUser || "root");
                          setActiveModal("session");
                        } else {
                          addSessionTab({
                            title: h.title,
                            protocol: h.protocol,
                            host: h.host,
                            port: h.port,
                            username: h.username,
                            password: h.password,
                          });
                        }
                      }}
                    >
                      <span className={`proto-dot proto-${h.protocol.toLowerCase()}`} />
                      <span className="truncate">{h.title}</span>
                    </button>
                  ))
                )}
              </div>
            )}

            {sidebarTab === "tools" && (
              <div className="sidebar-scroll">
                <div className="tool-cat-header">Terminal games</div>
                {[
                  { icon: "🃏", name: "Soliterm", act: () => setActiveModal("games") },
                  { icon: "⚛️", name: "Termwalk", act: () => setActiveModal("games") },
                  { icon: "🧱", name: "Ctris (Tetris)", act: () => setActiveModal("games") },
                  { icon: "▦", name: "Sudoku", act: () => setActiveModal("games") },
                  { icon: "🚩", name: "Nimesweeper", act: () => setActiveModal("games") },
                  { icon: "🚀", name: "Ninvaders", act: () => setActiveModal("games") },
                  { icon: "⌨️", name: "Greed", act: () => setActiveModal("games") },
                  { icon: "🔄", name: "Netwalk", act: () => setActiveModal("games") },
                  { icon: "💣", name: "Mines", act: () => setActiveModal("games") },
                  { icon: "🧮", name: "Solo", act: () => setActiveModal("games") },
                  { icon: "🎲", name: "Guess", act: () => setActiveModal("games") },
                  { icon: "🗺️", name: "Map", act: () => setActiveModal("games") },
                  { icon: "🔗", name: "Untangle", act: () => setActiveModal("games") },
                  { icon: "🐧", name: "Tux consolesaver", act: () => setActiveModal("games") },
                ].map((t) => (
                  <button key={t.name} className="sidebar-item" onClick={t.act}>
                    <span>{t.icon}</span>
                    <span>{t.name}</span>
                  </button>
                ))}

                <div className="tool-cat-header">System</div>
                {[
                  { icon: "📦", name: "NehraApt packages manager", act: () => setActiveModal("packages") },
                  { icon: "💻", name: "List hardware devices", act: () => runMacro("wmic cpu get name; wmic memorychip get capacity\r") },
                  { icon: "🏃", name: "List running processes", act: () => runMacro("tasklist\r") },
                  { icon: "⬛", name: "Command Prompt", act: () => addSessionTab({ title: "CMD", protocol: "LOCAL" }) },
                  { icon: "💠", name: "Windows PowerShell", act: () => addSessionTab({ title: "PowerShell", protocol: "LOCAL" }) },
                  { icon: "🐚", name: "Local Bash Shell", act: () => addSessionTab({ title: "Bash", protocol: "BASH" }) },
                ].map((t) => (
                  <button key={t.name} className="sidebar-item" onClick={t.act}>
                    <span>{t.icon}</span>
                    <span>{t.name}</span>
                  </button>
                ))}

                <div className="tool-cat-header">Office</div>
                {[
                  { icon: "📝", name: "NehraTextEditor", act: () => setActiveModal("editor") },
                  { icon: "↔️", name: "NehraDiff", act: () => setActiveModal("diff") },
                  { icon: "🔤", name: "ASCII table", act: () => setActiveModal("ascii") },
                ].map((t) => (
                  <button key={t.name} className="sidebar-item" onClick={t.act}>
                    <span>{t.icon}</span>
                    <span>{t.name}</span>
                  </button>
                ))}

                <div className="tool-cat-header">Network</div>
                {[
                  { icon: "🕸️", name: "Network services", act: () => setActiveModal("servers") },
                  { icon: "⇄", name: "NehraSSHTunnel (port forwarding)", act: () => setActiveModal("tunneling") },
                  { icon: "🔑", name: "NehraKeyGen (SSH key generator)", act: () => setActiveModal("keygen") },
                  { icon: "🔌", name: "List open network ports", act: () => runMacro("netstat -an\r") },
                  { icon: "⚡", name: "Wake On Lan", act: () => { askInput("Wake On LAN: target MAC address (AA:BB:CC:DD:EE:FF)").then((mac) => { if (mac) invoke<string>("send_wake_on_lan", { mac }).then((msg) => window.alert(msg)).catch((e) => window.alert(String(e))); }); } },
                  { icon: "📡", name: "Network scanner", act: () => runMacro("arp -a\r") },
                  { icon: "📶", name: "Ports scanner", act: () => { askInput("Host/IP to scan", "127.0.0.1").then((h) => { if (h && /^[A-Za-z0-9._:-]+$/.test(h.trim())) runMacro(`Test-NetConnection -ComputerName ${h.trim()} -Port 22\r`); else if (h) window.alert("Invalid host name."); }); } },
                  { icon: "🔍", name: "Network packets capture", act: () => runMacro("pktmon start --capture\r") },
                ].map((t) => (
                  <button key={t.name} className="sidebar-item" onClick={t.act}>
                    <span>{t.icon}</span>
                    <span>{t.name}</span>
                  </button>
                ))}
              </div>
            )}

            {sidebarTab === "macros" && (
              <div className="sidebar-scroll">
                <div className="sidebar-section-title">Saved Macros</div>
                <button
                  className={isRecording ? "btn-secondary" : "btn-primary"}
                  style={{ width: "100%", marginBottom: 8 }}
                  onClick={toggleRecording}
                >
                  {isRecording ? "⏹ Stop Recording" : "🔴 Record New Macro"}
                </button>
                {macros.map((m) => (
                  <div key={m.id} style={{ display: "flex", alignItems: "center", gap: 2 }}>
                    <button
                      className="sidebar-item"
                      style={{ flex: 1 }}
                      title={m.command.replace(/\r/g, "\n")}
                      onClick={() => runMacro(m.command)}
                    >
                      <span>▶</span>
                      <span className="truncate">{m.name}</span>
                    </button>
                    <button className="btn-secondary" title="Rename macro" onClick={() => renameMacro(m.id, m.name)}>✎</button>
                    <button className="btn-secondary" title="Delete macro" onClick={() => deleteMacro(m.id)}>🗑</button>
                  </div>
                ))}
                <div className="macro-form">
                  <div className="sidebar-section-title">Add New Macro</div>
                  <input
                    type="text"
                    placeholder="Macro name"
                    value={newMacroName}
                    onChange={(e) => setNewMacroName(e.target.value)}
                  />
                  <input
                    type="text"
                    placeholder="Command (e.g. ls -la)"
                    value={newMacroCmd}
                    onChange={(e) => setNewMacroCmd(e.target.value)}
                  />
                  <button className="btn-primary" onClick={handleAddMacro}>+ Save Macro</button>
                </div>
              </div>
            )}

            {sidebarTab === "sftp" && (
              <div className="sftp-gui-panel">
                <div className="sftp-gui-header" style={{ justifyContent: "space-between" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <span>🟠</span>
                    <span>SSH browser (SFTP)</span>
                  </div>
                  <button className="tab-close" title="Hide SFTP Panel" onClick={() => setSidebarOpen(false)}>×</button>
                </div>

                {activeSshSession ? (
                  <>
                    <div className="sftp-toolbar">
                      <button
                        title="Parent folder (..)"
                        onClick={() => {
                          const parent = sftpPath.replace(/\/+$/, "").split("/").slice(0, -1).join("/") || "/";
                          loadSftpFiles(activeSshSession, parent);
                        }}
                      >
                        📁
                      </button>
                      <button title="Download selected" onClick={handleSftpDownload}>⬇</button>
                      <button title="Upload file" onClick={() => uploadInputRef.current?.click()}>⬆</button>
                      <input ref={uploadInputRef} type="file" hidden onChange={handleSftpUploadFile} />
                      <button title="Refresh" onClick={() => loadSftpFiles(activeSshSession, sftpPath)}>↻</button>
                      <button
                        title="New Folder"
                        onClick={async () => {
                          const name = await askInput("New folder name");
                          if (!name || !name.trim() || /[\/\\]/.test(name)) return;
                          const fullPath = `${sftpPath.replace(/\/$/, "")}/${name.trim()}`;
                          await invoke("sftp_mkdir", { sessionId: activeSshSession.id, fullPath }).catch((e) => alert(String(e)));
                          loadSftpFiles(activeSshSession, sftpPath);
                        }}
                      >
                        ➕
                      </button>
                      <button
                        title="Delete selected"
                        onClick={async () => {
                          if (!selectedFile) return;
                          if (!confirm(`Delete ${selectedFile}?`)) return;
                          const fullPath = `${sftpPath.replace(/\/$/, "")}/${selectedFile.replace(/\/$/, "")}`;
                          await invoke("sftp_delete", { sessionId: activeSshSession.id, fullPath }).catch((e) => alert(String(e)));
                          setSelectedFile(null);
                          loadSftpFiles(activeSshSession, sftpPath);
                        }}
                      >
                        ✕
                      </button>
                      <button
                        title={showHidden ? "Hide dotfiles" : "Show dotfiles"}
                        className={showHidden ? "active" : ""}
                        onClick={() => setShowHidden((v) => !v)}
                      >
                        .*
                      </button>
                    </div>

                    <div className="sftp-path-bar" style={{ padding: "4px 6px" }}>
                      <input
                        type="text"
                        value={sftpPath}
                        onChange={(e) => setSftpPath(e.target.value)}
                        onKeyDown={(e) => { if (e.key === "Enter") loadSftpFiles(activeSshSession, sftpPath); }}
                      />
                    </div>

                    <div className="sftp-col-header">▴ Name</div>

                    <div className="sftp-file-list">
                      <button
                        className="sftp-row"
                        onDoubleClick={() => {
                          const parent = sftpPath.replace(/\/+$/, "").split("/").slice(0, -1).join("/") || "/";
                          loadSftpFiles(activeSshSession, parent);
                        }}
                      >
                        <span>↩️</span>
                        <span>..</span>
                      </button>
                      {sftpLoading && <p className="sidebar-empty">Loading...</p>}
                      {sftpError && <p className="sftp-error">{sftpError}</p>}
                      {!sftpLoading &&
                        !sftpError &&
                        sftpFiles
                          .filter((f) => (showHidden ? true : !f.startsWith(".")))
                          .map((file) => {
                            const isDir = file.endsWith("/");
                            return (
                              <button
                                key={file}
                                className={`sftp-row ${selectedFile === file ? "selected" : ""}`}
                                onClick={() => setSelectedFile(file)}
                                onDoubleClick={() => {
                                  if (isDir) {
                                    loadSftpFiles(activeSshSession, `${sftpPath.replace(/\/$/, "")}/${file.replace(/\/$/, "")}`);
                                  }
                                }}
                              >
                                <span>{isDir ? "📁" : "📄"}</span>
                                <span className="truncate">{file.replace(/\/$/, "")}</span>
                              </button>
                            );
                          })}
                    </div>

                    <div className="sftp-bottom-controls">
                      <label className="sftp-checkbox">
                        <input type="checkbox" checked={followFolder} onChange={(e) => setFollowFolder(e.target.checked)} />
                        <span>Follow terminal folder</span>
                      </label>
                      <button className="sftp-monitor-toggle" onClick={() => setShowMonitor((v) => !v)}>
                        🖥️ Remote monitoring {showMonitor ? "ON" : "OFF"}
                      </button>
                    </div>
                  </>
                ) : (
                  <div style={{ padding: 10 }}>
                    <p className="sidebar-empty">Connect an SSH session to use the GUI SFTP browser.</p>
                    <button
                      className="btn-primary"
                      style={{ width: "100%", marginTop: 8 }}
                      onClick={() => { handleSelectProtocol("SSH"); setActiveModal("session"); }}
                    >
                      + Connect SSH
                    </button>
                  </div>
                )}
              </div>
            )}
          </aside>
        )}

        <main className="main-area">
          <div className="tabbar">
            <button className={`tab-home ${activeTabId === null ? "active" : ""}`} title="Home" onClick={() => setActiveTabId(null)}>
              🏠
            </button>
            {tabs.map((tab, idx) => (
              <div
                key={tab.id}
                className={`tab ${tab.id === activeTabId ? "active" : ""}`}
                style={{
                  ...(tab.color ? { borderTop: `3px solid ${tab.color}` } : {}),
                  ...(!roundedTabs ? { borderRadius: 0 } : {}),
                }}
                onClick={() => setActiveTabId(tab.id)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setTabMenu({ x: e.clientX, y: e.clientY, tabId: tab.id });
                  setShowColorPicker(false);
                }}
              >
                {tab.pinned && <span title="Pinned">📌</span>}
                <span className={`proto-badge proto-${tab.protocol.toLowerCase()}`}>{tab.protocol}</span>
                <span className="tab-title">{showTabNumbers ? `${idx + 1}. ` : ""}{tab.title}</span>
                {showCloseBtns && !tab.pinned && (
                  <button className="tab-close" onClick={(e) => { e.stopPropagation(); closeTab(tab.id); }}>×</button>
                )}
              </div>
            ))}
            <button className="tab-add" title="New Session" onClick={() => setActiveModal("session")}>+</button>
          </div>

          <div className={`content-area ${contentSplitClass}`}>
            {activeTabId === null && (
              <div className="empty-state">
                <img
                  src="/logo.png"
                  alt="NehraXterm"
                  className="empty-logo"
                  onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = "none"; }}
                />
                <h2><span className="brand-nehra">Nehra</span> <span className="brand-xterm">Xterm</span></h2>
                <p>Select a protocol from the Session header or Quick Connect to begin.</p>
                <div style={{ display: "flex", gap: 8 }}>
                  <button className="btn-primary" onClick={() => setActiveModal("session")}>+ Start New Session</button>
                  <button className="btn-secondary" onClick={() => addSessionTab({ title: "Bash", protocol: "BASH" })}>🐚 Open Local Bash</button>
                </div>
              </div>
            )}

            {tabs.map((tab) =>
              !EXTERNAL_PROTOCOLS.includes(tab.protocol) ? (
                <TerminalView
                  key={tab.id}
                  isActive={tab.id === activeTabId || (splitLayout !== "single" && tabs.length > 1)}
                  theme={theme}
                  session={tab}
                  fontFamily={termFontFamily}
                  fontSize={defaultFontSize}
                  termColorPreset={termColorPreset}
                  onRegisterActions={(id, actions) => { termActionsRef.current[id] = actions; }}
                  onRecordKey={(data) => { if (isRecordingRef.current) recorderRef.current.feed(data); }}
                  rightClickPaste={rightClickPaste}
                />
              ) : (
                <div key={tab.id} className="remote-placeholder" style={{ display: tab.id === activeTabId ? "flex" : "none" }}>
                  <h3>{tab.protocol} Session Launched ({tab.host || "local"}:{tab.port || "—"})</h3>
                  <p>Username: <strong>{tab.username || "default"}</strong></p>
                </div>
              )
            )}
          </div>
        </main>
      </div>

      {inputDialog && (
        <div className="modal-backdrop" style={{ zIndex: 3000 }} onClick={(e) => e.stopPropagation()}>
          <form
            className="modal"
            style={{ maxWidth: 420 }}
            onSubmit={(e) => { e.preventDefault(); closeInputDialog(inputDialog.value); }}
          >
            <div className="modal-header">
              <span>{inputDialog.title}</span>
              <button type="button" className="tab-close" onClick={() => closeInputDialog(null)}>×</button>
            </div>
            <div className="modal-body">
              <input
                autoFocus
                type="text"
                style={{ width: "100%", padding: "6px 8px" }}
                value={inputDialog.value}
                onChange={(e) => setInputDialog((d) => (d ? { ...d, value: e.target.value } : d))}
                onKeyDown={(e) => { if (e.key === "Escape") closeInputDialog(null); }}
              />
            </div>
            <div className="modal-footer">
              <button type="button" className="btn-secondary" onClick={() => closeInputDialog(null)}>Cancel</button>
              <button type="submit" className="btn-primary">OK</button>
            </div>
          </form>
        </div>
      )}

      <footer className="app-footer">
        <div className="footer-left">
          <span>© 2026 Nehra Classes®. All rights reserved.</span>
          {showMonitor && activeSshSession && (
            <div className="resource-strip">
              <span>CPU: <strong>{resStats?.cpu || "—"}</strong></span>
              <span>RAM: <strong>{resStats?.mem || "—"}</strong></span>
              <span>Disk: <strong>{resStats?.disk || "—"}</strong></span>
              <span>Up: <strong>{resStats?.uptime || "—"}</strong></span>
            </div>
          )}
        </div>
        <span className="footer-dev">Developed by <strong>Vikas Nehra</strong></span>
      </footer>

      {activeModal === "session" && (
        <div className="modal-backdrop">
          <div className="modal settings-modal-lg">
            <div className="modal-header">
              <span>Session Settings — NehraXterm</span>
              <button className="tab-close" onClick={() => setActiveModal(null)}>×</button>
            </div>
            <div className="proto-grid-5">
              {PROTOCOLS.map((p) => (
                <button
                  key={p.id}
                  className={`proto-card ${selectedProto === p.id ? "selected" : ""}`}
                  onClick={() => handleSelectProtocol(p.id)}
                >
                  <strong>{p.icon} {p.label}</strong>
                  <span>{p.desc}</span>
                </button>
              ))}
            </div>
            <div className="modal-body">
              {selectedProto === "LOCAL" || selectedProto === "WSL" || selectedProto === "BASH" ? (
                <p className="hint">
                  Opens your native <strong>{selectedProto === "BASH" ? "Bash" : selectedProto === "WSL" ? "WSL Linux" : "PowerShell / Bash"}</strong> shell.
                </p>
              ) : (
                <>
                  <div className="form-grid">
                    <label>
                      {selectedProto === "BROWSER" ? "URL" : selectedProto === "FILE" ? "Folder Path" : selectedProto === "SERIAL" ? "COM / tty Device" : selectedProto === "AWS_S3" ? "Bucket Name" : "Remote Host / IP"}
                      <input type="text" value={host} onChange={(e) => setHost(e.target.value)} />
                    </label>
                    <label>
                      {selectedProto === "SERIAL" ? "Baud Rate" : "Port"}
                      <input type="text" value={port} onChange={(e) => setPort(e.target.value)} />
                    </label>
                    <label>
                      Username
                      <input type="text" value={username} onChange={(e) => setUsername(e.target.value)} />
                    </label>
                  </div>
                  {(selectedProto === "SSH" || selectedProto === "SFTP") && (
                    <div className="auth-section">
                      <div className="auth-toggle">
                        <button type="button" className={`auth-btn ${authMethod === "password" ? "active" : ""}`} onClick={() => setAuthMethod("password")}>Password Auth</button>
                        <button type="button" className={`auth-btn ${authMethod === "key" ? "active" : ""}`} onClick={() => setAuthMethod("key")}>SSH Key File</button>
                      </div>
                      {authMethod === "password" ? (
                        <input
                          type="password"
                          placeholder="SSH Password"
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          onKeyDown={(e) => { if (e.key === "Enter") handleStartSession(); }}
                        />
                      ) : (
                        <div className="key-file-picker">
                          <button type="button" className="btn-secondary" onClick={async () => {
                            const selected = await openFileDialog({ multiple: false, directory: false, title: "Select SSH private key" });
                            if (typeof selected === "string") setKeyFileName(selected);
                          }}>Choose private key…</button>
                          <span className="hint">{keyFileName ? keyFileName.split(/[\\/]/).pop() : "No key selected"}</span>
                          <input
                            type="password"
                            placeholder="Key passphrase (leave empty if none)"
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                            onKeyDown={(e) => { if (e.key === "Enter") handleStartSession(); }}
                          />
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
            <div className="modal-footer">
              <button className="btn-secondary" onClick={() => setActiveModal(null)}>Cancel</button>
              <button className="btn-primary" onClick={handleStartSession}>Connect {selectedProto}</button>
            </div>
          </div>
        </div>
      )}

      {activeModal === "servers" && (
        <div className="modal-backdrop">
          <div className="modal settings-modal-lg">
            <div className="modal-header">
              <span>Servers management — NehraXterm</span>
              <button className="tab-close" onClick={() => setActiveModal(null)}>×</button>
            </div>
            <div className="modal-body">
              <p className="hint" style={{ marginBottom: 8 }}>⚠ Preview: these switches only change the UI state. Real server services are not started yet.</p>
              <div className="servers-modal-grid">
                <div className="servers-list">
                  {services.map((srv, idx) => (
                    <div key={srv.name} className="srv-row">
                      <span>{srv.running ? "🟢 " : "⚪ "}{srv.name}</span>
                      <div className="srv-btns">
                        <button title="Start" onClick={() => setServices((p) => p.map((s, i) => (i === idx ? { ...s, running: true } : s)))}>▶</button>
                        <button title="Stop" onClick={() => setServices((p) => p.map((s, i) => (i === idx ? { ...s, running: false } : s)))}>■</button>
                        <button title="Settings" onClick={() => alert(`${srv.name} configuration coming soon.`)}>⚙</button>
                      </div>
                    </div>
                  ))}
                </div>
                <div className="servers-welcome">
                  <span style={{ fontSize: 42 }}>🕸️</span>
                  <p>Welcome to <strong>NehraXterm Network Services</strong></p>
                </div>
              </div>
            </div>
            <div className="modal-footer" style={{ justifyContent: "center" }}>
              <button className="btn-primary" onClick={() => setActiveModal(null)}>✓ OK</button>
            </div>
          </div>
        </div>
      )}

      {activeModal === "tunneling" && (
        <div className="modal-backdrop">
          <div className="modal settings-modal-lg">
            <div className="modal-header">
              <span>NehraSSHTunnel — Graphical port forwarding tool</span>
              <button className="tab-close" onClick={() => setActiveModal(null)}>×</button>
            </div>
            <div className="modal-body">
              <p className="hint" style={{ marginBottom: 8 }}>⚠ Preview: tunnels are saved in the list but real port forwarding is not active yet.</p>
              <div className="apt-table-wrap">
                <table className="apt-table">
                  <thead>
                    <tr>
                      <th>Name</th>
                      <th>Type</th>
                      <th>Start/stop</th>
                      <th>Forward port</th>
                      <th>Destination server</th>
                      <th>SSH server</th>
                    </tr>
                  </thead>
                  <tbody>
                    {tunnels.length === 0 ? (
                      <tr><td colSpan={6} style={{ textAlign: "center", padding: 20 }}>No SSH tunnels configured yet.</td></tr>
                    ) : (
                      tunnels.map((t) => (
                        <tr key={t.id}>
                          <td>{t.name}</td>
                          <td>{t.type}</td>
                          <td>
                            <button
                              className="btn-secondary"
                              onClick={() => setTunnels((p) => p.map((x) => (x.id === t.id ? { ...x, running: !x.running } : x)))}
                            >
                              {t.running ? "Stop" : "Start"}
                            </button>
                          </td>
                          <td>{t.localPort}</td>
                          <td>{t.dest}</td>
                          <td>{t.sshServer}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
            <div className="modal-footer" style={{ justifyContent: "space-between" }}>
              <div style={{ display: "flex", gap: 6 }}>
                <button
                  className="btn-primary"
                  onClick={async () => {
                    const name = await askInput("Tunnel name", `Tunnel ${tunnels.length + 1}`);
                    if (!name) return;
                    const localPort = (await askInput("Local forward port", "8080")) || "8080";
                    const dest = (await askInput("Destination (host:port)", "127.0.0.1:80")) || "127.0.0.1:80";
                    const sshServer = (await askInput("SSH server", activeSshSession?.host || "user@host")) || "user@host";
                    setTunnels((p) => [...p, { id: makeId(), name, type: "Local (-L)", running: false, localPort, dest, sshServer }]);
                  }}
                >
                  🪄 New SSH tunnel
                </button>
                <button className="btn-secondary" onClick={() => setTunnels((p) => p.map((x) => ({ ...x, running: true })))}>▶ Start all</button>
                <button className="btn-secondary" onClick={() => setTunnels((p) => p.map((x) => ({ ...x, running: false })))}>■ Stop all</button>
              </div>
              <button className="btn-secondary" onClick={() => setActiveModal(null)}>✕ Exit</button>
            </div>
          </div>
        </div>
      )}

      {activeModal === "packages" && (
        <div className="modal-backdrop">
          <div className="modal settings-modal-lg">
            <div className="modal-header">
              <span>NehraApt: Package Manager for NehraXterm</span>
              <button className="tab-close" onClick={() => setActiveModal(null)}>×</button>
            </div>
            <div className="modal-body">
              <input
                type="text"
                placeholder="<Filter packages>"
                value={pkgFilter}
                onChange={(e) => setPkgFilter(e.target.value)}
                style={{ width: "100%", marginBottom: 8, padding: "6px 8px" }}
              />
              <p className="hint" style={{ marginBottom: 8 }}>⚠ Preview: install/uninstall only toggles the list. No package is installed on any system yet.</p>
              <div className="apt-table-wrap">
                <table className="apt-table">
                  <thead>
                    <tr>
                      <th>Package name</th>
                      <th>Description</th>
                      <th>Version</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {packages
                      .filter(
                        (p) =>
                          p.name.toLowerCase().includes(pkgFilter.toLowerCase()) ||
                          p.desc.toLowerCase().includes(pkgFilter.toLowerCase())
                      )
                      .map((p) => (
                        <tr key={p.name}>
                          <td>{p.installed ? "🟢 " : "⚪ "}{p.name}</td>
                          <td>{p.desc}</td>
                          <td>{p.ver}</td>
                          <td>
                            <button
                              className="btn-secondary"
                              onClick={() =>
                                setPackages((prev) =>
                                  prev.map((x) => (x.name === p.name ? { ...x, installed: !x.installed } : x))
                                )
                              }
                            >
                              {p.installed ? "Uninstall" : "Install / Update"}
                            </button>
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </div>
            <div className="modal-footer" style={{ justifyContent: "flex-end" }}>
              <button className="btn-secondary" onClick={() => setActiveModal(null)}>✕ Close</button>
            </div>
          </div>
        </div>
      )}

      {activeModal === "games" && (
        <div className="modal-backdrop">
          <div className="modal">
            <div className="modal-header">
              <span>NehraXterm Games Hub</span>
              <button className="tab-close" onClick={() => setActiveModal(null)}>×</button>
            </div>
            <div className="modal-body"><GamesHub /></div>
            <div className="modal-footer"><button className="btn-primary" onClick={() => setActiveModal(null)}>Close</button></div>
          </div>
        </div>
      )}

      {activeModal === "editor" && (
        <div className="modal-backdrop">
          <div className="modal settings-modal-lg">
            <div className="modal-header">
              <span>NehraTextEditor</span>
              <button className="tab-close" onClick={() => setActiveModal(null)}>×</button>
            </div>
            <div className="modal-body">
              <textarea
                value={editorText}
                onChange={(e) => setEditorText(e.target.value)}
                rows={14}
                style={{ width: "100%", fontFamily: "Consolas, monospace", background: "#000", color: "#f1f5f9", border: "1px solid var(--border)", borderRadius: 6, padding: 10 }}
              />
            </div>
            <div className="modal-footer">
              <button
                className="btn-primary"
                onClick={() => {
                  const blob = new Blob([editorText], { type: "text/plain" });
                  const a = document.createElement("a");
                  a.href = URL.createObjectURL(blob);
                  a.download = "script.sh";
                  a.click();
                }}
              >
                💾 Save File
              </button>
              <button className="btn-secondary" onClick={() => setActiveModal(null)}>Close</button>
            </div>
          </div>
        </div>
      )}

      {activeModal === "diff" && (
        <div className="modal-backdrop">
          <div className="modal settings-modal-lg">
            <div className="modal-header">
              <span>NehraDiff — Compare Text</span>
              <button className="tab-close" onClick={() => setActiveModal(null)}>×</button>
            </div>
            <div className="modal-body">
              <div className="cfg-grid-2">
                <textarea value={diffA} onChange={(e) => setDiffA(e.target.value)} rows={8} style={{ width: "100%", fontFamily: "Consolas, monospace", background: "#000", color: "#f1f5f9", border: "1px solid var(--border)", borderRadius: 6, padding: 8 }} />
                <textarea value={diffB} onChange={(e) => setDiffB(e.target.value)} rows={8} style={{ width: "100%", fontFamily: "Consolas, monospace", background: "#000", color: "#f1f5f9", border: "1px solid var(--border)", borderRadius: 6, padding: 8 }} />
              </div>
              <div className="apt-table-wrap" style={{ marginTop: 10, padding: 8, fontFamily: "Consolas, monospace", fontSize: 12 }}>
                {Array.from({ length: Math.max(diffA.split("\n").length, diffB.split("\n").length) }).map((_, i) => {
                  const la = diffA.split("\n")[i] ?? "";
                  const lb = diffB.split("\n")[i] ?? "";
                  const same = la === lb;
                  return (
                    <div key={i} style={{ color: same ? "#8b949e" : "#ff5555" }}>
                      {i + 1}: {same ? la : `- ${la}  |  + ${lb}`}
                    </div>
                  );
                })}
              </div>
            </div>
            <div className="modal-footer"><button className="btn-primary" onClick={() => setActiveModal(null)}>Close</button></div>
          </div>
        </div>
      )}

      {activeModal === "ascii" && (
        <div className="modal-backdrop">
          <div className="modal settings-modal-lg">
            <div className="modal-header">
              <span>ASCII Table (32–126)</span>
              <button className="tab-close" onClick={() => setActiveModal(null)}>×</button>
            </div>
            <div className="modal-body">
              <div className="apt-table-wrap">
                <table className="apt-table">
                  <thead><tr><th>Dec</th><th>Hex</th><th>Char</th></tr></thead>
                  <tbody>
                    {Array.from({ length: 95 }, (_, i) => i + 32).map((code) => (
                      <tr key={code}>
                        <td>{code}</td>
                        <td>0x{code.toString(16).toUpperCase()}</td>
                        <td style={{ fontFamily: "Consolas, monospace", fontWeight: 700 }}>{String.fromCharCode(code)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
            <div className="modal-footer"><button className="btn-primary" onClick={() => setActiveModal(null)}>Close</button></div>
          </div>
        </div>
      )}

      {activeModal === "keygen" && (
        <div className="modal-backdrop">
          <div className="modal">
            <div className="modal-header">
              <span>NehraKeyGen — SSH Key Generator</span>
              <button className="tab-close" onClick={() => setActiveModal(null)}>×</button>
            </div>
            <div className="modal-body" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <label className="cfg-inline-field">
                <span>Key Type:</span>
                <select value={keyType} onChange={(e) => setKeyType(e.target.value as "ed25519" | "rsa")}>
                  <option value="ed25519">ED25519 (Recommended)</option>
                  <option value="rsa">RSA (4096-bit)</option>
                </select>
              </label>
              <label className="cfg-inline-field">
                <span>Comment / Email:</span>
                <input type="text" value={keyComment} onChange={(e) => setKeyComment(e.target.value)} />
              </label>
              <code style={{ padding: 8, background: "#000", borderRadius: 6, color: "#50fa7b", fontSize: 12 }}>
                {keyType === "ed25519"
                  ? `ssh-keygen -t ed25519 -C "${keyComment}"`
                  : `ssh-keygen -t rsa -b 4096 -C "${keyComment}"`}
              </code>
            </div>
            <div className="modal-footer">
              <button
                className="btn-primary"
                onClick={() => {
                  const cmd = keyType === "ed25519"
                    ? `ssh-keygen -t ed25519 -C "${keyComment}"\r`
                    : `ssh-keygen -t rsa -b 4096 -C "${keyComment}"\r`;
                  runMacro(cmd);
                  setActiveModal(null);
                }}
              >
                ▶ Run in Active Terminal
              </button>
              <button className="btn-secondary" onClick={() => setActiveModal(null)}>Close</button>
            </div>
          </div>
        </div>
      )}

      {activeModal === "settings" && (
        <div className="modal-backdrop">
          <div className="modal settings-modal-lg">
            <div className="modal-header">
              <span>NehraXterm Configuration</span>
              <button className="tab-close" onClick={() => setActiveModal(null)}>×</button>
            </div>
            <div className="settings-tabs">
              {(["General", "Terminal", "X11", "SSH", "Display", "Toolbar", "Misc"] as SettingsTab[]).map((tab) => (
                <button
                  key={tab}
                  className={`settings-tab-btn ${settingsTab === tab ? "active" : ""}`}
                  onClick={() => setSettingsTab(tab)}
                >
                  {tab}
                </button>
              ))}
            </div>
            <div className="modal-body settings-body-lg">
              {settingsTab === "General" && (
                <div className="cfg-stack">
                  <fieldset className="cfg-fieldset">
                    <legend>Paths &amp; Defaults</legend>
                    <label className="cfg-inline-field">
                      <span>Persistent home directory:</span>
                      <input
                        type="text"
                        value={homeDir}
                        onChange={(e) => setHomeDir(e.target.value)}
                        style={{ width: 280 }}
                      />
                    </label>
                    <label className="cfg-inline-field">
                      <span>Default text editor:</span>
                      <select value={defaultEditor} onChange={(e) => setDefaultEditor(e.target.value)}>
                        <option value="NehraTextEditor">NehraTextEditor (Built-in)</option>
                        <option value="notepad">Notepad</option>
                        <option value="code">VS Code</option>
                      </select>
                    </label>
                    <label className="sftp-checkbox">
                      <input
                        type="checkbox"
                        checked={autoBackup}
                        onChange={(e) => setAutoBackup(e.target.checked)}
                      />
                      <span>Automatically backup configuration on exit</span>
                    </label>
                  </fieldset>
                </div>
              )}

              {settingsTab === "Terminal" && (
                <div className="cfg-stack">
                  <fieldset className="cfg-fieldset">
                    <legend>Default terminal look and feel</legend>
                    <div className="cfg-grid-2">
                      <label className="cfg-inline-field">
                        <span>Font style:</span>
                        <select value={termFontFamily} onChange={(e) => setTermFontFamily(e.target.value)}>
                          {FONT_FAMILIES.map((ff) => (
                            <option key={ff} value={ff}>{ff.split(",")[0].replace(/'/g, "")}</option>
                          ))}
                        </select>
                      </label>
                      <label className="cfg-inline-field">
                        <span>Font size:</span>
                        <input
                          type="number"
                          min={8}
                          max={36}
                          value={defaultFontSize}
                          onChange={(e) => setDefaultFontSize(Number(e.target.value))}
                          style={{ width: 70 }}
                        />
                      </label>
                    </div>
                    <div className="cfg-grid-2">
                      <label className="cfg-inline-field">
                        <span>Default colors:</span>
                        <select value={termColorPreset} onChange={(e) => setTermColorPreset(e.target.value)}>
                          {Object.keys(TERM_COLOR_PRESETS).map((name) => (
                            <option key={name} value={name}>{name}</option>
                          ))}
                        </select>
                      </label>
                      <label className="cfg-inline-field">
                        <span>Syntax highlighting:</span>
                        <select value={syntaxHighlight} onChange={(e) => setSyntaxHighlight(e.target.value)}>
                          <option value="standard">Standard keywords (OK/warning/error/...)</option>
                          <option value="none">None</option>
                        </select>
                      </label>
                    </div>
                    <label className="sftp-checkbox">
                      <input
                        type="checkbox"
                        checked={rightClickPaste}
                        onChange={(e) => setRightClickPaste(e.target.checked)}
                      />
                      <span>Paste using right-click in terminal</span>
                    </label>
                  </fieldset>
                </div>
              )}

              {settingsTab === "X11" && (
                <div className="cfg-stack">
                  <fieldset className="cfg-fieldset">
                    <legend>X11 Server Settings</legend>
                    <label className="sftp-checkbox">
                      <input
                        type="checkbox"
                        checked={x11Forwarding}
                        onChange={(e) => setX11Forwarding(e.target.checked)}
                      />
                      <span>Enable X11 forwarding for SSH sessions</span>
                    </label>
                    <label className="cfg-inline-field">
                      <span>Display offset:</span>
                      <input
                        type="number"
                        min={0}
                        max={20}
                        value={x11DisplayOffset}
                        onChange={(e) => setX11DisplayOffset(Number(e.target.value))}
                        style={{ width: 70 }}
                      />
                    </label>
                  </fieldset>
                </div>
              )}

              {settingsTab === "SSH" && (
                <div className="cfg-stack">
                  <fieldset className="cfg-fieldset">
                    <legend>SSH Connection Defaults</legend>
                    <div className="cfg-grid-2">
                      <label className="cfg-inline-field">
                        <span>Default username:</span>
                        <input
                          type="text"
                          value={sshDefaultUser}
                          onChange={(e) => setSshDefaultUser(e.target.value)}
                        />
                      </label>
                      <label className="cfg-inline-field">
                        <span>Default port:</span>
                        <input
                          type="text"
                          value={sshDefaultPort}
                          onChange={(e) => setSshDefaultPort(e.target.value)}
                          style={{ width: 70 }}
                        />
                      </label>
                    </div>
                    <label className="sftp-checkbox">
                      <input
                        type="checkbox"
                        checked={sshKeepalive}
                        onChange={(e) => setSshKeepalive(e.target.checked)}
                      />
                      <span>Send SSH keepalive packets to prevent timeout</span>
                    </label>
                    <label className="sftp-checkbox">
                      <input
                        type="checkbox"
                        checked={sshCompression}
                        onChange={(e) => setSshCompression(e.target.checked)}
                      />
                      <span>Enable SSH compression</span>
                    </label>
                    <label className="sftp-checkbox">
                      <input
                        type="checkbox"
                        checked={showMonitor}
                        onChange={(e) => setShowMonitor(e.target.checked)}
                      />
                      <span>Enable remote resource monitoring in footer</span>
                    </label>
                  </fieldset>
                </div>
              )}

              {settingsTab === "Display" && (
                <div className="cfg-stack">
                  <fieldset className="cfg-fieldset">
                    <legend>Interface &amp; Layout</legend>
                    <div className="cfg-grid-2">
                      <label className="cfg-inline-field">
                        <span>App theme:</span>
                        <select value={theme} onChange={(e) => setTheme(e.target.value as ThemeMode)}>
                          <option value="dark">Dark Mode</option>
                          <option value="light">Light Mode</option>
                        </select>
                      </label>
                      <label className="cfg-inline-field">
                        <span>Sidebar position:</span>
                        <select value={sidebarPos} onChange={(e) => setSidebarPos(e.target.value as "left" | "right")}>
                          <option value="left">Left</option>
                          <option value="right">Right</option>
                        </select>
                      </label>
                    </div>
                    <label className="sftp-checkbox">
                      <input
                        type="checkbox"
                        checked={showTabNumbers}
                        onChange={(e) => setShowTabNumbers(e.target.checked)}
                      />
                      <span>Show tab numbers (1., 2., 3.)</span>
                    </label>
                    <label className="sftp-checkbox">
                      <input
                        type="checkbox"
                        checked={showCloseBtns}
                        onChange={(e) => setShowCloseBtns(e.target.checked)}
                      />
                      <span>Show close button (×) on tabs</span>
                    </label>
                  </fieldset>
                </div>
              )}

              {settingsTab === "Toolbar" && (
                <div className="cfg-stack">
                  <fieldset className="cfg-fieldset">
                    <legend>Bars Visibility</legend>
                    <label className="sftp-checkbox">
                      <input
                        type="checkbox"
                        checked={showMenubar}
                        onChange={(e) => setShowMenubar(e.target.checked)}
                      />
                      <span>Show top menu bar (Terminal, Sessions, View...)</span>
                    </label>
                    <label className="sftp-checkbox">
                      <input
                        type="checkbox"
                        checked={showRibbon}
                        onChange={(e) => setShowRibbon(e.target.checked)}
                      />
                      <span>Show icon buttons ribbon bar</span>
                    </label>
                    <label className="sftp-checkbox">
                      <input
                        type="checkbox"
                        checked={sidebarOpen}
                        onChange={(e) => setSidebarOpen(e.target.checked)}
                      />
                      <span>Show left/right sidebar panel</span>
                    </label>
                  </fieldset>
                </div>
              )}

              {settingsTab === "Misc" && (
                <div className="cfg-stack">
                  <fieldset className="cfg-fieldset">
                    <legend>Application Behavior</legend>
                    <label className="sftp-checkbox">
                      <input
                        type="checkbox"
                        checked={allowMultiInstances}
                        onChange={(e) => setAllowMultiInstances(e.target.checked)}
                      />
                      <span>Allow multiple instances of NehraXterm</span>
                    </label>
                    <label className="sftp-checkbox">
                      <input
                        type="checkbox"
                        checked={keepOpenOnLastClose}
                        onChange={(e) => setKeepOpenOnLastClose(e.target.checked)}
                      />
                      <span>Keep window open when last tab is closed</span>
                    </label>
                    <div style={{ marginTop: 6 }}>
                      <button className="btn-secondary" onClick={() => checkForUpdates(true)}>
                        🌐 Check for updates now
                      </button>
                    </div>
                  </fieldset>
                </div>
              )}
            </div>
            <div className="modal-footer" style={{ justifyContent: "center" }}>
              <button className="btn-primary" onClick={() => setActiveModal(null)}>✓ OK</button>
            </div>
          </div>
        </div>
      )}

      {activeModal === "help" && (
        <div className="modal-backdrop">
          <div className="modal about-modal">
            <div className="modal-header">
              <span>About NehraXterm</span>
              <button className="tab-close" onClick={() => setActiveModal(null)}>×</button>
            </div>
            <div className="about-body">
              <div className="about-hero">
                <div className="about-icon-box">
                  <span className="about-term-glyph">&gt;_</span>
                </div>
                <div>
                  <h2 className="about-title"><span className="brand-nehra">Nehra</span><span className="brand-xterm">Xterm</span></h2>
                  <p className="hint">Personal Edition v{appVersion || "—"} — Built with Tauri + Rust + xterm.js</p>
                </div>
              </div>
              <p className="hint" style={{ marginTop: 10 }}>
                © 2026 Nehra Classes®. Developed by <strong>Vikas Nehra</strong>.
              </p>
              <div className="about-links-row" style={{ marginTop: 12 }}>
                <a href="https://nehraclasses.in" target="_blank" rel="noreferrer">🖥️ Homepage</a>
                <a href="mailto:nehraclasses@gmail.com">✉️ E-Mail</a>
                <button onClick={() => setActiveModal("docs")}>📚 Documentation</button>
              </div>
            </div>
            <div className="modal-footer" style={{ justifyContent: "center" }}>
              <button className="btn-secondary" onClick={() => setActiveModal(null)}>✕ Close</button>
            </div>
          </div>
        </div>
      )}

      {activeModal === "docs" && (
        <div className="modal-backdrop">
          <div className="modal docs-modal">
            <div className="modal-header">
              <span>NehraXterm Documentation</span>
              <button className="tab-close" onClick={() => setActiveModal(null)}>×</button>
            </div>
            <div className="modal-body docs-body">
              <h4>1. SSH, SFTP &amp; Local Bash</h4>
              <p>Connect via <strong>SSH</strong> to unlock the GUI SFTP browser and footer Resource Monitor, or open the inbuilt <strong>Bash</strong> shell directly.</p>
              <h4>2. Colorful Output &amp; Error Highlighting</h4>
              <p>Default terminal background is pure black (<code>#000000</code>). Errors appear in red, warnings in yellow, and success lines in green.</p>
              <h4>3. Macros Recording</h4>
              <p>Go to <strong>Macros → Start Recording New Macro</strong> (or click <strong>🔴 Record New Macro</strong> in the sidebar), type inside any terminal, and press <strong>⏹ STOP</strong> to save.</p>
            </div>
            <div className="modal-footer" style={{ justifyContent: "center" }}>
              <button className="btn-primary" onClick={() => setActiveModal(null)}>Close Documentation</button>
            </div>
          </div>
        </div>
      )}

      {tabMenu && (
        <div className="tab-context-menu" style={{ top: tabMenu.y, left: tabMenu.x }} onClick={(e) => e.stopPropagation()}>
          <button onClick={() => handleTabAction("rename", tabMenu.tabId)}><span>📝</span> Rename tab</button>
          <button onClick={() => setShowColorPicker((v) => !v)}><span>🎨</span> Set tab color</button>
          {showColorPicker && (
            <div className="tab-color-row">
              {TAB_COLORS.map((c) => (
                <button
                  key={c || "none"}
                  className="tab-color-swatch"
                  style={{ background: c || "transparent" }}
                  onClick={() => {
                    setTabs((prev) => prev.map((t) => (t.id === tabMenu.tabId ? { ...t, color: c || undefined } : t)));
                    setTabMenu(null);
                    setShowColorPicker(false);
                  }}
                >
                  {!c && "×"}
                </button>
              ))}
            </div>
          )}
          <button onClick={() => handleTabAction("duplicate", tabMenu.tabId)}><span>📄</span> Duplicate tab</button>
          <button onClick={() => handleTabAction("close", tabMenu.tabId)}><span>❌</span> Close tab</button>
          <div className="tab-menu-sep" />
          <button onClick={() => handleTabAction("close-left", tabMenu.tabId)}><span>⬅️</span> Close all tabs to the left</button>
          <button onClick={() => handleTabAction("close-right", tabMenu.tabId)}><span>➡️</span> Close all tabs to the right</button>
          <button onClick={() => handleTabAction("close-others", tabMenu.tabId)}><span>⛔</span> Close all except this tab</button>
          <button onClick={() => handleTabAction("close-all", tabMenu.tabId)}><span>⏻</span> Close all tabs</button>
          <div className="tab-menu-sep" />
          <button onClick={() => handleTabAction("pin", tabMenu.tabId)}><span>📌</span> Pin/unpin this tab</button>
          <button onClick={() => handleTabAction("fullscreen", tabMenu.tabId)}><span>⛶</span> Fullscreen</button>
          <button onClick={() => handleTabAction("save-output", tabMenu.tabId)}><span>💾</span> Save terminal output</button>
          <button onClick={() => handleTabAction("print-output", tabMenu.tabId)}><span>🖨️</span> Print terminal output</button>
          <button onClick={() => handleTabAction("font-inc", tabMenu.tabId)}><span>🔍</span> Increase font size</button>
          <button onClick={() => handleTabAction("font-dec", tabMenu.tabId)}><span>🔎</span> Decrease font size</button>
        </div>
      )}
    </div>
  );
}

export default App;