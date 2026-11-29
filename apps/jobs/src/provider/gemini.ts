import { createHash } from "node:crypto";
import { Type, type Models } from "@google/genai";
import { Id, type Finding, type InspectionPlan } from "@inspectai/contracts";
import type { S3Storage } from "@inspectai/storage";
import type { AnalysisInput, ConditionAnalysisProvider, ProviderAnalysisOutput } from "./port.js";

type FindingCategory = Finding["category"];
type Severity = Finding["severity"];

/**
 * Real vision-model provider (Phase 2 — ARCHITECTURE.md §8 names this as the
 * eventual replacement for StubConditionAnalysisProvider; same port, same
 * contract, nothing else in the pipeline changes).
 *
 * The model only ever reports what it observes in the photos it is given;
 * score aggregation stays deterministic code so the number on screen is never
 * something the model invented (evidence comes before conclusions).
 */

/** Minimal slice of the GoogleGenAI client this provider actually calls — keeps tests free of the real SDK. */
export interface GenerativeAnalysisClient {
  models: Pick<Models, "generateContent">;
}

const CATEGORY_VALUES = [
  "WALL_DAMAGE", "FLOOR_DAMAGE", "WINDOW_ISSUE", "DOOR_ISSUE",
  "WATER_DAMAGE", "MOULD", "ELECTRICAL_ISSUE", "CEILING_DAMAGE",
  "KITCHEN_FIXTURE_ISSUE", "BATHROOM_FIXTURE_ISSUE", "CLEANLINESS",
  "GENERAL_WEAR", "OTHER",
] as const;

const SEVERITY_VALUES = ["LOW", "MEDIUM", "HIGH"] as const;

const RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    findings: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          evidenceId: { type: Type.STRING, description: "Must exactly match one of the evidenceId values given in the prompt." },
          category: { type: Type.STRING, enum: [...CATEGORY_VALUES] },
          severity: { type: Type.STRING, enum: [...SEVERITY_VALUES] },
          confidence: { type: Type.NUMBER, description: "0 to 1." },
          observation: { type: Type.STRING },
        },
        required: ["evidenceId", "category", "severity", "confidence", "observation"],
      },
    },
  },
  required: ["findings"],
};

interface RawFinding {
  evidenceId: string;
  category: string;
  severity: string;
  confidence: number;
  observation: string;
}

/** Severity weights for deterministic condition-score aggregation (not model-derived). */
const SEVERITY_WEIGHT: Record<(typeof SEVERITY_VALUES)[number], number> = { LOW: 3, MEDIUM: 8, HIGH: 18 };

export class GeminiConditionAnalysisProvider implements ConditionAnalysisProvider {
  readonly name = "google-gemini";

  constructor(
    private readonly client: GenerativeAnalysisClient,
    private readonly storage: S3Storage,
    private readonly evidenceBucket: string,
    private readonly model: string = process.env.GEMINI_MODEL ?? "gemini-2.5-flash",
  ) {}

  async analyze(input: AnalysisInput): Promise<ProviderAnalysisOutput> {
    const ordered = [...input.evidence].sort((a, b) =>
      a.capturedAt === b.capturedAt ? a.id.localeCompare(b.id) : a.capturedAt.localeCompare(b.capturedAt),
    );

    const findings = ordered.length === 0 ? [] : await this.findingsFor(ordered, input.plan);
    const { overall, byRoom } = scoreFrom(findings, input.plan);

    const inputSetSha256 = createHash("sha256")
      .update(ordered.map((e) => `${e.id}:${e.contentSha256}`).join("|"))
      .digest("hex");

    return {
      findings,
      comparisons: [],
      recommendations: [],
      conditionScore: { overall, byRoom, advisory: true },
      summary:
        findings.length === 0
          ? "AI analysis: no issues detected in the submitted evidence."
          : `AI analysis: ${findings.length} observation(s) recorded. All findings are advisory and require landlord review.`,
      provenance: {
        provider: this.name,
        model: this.model,
        inputSetSha256,
        completedAt: new Date().toISOString(),
      },
    };
  }

  private async findingsFor(ordered: AnalysisInput["evidence"], plan: InspectionPlan): Promise<Finding[]> {
    // One request, every photo inlined — keeps this inside the pipeline's
    // ANALYSIS_TIMEOUT_MS budget instead of one round-trip per photo.
    const imageParts = await Promise.all(
      ordered.map(async (e) => {
        const bytes = await this.storage.getObjectBuffer(this.evidenceBucket, e.storageKey);
        return { inlineData: { mimeType: "image/jpeg", data: bytes.toString("base64") } };
      }),
    );

    const checkpointLines = ordered.map(
      (e) => `- evidenceId "${e.id}" (checkpoint "${e.checkpointId}"): ${promptFor(plan, e.checkpointId)}`,
    );
    const prompt = [
      "You are inspecting move-in/move-out photos for a rental property.",
      "For each photo below, report only what is visibly wrong: damage, wear, or cleanliness issues.",
      "If a photo shows no issue, omit it from the findings array entirely — never invent a finding to fill a slot.",
      "Reference each finding by its evidenceId, exactly as given below:",
      ...checkpointLines,
    ].join("\n");

    const response = await this.client.models.generateContent({
      model: this.model,
      contents: [{ role: "user", parts: [{ text: prompt }, ...imageParts] }],
      config: { responseMimeType: "application/json", responseSchema: RESPONSE_SCHEMA },
    });

    const raw = parseFindings(response.text);
    const byId = new Map(ordered.map((e) => [e.id, e]));

    return raw
      .filter((f): f is RawFinding & { evidenceId: string } => byId.has(f.evidenceId))
      .filter((f) => (CATEGORY_VALUES as readonly string[]).includes(f.category) && (SEVERITY_VALUES as readonly string[]).includes(f.severity))
      .map((f, i) => {
        const evidence = byId.get(f.evidenceId)!;
        return {
          id: Id.parse(`gemini-finding-${i + 1}`),
          checkpointId: Id.parse(evidence.checkpointId),
          category: f.category as FindingCategory,
          severity: f.severity as Severity,
          confidence: Math.max(0, Math.min(1, f.confidence)),
          observation: f.observation,
          evidenceIds: [Id.parse(evidence.id)],
          advisory: true as const,
        };
      });
  }
}

function parseFindings(text: string | undefined): RawFinding[] {
  if (!text) return [];
  try {
    const parsed = JSON.parse(text) as { findings?: unknown };
    return Array.isArray(parsed.findings) ? (parsed.findings as RawFinding[]) : [];
  } catch {
    // Malformed model output degrades to "no findings" here, not a thrown error —
    // the pipeline's own contract validation is the real backstop (ARCHITECTURE.md §8).
    return [];
  }
}

function promptFor(plan: InspectionPlan, checkpointId: string): string {
  for (const room of plan.rooms) {
    const cp = room.checkpoints.find((c) => c.id === checkpointId);
    if (cp) return cp.prompt;
  }
  return checkpointId;
}

function scoreFrom(findings: Finding[], plan: InspectionPlan): { overall: number; byRoom: Array<{ roomLabel: string; score: number }> } {
  const weight = (f: Finding) => SEVERITY_WEIGHT[f.severity];
  const byRoom = plan.rooms.map((room) => {
    const penalty = findings.filter((f) => room.checkpoints.some((cp) => cp.id === f.checkpointId)).reduce((sum, f) => sum + weight(f), 0);
    return { roomLabel: room.label, score: Math.max(0, 100 - penalty) };
  });
  const overall = Math.max(0, 100 - findings.reduce((sum, f) => sum + weight(f), 0));
  return { overall, byRoom };
}
