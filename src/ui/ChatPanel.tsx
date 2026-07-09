import { useEffect, useRef, useState } from 'react';
import { useAppStore } from '../store';
import type { ChatItem } from '../core/agent/agent';

function KeySetup() {
  const setApiKey = useAppStore((s) => s.setApiKey);
  const model = useAppStore((s) => s.model);
  const setModel = useAppStore((s) => s.setModel);
  const [draft, setDraft] = useState('');

  return (
    <div className="chat-body">
      <p className="chat-intro">
        The agent runs bring-your-own-key, browser-direct: your Anthropic API key is stored in this
        browser only (localStorage) and requests go straight to api.anthropic.com — no bionic
        server ever sees it.
      </p>
      <label className="chat-field">
        <span>Anthropic API key</span>
        <input
          type="password"
          value={draft}
          placeholder="sk-ant-..."
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && draft.trim()) setApiKey(draft.trim());
          }}
        />
      </label>
      <label className="chat-field">
        <span>Model</span>
        <input value={model} onChange={(e) => setModel(e.target.value)} />
      </label>
      <button className="btn primary chat-save" disabled={!draft.trim()} onClick={() => setApiKey(draft.trim())}>
        Save key
      </button>
    </div>
  );
}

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
        <div className={`msg msg-tool status-${item.status}`}>
          <span className="tool-status">
            {item.status === 'running' ? '·' : item.status === 'ok' ? '✓' : '✗'}
          </span>
          <code>{item.tool}</code>
          <span className="tool-summary">{item.summary}</span>
          {item.status === 'error' && item.detail && <span className="tool-error">{item.detail}</span>}
        </div>
      );
  }
}

export function ChatPanel() {
  const apiKey = useAppStore((s) => s.apiKey);
  const chat = useAppStore((s) => s.chat);
  const busy = useAppStore((s) => s.agentBusy);
  const checkpoints = useAppStore((s) => s.checkpoints);
  const sendChat = useAppStore((s) => s.sendChat);
  const stopAgent = useAppStore((s) => s.stopAgent);
  const restoreCheckpoint = useAppStore((s) => s.restoreCheckpoint);
  const setApiKey = useAppStore((s) => s.setApiKey);
  const [draft, setDraft] = useState('');
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [chat, busy]);

  const submit = () => {
    const text = draft.trim();
    if (!text || busy) return;
    setDraft('');
    void sendChat(text);
  };

  return (
    <div className="panel chat">
      <div className="panel-header chat-header">
        <span>Agent</span>
        {apiKey && (
          <button className="link-btn" onClick={() => setApiKey('')} title="Clear the stored API key">
            key settings
          </button>
        )}
      </div>

      {!apiKey ? (
        <KeySetup />
      ) : (
        <>
          <div className="chat-body chat-scroll">
            {chat.length === 0 && (
              <p className="chat-intro">
                Describe what the robot should do — the agent edits the scripts and the robot
                model, runs deterministic simulations, and reads telemetry to verify. Try:
                {' '}<em>&ldquo;make the arm wave twice as fast&rdquo;</em> or{' '}
                <em>&ldquo;add a wrist joint and point the arm straight up&rdquo;</em>.
              </p>
            )}
            {chat.map((item, i) => (
              <Item key={i} item={item} />
            ))}
            {busy && <div className="msg msg-system busy-indicator">working…</div>}
            <div ref={endRef} />
          </div>

          {checkpoints.length > 0 && (
            <div className="chat-checkpoints">
              <details>
                <summary>checkpoints ({checkpoints.length})</summary>
                <ul className="checkpoint-list">
                  {checkpoints.map((cp, i) => (
                    <li key={i}>
                      <button
                        className="link-btn"
                        disabled={busy}
                        onClick={() => void restoreCheckpoint(i)}
                        title={`Restore files and sim state (tick ${cp.tick}) to before this turn`}
                      >
                        restore
                      </button>
                      <span className="checkpoint-label">
                        {i === checkpoints.length - 1 ? `${cp.label} (last turn)` : cp.label}
                      </span>
                    </li>
                  ))}
                </ul>
              </details>
            </div>
          )}

          <div className="chat-input">
            <input
              value={draft}
              disabled={busy}
              placeholder={busy ? 'agent is working…' : 'Describe what the robot should do…'}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') submit();
              }}
            />
            {busy ? (
              <button className="btn" onClick={stopAgent}>
                Stop
              </button>
            ) : (
              <button className="btn primary" disabled={!draft.trim()} onClick={submit}>
                Send
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
