import { useEffect, useRef, useState } from 'react';
import { useAppStore, type AgentMode } from '../store';
import { TOOL_LABELS, type ChatItem } from '../core/agent/agent';
import { guidePrompts } from '../core/agent/guide';

function Item({ item }: { item: ChatItem }) {
  switch (item.kind) {
    case 'user':
      return <div className="msg msg-user">{item.text}</div>;
    case 'assistant':
      return <div className="msg msg-assistant">{item.text}</div>;
    case 'system':
      return <div className="msg msg-system">{item.text}</div>;
    case 'tool':
      return (
        <div className={`msg msg-tool status-${item.status}`} title={item.tool}>
          <span className="tool-name">{TOOL_LABELS[item.tool] ?? item.tool}</span>
          <span className="tool-summary">{item.summary}</span>
          <span className="tool-status">{item.status === 'running' ? 'working' : item.status === 'ok' ? 'done' : 'failed'}</span>
          {item.status === 'error' && item.detail && <span className="tool-error">{item.detail}</span>}
        </div>
      );
  }
}

const MODES: { id: AgentMode; name: string; what: string }[] = [
  { id: 'guide', name: 'Built-in guide', what: 'Works straight away. Not an AI: it knows a short list of things and does them for real.' },
  { id: 'claude', name: 'Your Claude account', what: 'Ask for anything in your own words. Uses your own Claude usage, and asks you first.' },
  { id: 'key', name: 'An Anthropic API key', what: 'Ask for anything. The key stays in this browser and goes only to Anthropic.' },
];

function Connect({ onDone }: { onDone: () => void }) {
  const { agentMode, apiKey, model, claudeAvailable } = useAppStore();
  const { setAgentMode, setApiKey, setModel } = useAppStore.getState();
  const [draft, setDraft] = useState('');
  const [pick, setPick] = useState<AgentMode>(agentMode);
  return (
    <div className="connect">
      <h2>Who should answer?</h2>
      {MODES.filter((m) => m.id !== 'claude' || claudeAvailable).map((m) => (
        <label key={m.id} className="connect-mode">
          <input
            type="radio" name="agent-mode" checked={pick === m.id}
            onChange={() => {
              setPick(m.id);
              if (m.id !== 'key' || apiKey) setAgentMode(m.id);
            }}
          />
          <span>
            <b>{m.name}</b>
            {m.what}
          </span>
        </label>
      ))}
      {pick === 'key' && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (draft.trim()) {
              setApiKey(draft.trim());
              onDone();
            }
          }}
        >
          {apiKey ? (
            <p>
              A key is saved.{' '}
              <button type="button" className="link-btn" onClick={() => { setApiKey(''); setPick(claudeAvailable ? 'claude' : 'guide'); }}>Remove it</button>
            </p>
          ) : (
            <label>
              <span>API key</span>
              <input type="password" value={draft} placeholder="sk-ant-..." autoComplete="off" onChange={(e) => setDraft(e.target.value)} />
            </label>
          )}
          <label>
            <span>Model</span>
            <input value={model} onChange={(e) => setModel(e.target.value)} />
          </label>
          {!apiKey && <button type="submit" className="btn primary" disabled={!draft.trim()}>Save key</button>}
        </form>
      )}
      <button type="button" className="btn" onClick={onDone}>Done</button>
    </div>
  );
}

export function ChatPanel() {
  const chat = useAppStore((s) => s.chat);
  const busy = useAppStore((s) => s.agentBusy);
  const mode = useAppStore((s) => s.agentMode);
  const files = useAppStore((s) => s.files);
  const checkpoints = useAppStore((s) => s.checkpoints);
  const { sendChat, stopAgent, restoreCheckpoint, clearChat } = useAppStore.getState();
  const [draft, setDraft] = useState('');
  const [connecting, setConnecting] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight });
  }, [chat, busy]);

  const submit = (text: string) => {
    if (!text.trim() || busy) return;
    setDraft('');
    void sendChat(text.trim());
  };
  const modeName = MODES.find((m) => m.id === mode)!.name;
  const prompts = mode === 'guide' ? guidePrompts(files) : ['Add a wrist joint and point the arm straight up', 'Can a cheaper motor do this job?', 'Design a cover for the electronics', 'Make it wave hello'];

  return (
    <div className="panel chat">
      <div className="chat-head">
        <h2>Ask</h2>
        {chat.length > 0 && !busy && <button type="button" className="link-btn" onClick={clearChat}>Clear</button>}
      </div>
      {connecting ? (
        <Connect onDone={() => setConnecting(false)} />
      ) : (
        <>
          <div className="chat-body" ref={scroller}>
            {chat.length === 0 && <p className="chat-intro">Say what you want to build or change. Everything it does, you can undo.</p>}
            {chat.map((item, i) => (
              <Item key={i} item={item} />
            ))}
            {!busy && (
              <div className="prompts">
                {prompts.map((p) => (
                  <button key={p} type="button" className="chip" onClick={() => submit(p)}>{p}</button>
                ))}
              </div>
            )}
            <div ref={endRef} />
          </div>

          {checkpoints.length > 0 && (
            <details className="chat-checkpoints">
              <summary>Earlier versions ({checkpoints.length})</summary>
              <ul className="checkpoint-list">
                {checkpoints.map((cp, i) => (
                  <li key={i}>
                    <span className="checkpoint-label">before: {cp.label}</span>
                    <button type="button" className="link-btn" disabled={busy} onClick={() => void restoreCheckpoint(i)} title={`Back to the files and the exact moment (tick ${cp.tick})`}>
                      restore
                    </button>
                  </li>
                ))}
              </ul>
            </details>
          )}

          <div className="chat-input">
            <input
              value={draft} disabled={busy} aria-label="Ask for a change" enterKeyHint="send"
              placeholder={busy ? 'Working on it' : 'Say what to change'}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) submit(draft);
              }}
            />
            {busy ? (
              <button type="button" className="btn" onClick={stopAgent}>Stop</button>
            ) : (
              <button type="button" className="btn primary" disabled={!draft.trim()} onClick={() => submit(draft)}>Send</button>
            )}
          </div>
          <p className="chat-mode">
            Answered by: {modeName.toLowerCase()}.{' '}
            <button type="button" className="link-btn" disabled={busy} onClick={() => setConnecting(true)}>Change</button>
          </p>
        </>
      )}
    </div>
  );
}
