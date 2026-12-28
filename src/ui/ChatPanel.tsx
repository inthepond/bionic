import { useEffect, useRef, useState } from 'react';
import { useAppStore, type AgentMode } from '../store';
import { TOOL_LABELS, type ChatItem } from '../core/agent/agent';
import { GUIDE_LIMIT, guidePrompts } from '../core/agent/guide';
import { chatgptSignIn, chatgptSignOut } from '../core/agent/localHost';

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

const MODE_NAMES: Record<AgentMode, string> = {
  guide: 'built-in guide',
  claude: 'your Claude plan',
  chatgpt: 'your ChatGPT plan',
  key: 'your Anthropic API key',
};

const USAGE_URL = 'https://chatgpt.com/settings/usage';
const HELP_URL = 'https://github.com/inthepond/bionic#use-the-ai-plan-you-already-have';

function CopyLine({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="copy-line">
      <code>{text}</code>
      <button
        type="button" className="link-btn"
        onClick={() => {
          navigator.clipboard.writeText(text).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1600);
          }, () => {});
        }}
      >
        {copied ? 'Copied' : 'Copy'}
      </button>
    </div>
  );
}

/** Shown on a website, where a plan can't be reached: a browser page has nowhere safe to keep a sign-in. */
function RunItHere({ what }: { what: string }) {
  return (
    <div className="connect-more">
      <p>{what} needs Bionic running on your own computer. With Node installed, this starts it:</p>
      <CopyLine text="npx -y github:inthepond/bionic" />
      <a className="link-btn" href={HELP_URL} target="_blank" rel="noreferrer">Other ways</a>
    </div>
  );
}

function ChatGptPlan() {
  const local = useAppStore((s) => s.local);
  const models = useAppStore((s) => s.chatgptModels);
  const model = useAppStore((s) => s.chatgptModel);
  const { setChatgptModel } = useAppStore.getState();
  const [problem, setProblem] = useState('');
  const [waiting, setWaiting] = useState(false);
  if (!local) return <RunItHere what="Your ChatGPT plan" />;

  const signIn = (other: boolean) => {
    setProblem('');
    // Opened inside the click, or browsers block it; the address follows.
    const tab = window.open('about:blank', '_blank');
    chatgptSignIn(other).then(
      (url) => {
        if (tab) {
          tab.opener = null;
          tab.location.href = url;
        } else location.href = url;
        setWaiting(true);
      },
      (e: unknown) => {
        tab?.close();
        setProblem(e instanceof Error ? e.message : String(e));
      },
    );
  };

  if (local.chatgpt.signedIn && local.chatgpt.plan) {
    return (
      <div className="connect-more">
        <p>
          Signed in{local.chatgpt.email ? ` as ${local.chatgpt.email}` : ''}. Requests count towards your ChatGPT plan.
        </p>
        {models.length > 0 && (
          <label>
            <span>Model</span>
            <select value={model} onChange={(e) => setChatgptModel(e.target.value)}>
              {models.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
          </label>
        )}
        <p className="connect-links">
          <a className="link-btn" href={USAGE_URL} target="_blank" rel="noreferrer">Manage usage</a>
          <button type="button" className="link-btn" onClick={() => signIn(true)}>Use another account</button>
          <button
            type="button" className="link-btn"
            onClick={() => {
              chatgptSignOut().then((confirmed) => {
                if (!confirmed) setProblem('Signed out here, but ChatGPT did not confirm it. You can also remove Bionic in ChatGPT settings.');
              }, (e: unknown) => setProblem(String(e)));
            }}
          >
            Sign out
          </button>
        </p>
        {problem && <p className="problem">{problem}</p>}
      </div>
    );
  }
  return (
    <div className="connect-more">
      <button type="button" className="btn primary" onClick={() => signIn(false)}>Continue with ChatGPT</button>
      {local.chatgpt.signedIn && <p>You are signed in, but Bionic is not allowed to use your plan yet. Sign in again and allow it.</p>}
      {waiting && <p>Finish signing in on the ChatGPT tab. This page will notice.</p>}
      {problem && <p className="problem">{problem}</p>}
    </div>
  );
}

function ClaudePlan() {
  const local = useAppStore((s) => s.local);
  if (!local) return <RunItHere what="Your Claude plan" />;
  const quoted = /\s/.test(local.script) ? `"${local.script}"` : local.script;
  return (
    <div className="connect-more">
      {local.clients.length > 0 ? (
        <p className="connected"><span className="dot" aria-hidden="true" />{local.clients.join(' and ')} connected. Ask there, and watch this window.</p>
      ) : (
        <p>Anthropic keeps Claude plans to its own apps, so you ask in Claude and it works in this window. Set it up once:</p>
      )}
      <p><b>Claude Desktop</b> Open the file bionic.mcpb and press Install. <a className="link-btn" href={HELP_URL} target="_blank" rel="noreferrer">Where to get it</a></p>
      <p><b>Claude Code</b> Run this in a terminal:</p>
      <CopyLine text={`claude mcp add --scope user bionic -- node ${quoted} mcp`} />
      <p>Then ask Claude, for example: "Use Bionic to build me a small robot dog."</p>
    </div>
  );
}

function Connect({ onDone }: { onDone: () => void }) {
  const { agentMode, apiKey, model, claudeAvailable, local } = useAppStore();
  const { setAgentMode, setApiKey, setModel } = useAppStore.getState();
  const [draft, setDraft] = useState('');
  const [pick, setPick] = useState<AgentMode>(agentMode);
  const plan = Boolean(local?.chatgpt.plan);
  useEffect(() => {
    if (plan) setPick('chatgpt');
  }, [plan]);

  const choices: { id: AgentMode; name: string; what: string; ready: boolean }[] = [
    { id: 'guide', name: 'Built-in guide', what: 'Works straight away. Not an AI: it knows a short list of things and does them for real.', ready: true },
    { id: 'chatgpt', name: 'Your ChatGPT plan', what: 'Ask for anything, here. No API key.', ready: plan },
    { id: 'claude', name: 'Your Claude plan', what: claudeAvailable ? 'Ask for anything, here. No API key. Claude asks you first.' : 'Ask for anything in Claude, and watch it happen here. No API key.', ready: claudeAvailable },
    { id: 'key', name: 'An Anthropic API key', what: 'Ask for anything, here. Paid per use. The key stays in this browser and goes only to Anthropic.', ready: Boolean(apiKey) },
  ];

  return (
    <div className="connect">
      <h2>Who should answer?</h2>
      {choices.map((m) => (
        <div key={m.id} className="connect-choice">
          <label className="connect-mode">
            <input
              type="radio" name="agent-mode" checked={pick === m.id}
              onChange={() => {
                setPick(m.id);
                if (m.ready) setAgentMode(m.id);
              }}
            />
            <span>
              <b>{m.name}</b>
              {m.what}
            </span>
          </label>
          {pick === m.id && m.id === 'chatgpt' && <ChatGptPlan />}
          {pick === m.id && m.id === 'claude' && !claudeAvailable && <ClaudePlan />}
          {pick === m.id && m.id === 'key' && (
            <form
              className="connect-more"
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
                  <button type="button" className="link-btn" onClick={() => { setApiKey(''); setPick('guide'); }}>Remove it</button>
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
        </div>
      ))}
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
  const remote = useAppStore((s) => s.remote);
  const clients = useAppStore((s) => s.local?.clients);
  const last = chat[chat.length - 1];
  const stuck = mode === 'guide' && last?.kind === 'assistant' && last.text.startsWith(GUIDE_LIMIT);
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
            {!busy && stuck && (
              <button type="button" className="btn primary plan-btn" onClick={() => setConnecting(true)}>Use my ChatGPT or Claude plan</button>
            )}
            {!busy && !remote && (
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
            {remote ? `${remote} is working here.` : mode === 'chatgpt' ? 'Using ChatGPT plan.' : `Answered by: ${MODE_NAMES[mode]}.`}{' '}
            {mode === 'chatgpt' && !remote && <a className="link-btn" href={USAGE_URL} target="_blank" rel="noreferrer">Manage usage</a>}{' '}
            <button type="button" className="link-btn" disabled={busy} onClick={() => setConnecting(true)}>{mode === 'guide' && !clients?.length ? 'Use my AI plan' : 'Change'}</button>
          </p>
        </>
      )}
    </div>
  );
}
