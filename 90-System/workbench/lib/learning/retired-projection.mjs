// Retired fields stay in historical storage. Strip only known learning DTOs.
const stripMetric = (value) => {
  if (!value || typeof value !== "object") return value;
  const { mastery, masteryBefore, streak, ...rest } = value;
  void mastery;
  void masteryBefore;
  void streak;
  return rest;
};
export function projectReview(review) {
  if (!review) return review;
  return {
    ...review,
    items:
      review.items?.map((item) => ({
        ...stripMetric(item),
        ...(item.cloudOriginal
          ? { cloudOriginal: stripMetric(item.cloudOriginal) }
          : {}),
      })) || [],
  };
}
export function projectSession(session) {
  if (!session) return session;
  return {
    ...session,
    ...(session.mode === "mastery" ? { mode: "recall" } : {}),
    ...(session.review ? { review: projectReview(session.review) } : {}),
  };
}
export function projectSnapshot(data) {
  return {
    ...data,
    courses: data.courses.map(stripMetric),
    questions: data.questions.map(stripMetric),
    sessions: (data.sessions || []).map(projectSession),
  };
}
