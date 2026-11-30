import { Elysia } from "elysia";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db/db";
import { gmbQueue } from "@/queues";
import { buildGMBDraftJob } from "@/subtrees/bullmq";
import { gmb, gmbPostPhotos, gmbPosts, gmbSettings, integrations } from "@/subtrees/schemas";
import { AddonStatus, type GMBPost } from "@/subtrees/types";
import { loadPostContext, writeGMBPost } from "@/subtrees/utils/server/gmbPostWriter";

const ToggleSchema = z.object({ enabled: z.boolean() }).strict();

/** `photoId`: write for this library photo instead of the post's own. */
const PostRewriteSchema = z.object({ photoId: z.string().trim().min(1).optional() }).strict();

const NOT_SCHEDULED = { error: "This post is no longer scheduled", code: "POST_NOT_SCHEDULED" };
const PHOTO_NOT_FOUND = { error: "Photo not found" };

/**
 * Why a Pro automation can't be turned on, or null when it can.
 * Workers repeat this check on every run (`loadGMBAutomation` in mworkers src/jobs/gmb/automation.ts).
 */
async function automationBlocker(gmbRow: { locationId: string; locationAddon: { status: AddonStatus } | null }) {
    if (gmbRow.locationAddon?.status !== AddonStatus.ACTIVE) {
        return { status: 403, body: { error: "This is part of GMB Pro", code: "PRO_REQUIRED" } } as const;
    }

    const integration = await db.query.integrations.findFirst({
        where: and(eq(integrations.locationId, gmbRow.locationId), eq(integrations.service, "gmb")),
        columns: { id: true },
    });
    if (!integration) {
        return { status: 400, body: { error: "Reconnect Google Business Profile first", code: "GMB_NOT_CONNECTED" } } as const;
    }

    return null;
}

/** A library photo in gmb_posts' column shape, so a post can take it as is. */
async function libraryPhoto(gmbId: string, photoId: string): Promise<Pick<GMBPost, "photoUrl" | "photoSource" | "photoRef"> | undefined> {
    const photo = await db.query.gmbPostPhotos.findFirst({
        where: and(eq(gmbPostPhotos.id, photoId), eq(gmbPostPhotos.gmbId, gmbId)),
        columns: { id: true, url: true },
    });

    return photo && { photoUrl: photo.url, photoSource: "upload", photoRef: photo.id };
}

/**
 * Saves one automation switch. A profile has no gmb_settings row until a switch is first used.
 * `writer` is the db, or the transaction the save runs in.
 */
function saveSwitch(writer: Pick<typeof db, "insert">, gmbId: string, values: { autoPost: boolean } | { autoReply: boolean }) {
    return writer.insert(gmbSettings)
        .values({ gmbId, ...values })
        .onConflictDoUpdate({ target: gmbSettings.gmbId, set: { ...values, updated: new Date() } });
}

/**
 * GMB automations for the vendor portal (Pro). Workers (src/jobs/gmb) do the work:
 * one AI post a day, and one AI reply a day to a 3–5 star review.
 * The vendor app edits posts and the photo library itself; these routes need the queue or the AI writer.
 */
export const xGmb = new Elysia({ prefix: "/gmb" })
    .resolve(async ({ params, status }) => {
        // SAFETY: x/root.ts mounts this under /loc/:lid.
        const { lid } = params as { lid: string };
        const gmbRow = await db.query.gmb.findFirst({
            where: eq(gmb.locationId, lid),
            columns: { id: true, locationId: true, profile: true },
            with: { locationAddon: { columns: { status: true } } },
        });
        if (!gmbRow) return status(404, { error: "Connect a Google Business Profile first", code: "GMB_NOT_FOUND" });

        return { lid, gmbRow };
    })

    // ---- Automation switches ----

    // On: queues the first draft. Off: cancels the scheduled post.
    .put("/auto-post", async ({ body, gmbRow, status }) => {
        const parsed = ToggleSchema.safeParse(body);
        if (!parsed.success) return status(400, { error: "Invalid request" });

        if (!parsed.data.enabled) {
            await db.transaction(async (tx) => {
                await saveSwitch(tx, gmbRow.id, { autoPost: false });
                // The publish job re-reads the row, so a canceled post is never sent.
                await tx.update(gmbPosts)
                    .set({ status: "canceled", error: "Auto-post was turned off", updated: new Date() })
                    .where(and(eq(gmbPosts.gmbId, gmbRow.id), eq(gmbPosts.status, "scheduled")));
            });

            return { autoPost: false };
        }

        const blocked = await automationBlocker(gmbRow);
        if (blocked) return status(blocked.status, blocked.body);

        await saveSwitch(db, gmbRow.id, { autoPost: true });
        const job = buildGMBDraftJob(gmbRow.id);
        await gmbQueue.add(job.name, job.data, job.opts);

        return { autoPost: true };
    })
    // The workers' daily run (06:00 UTC) picks the profile up, so the first reply goes out the next day.
    .put("/auto-reply", async ({ body, gmbRow, status }) => {
        const parsed = ToggleSchema.safeParse(body);
        if (!parsed.success) return status(400, { error: "Invalid request" });

        if (parsed.data.enabled) {
            const blocked = await automationBlocker(gmbRow);
            if (blocked) return status(blocked.status, blocked.body);
        }

        await saveSwitch(db, gmbRow.id, { autoReply: parsed.data.enabled });

        return { autoReply: parsed.data.enabled };
    })

    // ---- Scheduled post ----

    // "Rewrite with AI": new text for the post's photo, or for the library photo the owner picked.
    // Nothing is saved: the owner saves the text through the vendor app's post PATCH route.
    .post("/posts/:postId/rewrite", async ({ body, params, gmbRow, status, server, request }) => {
        // The AI call takes 10–30s; Bun closes a quiet request after 10s by default.
        server?.timeout(request, 90);
        const parsed = PostRewriteSchema.safeParse(body ?? {});
        if (!parsed.success) return status(400, { error: "Invalid request" });

        const post = await db.query.gmbPosts.findFirst({
            where: and(eq(gmbPosts.id, params.postId), eq(gmbPosts.gmbId, gmbRow.id), eq(gmbPosts.status, "scheduled")),
            columns: { summary: true, photoUrl: true, photoSource: true },
        });
        if (!post) return status(409, NOT_SCHEDULED);

        const photo = parsed.data.photoId ? await libraryPhoto(gmbRow.id, parsed.data.photoId) : post;
        if (!photo) return status(404, PHOTO_NOT_FOUND);

        const context = await loadPostContext(db, gmbRow);
        // The current text goes first, so the new version opens differently.
        context.recentSummaries.unshift(post.summary);
        try {
            // The API has no Google client, so a review photo is written without its review's text.
            const summary = await writeGMBPost(context, { url: photo.photoUrl, source: photo.photoSource, reviewComment: null });
            if (!summary) return status(422, { error: "Couldn't load this photo. Pick another one.", code: "PHOTO_UNAVAILABLE" });

            return { summary };
        } catch (error) {
            console.error("[GMB Posts] Rewrite failed", error);
            return status(502, { error: "Couldn't rewrite the post. Try again.", code: "REWRITE_FAILED" });
        }
    });
