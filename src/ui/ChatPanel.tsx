const PLANNED_TOOLS = [
  ['edit_file', 'diff-edit scripts and configs'],
  ['edit_robot_model', 'schema-validated MJCF patches'],
  ['run_sim', 'deterministic seeded rollouts'],
  ['read_telemetry', 'query the recorded trace'],
  ['query_robot', 'introspect components and limits'],
];

export function ChatPanel() {
  return (
    <div className="panel chat">
      <div className="panel-header">Agent</div>
      <div className="panel-body chat-body">
        <p className="chat-intro">
          The engineering agent lands in Phase 2. It will drive this workspace through five tools,
          streaming every action and observation into the panels on the left:
        </p>
        <ul className="chat-tools">
          {PLANNED_TOOLS.map(([name, desc]) => (
            <li key={name}>
              <code>{name}</code>
              <span>{desc}</span>
            </li>
          ))}
        </ul>
        <p className="chat-note">
          Bring-your-own-key, browser-direct (Anthropic and Gemini), with checkpoints that snapshot
          code, robot model, and sim state together.
        </p>
      </div>
      <div className="chat-input">
        <input disabled placeholder="Describe the robot you want to build... (Phase 2)" />
      </div>
    </div>
  );
}
