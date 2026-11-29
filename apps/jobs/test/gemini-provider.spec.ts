import { describe, expect, it, vi } from "vitest";
import { defaultMoveOutPlan } from "@inspectai/domain";
import { GeminiConditionAnalysisProvider, type GenerativeAnalysisClient } from "../src/provider/gemini.js";
import type { AnalysisInput } from "../src/provider/port.js";

const PLAN = defaultMoveOutPlan();
const ALL_CHECKPOINTS = PLAN.rooms.flatMap((r) => r.checkpoints);
const CP1 = ALL_CHECKPOINTS[0]!.id;
const CP2 = ALL_CHECKPOINTS[1]!.id;

function fakeStorage(bytesByKey: Record<string, string> = {}) {
  return {
    getObjectBuffer: vi.fn(async (_bucket: string, key: string) => Buffer.from(bytesByKey[key] ?? "fake-jpeg-bytes")),
  } as unknown as import("@inspectai/storage").S3Storage;
}

function fakeClient(responseText: string): GenerativeAnalysisClient {
  return {
    models: {
      generateContent: vi.fn(async () => ({ text: responseText })) as unknown as GenerativeAnalysisClient["models"]["generateContent"],
    },
  };
}

function baseInput(): AnalysisInput {
  return {
    inspectionId: "insp-1",
    plan: PLAN,
    evidence: [
      { id: "ev-1", checkpointId: CP1, kind: "PHOTO", contentSha256: "a".repeat(64), capturedAt: "2026-09-12T10:00:00.000Z", storageKey: "org/x/ev-1.jpg" },
      { id: "ev-2", checkpointId: CP2, kind: "PHOTO", contentSha256: "b".repeat(64), capturedAt: "2026-09-12T10:01:00.000Z", storageKey: "org/x/ev-2.jpg" },
    ],
  };
}

describe("GeminiConditionAnalysisProvider", () => {
  it("maps model output into schema-valid, evidence-linked findings", async () => {
    const client = fakeClient(
      JSON.stringify({
        findings: [
          { evidenceId: "ev-1", category: "WALL_DAMAGE", severity: "MEDIUM", confidence: 0.81, observation: "Crack near the window." },
        ],
      }),
    );
    const provider = new GeminiConditionAnalysisProvider(client, fakeStorage(), "inspectai-evidence", "gemini-2.5-flash");

    const out = await provider.analyze(baseInput());

    expect(out.findings).toHaveLength(1);
    expect(out.findings[0]).toMatchObject({
      checkpointId: CP1,
      category: "WALL_DAMAGE",
      severity: "MEDIUM",
      confidence: 0.81,
      evidenceIds: ["ev-1"],
      advisory: true,
    });
    expect(out.provenance.provider).toBe("google-gemini");
    expect(out.provenance.model).toBe("gemini-2.5-flash");
    expect(out.provenance.inputSetSha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("fetches image bytes for every piece of evidence from the private bucket", async () => {
    const storage = fakeStorage();
    const client = fakeClient(JSON.stringify({ findings: [] }));
    const provider = new GeminiConditionAnalysisProvider(client, storage, "inspectai-evidence");

    await provider.analyze(baseInput());

    expect(storage.getObjectBuffer).toHaveBeenCalledWith("inspectai-evidence", "org/x/ev-1.jpg");
    expect(storage.getObjectBuffer).toHaveBeenCalledWith("inspectai-evidence", "org/x/ev-2.jpg");
  });

  it("never invents a finding for evidence the model didn't flag (no-issue photos stay silent)", async () => {
    const client = fakeClient(JSON.stringify({ findings: [] }));
    const provider = new GeminiConditionAnalysisProvider(client, fakeStorage(), "inspectai-evidence");

    const out = await provider.analyze(baseInput());

    expect(out.findings).toHaveLength(0);
    expect(out.summary).toContain("no issues detected");
  });

  it("drops a finding referencing an evidenceId the model hallucinated", async () => {
    const client = fakeClient(
      JSON.stringify({
        findings: [
          { evidenceId: "ev-1", category: "GENERAL_WEAR", severity: "LOW", confidence: 0.6, observation: "ok" },
          { evidenceId: "ev-does-not-exist", category: "GENERAL_WEAR", severity: "LOW", confidence: 0.6, observation: "ghost finding" },
        ],
      }),
    );
    const provider = new GeminiConditionAnalysisProvider(client, fakeStorage(), "inspectai-evidence");

    const out = await provider.analyze(baseInput());

    expect(out.findings).toHaveLength(1);
    expect(out.findings[0]!.evidenceIds).toEqual(["ev-1"]);
  });

  it("drops a finding with a category or severity outside the contract's enums", async () => {
    const client = fakeClient(
      JSON.stringify({
        findings: [
          { evidenceId: "ev-1", category: "NOT_A_REAL_CATEGORY", severity: "LOW", confidence: 0.6, observation: "bad category" },
          { evidenceId: "ev-2", category: "GENERAL_WEAR", severity: "CATASTROPHIC", confidence: 0.6, observation: "bad severity" },
        ],
      }),
    );
    const provider = new GeminiConditionAnalysisProvider(client, fakeStorage(), "inspectai-evidence");

    const out = await provider.analyze(baseInput());

    expect(out.findings).toHaveLength(0);
  });

  it("clamps an out-of-range confidence into [0, 1] instead of persisting it raw", async () => {
    const client = fakeClient(
      JSON.stringify({ findings: [{ evidenceId: "ev-1", category: "GENERAL_WEAR", severity: "LOW", confidence: 1.4, observation: "x" }] }),
    );
    const provider = new GeminiConditionAnalysisProvider(client, fakeStorage(), "inspectai-evidence");

    const out = await provider.analyze(baseInput());

    expect(out.findings[0]!.confidence).toBe(1);
  });

  it("degrades to an empty finding set when the model returns unparseable JSON (no thrown error)", async () => {
    const client = fakeClient("not json at all");
    const provider = new GeminiConditionAnalysisProvider(client, fakeStorage(), "inspectai-evidence");

    const out = await provider.analyze(baseInput());

    expect(out.findings).toHaveLength(0);
  });

  it("weights the condition score by severity, deterministically from findings — not from the model", async () => {
    const client = fakeClient(
      JSON.stringify({
        findings: [
          { evidenceId: "ev-1", category: "WATER_DAMAGE", severity: "HIGH", confidence: 0.9, observation: "x" },
          { evidenceId: "ev-2", category: "GENERAL_WEAR", severity: "LOW", confidence: 0.6, observation: "y" },
        ],
      }),
    );
    const provider = new GeminiConditionAnalysisProvider(client, fakeStorage(), "inspectai-evidence");

    const out = await provider.analyze(baseInput());

    // HIGH=18 + LOW=3 => 100-21=79 overall
    expect(out.conditionScore!.overall).toBe(79);
    expect(out.conditionScore!.advisory).toBe(true);
  });

  it("handles an inspection with no committed evidence without calling the model", async () => {
    const client = fakeClient(JSON.stringify({ findings: [] }));
    const provider = new GeminiConditionAnalysisProvider(client, fakeStorage(), "inspectai-evidence");

    const out = await provider.analyze({ inspectionId: "i", plan: PLAN, evidence: [] });

    expect(out.findings).toHaveLength(0);
    expect(client.models.generateContent).not.toHaveBeenCalled();
  });
});
