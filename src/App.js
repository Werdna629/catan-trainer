import React, { useState, useMemo, useCallback } from 'react';

// ── Constants ──────────────────────────────────────────────────────────────────

const HEX_SIZE = 50;

const RESOURCE_COLORS = {
  wood:   '#2d6a2e',
  wheat:  '#dcb434',
  sheep:  '#90c564',
  ore:    '#8b8b8b',
  brick:  '#c45a3b',
  desert: '#e8d5a3',
};

const RESOURCE_LABELS = {
  wood: 'Wood', wheat: 'Wheat', sheep: 'Sheep',
  ore: 'Ore', brick: 'Brick', desert: 'Desert',
};

const TILE_DISTRIBUTION = [
  ...Array(4).fill('wood'),
  ...Array(4).fill('wheat'),
  ...Array(4).fill('sheep'),
  ...Array(3).fill('ore'),
  ...Array(3).fill('brick'),
  'desert',
];

const NUMBER_TOKENS = [2, 3, 3, 4, 4, 5, 5, 6, 6, 8, 8, 9, 9, 10, 10, 11, 11, 12];

const RED_NUMBERS = new Set([5, 6, 8, 9]);

const PIP_COUNTS = { 2: 1, 3: 2, 4: 3, 5: 4, 6: 5, 8: 5, 9: 4, 10: 3, 11: 2, 12: 1 };

// Axial coordinates for the 19 hexes (3-4-5-4-3 layout)
const HEX_COORDS = [
  { q: -2, r: 0 }, { q: -2, r: 1 }, { q: -2, r: 2 },
  { q: -1, r: -1 }, { q: -1, r: 0 }, { q: -1, r: 1 }, { q: -1, r: 2 },
  { q: 0, r: -2 }, { q: 0, r: -1 }, { q: 0, r: 0 }, { q: 0, r: 1 }, { q: 0, r: 2 },
  { q: 1, r: -2 }, { q: 1, r: -1 }, { q: 1, r: 0 }, { q: 1, r: 1 },
  { q: 2, r: -2 }, { q: 2, r: -1 }, { q: 2, r: 0 },
];

const SYSTEM_PROMPT = `You are an expert Catan coach. The user is an intermediate player learning placement strategy.

Evaluate their picks based on: number probability (pip count), resource composition (ore/wheat priority), strategy fit (OWS, road builder, port, etc.), and second-settlement planning.

Be direct and specific. Reference the actual hexes/numbers on the board. Tell them what's good about their picks and what they missed.

If there's a clearly stronger spot they didn't pick, explain why it's better.

Keep it conversational, not formal.`;

// ── Geometry helpers ───────────────────────────────────────────────────────────

function hexToPixel(q, r) {
  const x = HEX_SIZE * (3 / 2) * q;
  const y = HEX_SIZE * Math.sqrt(3) * (r + q / 2);
  return { x, y };
}

function hexCorners(cx, cy) {
  const corners = [];
  for (let i = 0; i < 6; i++) {
    const angle = (Math.PI / 3) * i;
    corners.push({
      x: cx + HEX_SIZE * Math.cos(angle),
      y: cy + HEX_SIZE * Math.sin(angle),
    });
  }
  return corners;
}

function hexPolygonPoints(cx, cy) {
  return hexCorners(cx, cy).map(c => `${c.x},${c.y}`).join(' ');
}

// ── Board generation ───────────────────────────────────────────────────────────

function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function generateBoard() {
  const tiles = shuffle(TILE_DISTRIBUTION);
  const numbers = shuffle(NUMBER_TOKENS);
  let numIdx = 0;

  return HEX_COORDS.map((coord, i) => {
    const resource = tiles[i];
    const number = resource === 'desert' ? null : numbers[numIdx++];
    const { x, y } = hexToPixel(coord.q, coord.r);
    return { ...coord, resource, number, x, y, index: i };
  });
}

// ── Vertex computation ─────────────────────────────────────────────────────────

function computeVertices(hexes) {
  const vertexMap = new Map();

  hexes.forEach((hex, hexIndex) => {
    const corners = hexCorners(hex.x, hex.y);
    corners.forEach(corner => {
      const key = `${Math.round(corner.x * 10)},${Math.round(corner.y * 10)}`;
      if (!vertexMap.has(key)) {
        vertexMap.set(key, { x: corner.x, y: corner.y, adjacentHexes: [], key });
      }
      vertexMap.get(key).adjacentHexes.push(hexIndex);
    });
  });

  return Array.from(vertexMap.values());
}

function describeVertex(vertex, hexes) {
  const parts = vertex.adjacentHexes.map(hi => {
    const h = hexes[hi];
    if (h.resource === 'desert') return 'Desert';
    return `${RESOURCE_LABELS[h.resource]}(${h.number})`;
  });
  return parts.join(' / ');
}

function vertexPipCount(vertex, hexes) {
  return vertex.adjacentHexes.reduce((sum, hi) => {
    const h = hexes[hi];
    return sum + (h.number ? (PIP_COUNTS[h.number] || 0) : 0);
  }, 0);
}

// ── Format board state for AI ──────────────────────────────────────────────────

function formatBoardForAI(hexes, picks, vertices, reasoning) {
  let msg = 'BOARD LAYOUT:\n';
  hexes.forEach((h, i) => {
    const pos = `(q=${h.q}, r=${h.r})`;
    if (h.resource === 'desert') {
      msg += `  Hex ${i + 1}: Desert at ${pos}\n`;
    } else {
      msg += `  Hex ${i + 1}: ${RESOURCE_LABELS[h.resource]} with number ${h.number} (${PIP_COUNTS[h.number]} pips) at ${pos}\n`;
    }
  });

  msg += '\nUSER\'S RANKED PICKS:\n';
  picks.forEach((vertexKey, rank) => {
    const v = vertices.find(vt => vt.key === vertexKey);
    if (v) {
      const desc = describeVertex(v, hexes);
      const pips = vertexPipCount(v, hexes);
      msg += `  ${rank + 1}${rank === 0 ? 'st' : rank === 1 ? 'nd' : 'rd'} choice: ${desc} (${pips} total pips)\n`;
    }
  });

  if (reasoning.trim()) {
    msg += `\nUSER'S REASONING:\n${reasoning}\n`;
  }

  msg += '\nPlease evaluate their placement picks and provide coaching feedback.';
  return msg;
}

// ── Components ─────────────────────────────────────────────────────────────────

function HexTile({ hex }) {
  const fill = RESOURCE_COLORS[hex.resource];
  const isRedNumber = hex.number && RED_NUMBERS.has(hex.number);

  return (
    <g>
      <polygon
        points={hexPolygonPoints(hex.x, hex.y)}
        fill={fill}
        stroke="#fff"
        strokeWidth="2"
      />
      <text
        x={hex.x}
        y={hex.y - 12}
        textAnchor="middle"
        fontSize="10"
        fill="#fff"
        fontWeight="600"
        fontFamily="system-ui, sans-serif"
      >
        {RESOURCE_LABELS[hex.resource]}
      </text>
      {hex.number && (
        <>
          <circle cx={hex.x} cy={hex.y + 6} r={13} fill="#fffff0" stroke="#ccc" strokeWidth="1" />
          <text
            x={hex.x}
            y={hex.y + 11}
            textAnchor="middle"
            fontSize="14"
            fontWeight="bold"
            fill={isRedNumber ? '#c0392b' : '#333'}
            fontFamily="system-ui, sans-serif"
          >
            {hex.number}
          </text>
        </>
      )}
    </g>
  );
}

function VertexDot({ vertex, selectionIndex, onClick }) {
  const isSelected = selectionIndex !== -1;
  const radius = isSelected ? 11 : 6;

  return (
    <g
      onClick={onClick}
      style={{ cursor: 'pointer' }}
    >
      <circle
        cx={vertex.x}
        cy={vertex.y}
        r={radius}
        fill={isSelected ? '#2c3e50' : 'rgba(44, 62, 80, 0.15)'}
        stroke={isSelected ? '#fff' : 'transparent'}
        strokeWidth={isSelected ? 2 : 0}
      />
      {!isSelected && (
        <circle
          cx={vertex.x}
          cy={vertex.y}
          r={14}
          fill="transparent"
        />
      )}
      {isSelected && (
        <text
          x={vertex.x}
          y={vertex.y + 4.5}
          textAnchor="middle"
          fontSize="12"
          fontWeight="bold"
          fill="#fff"
          fontFamily="system-ui, sans-serif"
          pointerEvents="none"
        >
          {selectionIndex + 1}
        </text>
      )}
    </g>
  );
}

// ── Main App ───────────────────────────────────────────────────────────────────

export default function App() {
  const [hexes, setHexes] = useState(() => generateBoard());
  const [picks, setPicks] = useState([]);        // array of vertex keys, max 3
  const [reasoning, setReasoning] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [feedback, setFeedback] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const vertices = useMemo(() => computeVertices(hexes), [hexes]);

  const handleVertexClick = useCallback((vertexKey) => {
    setPicks(prev => {
      const idx = prev.indexOf(vertexKey);
      if (idx !== -1) {
        return prev.filter((_, i) => i !== idx);
      }
      if (prev.length >= 3) return prev;
      return [...prev, vertexKey];
    });
  }, []);

  const handleNewBoard = useCallback(() => {
    setHexes(generateBoard());
    setPicks([]);
    setReasoning('');
    setFeedback('');
    setError('');
  }, []);

  const handleGetFeedback = useCallback(async () => {
    if (!apiKey.trim()) {
      setError('Please enter your Anthropic API key.');
      return;
    }
    if (picks.length === 0) {
      setError('Please select at least one intersection.');
      return;
    }

    setLoading(true);
    setError('');
    setFeedback('');

    const userMessage = formatBoardForAI(hexes, picks, vertices, reasoning);

    try {
      const response = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey.trim(),
          'anthropic-version': '2023-06-01',
          'anthropic-dangerous-direct-browser-access': 'true',
        },
        body: JSON.stringify({
          model: 'claude-sonnet-4-20250514',
          max_tokens: 1500,
          system: SYSTEM_PROMPT,
          messages: [{ role: 'user', content: userMessage }],
        }),
      });

      if (!response.ok) {
        const errBody = await response.text();
        throw new Error(`API error ${response.status}: ${errBody}`);
      }

      const data = await response.json();
      const text = data.content?.[0]?.text || 'No response received.';
      setFeedback(text);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [apiKey, picks, hexes, vertices, reasoning]);

  // SVG viewBox
  const viewBox = '-220 -240 440 480';

  return (
    <div style={styles.container}>
      <header style={styles.header}>
        <h1 style={styles.title}>Catan Trainer</h1>
        <p style={styles.subtitle}>Pick your top 3 settlement spots, explain your strategy, and get AI coaching.</p>
      </header>

      <div style={styles.boardContainer}>
        <svg viewBox={viewBox} style={styles.svg}>
          {hexes.map((hex, i) => (
            <HexTile key={i} hex={hex} />
          ))}
          {vertices.map((v) => (
            <VertexDot
              key={v.key}
              vertex={v}
              selectionIndex={picks.indexOf(v.key)}
              onClick={() => handleVertexClick(v.key)}
            />
          ))}
        </svg>
      </div>

      <div style={styles.legend}>
        {Object.entries(RESOURCE_COLORS).filter(([k]) => k !== 'desert').map(([resource, color]) => (
          <span key={resource} style={styles.legendItem}>
            <span style={{ ...styles.legendSwatch, backgroundColor: color }} />
            {RESOURCE_LABELS[resource]}
          </span>
        ))}
        <span style={styles.legendItem}>
          <span style={{ ...styles.legendSwatch, backgroundColor: RESOURCE_COLORS.desert }} />
          Desert
        </span>
      </div>

      <div style={styles.picks}>
        <strong>Your picks:</strong>{' '}
        {picks.length === 0 && <span style={styles.muted}>Click intersections on the board to select up to 3 spots.</span>}
        {picks.map((key, i) => {
          const v = vertices.find(vt => vt.key === key);
          return (
            <span key={key} style={styles.pickChip}>
              #{i + 1}: {v ? describeVertex(v, hexes) : '?'} ({v ? vertexPipCount(v, hexes) : 0} pips)
            </span>
          );
        })}
      </div>

      <div style={styles.section}>
        <label style={styles.label}>Your reasoning</label>
        <textarea
          style={styles.textarea}
          rows={4}
          placeholder="Explain your strategy: why these spots? What would you look for in a second settlement?"
          value={reasoning}
          onChange={e => setReasoning(e.target.value)}
        />
      </div>

      <div style={styles.section}>
        <label style={styles.label}>Anthropic API Key</label>
        <input
          type="password"
          style={styles.input}
          placeholder="sk-ant-..."
          value={apiKey}
          onChange={e => setApiKey(e.target.value)}
        />
      </div>

      <div style={styles.buttons}>
        <button style={styles.btnPrimary} onClick={handleGetFeedback} disabled={loading}>
          {loading ? 'Getting feedback...' : 'Get Feedback'}
        </button>
        <button style={styles.btnSecondary} onClick={handleNewBoard}>
          New Board
        </button>
      </div>

      {error && <div style={styles.error}>{error}</div>}

      {feedback && (
        <div style={styles.feedback}>
          <h3 style={styles.feedbackTitle}>Coach Feedback</h3>
          <div style={styles.feedbackText}>
            {feedback.split('\n').map((line, i) => (
              <p key={i} style={{ margin: '0 0 8px 0' }}>{line || '\u00A0'}</p>
            ))}
          </div>
        </div>
      )}

      <footer style={styles.footer}>
        Click an intersection to select it (up to 3). Click again to deselect.
      </footer>
    </div>
  );
}

// ── Styles ─────────────────────────────────────────────────────────────────────

const styles = {
  container: {
    maxWidth: 680,
    margin: '0 auto',
    padding: '24px 16px 64px',
    fontFamily: 'system-ui, -apple-system, sans-serif',
    color: '#2c3e50',
    background: '#fff',
    minHeight: '100vh',
  },
  header: {
    textAlign: 'center',
    marginBottom: 16,
  },
  title: {
    fontSize: 28,
    fontWeight: 700,
    margin: '0 0 4px',
    letterSpacing: '-0.5px',
  },
  subtitle: {
    fontSize: 14,
    color: '#7f8c8d',
    margin: 0,
  },
  boardContainer: {
    display: 'flex',
    justifyContent: 'center',
    margin: '16px 0',
  },
  svg: {
    width: '100%',
    maxWidth: 520,
    height: 'auto',
  },
  legend: {
    display: 'flex',
    justifyContent: 'center',
    gap: 14,
    flexWrap: 'wrap',
    marginBottom: 16,
    fontSize: 12,
  },
  legendItem: {
    display: 'flex',
    alignItems: 'center',
    gap: 4,
  },
  legendSwatch: {
    display: 'inline-block',
    width: 12,
    height: 12,
    borderRadius: 2,
  },
  picks: {
    fontSize: 13,
    lineHeight: 1.8,
    marginBottom: 16,
    padding: '10px 14px',
    background: '#f8f9fa',
    borderRadius: 6,
  },
  pickChip: {
    display: 'inline-block',
    background: '#2c3e50',
    color: '#fff',
    borderRadius: 4,
    padding: '2px 8px',
    fontSize: 12,
    marginLeft: 6,
    marginBottom: 4,
  },
  muted: {
    color: '#95a5a6',
    fontStyle: 'italic',
  },
  section: {
    marginBottom: 14,
  },
  label: {
    display: 'block',
    fontSize: 13,
    fontWeight: 600,
    marginBottom: 4,
  },
  textarea: {
    width: '100%',
    padding: '10px 12px',
    fontSize: 14,
    border: '1px solid #ddd',
    borderRadius: 6,
    fontFamily: 'inherit',
    resize: 'vertical',
    boxSizing: 'border-box',
  },
  input: {
    width: '100%',
    padding: '10px 12px',
    fontSize: 14,
    border: '1px solid #ddd',
    borderRadius: 6,
    fontFamily: 'inherit',
    boxSizing: 'border-box',
  },
  buttons: {
    display: 'flex',
    gap: 10,
    marginBottom: 16,
  },
  btnPrimary: {
    flex: 1,
    padding: '10px 20px',
    fontSize: 14,
    fontWeight: 600,
    background: '#2c3e50',
    color: '#fff',
    border: 'none',
    borderRadius: 6,
    cursor: 'pointer',
    fontFamily: 'inherit',
  },
  btnSecondary: {
    padding: '10px 20px',
    fontSize: 14,
    fontWeight: 600,
    background: '#ecf0f1',
    color: '#2c3e50',
    border: 'none',
    borderRadius: 6,
    cursor: 'pointer',
    fontFamily: 'inherit',
  },
  error: {
    padding: '10px 14px',
    background: '#fdecea',
    color: '#c0392b',
    borderRadius: 6,
    fontSize: 13,
    marginBottom: 16,
  },
  feedback: {
    padding: '16px 18px',
    background: '#f8f9fa',
    borderRadius: 8,
    marginBottom: 16,
    borderLeft: '3px solid #2c3e50',
  },
  feedbackTitle: {
    margin: '0 0 10px',
    fontSize: 16,
    fontWeight: 700,
  },
  feedbackText: {
    fontSize: 14,
    lineHeight: 1.6,
  },
  footer: {
    textAlign: 'center',
    fontSize: 12,
    color: '#bdc3c7',
    marginTop: 24,
  },
};
