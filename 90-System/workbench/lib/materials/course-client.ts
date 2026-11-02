import { z } from "zod";
import { CONTRACT_VERSION, type CourseIdentity } from "../stage2-contracts";
import {
  courseCreationSchema,
  validateCourseIdentity,
  type CourseCreation,
} from "./courses";
import { IntakeClientError } from "../intake/client";

export async function createCourse(
  input: CourseCreation,
  csrfToken: string,
  fetcher = fetch,
): Promise<CourseIdentity> {
  const parsed = courseCreationSchema.safeParse(input);
  if (!parsed.success) throw new IntakeClientError("INVALID_INPUT");
  let response: Response;
  try {
    response = await fetcher("/api/local/v2/courses", {
      method: "POST",
      credentials: "same-origin",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(30000),
      headers: {
        "Content-Type": "application/json",
        "X-Workbench-CSRF": csrfToken,
      },
      body: JSON.stringify(parsed.data),
    });
  } catch {
    throw new IntakeClientError("NETWORK_ERROR", true);
  }
  let value;
  try {
    value = await response.json();
  } catch {
    throw new IntakeClientError("INVALID_RESPONSE", true);
  }
  if (!response.ok)
    throw new IntakeClientError(
      z
        .object({
          error: z.object({
            code: z.enum([
              "AUTH_REQUIRED",
              "FORBIDDEN",
              "INVALID_INPUT",
              "IDEMPOTENCY_CONFLICT",
              "UNAVAILABLE",
            ]),
          }),
        })
        .safeParse(value).data?.error.code ?? "UNAVAILABLE",
      response.status >= 500,
    );
  const parsedResponse = z
    .object({
      contractVersion: z.literal(CONTRACT_VERSION),
      course: z.unknown(),
    })
    .strict()
    .safeParse(value);
  if (!parsedResponse.success)
    throw new IntakeClientError("INVALID_RESPONSE", true);
  try {
    const course = validateCourseIdentity(parsedResponse.data.course);
    if (
      course.name !==
        parsed.data.name.normalize("NFC").trim().replace(/\s+/gu, " ") ||
      course.code !== (parsed.data.code ?? "").toUpperCase() ||
      course.academicYear !== input.academicYear ||
      course.term !== input.term
    )
      throw new Error();
    return course;
  } catch {
    throw new IntakeClientError("INVALID_RESPONSE", true);
  }
}
