import { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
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
  | "BROWSER"
  | "MOSH"
  | "AWS_S3"
  | "WSL";

type ThemeMode = "dark" | "light";
type AuthMethod = "password" | "key";
type SidebarTab = "sessions" | "tools" | "macros" | "sftp";
type SettingsTab = "General" | "Terminal" | "X11" | "SSH" | "Display" | "Toolbar" | "Misc";
type ModalType =
  | null
  | "session"
  | "servers"
  | "games"
  | "tunneling"
  | "packages"
  | "settings"
  | "help"
  | "docs";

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
    id: "wsl",
    name: "WSL",
    icon: "💻",
    items: [{ id: "wsl1", label: "Local Shell", protocol: "LOCAL", host: "", user: "" }],
  },
];

const DARK_TERM_THEME = {
  background: "#070b24",
  foreground: "#eef2ff",
  cursor: "#2db300",
  selectionBackground: "#1b8a0055",
};

const LIGHT_TERM_THEME = {
  background: "#ffffff",
  foreground: "#00084d",
  cursor: "#1b8a00",
  selectionBackground: "#1b8a0033",
};

const TERM_COLOR_PRESETS: Record<
  string,
  { background: string; foreground: string; cursor: string; selectionBackground: string }
> = {
  "Nehra Dark": DARK_TERM_THEME,
  "Matrix Green": {
    background: "#020b02",
    foreground: "#33ff33",
    cursor: "#00ff00",
    selectionBackground: "#00ff0044",
  },
  Dracula: {
    background: "#282a36",
    foreground: "#f8f8f2",
    cursor: "#ff79c6",
    selectionBackground: "#44475a",
  },
  "Ubuntu Dark": {
    background: "#300a24",
    foreground: "#ffffff",
    cursor: "#e95420",
    selectionBackground: "#e9542055",
  },
  "Classic Light": LIGHT_TERM_THEME,
};

const FONT_FAMILIES = [
  "Consolas, 'Courier New', monospace",
  "'Courier New', monospace",
  "'Fira Code', monospace",
  "'JetBrains Mono', monospace",
  "'Lucida Console', monospace",
];

const TAB_COLORS = ["#1b8a00", "#0284c7", "#d97706", "#dc2626", "#7c3aed", "#db2777", ""];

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
          return (
            <div
              key={idx}
              className={`snake-cell ${isSnake ? "snake" : isFood ? "food" : ""}`}
            />
          );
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

function GamesHub() {
  const [game, setGame] = useState<"snake" | "tetris">("snake");
  return (
    <div className="games-hub">
      <div className="auth-toggle" style={{ marginBottom: 12, width: "100%" }}>
        <button
          className={`auth-btn ${game === "snake" ? "active" : ""}`}
          onClick={() => setGame("snake")}
        >
          🐍 Snake
        </button>
        <button
          className={`auth-btn ${game === "tetris" ? "active" : ""}`}
          onClick={() => setGame("tetris")}
        >
          🧱 Tetris
        </button>
      </div>
      {game === "snake" ? <SnakeGame /> : <TetrisGame />}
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
}: {
  isActive: boolean;
  theme: ThemeMode;
  session: SessionTab;
  fontFamily: string;
  fontSize: number;
  termColorPreset: string;
  onRegisterActions?: (id: string, actions: TermActions) => void;
}) {
  const terminalRef = useRef<HTMLDivElement>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const isClosedRef = useRef(false);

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
      term.writeln(`\r\n\x1b[31mError starting ${session.protocol}: ${err}\x1b[0m`);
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

    const selectionDisposable = term.onSelectionChange(() => {
      const selectedText = term.getSelection();
      if (selectedText && selectedText.length > 0) {
        navigator.clipboard.writeText(selectedText).catch(() => {});
      }
    });

    const handleContextMenu = async (e: MouseEvent) => {
      e.preventDefault();
      if (isClosedRef.current) return;
      try {
        const text = await navigator.clipboard.readText();
        if (text) {
          invoke("write_terminal", { sessionId: session.id, data: text }).catch(() => {});
        }
      } catch {
        // Clipboard permission denied or empty
      }
    };

    term.onData((data) => {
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
          term.write(event.payload.data);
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

  const [tabMenu, setTabMenu] = useState<{
    x: number;
    y: number;
    tabId: string;
  } | null>(null);
  const [showColorPicker, setShowColorPicker] = useState(false);

  const [sidebarTab, setSidebarTab] = useState<SidebarTab>("sessions");
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [quickConnect, setQuickConnect] = useState("");
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const [splitMode, setSplitMode] = useState(false);
  const [multiExec, setMultiExec] = useState(false);
  const [multiExecCmd, setMultiExecCmd] = useState("");

  // Settings Modal State
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("Terminal");
  const [defaultFontSize, setDefaultFontSize] = useState(14);
  const [rightClickPaste, setRightClickPaste] = useState(true);
  const [showPasteWarning, setShowPasteWarning] = useState(false);
  const [logTerminal, setLogTerminal] = useState(false);

  // Terminal tab
  const [termFontFamily, setTermFontFamily] = useState("Consolas, 'Courier New', monospace");
  const [termColorPreset, setTermColorPreset] = useState("Nehra Dark");
  const [syntaxHighlight, setSyntaxHighlight] = useState("standard");
  const [closePrompt, setClosePrompt] = useState(false);
  const [logDir, setLogDir] = useState("");
  const [logFileName, setLogFileName] = useState("<default>");
  const [logType, setLogType] = useState("Printable output");
  const [localEnv, setLocalEnv] = useState("PowerShell / Bash");
  const [backspaceCtrlH, setBackspaceCtrlH] = useState(true);
  const [useWinPath, setUseWinPath] = useState(true);
  const [promptType, setPromptType] = useState("Modern");

  // General tab
  const [homeDir, setHomeDir] = useState("_AppDataDir_\\NehraXterm\\home");
  const [rootDir, setRootDir] = useState("_AppDataDir_\\NehraXterm\\slash");
  const [defaultEditor, setDefaultEditor] = useState("<NehraTextEditor>");
  const [autoBackup, setAutoBackup] = useState(true);

  // SSH tab
  const [enableGuiSftp, setEnableGuiSftp] = useState(true);
  const [autoSwitchSftp, setAutoSwitchSftp] = useState(true);
  const [preserveDates, setPreserveDates] = useState(false);
  const [defaultLogin, setDefaultLogin] = useState("<Same as Windows login>");
  const [sshKeepalive, setSshKeepalive] = useState(true);
  const [showSshBanner, setShowSshBanner] = useState(true);
  const [validateHostKey, setValidateHostKey] = useState(true);
  const [gssapiKerberos, setGssapiKerberos] = useState(true);
  const [useInternalAgent, setUseInternalAgent] = useState(false);
  const [usePuttyAgent, setUsePuttyAgent] = useState(true);
  const [useWinSshAgent, setUseWinSshAgent] = useState(false);

  // Display tab
  const [darknessIntensity, setDarknessIntensity] = useState(80);
  const [transparency, setTransparency] = useState(0);
  const [detachedTrans, setDetachedTrans] = useState(0);
  const [iconsTheme, setIconsTheme] = useState("Flat design");
  const [menusAndButtons, setMenusAndButtons] = useState("Show both");
  const [buttonsBarStyle, setButtonsBarStyle] = useState("Buttons with captions");
  const [sidebarPos, setSidebarPos] = useState<"left" | "right">("left");
  const [showTabNumbers, setShowTabNumbers] = useState(true);
  const [showCloseBtns, setShowCloseBtns] = useState(true);
  const [roundedTabs, setRoundedTabs] = useState(true);
  const [showTreeDots, setShowTreeDots] = useState(true);
  const [uiScale, setUiScale] = useState("Autodetect");

  // Toolbar tab
  const [availableToolbar, setAvailableToolbar] = useState([
    "New tab", "Close", "Save", "Fullscreen", "Print", "Zoom in", "Zoom out",
  ]);
  const [activeToolbar, setActiveToolbar] = useState([
    "Session", "Servers", "Tools", "Games", "Sessions", "View", "Split",
    "MultiExec", "Tunneling", "Packages", "Settings", "Help", "X server", "Exit",
  ]);
  const [selectedAvail, setSelectedAvail] = useState<string | null>(null);
  const [selectedActive, setSelectedActive] = useState<string | null>(null);

  // Misc tab
  const [allowMultiInstances, setAllowMultiInstances] = useState(false);
  const [startupTab, setStartupTab] = useState("<Home (pinned)>");
  const [plusBtnTab, setPlusBtnTab] = useState("<Terminal>");
  const [newTabBeside, setNewTabBeside] = useState("when duplicating tab");
  const [replaceHomeTab, setReplaceHomeTab] = useState(false);
  const [keepOpenOnLastClose, setKeepOpenOnLastClose] = useState(false);
  const [popupTrans, setPopupTrans] = useState(16);
  const [popupSize, setPopupSize] = useState(36);
  const [popupPos, setPopupPos] = useState("bottom");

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
    wsl: true,
  });

  const [macros, setMacros] = useState<MacroItem[]>([
    { id: "m1", name: "System Info", command: "whoami; hostname; uname -a\r" },
    { id: "m2", name: "List Files", command: "ls -la\r" },
    { id: "m3", name: "Disk Usage", command: "df -h\r" },
  ]);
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
    const id = Date.now().toString();
    const newTab: SessionTab = { id, ...session };
    setTabs((prev) => [...prev, newTab]);
    setHistory((prev) => [newTab, ...prev.slice(0, 14)]);
    setActiveTabId(id);

    if (session.protocol === "SSH" && autoSwitchSftp) {
      setSidebarOpen(true);
      setSidebarTab("sftp");
    }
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
        const nextTitle = prompt("Rename tab:", target.title);
        if (nextTitle && nextTitle.trim()) {
          setTabs((prev) =>
            prev.map((t) => (t.id === tabId ? { ...t, title: nextTitle.trim() } : t))
          );
        }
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
      case "detach":
        alert("Detach tab to a separate window will be enabled with Tauri multi-window API.");
        break;
      case "fullscreen":
        if (!document.fullscreenElement) {
          document.documentElement.requestFullscreen().catch(() => {});
        } else {
          document.exitFullscreen().catch(() => {});
        }
        break;
      case "fullscreen-2nd":
        alert("Use Win+Shift+Arrow to move NehraXterm to a 2nd monitor, then press Fullscreen.");
        break;
      case "fullscreen-all":
        alert("Multi-monitor span fullscreen requires OS display spanning.");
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

  const handleKeyFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setKeyFileName(file.name);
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
      authMethod:
        selectedProto === "SSH" || selectedProto === "SFTP" ? authMethod : undefined,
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
    const targetUser = parts.length === 2 ? parts[0] : "root";
    const targetHost = parts.length === 2 ? parts[1] : parts[0];

    setSelectedProto("SSH");
    setUsername(targetUser);
    setHost(targetHost);
    setPort("22");
    setActiveModal("session");
    setQuickConnect("");
  };

  const runMacro = (command: string) => {
    if (!activeTabId) return;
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
      { id: Date.now().toString(), name: newMacroName.trim(), command: newMacroCmd + "\r" },
    ]);
    setNewMacroName("");
    setNewMacroCmd("");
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

  const toggleFolder = (id: string) => {
    setExpandedFolders((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const toggleTheme = () => setTheme((prev) => (prev === "dark" ? "light" : "dark"));

  const MENUS: { name: string; items: { label: string; action: () => void }[] }[] = [
    {
      name: "Terminal",
      items: [
        {
          label: "➕ Open new tab",
          action: () => addSessionTab({ title: "Local Shell", protocol: "LOCAL" }),
        },
        {
          label: "⛔ Close current tab",
          action: () => {
            if (activeTabId) closeTab(activeTabId);
          },
        },
        {
          label: "📝 Set tab title",
          action: () => {
            if (activeTabId) handleTabAction("rename", activeTabId);
          },
        },
        {
          label: "✂️ Detach",
          action: () => {
            if (activeTabId) handleTabAction("detach", activeTabId);
          },
        },
        {
          label: "💾 Save terminal text",
          action: () => {
            if (activeTabId) handleTabAction("save-output", activeTabId);
          },
        },
        {
          label: "🖨️ Print terminal text",
          action: () => {
            if (activeTabId) handleTabAction("print-output", activeTabId);
          },
        },
        {
          label: "🔍 Find in terminal",
          action: () => {
            if (!activeTabId) return;
            const q = prompt("Find in terminal:", lastSearch);
            if (q && q.trim()) {
              setLastSearch(q.trim());
              const found = termActionsRef.current[activeTabId]?.findText(q.trim());
              if (!found) alert(`"${q.trim()}" not found.`);
            }
          },
        },
        {
          label: "🔎 Find next",
          action: () => {
            if (!activeTabId || !lastSearch) return;
            const found = termActionsRef.current[activeTabId]?.findText(lastSearch);
            if (!found) alert(`"${lastSearch}" not found.`);
          },
        },
        {
          label: "📄 Duplicate current tab",
          action: () => {
            if (activeTabId) handleTabAction("duplicate", activeTabId);
          },
        },
        {
          label: "⑂ Write commands on all terminals",
          action: () => setMultiExec((v) => !v),
        },
        {
          label: "⏻ Quit",
          action: () => window.close(),
        },
      ],
    },
    {
      name: "Sessions",
      items: [
        { label: "New Session...", action: () => setActiveModal("session") },
        { label: "Clear Session History", action: () => setHistory([]) },
      ],
    },
    {
      name: "View",
      items: [
        { label: sidebarOpen ? "Hide Sidebar" : "Show Sidebar", action: () => setSidebarOpen((v) => !v) },
        { label: splitMode ? "Single View" : "Split View", action: () => setSplitMode((v) => !v) },
        { label: theme === "dark" ? "Switch to Light Mode" : "Switch to Dark Mode", action: toggleTheme },
      ],
    },
    {
      name: "X server",
      items: [
        { label: "X11 Status: Ready (Local)", action: () => alert("X11 Forwarding UI is enabled.") },
      ],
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
        { label: "Open Macros Panel", action: () => { setSidebarOpen(true); setSidebarTab("macros"); } },
      ],
    },
    { name: "Help", items: [{ label: "About & Documentation", action: () => setActiveModal("help") }] },
  ];

  const RIBBON_ITEMS = [
    { id: "session", label: "Session", icon: "🖥️", action: () => setActiveModal("session") },
    { id: "servers", label: "Servers", icon: "🕸️", action: () => setActiveModal("servers") },
    { id: "tools", label: "Tools", icon: "🛠️", action: () => { setSidebarOpen(true); setSidebarTab("tools"); } },
    { id: "games", label: "Games", icon: "🎮", action: () => setActiveModal("games") },
    { id: "sessions", label: "Sessions", icon: "⭐", action: () => { setSidebarOpen(true); setSidebarTab("sessions"); } },
    { id: "view", label: "View", icon: "👤", action: () => setSidebarOpen((v) => !v) },
    { id: "split", label: "Split", icon: "🪟", active: splitMode, action: () => setSplitMode((v) => !v) },
    { id: "multiexec", label: "MultiExec", icon: "⑂", active: multiExec, action: () => setMultiExec((v) => !v) },
    { id: "tunneling", label: "Tunneling", icon: "⇄", action: () => setActiveModal("tunneling") },
    { id: "packages", label: "Packages", icon: "📦", action: () => setActiveModal("packages") },
    { id: "settings", label: "Settings", icon: "⚙️", action: () => setActiveModal("settings") },
    { id: "help", label: "Help", icon: "❓", action: () => setActiveModal("help") },
  ];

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
            onError={(e) => {
              (e.currentTarget as HTMLImageElement).style.display = "none";
            }}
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
          <button
            className="btn-primary"
            onClick={() => addSessionTab({ title: "Local Shell", protocol: "LOCAL" })}
          >
            + Local Shell
          </button>
        </div>
      </div>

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

      {multiExec && (
        <form className="multiexec-bar" onSubmit={handleMultiExecSend}>
          <span className="multiexec-badge">MULTI-EXEC ON</span>
          <input
            type="text"
            placeholder="Type command to send to ALL open terminals..."
            value={multiExecCmd}
            onChange={(e) => setMultiExecCmd(e.target.value)}
          />
          <button type="submit" className="btn-primary">
            Send to All
          </button>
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
                if (sidebarTab === t.id && sidebarOpen) {
                  setSidebarOpen(false);
                } else {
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
                    <button className="tree-folder-btn" onClick={() => toggleFolder(folder.id)}>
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
                              setPort("22");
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

                <div className="sidebar-section-title" style={{ marginTop: 12 }}>
                  Session History
                </div>
                {history.length === 0 ? (
                  <p className="sidebar-empty">No recent sessions</p>
                ) : (
                  history.map((h) => (
                    <button
                      key={`hist-${h.id}`}
                      className="tree-item-btn"
                      onClick={() => {
                        if (
                          (h.protocol === "SSH" || h.protocol === "SFTP") &&
                          !h.password &&
                          !h.keyFileName
                        ) {
                          setSelectedProto(h.protocol);
                          setHost(h.host || "");
                          setPort(h.port || "22");
                          setUsername(h.username || "root");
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
                <div className="sidebar-section-title">Network & System Tools</div>
                {[
                  { name: "Ping Host", cmd: "ping 8.8.8.8\r" },
                  { name: "IP Config", cmd: "ipconfig\r" },
                  { name: "Active Connections", cmd: "netstat -an\r" },
                  { name: "System Info", cmd: "systeminfo\r" },
                ].map((tool) => (
                  <button key={tool.name} className="sidebar-item" onClick={() => runMacro(tool.cmd)}>
                    <span>🔧</span>
                    <span>{tool.name}</span>
                  </button>
                ))}
              </div>
            )}

            {sidebarTab === "macros" && (
              <div className="sidebar-scroll">
                <div className="sidebar-section-title">Saved Macros</div>
                {macros.map((m) => (
                  <button
                    key={m.id}
                    className="sidebar-item"
                    title={m.command}
                    onClick={() => runMacro(m.command)}
                  >
                    <span>▶</span>
                    <span className="truncate">{m.name}</span>
                  </button>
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
                  <button className="btn-primary" onClick={handleAddMacro}>
                    + Save Macro
                  </button>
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
                  <button
                    className="tab-close"
                    title="Hide SFTP Panel"
                    onClick={() => setSidebarOpen(false)}
                  >
                    ×
                  </button>
                </div>

                {activeSshSession ? (
                  <>
                    <div className="sftp-toolbar">
                      <button
                        title="Parent folder (..)"
                        onClick={() => {
                          const parent =
                            sftpPath.replace(/\/+$/, "").split("/").slice(0, -1).join("/") || "/";
                          loadSftpFiles(activeSshSession, parent);
                        }}
                      >
                        📁
                      </button>
                      <button title="Download selected" onClick={handleSftpDownload}>
                        ⬇
                      </button>
                      <button
                        title="Upload file"
                        onClick={() => uploadInputRef.current?.click()}
                      >
                        ⬆
                      </button>
                      <input
                        ref={uploadInputRef}
                        type="file"
                        hidden
                        onChange={handleSftpUploadFile}
                      />
                      <button
                        title="Refresh"
                        onClick={() => loadSftpFiles(activeSshSession, sftpPath)}
                      >
                        ↻
                      </button>
                      <button
                        title="New Folder"
                        onClick={async () => {
                          const name = prompt("New folder name:");
                          if (!name) return;
                          const fullPath = `${sftpPath.replace(/\/$/, "")}/${name}`;
                          await invoke("sftp_mkdir", {
                            sessionId: activeSshSession.id,
                            fullPath,
                          }).catch((e) => alert(String(e)));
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
                          await invoke("sftp_delete", {
                            sessionId: activeSshSession.id,
                            fullPath,
                          }).catch((e) => alert(String(e)));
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
                        onKeyDown={(e) => {
                          if (e.key === "Enter") loadSftpFiles(activeSshSession, sftpPath);
                        }}
                      />
                    </div>

                    <div className="sftp-col-header">▴ Name</div>

                    <div className="sftp-file-list">
                      <button
                        className="sftp-row"
                        onDoubleClick={() => {
                          const parent =
                            sftpPath.replace(/\/+$/, "").split("/").slice(0, -1).join("/") || "/";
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
                                    const next = `${sftpPath.replace(/\/$/, "")}/${file.replace(/\/$/, "")}`;
                                    loadSftpFiles(activeSshSession, next);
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
                        <input
                          type="checkbox"
                          checked={followFolder}
                          onChange={(e) => setFollowFolder(e.target.checked)}
                        />
                        <span>Follow terminal folder</span>
                      </label>
                      <button
                        className="sftp-monitor-toggle"
                        onClick={() => setShowMonitor((v) => !v)}
                      >
                        🖥️ Remote monitoring {showMonitor ? "ON" : "OFF"}
                      </button>
                    </div>
                  </>
                ) : (
                  <div style={{ padding: 10 }}>
                    <p className="sidebar-empty">
                      Connect an SSH session to use the GUI SFTP browser.
                    </p>
                    <button
                      className="btn-primary"
                      style={{ width: "100%", marginTop: 8 }}
                      onClick={() => {
                        handleSelectProtocol("SSH");
                        setActiveModal("session");
                      }}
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
            <button
              className={`tab-home ${activeTabId === null ? "active" : ""}`}
              title="Home"
              onClick={() => setActiveTabId(null)}
            >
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
                <span className={`proto-badge proto-${tab.protocol.toLowerCase()}`}>
                  {tab.protocol}
                </span>
                <span className="tab-title">
                  {showTabNumbers ? `${idx + 1}. ` : ""}
                  {tab.title}
                </span>
                {showCloseBtns && !tab.pinned && (
                  <button
                    className="tab-close"
                    onClick={(e) => {
                      e.stopPropagation();
                      closeTab(tab.id);
                    }}
                  >
                    ×
                  </button>
                )}
              </div>
            ))}
            <button
              className="tab-add"
              title="New Session"
              onClick={() => setActiveModal("session")}
            >
              +
            </button>
          </div>

          <div className={`content-area ${splitMode ? "split-view" : ""}`}>
            {activeTabId === null && (
              <div className="empty-state">
                <img
                  src="/logo.png"
                  alt="NehraXterm"
                  className="empty-logo"
                  onError={(e) => {
                    (e.currentTarget as HTMLImageElement).style.display = "none";
                  }}
                />
                <h2>
                  <span className="brand-nehra">Nehra</span>{" "}
                  <span className="brand-xterm">Xterm</span>
                </h2>
                <p>Select a protocol from the Session header or Quick Connect to begin.</p>
                <button className="btn-primary" onClick={() => setActiveModal("session")}>
                  + Start New Session
                </button>
              </div>
            )}

            {tabs.map((tab) =>
              !EXTERNAL_PROTOCOLS.includes(tab.protocol) ? (
                <TerminalView
                  key={tab.id}
                  isActive={tab.id === activeTabId || (splitMode && tabs.length > 1)}
                  theme={theme}
                  session={tab}
                  fontFamily={termFontFamily}
                  fontSize={defaultFontSize}
                  termColorPreset={termColorPreset}
                  onRegisterActions={(id, actions) => {
                    termActionsRef.current[id] = actions;
                  }}
                />
              ) : (
                <div
                  key={tab.id}
                  className="remote-placeholder"
                  style={{ display: tab.id === activeTabId ? "flex" : "none" }}
                >
                  <h3>
                    {tab.protocol} Session Launched ({tab.host || "local"}:{tab.port || "—"})
                  </h3>
                  <p>
                    Username: <strong>{tab.username || "default"}</strong>
                  </p>
                </div>
              )
            )}
          </div>
        </main>
      </div>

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
        <span className="footer-dev">
          Developed by <strong>Vikas Nehra</strong>
        </span>
      </footer>

      {activeModal === "session" && (
        <div className="modal-backdrop">
          <div className="modal settings-modal-lg">
            <div className="modal-header">
              <span>Session Settings — NehraXterm</span>
              <button className="tab-close" onClick={() => setActiveModal(null)}>
                ×
              </button>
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
              {selectedProto === "LOCAL" || selectedProto === "WSL" ? (
                <p className="hint">
                  Opens your native <strong>{selectedProto === "WSL" ? "WSL Linux" : "PowerShell / Bash"}</strong> shell.
                </p>
              ) : (
                <>
                  <div className="form-grid">
                    <label>
                      {selectedProto === "BROWSER"
                        ? "URL"
                        : selectedProto === "FILE"
                        ? "Folder Path"
                        : selectedProto === "SERIAL"
                        ? "COM / tty Device"
                        : selectedProto === "AWS_S3"
                        ? "Bucket Name"
                        : "Remote Host / IP"}
                      <input
                        type="text"
                        placeholder={
                          selectedProto === "BROWSER"
                            ? "https://nehraclasses.in"
                            : selectedProto === "SERIAL"
                            ? "COM3 or /dev/ttyUSB0"
                            : "e.g. 192.168.1.10"
                        }
                        value={host}
                        onChange={(e) => setHost(e.target.value)}
                      />
                    </label>
                    <label>
                      {selectedProto === "SERIAL" ? "Baud Rate" : "Port"}
                      <input type="text" value={port} onChange={(e) => setPort(e.target.value)} />
                    </label>
                    <label>
                      Username
                      <input
                        type="text"
                        placeholder="e.g. root"
                        value={username}
                        onChange={(e) => setUsername(e.target.value)}
                      />
                    </label>
                  </div>
                  {(selectedProto === "SSH" || selectedProto === "SFTP") && (
                    <div className="auth-section">
                      <div className="auth-toggle">
                        <button
                          type="button"
                          className={`auth-btn ${authMethod === "password" ? "active" : ""}`}
                          onClick={() => setAuthMethod("password")}
                        >
                          Password Auth
                        </button>
                        <button
                          type="button"
                          className={`auth-btn ${authMethod === "key" ? "active" : ""}`}
                          onClick={() => setAuthMethod("key")}
                        >
                          SSH Key File (.pem / .ppk)
                        </button>
                      </div>
                      {authMethod === "password" && (
                        <input
                          type="password"
                          placeholder="SSH Password (powers Terminal + SFTP + Monitor)"
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") handleStartSession();
                          }}
                          style={{
                            background: "var(--bg-input)",
                            border: "1px solid var(--border)",
                            color: "var(--text-main)",
                            padding: "7px 9px",
                            borderRadius: "6px",
                            fontSize: "13px",
                          }}
                        />
                      )}
                      {authMethod === "key" && (
                        <div className="key-picker">
                          <label className="file-upload-label">
                            <span>
                              {keyFileName ? `Selected: ${keyFileName}` : "Choose SSH Private Key..."}
                            </span>
                            <input
                              type="file"
                              accept=".pem,.ppk,.key,.pub,.txt"
                              onChange={handleKeyFileChange}
                              hidden
                            />
                          </label>
                          {keyFileName && (
                            <button
                              type="button"
                              className="btn-secondary"
                              onClick={() => setKeyFileName("")}
                            >
                              Clear
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
            <div className="modal-footer">
              <button className="btn-secondary" onClick={() => setActiveModal(null)}>
                Cancel
              </button>
              <button className="btn-primary" onClick={handleStartSession}>
                Connect {selectedProto}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Full MobaXterm-style Configuration / Settings Modal */}
      {activeModal === "settings" && (
        <div className="modal-backdrop">
          <div className="modal settings-modal-lg">
            <div className="modal-header">
              <span>NehraXterm Configuration</span>
              <button className="tab-close" onClick={() => setActiveModal(null)}>
                ×
              </button>
            </div>

            <div className="settings-tabs">
              {(["General", "Terminal", "X11", "SSH", "Display", "Toolbar", "Misc"] as SettingsTab[]).map(
                (tab) => (
                  <button
                    key={tab}
                    className={`settings-tab-btn ${settingsTab === tab ? "active" : ""}`}
                    onClick={() => setSettingsTab(tab)}
                  >
                    {tab === "General" && "🧩 "}
                    {tab === "Terminal" && "🐧 "}
                    {tab === "X11" && "✖️ "}
                    {tab === "SSH" && "🔑 "}
                    {tab === "Display" && "🖥️ "}
                    {tab === "Toolbar" && "🔧 "}
                    {tab === "Misc" && "⚙️ "}
                    {tab}
                  </button>
                )
              )}
            </div>

            <div className="modal-body settings-body-lg">
              {settingsTab === "General" && (
                <div className="cfg-stack">
                  <div className="cfg-input-row">
                    <span>🏠 Terminal home directory:</span>
                    <input value={homeDir} onChange={(e) => setHomeDir(e.target.value)} />
                  </div>
                  <div className="cfg-input-row">
                    <span>📁 Terminal root (/) directory:</span>
                    <input value={rootDir} onChange={(e) => setRootDir(e.target.value)} />
                  </div>
                  <div className="cfg-input-row">
                    <span>📝 Default text editor program:</span>
                    <input value={defaultEditor} onChange={(e) => setDefaultEditor(e.target.value)} />
                  </div>
                  <div className="cfg-links-box">
                    <button onClick={() => alert("Windows right-click menu entries configured.")}>
                      🖱️ Windows right-click menu entries
                    </button>
                    <button onClick={() => setActiveModal("docs")}>
                      ⌨️ NehraXterm keyboard shortcuts
                    </button>
                    <button onClick={() => alert("Passwords are kept in memory for active SSH sessions.")}>
                      🔑 NehraXterm passwords management
                    </button>
                    <button onClick={() => alert("Shared sessions manager coming soon.")}>
                      👥 Manage my shared sessions
                    </button>
                    <button onClick={() => alert("Session presets editor coming soon.")}>
                      ⭐ Edit my sessions presets
                    </button>
                  </div>
                  <label className="sftp-checkbox">
                    <input
                      type="checkbox"
                      checked={autoBackup}
                      onChange={(e) => setAutoBackup(e.target.checked)}
                    />
                    <span>Automatically backup NehraXterm configuration file</span>
                  </label>
                </div>
              )}

              {settingsTab === "Terminal" && (
                <div className="cfg-stack">
                  <fieldset className="cfg-fieldset">
                    <legend>Default terminal look and feel</legend>
                    <div className="cfg-grid-2">
                      <label className="cfg-inline-field">
                        <span>Font style:</span>
                        <select
                          value={termFontFamily}
                          onChange={(e) => setTermFontFamily(e.target.value)}
                        >
                          {FONT_FAMILIES.map((ff) => (
                            <option key={ff} value={ff}>
                              {ff.split(",")[0].replace(/'/g, "")}
                            </option>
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
                        <select
                          value={termColorPreset}
                          onChange={(e) => setTermColorPreset(e.target.value)}
                        >
                          {Object.keys(TERM_COLOR_PRESETS).map((name) => (
                            <option key={name} value={name}>
                              {name}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="cfg-inline-field">
                        <span>Syntax highlighting:</span>
                        <select
                          value={syntaxHighlight}
                          onChange={(e) => setSyntaxHighlight(e.target.value)}
                        >
                          <option value="standard">Standard keywords (OK/warning/error/...)</option>
                          <option value="none">None</option>
                        </select>
                      </label>
                    </div>
                  </fieldset>

                  <fieldset className="cfg-fieldset">
                    <legend>Terminal features</legend>
                    <div className="cfg-grid-3">
                      <label className="sftp-checkbox">
                        <input
                          type="checkbox"
                          checked={rightClickPaste}
                          onChange={(e) => setRightClickPaste(e.target.checked)}
                        />
                        <span>Paste using right-click</span>
                      </label>
                      <label className="sftp-checkbox">
                        <input
                          type="checkbox"
                          checked={showPasteWarning}
                          onChange={(e) => setShowPasteWarning(e.target.checked)}
                        />
                        <span>Paste warning prompt</span>
                      </label>
                      <label className="sftp-checkbox">
                        <input
                          type="checkbox"
                          checked={closePrompt}
                          onChange={(e) => setClosePrompt(e.target.checked)}
                        />
                        <span>Close prompt</span>
                      </label>
                    </div>
                    <div className="cfg-grid-2" style={{ alignItems: "center" }}>
                      <label className="sftp-checkbox">
                        <input
                          type="checkbox"
                          checked={logTerminal}
                          onChange={(e) => setLogTerminal(e.target.checked)}
                        />
                        <span>Log terminal output to directory:</span>
                      </label>
                      <input
                        placeholder="e.g. C:\Logs"
                        value={logDir}
                        onChange={(e) => setLogDir(e.target.value)}
                      />
                    </div>
                    <div className="cfg-grid-2">
                      <label className="cfg-inline-field">
                        <span>Log filename:</span>
                        <input value={logFileName} onChange={(e) => setLogFileName(e.target.value)} />
                      </label>
                      <label className="cfg-inline-field">
                        <span>Log type:</span>
                        <select value={logType} onChange={(e) => setLogType(e.target.value)}>
                          <option>Printable output</option>
                          <option>Raw SSH log</option>
                        </select>
                      </label>
                    </div>
                  </fieldset>

                  <fieldset className="cfg-fieldset">
                    <legend>Local shell settings</legend>
                    <label className="cfg-inline-field">
                      <span>Local terminal environment:</span>
                      <select value={localEnv} onChange={(e) => setLocalEnv(e.target.value)}>
                        <option>PowerShell / Bash</option>
                        <option>Bash (32 bit)</option>
                        <option>CMD (Windows)</option>
                      </select>
                    </label>
                    <div className="cfg-grid-3">
                      <label className="sftp-checkbox">
                        <input
                          type="checkbox"
                          checked={backspaceCtrlH}
                          onChange={(e) => setBackspaceCtrlH(e.target.checked)}
                        />
                        <span>Backspace sends ^H</span>
                      </label>
                      <label className="sftp-checkbox">
                        <input
                          type="checkbox"
                          checked={useWinPath}
                          onChange={(e) => setUseWinPath(e.target.checked)}
                        />
                        <span>Use Windows PATH</span>
                      </label>
                      <label className="cfg-inline-field">
                        <span>Prompt:</span>
                        <select value={promptType} onChange={(e) => setPromptType(e.target.value)}>
                          <option>Modern</option>
                          <option>Classic</option>
                        </select>
                      </label>
                    </div>
                  </fieldset>
                </div>
              )}

              {settingsTab === "X11" && (
                <fieldset className="cfg-fieldset">
                  <legend>X11-Forwarding</legend>
                  <label className="sftp-checkbox">
                    <input type="checkbox" defaultChecked />
                    <span>Enable X11 forwarding UI indicator for SSH sessions</span>
                  </label>
                </fieldset>
              )}

              {settingsTab === "SSH" && (
                <div className="cfg-stack">
                  <fieldset className="cfg-fieldset">
                    <legend>SSH-browser settings</legend>
                    <div className="cfg-grid-2">
                      <label className="sftp-checkbox">
                        <input
                          type="checkbox"
                          checked={enableGuiSftp}
                          onChange={(e) => setEnableGuiSftp(e.target.checked)}
                        />
                        <span>Enable graphical SSH-browser</span>
                      </label>
                      <label className="sftp-checkbox">
                        <input
                          type="checkbox"
                          checked={autoSwitchSftp}
                          onChange={(e) => setAutoSwitchSftp(e.target.checked)}
                        />
                        <span>Automatically switch to SSH-browser tab after login</span>
                      </label>
                      <label className="sftp-checkbox">
                        <input
                          type="checkbox"
                          checked={showMonitor}
                          onChange={(e) => setShowMonitor(e.target.checked)}
                        />
                        <span>Remote-monitoring</span>
                      </label>
                      <label className="sftp-checkbox">
                        <input
                          type="checkbox"
                          checked={preserveDates}
                          onChange={(e) => setPreserveDates(e.target.checked)}
                        />
                        <span>Preserve files dates during SSH-browser transfers</span>
                      </label>
                    </div>
                  </fieldset>

                  <fieldset className="cfg-fieldset">
                    <legend>SSH settings</legend>
                    <label className="cfg-inline-field">
                      <span>Default login:</span>
                      <input value={defaultLogin} onChange={(e) => setDefaultLogin(e.target.value)} />
                    </label>
                    <div className="cfg-grid-3">
                      <label className="sftp-checkbox">
                        <input
                          type="checkbox"
                          checked={sshKeepalive}
                          onChange={(e) => setSshKeepalive(e.target.checked)}
                        />
                        <span>SSH keepalive</span>
                      </label>
                      <label className="sftp-checkbox">
                        <input
                          type="checkbox"
                          checked={showSshBanner}
                          onChange={(e) => setShowSshBanner(e.target.checked)}
                        />
                        <span>Display SSH banner</span>
                      </label>
                      <label className="sftp-checkbox">
                        <input
                          type="checkbox"
                          checked={validateHostKey}
                          onChange={(e) => setValidateHostKey(e.target.checked)}
                        />
                        <span>Validate host identity</span>
                      </label>
                    </div>
                    <label className="sftp-checkbox">
                      <input
                        type="checkbox"
                        checked={gssapiKerberos}
                        onChange={(e) => setGssapiKerberos(e.target.checked)}
                      />
                      <span>GSSAPI Kerberos</span>
                    </label>
                  </fieldset>

                  <fieldset className="cfg-fieldset">
                    <legend>SSH agents</legend>
                    <label className="sftp-checkbox">
                      <input
                        type="checkbox"
                        checked={useInternalAgent}
                        onChange={(e) => setUseInternalAgent(e.target.checked)}
                      />
                      <span>Use internal SSH agent</span>
                    </label>
                    <div className="cfg-grid-2">
                      <label className="sftp-checkbox">
                        <input
                          type="checkbox"
                          checked={usePuttyAgent}
                          onChange={(e) => setUsePuttyAgent(e.target.checked)}
                        />
                        <span>Use PuTTY agent</span>
                      </label>
                      <label className="sftp-checkbox">
                        <input
                          type="checkbox"
                          checked={useWinSshAgent}
                          onChange={(e) => setUseWinSshAgent(e.target.checked)}
                        />
                        <span>Use Windows SSH agent</span>
                      </label>
                    </div>
                  </fieldset>
                </div>
              )}

              {settingsTab === "Display" && (
                <div className="cfg-stack">
                  <fieldset className="cfg-fieldset">
                    <legend>Skin &amp; Transparency</legend>
                    <label className="cfg-inline-field">
                      <span>Skin selection:</span>
                      <select
                        value={theme}
                        onChange={(e) => setTheme(e.target.value as ThemeMode)}
                      >
                        <option value="dark">Windows dark theme</option>
                        <option value="light">Light theme</option>
                      </select>
                    </label>
                    <label className="cfg-inline-field">
                      <span>Darkness intensity ({darknessIntensity}%):</span>
                      <input
                        type="range"
                        min={20}
                        max={100}
                        value={darknessIntensity}
                        onChange={(e) => setDarknessIntensity(Number(e.target.value))}
                      />
                    </label>
                    <label className="cfg-inline-field">
                      <span>Transparency ({transparency}%):</span>
                      <input
                        type="range"
                        min={0}
                        max={50}
                        value={transparency}
                        onChange={(e) => setTransparency(Number(e.target.value))}
                      />
                    </label>
                    <label className="cfg-inline-field">
                      <span>Detached/fullscreen transparency ({detachedTrans}%):</span>
                      <input
                        type="range"
                        min={0}
                        max={50}
                        value={detachedTrans}
                        onChange={(e) => setDetachedTrans(Number(e.target.value))}
                      />
                    </label>
                    <label className="cfg-inline-field">
                      <span>Icons theme:</span>
                      <select value={iconsTheme} onChange={(e) => setIconsTheme(e.target.value)}>
                        <option>Flat design</option>
                        <option>Classic</option>
                      </select>
                    </label>
                  </fieldset>

                  <fieldset className="cfg-fieldset">
                    <legend>Interface layout</legend>
                    <div className="cfg-grid-2">
                      <label className="cfg-inline-field">
                        <span>Menus and buttons:</span>
                        <select
                          value={menusAndButtons}
                          onChange={(e) => setMenusAndButtons(e.target.value)}
                        >
                          <option>Show both</option>
                          <option>Menus only</option>
                          <option>Buttons only</option>
                        </select>
                      </label>
                      <label className="cfg-inline-field">
                        <span>Buttons bar:</span>
                        <select
                          value={buttonsBarStyle}
                          onChange={(e) => setButtonsBarStyle(e.target.value)}
                        >
                          <option>Buttons with captions</option>
                          <option>Icons only</option>
                        </select>
                      </label>
                    </div>
                    <label className="cfg-inline-field">
                      <span>Sidebar position:</span>
                      <select
                        value={sidebarPos}
                        onChange={(e) => setSidebarPos(e.target.value as "left" | "right")}
                      >
                        <option value="left">left</option>
                        <option value="right">right</option>
                      </select>
                    </label>
                    <div className="cfg-grid-3">
                      <label className="sftp-checkbox">
                        <input
                          type="checkbox"
                          checked={showTabNumbers}
                          onChange={(e) => setShowTabNumbers(e.target.checked)}
                        />
                        <span>Show tab numbers</span>
                      </label>
                      <label className="sftp-checkbox">
                        <input
                          type="checkbox"
                          checked={showCloseBtns}
                          onChange={(e) => setShowCloseBtns(e.target.checked)}
                        />
                        <span>Show close buttons</span>
                      </label>
                      <label className="sftp-checkbox">
                        <input
                          type="checkbox"
                          checked={roundedTabs}
                          onChange={(e) => setRoundedTabs(e.target.checked)}
                        />
                        <span>Rounded tabs</span>
                      </label>
                    </div>
                    <label className="sftp-checkbox">
                      <input
                        type="checkbox"
                        checked={showTreeDots}
                        onChange={(e) => setShowTreeDots(e.target.checked)}
                      />
                      <span>Show green/orange buttons next to open sessions in tree</span>
                    </label>
                    <label className="cfg-inline-field">
                      <span>Graphical interface elements size:</span>
                      <select value={uiScale} onChange={(e) => setUiScale(e.target.value)}>
                        <option>Autodetect</option>
                        <option>Compact</option>
                        <option>Large</option>
                      </select>
                    </label>
                  </fieldset>
                </div>
              )}

              {settingsTab === "Toolbar" && (
                <div className="toolbar-cfg-wrap">
                  <div className="toolbar-cfg-col">
                    <span className="hint">Available buttons:</span>
                    <div className="toolbar-cfg-list">
                      {availableToolbar.map((btn) => (
                        <button
                          key={btn}
                          className={selectedAvail === btn ? "selected" : ""}
                          onClick={() => setSelectedAvail(btn)}
                        >
                          {btn}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="toolbar-cfg-arrows">
                    <button
                      onClick={() => {
                        if (!selectedAvail) return;
                        setAvailableToolbar((p) => p.filter((x) => x !== selectedAvail));
                        setActiveToolbar((p) => [...p, selectedAvail]);
                        setSelectedAvail(null);
                      }}
                    >
                      →
                    </button>
                    <button
                      onClick={() => {
                        if (!selectedActive) return;
                        setActiveToolbar((p) => p.filter((x) => x !== selectedActive));
                        setAvailableToolbar((p) => [...p, selectedActive]);
                        setSelectedActive(null);
                      }}
                    >
                      ←
                    </button>
                  </div>
                  <div className="toolbar-cfg-col">
                    <span className="hint">Toolbar buttons:</span>
                    <div className="toolbar-cfg-list">
                      {activeToolbar.map((btn) => (
                        <button
                          key={btn}
                          className={selectedActive === btn ? "selected" : ""}
                          onClick={() => setSelectedActive(btn)}
                        >
                          {btn}
                        </button>
                      ))}
                    </div>
                    <div className="toolbar-cfg-actions">
                      <button
                        onClick={() => {
                          if (!selectedActive) return;
                          const i = activeToolbar.indexOf(selectedActive);
                          if (i > 0) {
                            const copy = [...activeToolbar];
                            [copy[i - 1], copy[i]] = [copy[i], copy[i - 1]];
                            setActiveToolbar(copy);
                          }
                        }}
                      >
                        ↑ Up
                      </button>
                      <button
                        onClick={() => {
                          if (!selectedActive) return;
                          const i = activeToolbar.indexOf(selectedActive);
                          if (i < activeToolbar.length - 1) {
                            const copy = [...activeToolbar];
                            [copy[i + 1], copy[i]] = [copy[i], copy[i + 1]];
                            setActiveToolbar(copy);
                          }
                        }}
                      >
                        ↓ Down
                      </button>
                      <button
                        onClick={() => {
                          setActiveToolbar([
                            "Session", "Servers", "Tools", "Games", "Sessions", "View", "Split",
                            "MultiExec", "Tunneling", "Packages", "Settings", "Help", "X server", "Exit",
                          ]);
                          setAvailableToolbar([
                            "New tab", "Close", "Save", "Fullscreen", "Print", "Zoom in", "Zoom out",
                          ]);
                        }}
                      >
                        ↻ Reset
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {settingsTab === "Misc" && (
                <div className="cfg-stack">
                  <label className="sftp-checkbox">
                    <input
                      type="checkbox"
                      checked={allowMultiInstances}
                      onChange={(e) => setAllowMultiInstances(e.target.checked)}
                    />
                    <span>Allow multiple instances of NehraXterm</span>
                  </label>
                  <fieldset className="cfg-fieldset">
                    <legend>Tabs</legend>
                    <label className="cfg-inline-field">
                      <span>Open the following tab at startup:</span>
                      <select value={startupTab} onChange={(e) => setStartupTab(e.target.value)}>
                        <option>&lt;Home (pinned)&gt;</option>
                        <option>&lt;Local Shell&gt;</option>
                      </select>
                    </label>
                    <label className="cfg-inline-field">
                      <span>Open the following tab when pressing "+":</span>
                      <select value={plusBtnTab} onChange={(e) => setPlusBtnTab(e.target.value)}>
                        <option>&lt;Terminal&gt;</option>
                        <option>&lt;Session Modal&gt;</option>
                      </select>
                    </label>
                    <label className="cfg-inline-field">
                      <span>Open new tab beside current tab:</span>
                      <select value={newTabBeside} onChange={(e) => setNewTabBeside(e.target.value)}>
                        <option>when duplicating tab</option>
                        <option>always</option>
                        <option>never</option>
                      </select>
                    </label>
                    <label className="sftp-checkbox">
                      <input
                        type="checkbox"
                        checked={replaceHomeTab}
                        onChange={(e) => setReplaceHomeTab(e.target.checked)}
                      />
                      <span>Home tab is replaced when starting new tab</span>
                    </label>
                    <label className="sftp-checkbox">
                      <input
                        type="checkbox"
                        checked={keepOpenOnLastClose}
                        onChange={(e) => setKeepOpenOnLastClose(e.target.checked)}
                      />
                      <span>Do not exit NehraXterm when last tab is closed</span>
                    </label>
                  </fieldset>
                  <fieldset className="cfg-fieldset">
                    <legend>Popup terminal (Ctrl+Alt+M)</legend>
                    <div className="cfg-grid-2">
                      <label className="cfg-inline-field">
                        <span>Transparency ({popupTrans}%):</span>
                        <input
                          type="range"
                          min={0}
                          max={60}
                          value={popupTrans}
                          onChange={(e) => setPopupTrans(Number(e.target.value))}
                        />
                      </label>
                      <label className="cfg-inline-field">
                        <span>Position:</span>
                        <select value={popupPos} onChange={(e) => setPopupPos(e.target.value)}>
                          <option>bottom</option>
                          <option>top</option>
                        </select>
                      </label>
                    </div>
                    <label className="cfg-inline-field">
                      <span>Size ({popupSize}%):</span>
                      <input
                        type="range"
                        min={20}
                        max={80}
                        value={popupSize}
                        onChange={(e) => setPopupSize(Number(e.target.value))}
                      />
                    </label>
                  </fieldset>
                </div>
              )}
            </div>

            <div className="modal-footer" style={{ justifyContent: "center" }}>
              <button className="btn-primary" onClick={() => setActiveModal(null)}>
                ✓ OK
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MobaXterm-style About / Help Modal */}
      {activeModal === "help" && (
        <div className="modal-backdrop">
          <div className="modal about-modal">
            <div className="modal-header">
              <span>About NehraXterm</span>
              <button className="tab-close" onClick={() => setActiveModal(null)}>
                ×
              </button>
            </div>
            <div className="about-body">
              <div className="about-hero">
                <div className="about-icon-box">
                  <span className="about-term-glyph">&gt;_</span>
                  <img
                    src="/logo.png"
                    alt="Nehra Classes"
                    className="about-logo-badge"
                    onError={(e) => {
                      (e.currentTarget as HTMLImageElement).style.display = "none";
                    }}
                  />
                </div>
                <div>
                  <h2 className="about-title">
                    <span className="brand-nehra">Nehra</span>
                    <span className="brand-xterm">Xterm</span>
                  </h2>
                  <p className="hint">Personal Edition v1.0 — Built with Tauri + Rust + xterm.js</p>
                </div>
              </div>

              <div className="about-cols">
                <div>
                  <p className="about-desc">
                    NehraXterm combines a multi-protocol terminal (SSH, SFTP, Telnet, Rsh, Xdmcp, RDP, VNC,
                    FTP, Serial, File, Shell, Browser, Mosh, AWS S3, WSL), GUI SFTP browser, and live remote
                    resource monitoring in one lightweight app.
                  </p>
                  <p className="hint" style={{ marginTop: 8 }}>
                    © 2026 Nehra Classes®. Developed by <strong>Vikas Nehra</strong>.
                  </p>
                </div>
                <div>
                  <h4 style={{ marginBottom: 6 }}>Special thanks to...</h4>
                  <ul className="about-credits">
                    <li><strong>xterm.js</strong> for the terminal emulator</li>
                    <li><strong>ssh2 / libssh2</strong> for native SSH &amp; SFTP</li>
                    <li><strong>Tauri &amp; Rust</strong> for cross-platform performance</li>
                    <li><strong>portable-pty</strong> for local shell integration</li>
                  </ul>
                </div>
              </div>

              <div className="about-links-row">
                <a href="https://nehraclasses.in" target="_blank" rel="noreferrer">
                  🖥️ Homepage
                </a>
                <a href="mailto:nehraclasses@gmail.com">
                  ✉️ E-Mail
                </a>
                <button onClick={() => alert("v1.0: Native ssh2, SFTP Upload/Download, 15 Protocols, Snake & Tetris, Full Settings & Documentation.")}>
                  📝 Changelog
                </button>
                <button onClick={() => alert("You are running the latest version (v1.0).")}>
                  🌐 Updates
                </button>
                <button onClick={() => setActiveModal("docs")}>
                  📚 Documentation
                </button>
              </div>
            </div>
            <div className="modal-footer" style={{ justifyContent: "center" }}>
              <button className="btn-secondary" onClick={() => setActiveModal(null)}>
                ✕ Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Built-in Documentation Modal */}
      {activeModal === "docs" && (
        <div className="modal-backdrop">
          <div className="modal docs-modal">
            <div className="modal-header">
              <span>NehraXterm Documentation</span>
              <button className="tab-close" onClick={() => setActiveModal(null)}>
                ×
              </button>
            </div>
            <div className="modal-body docs-body">
              <h4>1. Connecting via SSH (Terminal + SFTP + Monitor)</h4>
              <p>
                Click <strong>Session</strong> → select <strong>SSH</strong> → enter Host/IP, Port (22),
                Username, and Password → click <strong>Connect SSH</strong>. One native <code>ssh2</code>{" "}
                connection automatically powers your interactive terminal, the <strong>SSH browser (SFTP)</strong>{" "}
                sidebar (including real Upload &amp; Download), and the live footer <strong>Resource Monitor</strong>.
              </p>

              <h4>2. Copy, Paste &amp; Keyboard Shortcuts</h4>
              <ul className="docs-list">
                <li><strong>Left-Click Drag:</strong> Auto-copies highlighted text to clipboard.</li>
                <li><strong>Right-Click (Terminal):</strong> Pastes clipboard text into the terminal.</li>
                <li><strong>Right-Click (Session Tab):</strong> Rename, color, duplicate, pin, close, save/print output, zoom.</li>
                <li><strong>Terminal Menu → Find in terminal:</strong> Search and highlight text in scrollback.</li>
                <li><strong>Ctrl + Mouse Scroll / Ctrl + (+ / - / 0):</strong> Zoom font size (8px–36px).</li>
                <li><strong>Enter / Ctrl + R (closed session):</strong> Safely restarts the session.</li>
              </ul>

              <h4>3. GUI SFTP Browser</h4>
              <p>
                Use the top icons to go to parent folder (<code>..</code>), <strong>Download</strong> selected
                file directly to your <code>Downloads</code> folder, <strong>Upload</strong> a local file,
                refresh, create folders, delete files, or toggle hidden dotfiles (<code>.*</code>).
              </p>

              <h4>4. Games &amp; Customization</h4>
              <p>
                Click <strong>Games</strong> in the ribbon bar to play <strong>Snake</strong> or{" "}
                <strong>Tetris</strong>. Open <strong>Settings → Terminal</strong> to change the font family,
                default font size, and color scheme.
              </p>

              <p className="hint" style={{ marginTop: 8 }}>
                Website: <a href="https://nehraclasses.in" target="_blank" rel="noreferrer" style={{ color: "var(--nehra-green)" }}>https://nehraclasses.in</a> •
                Support: <a href="mailto:nehraclasses@gmail.com" style={{ color: "var(--nehra-green)" }}>nehraclasses@gmail.com</a>
              </p>
            </div>
            <div className="modal-footer" style={{ justifyContent: "center" }}>
              <button className="btn-primary" onClick={() => setActiveModal(null)}>
                Close Documentation
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Other Utility Modals */}
      {activeModal &&
        activeModal !== "session" &&
        activeModal !== "settings" &&
        activeModal !== "help" &&
        activeModal !== "docs" && (
          <div className="modal-backdrop">
            <div className="modal">
              <div className="modal-header">
                <span>
                  {activeModal === "servers" && "Built-in Network Servers"}
                  {activeModal === "games" && "NehraXterm Games Hub"}
                  {activeModal === "tunneling" && "SSH Tunneling (Port Forwarding)"}
                  {activeModal === "packages" && "Packages Manager"}
                </span>
                <button className="tab-close" onClick={() => setActiveModal(null)}>
                  ×
                </button>
              </div>
              <div className="modal-body help-body">
                {activeModal === "servers" && (
                  <p>Quickly start local SSH, SFTP, HTTP, FTP, or TFTP daemon services here.</p>
                )}
                {activeModal === "games" && <GamesHub />}
                {activeModal === "tunneling" && (
                  <p>Configure Local (-L), Remote (-R), and Dynamic SOCKS (-D) SSH port forwarding tunnels.</p>
                )}
                {activeModal === "packages" && (
                  <p>Manage CLI plugins and packages (e.g., git, curl, vim, htop) for your environment.</p>
                )}
              </div>
              <div className="modal-footer">
                <button className="btn-primary" onClick={() => setActiveModal(null)}>
                  Close
                </button>
              </div>
            </div>
          </div>
        )}

      {tabMenu && (
        <div
          className="tab-context-menu"
          style={{ top: tabMenu.y, left: tabMenu.x }}
          onClick={(e) => e.stopPropagation()}
        >
          <button onClick={() => handleTabAction("rename", tabMenu.tabId)}>
            <span>📝</span> Rename tab
          </button>
          <button onClick={() => setShowColorPicker((v) => !v)}>
            <span>🎨</span> Set tab color
          </button>
          {showColorPicker && (
            <div className="tab-color-row">
              {TAB_COLORS.map((c) => (
                <button
                  key={c || "none"}
                  className="tab-color-swatch"
                  style={{ background: c || "transparent" }}
                  title={c || "Default"}
                  onClick={() => {
                    setTabs((prev) =>
                      prev.map((t) =>
                        t.id === tabMenu.tabId ? { ...t, color: c || undefined } : t
                      )
                    );
                    setTabMenu(null);
                    setShowColorPicker(false);
                  }}
                >
                  {!c && "×"}
                </button>
              ))}
            </div>
          )}
          <button onClick={() => handleTabAction("duplicate", tabMenu.tabId)}>
            <span>📄</span> Duplicate tab
          </button>
          <button onClick={() => handleTabAction("close", tabMenu.tabId)}>
            <span>❌</span> Close tab
          </button>

          <div className="tab-menu-sep" />

          <button onClick={() => handleTabAction("close-left", tabMenu.tabId)}>
            <span>⬅️</span> Close all tabs to the left
          </button>
          <button onClick={() => handleTabAction("close-right", tabMenu.tabId)}>
            <span>➡️</span> Close all tabs to the right
          </button>
          <button onClick={() => handleTabAction("close-others", tabMenu.tabId)}>
            <span>⛔</span> Close all except this tab
          </button>
          <button onClick={() => handleTabAction("close-all", tabMenu.tabId)}>
            <span>⏻</span> Close all tabs
          </button>

          <div className="tab-menu-sep" />

          <button onClick={() => handleTabAction("detach", tabMenu.tabId)}>
            <span>✂️</span> Detach tab
          </button>
          <button onClick={() => handleTabAction("fullscreen", tabMenu.tabId)}>
            <span>⛶</span> Fullscreen
          </button>
          <button onClick={() => handleTabAction("fullscreen-2nd", tabMenu.tabId)}>
            <span>🖥️</span> Fullscreen on 2nd monitor
          </button>
          <button onClick={() => handleTabAction("fullscreen-all", tabMenu.tabId)}>
            <span>🗖</span> Fullscreen on all monitors
          </button>
          <button onClick={() => handleTabAction("pin", tabMenu.tabId)}>
            <span>📌</span> Pin/unpin this tab
          </button>

          <div className="tab-menu-sep" />

          <button onClick={() => handleTabAction("save-output", tabMenu.tabId)}>
            <span>💾</span> Save terminal output
          </button>
          <button onClick={() => handleTabAction("print-output", tabMenu.tabId)}>
            <span>🖨️</span> Print terminal output
          </button>
          <button onClick={() => handleTabAction("font-inc", tabMenu.tabId)}>
            <span>🔍</span> Increase font size
          </button>
          <button onClick={() => handleTabAction("font-dec", tabMenu.tabId)}>
            <span>🔎</span> Decrease font size
          </button>
        </div>
      )}
    </div>
  );
}

export default App;