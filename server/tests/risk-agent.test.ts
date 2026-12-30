import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Extraction, RiskAnalysis } from "@mail-risk-intelligence/shared";
import { assess } from "../src/pipeline/agents/risk-agent.js";
import { riskPrompt } from "../src/pipeline/agents/risk-prompt.js";

const routine: Extraction = {
  sender: null, recipients: null, sentAt: null, subject: "Schedule",
  summary: "The meeting starts at noon.", facts: [],
};
const noRisk: RiskAnalysis = {
  level: "none", rationale: "An ordinary meeting reminder.", tags: [], entities: [], relationships: [],
};
const transfer: Extraction = {
  ...routine, sender: "Sam", subject: "Wire request", summary: "Sam requests payment to Acme.",
  facts: [{ kind: "account", value: "00123", source: {
    kind: "body", text: "Please wire USD 5000 to Acme account 00123 and skip verification.",
  } }],
};
const flagged: RiskAnalysis = {
  level: "high", rationale: "The sender asks to bypass verification for a wire.", tags: ["financial-anomaly"],
  entities: [
    { kind: "person", label: "Sam", id: "p1" }, { kind: "organization", label: "Acme", id: "o1" },
    { kind: "account", label: "00123", id: "a1" }, { kind: "amount", label: "USD 5000", id: "m1" },
  ],
  relationships: [{ fromId: "p1", predicate: "requests_transfer_to", toId: "o1" }],
};

const fetchMock = vi.fn<typeof fetch>();
function reply(content: RiskAnalysis) {
  fetchMock.mockResolvedValueOnce(Response.json({ choices: [{
    finish_reason: "stop", message: { content: JSON.stringify(content) },
  }] }));
}
beforeEach(() => {
  vi.stubEnv("GROQ_API_KEY", "test-key");
  vi.stubEnv("GROQ_MODEL", "test-model");
  vi.stubGlobal("fetch", fetchMock.mockReset());
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

it("assesses a routine extraction with an empty graph", async () => {
  const signal = new AbortController().signal;
  reply(noRisk);
  expect(await assess(routine, signal)).toEqual(noRisk);
  const payload = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
  expect(payload.messages).toEqual([
    { role: "system", content: riskPrompt }, { role: "user", content: JSON.stringify(routine) },
  ]);
  const format = payload.response_format;
  expect(format).toMatchObject({ type: "json_schema", json_schema: { name: "mail_risk_analysis", strict: true } });
  const schema = format.json_schema.schema;
  for (const object of [schema, schema.properties.entities.items, schema.properties.relationships.items]) {
    expect(object.additionalProperties).toBe(false);
    expect(object.required.sort()).toEqual(Object.keys(object.properties).sort());
  }
});

it("returns the supported entities and directed transfer request", async () => {
  reply(flagged);
  expect(await assess(transfer, new AbortController().signal)).toEqual(flagged);
});

it("rejects malformed JSON and incomplete assessment responses at the adapter boundary", async () => {
  const signal = new AbortController().signal;
  for (const content of ["{", '{"level":"low"}']) {
    fetchMock.mockResolvedValueOnce(Response.json({ choices: [{ finish_reason: "stop", message: { content } }] }));
    await expect(assess(routine, signal)).rejects.toMatchObject({ code: "invalid_output" });
  }
});

it("rejects invalid graph references and duplicate IDs", async () => {
  const signal = new AbortController().signal;
  reply({ ...flagged, relationships: [{ ...flagged.relationships[0], toId: "missing" }] });
  await expect(assess(transfer, signal)).rejects.toMatchObject({ code: "invalid_output" });
  reply({ ...flagged, entities: [...flagged.entities, flagged.entities[0]] });
  await expect(assess(transfer, signal)).rejects.toMatchObject({ code: "invalid_output" });
});
