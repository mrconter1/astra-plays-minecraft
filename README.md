# astra-plays-minecraft

A harness that lets an LLM ("Astra", any vision + tool-calling model on OpenRouter)
play Minecraft on a single local server, turn by turn.

The core idea, borrowed from `claude-flies-a-plane`: **world time is decoupled from
thinking time**. The server sits under `/tick freeze` while Astra looks at a
screenshot and decides what to do; the harness then executes the action and calls
`/tick step N` to advance exactly N ticks. A 40-second model call costs zero
in-game seconds, so the agent is never punished for thinking.

Status: scaffolding. See the queue in-session for what is built.
