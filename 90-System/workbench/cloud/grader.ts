// The environment shape is still shared by the current Worker assembly.
// Revision-note grading and its mutation workflow have been retired.
export type GraderEnv = {
  GRADER_API_KEY?: string;
  GRADER_BASE_URL?: string;
  GRADER_MODEL?: string;
  GRADER_REASONING?: string;
};
// Synthetic dependency injection remains available to isolated test adapters.
export { bindSyntheticModelCompletion } from "./model-egress";
