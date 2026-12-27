import type { TrustedPrincipal } from "../../lib/stage2-contracts";
import type { AccessIdentityPort } from "../access/identity";
import type { DailyUsageRemaining } from "../intake/daily-usage";
import type {
  Answer,
  LearningRepository,
  LearningCommitGuard,
  VerifiedSource,
  ValidatedGrade,
  GuidedContext,
  LearningSession,
} from "../../lib/learning/domain";

export type LearningIdentityPort = Pick<AccessIdentityPort, "revalidate">;
export type LearningModelRequest = {
  actor: TrustedPrincipal;
  sessionId: string;
  operationId: string;
  attemptId: string;
  requestHash: string;
  source: VerifiedSource;
  answers: readonly Answer[];
  guided?: GuidedContext & { priorAnswers?: string[] };
  understanding?: import("../../lib/learning/understanding").UnderstandingContext;
};
export interface LearningModelPort {
  readonly enabled: boolean;
  grade(
    request: LearningModelRequest,
    signal?: AbortSignal,
    authorizeExecution?: (signal?: AbortSignal) => Promise<void>,
    options?: { recoveryOnly: boolean },
  ): Promise<ValidatedGrade>;
  recover?(
    request: LearningModelRequest,
    signal: AbortSignal,
    authorizeExecution: (signal?: AbortSignal) => Promise<void>,
  ): Promise<ValidatedGrade>;
}
export type LearningBudgetRequest = {
  actor: TrustedPrincipal;
  purpose: "private_learning_grade";
  resource: { kind: "learning_session"; id: string };
  operationId: string;
  attemptId: string;
  requestHash: string;
  sourceFingerprint: string;
  contextCharacters: number;
  maxOutputTokens: number;
  stage: "acceptance" | "normal";
};
// Bridge to the ONE platform pool. Reservation does not authorize data egress.
// Coordinator supplies durable unknown/settlement semantics and trusted pricing.
export interface LearningModelBudgetPort {
  reserve(request: LearningBudgetRequest): Promise<{ reservationId: string }>;
  // The unified pool rechecks the ACTUAL send day, policy/pricing revision and
  // reservation deadline. A prior reservation is not a perpetual send permit.
  authorizeSend(
    reservationId: string,
    request: LearningBudgetRequest,
  ): Promise<void>;
  settle(
    reservationId: string,
    outcome: {
      state: "not_sent" | "reported" | "unknown";
      usage?: { inputTokens: number; outputTokens: number };
    },
  ): Promise<void>;
}
export interface LearningGradeValidatorPort {
  validate(
    value: unknown,
    request: LearningModelRequest,
  ): Promise<ValidatedGrade>;
}
export interface LearningEgressPort {
  // Explicit current permission for this exact private answer/context payload.
  authorize(request: LearningModelRequest, signal?: AbortSignal): Promise<void>;
}
export type LearningDependencies = {
  identity: LearningIdentityPort;
  repository: LearningRepository & {
    followupCandidates?(
      ownerId: string,
      basis?: { sessionId: string; answerId: string },
      materialVersionId?: string,
      cursor?: import("../../lib/learning/domain").FollowupCursor,
      sourceSessionId?: string,
    ): Promise<
      readonly {
        session: LearningSession;
        answerId: string;
      }[]
    >;
  };
  commitGuard: LearningCommitGuard;
  reviewMaterialLibrary?: (
    principal: TrustedPrincipal,
  ) => Promise<readonly import("../../lib/materials/display").OwnedMaterial[]>;
  reviewTasks?: (principal: TrustedPrincipal) => Promise<{
    state: import("../site-tasks").SiteState;
    payload: string | null;
  }>;
  materials: Pick<
    import("../../lib/stage2-contracts").MaterialPort,
    | "availability"
    | "initialQuestions"
    | "learningSourceRevision"
    | "learningSourceSnapshot"
    | "learningSourceMetadata"
  >;
  model?: LearningModelPort;
  remaining?: (ownerId: string) => Promise<DailyUsageRemaining>;
  now?: () => Date;
};
