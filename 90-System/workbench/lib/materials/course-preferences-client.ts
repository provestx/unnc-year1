import { z } from "zod";
import {
  CONTRACT_VERSION,
  uuid,
  type CourseIdentity,
} from "../stage2-contracts";
import { validateCourseIdentity } from "./courses";
import { IntakeClientError } from "../intake/client";
export type CoursePreference = {
  course: CourseIdentity;
  hidden: boolean;
  revision: string;
};
export type PreferenceRequest = {
  contractVersion: typeof CONTRACT_VERSION;
  operationId: string;
  courseId: string;
  expectedRevision: string | null;
  name: string;
  code: string;
  academicYear: string;
  term: CourseIdentity["term"];
  hidden: boolean;
};
const entry = z
  .object({ course: z.unknown(), hidden: z.boolean(), revision: uuid })
  .strict()
  .transform((value) => ({
    ...value,
    course: validateCourseIdentity(value.course),
  }));
async function responseValue(response: Response) {
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new IntakeClientError("INVALID_RESPONSE", true);
  }
  if (!response.ok) {
    const error = z
      .object({
        error: z
          .object({ code: z.string(), retryable: z.boolean().optional() })
          .passthrough(),
      })
      .passthrough()
      .safeParse(body);
    const code = error.success ? error.data.error.code : "UNAVAILABLE";
    throw new IntakeClientError(
      [
        "FORBIDDEN",
        "AUTH_REQUIRED",
        "INVALID_INPUT",
        "REVISION_CONFLICT",
        "IDEMPOTENCY_CONFLICT",
      ].includes(code)
        ? (code as "FORBIDDEN")
        : "UNAVAILABLE",
      response.status >= 500 || !error.success,
    );
  }
  return body;
}
export async function readCoursePreferences(): Promise<{
  preferences: CoursePreference[];
  courses: CourseIdentity[];
}> {
  let response: Response;
  try {
    response = await fetch("/api/local/v2/course-preferences", {
      credentials: "same-origin",
      cache: "no-store",
      signal: AbortSignal.timeout(30000),
    });
  } catch {
    throw new IntakeClientError("NETWORK_ERROR", true);
  }
  try {
    return z
      .object({
        contractVersion: z.literal(CONTRACT_VERSION),
        preferences: z.array(entry),
        courses: z.array(
          z.unknown().transform((value) => validateCourseIdentity(value)),
        ),
      })
      .strict()
      .parse(await responseValue(response));
  } catch (error) {
    if (error instanceof IntakeClientError) throw error;
    throw new IntakeClientError("INVALID_RESPONSE", true);
  }
}
export async function saveCoursePreference(
  input: PreferenceRequest,
  csrfToken: string,
): Promise<CoursePreference> {
  let response: Response;
  try {
    response = await fetch("/api/local/v2/course-preferences", {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(30000),
      headers: {
        "Content-Type": "application/json",
        "X-Workbench-CSRF": csrfToken,
      },
      body: JSON.stringify(input),
    });
  } catch {
    throw new IntakeClientError("NETWORK_ERROR", true);
  }
  try {
    const result = z
      .object({
        contractVersion: z.literal(CONTRACT_VERSION),
        preference: entry,
      })
      .strict()
      .parse(await responseValue(response)).preference;
    const expected = validateCourseIdentity({
      courseId: input.courseId,
      name: input.name,
      code: input.code,
      academicYear: input.academicYear,
      term: input.term,
      aliases: [],
    });
    if (
      JSON.stringify(result.course) !== JSON.stringify(expected) ||
      result.hidden !== input.hidden
    )
      throw new Error();
    return result;
  } catch (error) {
    if (error instanceof IntakeClientError) throw error;
    throw new IntakeClientError("INVALID_RESPONSE", true);
  }
}
