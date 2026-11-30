import type { Transcript } from "./types"

/**
 * A deliberately narrow view of the OpenCode client. Using a structural type
 * here keeps the bundle free of `@opencode/client` imports (the GUI Vite preset
 * rejects app-owned modules that the host does not provide).
 */
export interface ModelRefLike {
  id: string
  providerID: string
}

/** Location is optional everywhere, matching the generated input types. */
export interface Where {
  location?: { directory?: string }
}

export interface TransferClient {
  location: {
    get(input: Where): Promise<{ project: { id: string } }>
  }
  agent: {
    list(input: Where): Promise<{
      data: Array<{ id: string; mode: string; model?: ModelRefLike }>
    }>
  }
  model: {
    default(input: Where): Promise<{
      data: { modelID: string; providerID: string } | null
    }>
  }
}

export interface TransferPayload {
  info: Record<string, unknown>
  messages: Array<Record<string, unknown>>
  location: { directory: string }
}

const ZERO_TOKENS = {
  input: 0,
  output: 0,
  reasoning: 0,
  cache: { read: 0, write: 0 },
}

/**
 * Pure JSON -> JSON transform. No model call, no summarisation, no network
 * request to an inference provider. This is the whole "join" operation.
 *
 * - `info.location.directory` is the original session's cwd, so OpenCode works
 *   on the same code.
 * - `info.agent` is the mode the user picked, and `info.model` is left out, so
 *   OpenCode's own configured model answers every later prompt.
 * - tool calls are folded into text parts instead of being reconstructed as
 *   OpenCode tool parts (the two formats are not equivalent).
 */
export async function buildTransfer(
  client: TransferClient,
  transcript: Transcript,
  opts: { title: string; source: string; agent: string },
): Promise<TransferPayload> {
  const directory = transcript.directory
  const where = { location: { directory } }

  const loc = await client.location.get(where)

  // A directory that has never been opened as a workspace, and the window right
  // after the desktop server restarts, can both answer with an empty agent list
  // or a null default model. Fall back to the server default, then to the agent
  // config, so imported history is not labelled "unknown" for every reply.
  let agents = await client.agent.list(where)
  if (!agents.data.length) agents = await client.agent.list({})

  let model = await client.model.default(where)
  if (!model.data) model = await client.model.default({})

  const agent =
    opts.agent ||
    agents.data.find((a) => a.mode === "primary")?.id ||
    agents.data[0]?.id ||
    "build"

  const agentModel = agents.data.find((a) => a.model)?.model
  const modelRef: ModelRefLike = model.data
    ? { id: model.data.modelID, providerID: model.data.providerID }
    : (agentModel ?? { id: "unknown", providerID: "unknown" })

  const stem = transcript.sessionId.replace(/[^a-zA-Z0-9]/g, "")

  const messages = transcript.turns.map((turn, index) => {
    const id = `msg_flex_${stem}_${index}`
    if (turn.role === "user") {
      return {
        id,
        type: "user",
        time: { created: turn.timestamp },
        text: turn.text,
      }
    }
    return {
      id,
      type: "assistant",
      time: { created: turn.timestamp, completed: turn.timestamp },
      agent,
      model: modelRef,
      content: [{ type: "text", text: turn.text }],
      finish: "stop",
    }
  })

  return {
    info: {
      // Set by the caller to a deterministic id so re-joining is idempotent.
      id: "",
      projectID: loc.project.id,
      agent: opts.agent,
      cost: 0,
      tokens: ZERO_TOKENS,
      time: { created: transcript.createdAt, updated: transcript.updatedAt },
      title: opts.title,
      location: { directory },
      metadata: {
        flexSource: opts.source,
        flexSourceId: transcript.sessionId,
      },
    },
    messages,
    location: { directory },
  }
}
