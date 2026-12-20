import { useState, type ReactElement } from 'react';
import { usePolling } from './usePolling';
import { ARCHS, getApiKey, isUp, setApiKey, type Arch } from './api';
import { ChatTab } from './tabs/ChatTab';
import { DocumentsTab } from './tabs/DocumentsTab';
import { EdgeTab } from './tabs/EdgeTab';
import { GatewayTab } from './tabs/GatewayTab';
import { RaceTab } from './tabs/RaceTab';
import { ResultsTab } from './tabs/ResultsTab';

const TABS = {
  chat: 'گفت‌وگو (Streaming)',
  race: 'مسابقه‌ی معماری‌ها',
  documents: 'اسناد',
  edge: 'Edge AI (مرورگر)',
  gateway: 'AI Gateway',
  results: 'نتایج',
} as const;
type TabId = keyof typeof TABS;

const HEALTH_POLL_MS = 15_000;

export type Health = Readonly<Record<string, boolean>>;

const DOT_BY_STATUS: Readonly<Record<string, string>> = { true: 'up', false: 'down' };

/** Green when the service answered /health, red when it did not, grey before the first check. */
const dotClass = (up: boolean | undefined): string => (up === undefined ? '' : (DOT_BY_STATUS[String(up)] ?? ''));

export function App(): ReactElement {
  const [tab, setTab] = useState<TabId>('chat');
  const [arch, setArch] = useState<Arch>(ARCHS[0]!);
  const [health, setHealth] = useState<Health>({});
  const [key, setKey] = useState(getApiKey());

  usePolling(
    async () => {
      const results = await Promise.all(ARCHS.map(async (a) => [a.id, await isUp(a)] as const));
      setHealth(Object.fromEntries(results));
    },
    HEALTH_POLL_MS,
    [],
  );

  const tabs: Record<TabId, ReactElement> = {
    chat: <ChatTab arch={arch} />,
    race: <RaceTab health={health} />,
    documents: <DocumentsTab arch={arch} health={health} />,
    edge: <></>,
    gateway: <GatewayTab arch={arch} />,
    results: <ResultsTab />,
  };

  return (
    <div className="shell">
      <div className="top">
        <div>
          <h1>RAG Infra Lab</h1>
          <div className="sub">مقایسه‌ی معماری‌های زیرساخت هوش مصنوعی روی یک سیستم RAG</div>
        </div>
        <div className="spacer" />
        <div className="apikey">
          <label htmlFor="apikey">API key (اگر فعال باشد)</label>
          <input
            id="apikey"
            className="mono"
            value={key}
            placeholder="x-api-key"
            onChange={(e) => {
              setKey(e.target.value);
              setApiKey(e.target.value);
            }}
          />
        </div>
      </div>

      <div className="archs">
        {ARCHS.map((a) => (
          <button key={a.id} className={`arch ${a.id === arch.id ? 'active' : ''}`} onClick={() => setArch(a)}>
            <b>
              <span className={`dot ${dotClass(health[a.id])}`} />
              <span style={{ color: a.color }}>■</span> {a.name}
            </b>
            <small>
              {a.desc} · <span className="mono">:{a.port}</span>
            </small>
          </button>
        ))}
      </div>

      <nav className="tabs">
        {(Object.keys(TABS) as TabId[]).map((id) => (
          <button key={id} className={id === tab ? 'active' : ''} onClick={() => setTab(id)}>
            {TABS[id]}
          </button>
        ))}
      </nav>

      {tabs[tab]}
      {/* Always mounted: the Edge tab holds ~500 MB of loaded models in a worker that unmounting would discard. */}
      <div hidden={tab !== 'edge'}>
        <EdgeTab />
      </div>
    </div>
  );
}
