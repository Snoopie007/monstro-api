import { z } from "zod";

/**
 * GMB automation jobs, all on one queue; workers run them.
 * Every automation runs for each Pro profile (`isGMBPro`: an active seat on the Pro plan) and none for free ones;
 * there's no switch. Jobs that call Google skip a profile until its owner picks their Google listing.
 * Posts: `post:sweep` (daily) queues `post:draft` for each Pro profile with no scheduled post (a new Pro profile, or
 * a chain that stopped). A draft writes the next post and queues its `post:publish`; publish posts it, then queues
 * the next draft. The sweep also queues one `gallery:next` per Pro profile with photos waiting for the profile's
 * Photos section, at a random time that day.
 * Review replies: `reply:day` (daily) queues one `reply:next` per Pro profile at a random time that day.
 * Reports (Pro): `scan:week` (Mondays) scans every keyword and queues one `aeo:ask` per profile, which asks the AI
 * engines live; `report:week` (Sundays) saves each profile's `gmb_reports` row. `report:first` (every minute) saves the
 * first report of any profile, free or Pro, once its first keyword scan finishes: it queues the profile's `aeo:ask`
 * and waits for those answers.
 */
export const GMB_QUEUE = "gmb";
export const GMB_DRAFT_JOB = "post:draft";
export const GMB_PUBLISH_JOB = "post:publish";
export const GMB_SWEEP_JOB = "post:sweep";
export const GMB_REPLY_DAY_JOB = "reply:day";
export const GMB_REPLY_JOB = "reply:next";
export const GMB_GALLERY_JOB = "gallery:next";
export const GMB_SCAN_WEEK_JOB = "scan:week";
export const GMB_REPORT_WEEK_JOB = "report:week";
export const GMB_REPORT_FIRST_JOB = "report:first";
export const GMB_AEO_ASK_JOB = "aeo:ask";

/** Default options of the gmb queue, in the API and the workers alike: 3 tries, a failed job kept a week. */
export const GMB_JOB_OPTIONS = {
    attempts: 3,
    backoff: { type: "exponential", delay: 60 * 1000 },
    removeOnComplete: true,
    removeOnFail: { age: 60 * 60 * 24 * 7 },
};

export const GMBDraftJobSchema = z.object({
    gmbId: z.string().trim().min(1),
}).strict();

export const GMBPublishJobSchema = z.object({
    postId: z.string().trim().min(1),
}).strict();

export const GMBReplyJobSchema = z.object({
    gmbId: z.string().trim().min(1),
}).strict();

export type GMBDraftJobData = z.infer<typeof GMBDraftJobSchema>;
export type GMBPublishJobData = z.infer<typeof GMBPublishJobSchema>;
export type GMBReplyJobData = z.infer<typeof GMBReplyJobSchema>;

export const GMBGalleryJobSchema = z.object({
    gmbId: z.string().trim().min(1),
}).strict();

export type GMBGalleryJobData = z.infer<typeof GMBGalleryJobSchema>;

/** Asks the AI engines about one profile (`gmb.id`) and saves their answers. */
export const GMBAeoAskJobSchema = z.object({
    gmbId: z.string().trim().min(1),
}).strict();

export type GMBAeoAskJobData = z.infer<typeof GMBAeoAskJobSchema>;

/**
 * One ask per profile per day (UTC), so a first report's ask and a Monday ask on the same day share a job. The date
 * is there because a failed job is kept a week.
 */
export function buildGMBAeoAskJob(gmbId: string, at = new Date()) {
    return {
        name: GMB_AEO_ASK_JOB,
        data: { gmbId } satisfies GMBAeoAskJobData,
        opts: { jobId: `gmb-aeo-ask-${gmbId}-${at.toISOString().slice(0, 10)}` },
    };
}

/**
 * A draft still waiting isn't queued twice in a day (UTC). The date is there because a failed draft
 * is kept a week: without it, that failure would block every later draft for the profile.
 */
export function gmbDraftJobId(gmbId: string, at = new Date()) {
    return `gmb-draft-${gmbId}-${at.toISOString().slice(0, 10)}`;
}

/** Every draft is queued with this, from the API and the workers alike. */
export function buildGMBDraftJob(gmbId: string) {
    return {
        name: GMB_DRAFT_JOB,
        data: { gmbId } satisfies GMBDraftJobData,
        opts: { jobId: gmbDraftJobId(gmbId) },
    };
}

export function gmbPublishJobId(postId: string) {
    return `gmb-publish-${postId}`;
}

/** One reply job per profile per local date (`yyyy-MM-dd`): at most one review reply a day. */
export function gmbReplyJobId(gmbId: string, localDate: string) {
    return `gmb-reply-${gmbId}-${localDate}`;
}

/** One gallery upload job per profile per local date (`yyyy-MM-dd`): at most one photo a day. */
export function gmbGalleryJobId(gmbId: string, localDate: string) {
    return `gmb-gallery-${gmbId}-${localDate}`;
}

/** One key per photo across every post photo source, from gmb_posts.photo_source + photo_ref. */
export function gmbPhotoKey(source: string, ref: string) {
    return `${source}:${ref}`;
}
