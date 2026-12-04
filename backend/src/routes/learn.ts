import { Router } from "express";
import { z } from "zod";
import { asyncHandler, requireAuth, AuthedRequest } from "../middleware/authMiddleware";
import { logger } from "../lib/logger";
import {
  completeLesson,
  completeReview,
  completeDailyChallenge,
  defaultStats,
  getCourses,
  getDailyChallenge,
  getDailyLesson,
  getLessonContent,
  getLessonSession,
  getQuests,
  getReviewSession,
  getStats,
  gradeItem,
  LearnError,
} from "../services/learning";

export const learnRouter = Router();

learnRouter.use(requireAuth);

// All courses with the user's progress + lock states.
learnRouter.get(
  "/courses",
  asyncHandler(async (req: AuthedRequest, res) => {
    const courses = await getCourses(req.userId!);
    res.json({ courses });
  })
);

// Learning stats: XP, streak, completion, daily goal.
learnRouter.get(
  "/stats",
  asyncHandler(async (req: AuthedRequest, res) => {
    try {
      res.json(await getStats(req.userId!));
    } catch (e) {
      if (e instanceof LearnError) return res.status(e.status).json({ error: e.message });
      // Read-only dashboard widget: degrade a transient DB failure to zeroed
      // stats (same shape) rather than 500 the dashboard.
      logger.error("learn/stats: degrading to default stats", { err: e, userId: req.userId });
      res.json(defaultStats());
    }
  })
);

// The recommended lesson for today (next uncompleted in order).
learnRouter.get(
  "/daily",
  asyncHandler(async (req: AuthedRequest, res) => {
    try {
      const lesson = await getDailyLesson(req.userId!);
      res.json({ lesson });
    } catch (e) {
      if (e instanceof LearnError) return res.status(e.status).json({ error: e.message });
      // Read-only dashboard widget: degrade a transient DB failure to "no
      // daily lesson" (same shape) rather than 500 the dashboard.
      logger.error("learn/daily: degrading to no daily lesson", { err: e, userId: req.userId });
      res.json({ lesson: null });
    }
  })
);

// Money Quests with per-user progress.
learnRouter.get(
  "/quests",
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json({ quests: await getQuests(req.userId!) });
  })
);

// Today's daily money challenge + this user's completion state for today.
learnRouter.get(
  "/daily-challenge",
  asyncHandler(async (req: AuthedRequest, res) => {
    res.json(await getDailyChallenge(req.userId!));
  })
);

// Submit an answer to today's challenge (idempotent per day; XP only on a
// correct first pick).
const dailyChallengeSchema = z.object({ choice: z.number().int().min(0).max(10) });
learnRouter.post(
  "/daily-challenge/complete",
  asyncHandler(async (req: AuthedRequest, res) => {
    const parsed = dailyChallengeSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });
    res.json(await completeDailyChallenge(req.userId!, parsed.data.choice));
  })
);

// Grade a single item's answer authoritatively (used for live feedback and the
// mistake recycler, so correct answers for interactive types never ship to the
// client up front).
const gradeSchema = z.object({
  itemId: z.string().min(1).max(64),
  answer: z.union([
    z.object({ kind: z.literal("choice"), index: z.number().int() }),
    z.object({ kind: z.literal("allocation"), weights: z.record(z.number()) }),
  ]),
});
learnRouter.post(
  "/grade",
  asyncHandler(async (req: AuthedRequest, res) => {
    const parsed = gradeSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });
    try {
      res.json(gradeItem(parsed.data.itemId, parsed.data.answer));
    } catch (e) {
      if (e instanceof LearnError) return res.status(e.status).json({ error: e.message });
      throw e;
    }
  })
);

// Full lesson content (slides + quiz). Enforces sequential unlock.
learnRouter.get(
  "/lesson/:lessonId",
  asyncHandler(async (req: AuthedRequest, res) => {
    try {
      const content = await getLessonContent(req.userId!, req.params.lessonId);
      res.json(content);
    } catch (e) {
      if (e instanceof LearnError) return res.status(e.status).json({ error: e.message });
      throw e;
    }
  })
);

// Interleaved spaced-repetition session for a lesson (the quiz item stack).
learnRouter.get(
  "/lesson/:lessonId/session",
  asyncHandler(async (req: AuthedRequest, res) => {
    try {
      const session = await getLessonSession(req.userId!, req.params.lessonId);
      res.json(session);
    } catch (e) {
      if (e instanceof LearnError) return res.status(e.status).json({ error: e.message });
      throw e;
    }
  })
);

// A curriculum-wide review session of the user's most overdue items.
learnRouter.get(
  "/review/session",
  asyncHandler(async (req: AuthedRequest, res) => {
    try {
      const session = await getReviewSession(req.userId!);
      res.json(session);
    } catch (e) {
      if (e instanceof LearnError) return res.status(e.status).json({ error: e.message });
      throw e;
    }
  })
);

// Submit a completed review session (records spaced-repetition memory + streak).
const reviewCompleteSchema = z.object({
  responses: z
    .array(
      z.object({
        itemId: z.string().min(1).max(64),
        firstTry: z.boolean(),
      })
    )
    .min(1)
    .max(60),
});

learnRouter.post(
  "/review/complete",
  asyncHandler(async (req: AuthedRequest, res) => {
    const parsed = reviewCompleteSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });
    try {
      const result = await completeReview({
        userId: req.userId!,
        responses: parsed.data.responses,
      });
      res.json(result);
    } catch (e) {
      if (e instanceof LearnError) return res.status(e.status).json({ error: e.message });
      throw e;
    }
  })
);

// Submit a completed session and complete the lesson. The client sends one
// entry per item with whether it was correct on the FIRST try (before the
// mistake recycler requeued it), plus the total active answering time.
const completeSchema = z.object({
  responses: z
    .array(
      z.object({
        itemId: z.string().min(1).max(64),
        firstTry: z.boolean(),
      })
    )
    .min(1)
    .max(60),
  durationSeconds: z.number().int().min(0).max(60 * 60).optional(),
});

learnRouter.post(
  "/lesson/:lessonId/complete",
  asyncHandler(async (req: AuthedRequest, res) => {
    const parsed = completeSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });
    try {
      const result = await completeLesson({
        userId: req.userId!,
        lessonId: req.params.lessonId,
        responses: parsed.data.responses,
        durationSeconds: parsed.data.durationSeconds,
      });
      res.json(result);
    } catch (e) {
      if (e instanceof LearnError) return res.status(e.status).json({ error: e.message });
      throw e;
    }
  })
);
