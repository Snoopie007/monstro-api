import { sql } from "drizzle-orm";
import {
	type AnyPgColumn,
	boolean,
	check,
	date,
	doublePrecision,
	index,
	integer,
	jsonb,
	pgTable,
	text,
	timestamp,
	uniqueIndex,
} from "drizzle-orm/pg-core";
import type {
	GMBKeywordScanCompetitor,
	GMBKeywordScanData,
	GMBPostCallToAction,
	GMBPostPhotoSource,
	GMBPostStatus,
	GMBProfile,
	GMBAeoEngine,
	GMBAeoMention,
	GMBAeoStatus,
	GMBReportMapPack,
	GMBReportParts,
	GMBScanDevice,
	GMBScanStatus,
} from "../types/gmb";
import { locationAddons } from "./addons";
import { locations } from "./locations";

/**
 * Managed Google Business Profile, one per location. `addonId` is the location's GMB seat (`location_addons`), free or
 * Pro; its plan decides which (`isGMBPro`). Made with the seat as `pending:<locationId>` until the owner picks their
 * Google listing, which fills in `googleLocationName` (`locations/…`), the cid and the profile.
 */
export const gmb = pgTable(
	"gmb",
	{
		id: text("id").primaryKey().notNull().default(sql`uuid_base62('')`),
		locationId: text("location_id")
			.notNull()
			.references(() => locations.id, { onDelete: "cascade" }),
		addonId: text("addon_id")
			.unique()
			.references(() => locationAddons.id, { onDelete: "set null" }),
		googleLocationName: text("google_location_name").notNull(),
		cid: text("cid"),
		placeId: text("place_id"),
		profile: jsonb("profile").$type<GMBProfile>(),
		/** Last Google profile pull; refreshed at most every 30 days. */
		lastProfileCached: timestamp("last_profile_cached", { withTimezone: true }),
		created: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
		updated: timestamp("updated_at", { withTimezone: true }),
	},
	(t) => [uniqueIndex("gmb_location_google_uidx").on(t.locationId, t.googleLocationName)],
);

/** Tracked keywords for a managed GMB (Pro). */
export const gmbKeywords = pgTable("gmb_keywords", {
	id: text("id").primaryKey().notNull().default(sql`uuid_base62('')`),
	gmbId: text("gmb_id").notNull().references(() => gmb.id, { onDelete: "cascade" }),
	keyword: text("keyword").notNull(),
	/** Last completed scan. Stays put while a new scan is running. */
	latestScanId: text("latest_scan_id").references((): AnyPgColumn => gmbKeywordScans.id, { onDelete: "set null" }),
	/** Scan in progress. Cleared when that scan completes or fails. */
	pendingScanId: text("pending_scan_id").references((): AnyPgColumn => gmbKeywordScans.id, { onDelete: "set null" }),
	created: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
	updated: timestamp("updated_at", { withTimezone: true }),
},
	(t) => [
		uniqueIndex("gmb_keywords_gmb_keyword_uidx").on(t.gmbId, t.keyword),
		uniqueIndex("gmb_keywords_latest_scan_id_uidx").on(t.latestScanId),
		uniqueIndex("gmb_keywords_pending_scan_id_uidx").on(t.pendingScanId),
	],
);

/**
 * One geo-grid run for a keyword.
 * `data` = self grid pins; `competitors` = top rivals from the same Maps SERPs (frozen on scan).
 */
export const gmbKeywordScans = pgTable("gmb_keyword_scans", {
	id: text("id").primaryKey().notNull().default(sql`uuid_base62('')`),
	keywordId: text("keyword_id")
		.notNull()
		.references(() => gmbKeywords.id, { onDelete: "cascade" }),
	centerLat: doublePrecision("center_lat"),
	centerLng: doublePrecision("center_lng"),
	gridSize: integer("grid_size").notNull().default(5),
	spacingKm: doublePrecision("spacing_km").notNull().default(2),
	/** Maps search device. Phone rankings differ from desktop. */
	device: text("device").$type<GMBScanDevice>().notNull().default("desktop"),
	/** Grid pin ranks for self. */
	data: jsonb("data").$type<GMBKeywordScanData>().notNull().default(sql`'{"points":[]}'::jsonb`),
	/** Top competitors from this scan's Maps results (slim snapshot). */
	competitors: jsonb("competitors")
		.$type<GMBKeywordScanCompetitor[]>()
		.notNull()
		.default(sql`'[]'::jsonb`),
	/** Weighted grid performance 0–100 (100 = #1 at every point). */
	visScore: doublePrecision("vis_score"),
	/** Mean of ranked grid points. */
	avgRank: doublePrecision("avg_rank"),
	/** Relative review/rating score vs scan competitors 0–100. */
	reviewScore: doublePrecision("review_score"),
	/** `pending` until every grid pin's DataForSEO task has reported back. */
	status: text("status").$type<GMBScanStatus>().notNull().default("pending"),
	/** Grid pins reported back so far; done when it reaches `data.points.length`. */
	progress: integer("progress").notNull().default(0),
	completedAt: timestamp("completed_at", { withTimezone: true }),
	created: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Per-profile automation switches. One row per managed GMB.
 * UNUSED: the plan decides now (Pro = auto-post and auto-reply on, free = off), so nothing reads or writes this.
 * Kept for a per-profile off switch later; drop it if that never comes.
 */
export const gmbSettings = pgTable("gmb_settings", {
	gmbId: text("gmb_id")
		.primaryKey()
		.notNull()
		.references(() => gmb.id, { onDelete: "cascade" }),
	/** Workers write and publish one post a day (`gmb_posts`). */
	autoPost: boolean("auto_post").notNull().default(false),
	/** Workers reply to one 3–5 star review a day. */
	autoReply: boolean("auto_reply").notNull().default(false),
	created: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
	updated: timestamp("updated_at", { withTimezone: true }),
});

/** Photos the owner uploads for auto-posts. Review photos are read from Google when a post is drafted. */
export const gmbPostPhotos = pgTable(
	"gmb_post_photos",
	{
		id: text("id").primaryKey().notNull().default(sql`uuid_base62('')`),
		gmbId: text("gmb_id").notNull().references(() => gmb.id, { onDelete: "cascade" }),
		url: text("url").notNull(),
		// TEMPORARY: gallery upload state (the workers add one queued photo a day to the profile's Photos).
		// It may move once the gads UI refactor settles how owners manage photos.
		/** Google's `accounts/../locations/../media/..` name once the photo is in the profile's Photos. */
		googleMediaName: text("google_media_name"),
		/** When the photo went to the profile's Photos. Null while it is queued. */
		galleryUploadedAt: timestamp("gallery_uploaded_at", { withTimezone: true }),
		/** Why Google refused the photo. A photo with an error leaves the queue. */
		galleryError: text("gallery_error"),
		created: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [index("gmb_post_photos_gmb_id_idx").on(t.gmbId)],
);

/**
 * One auto-post. The row is the record; queue jobs carry only its id.
 * A profile has at most one scheduled post.
 */
export const gmbPosts = pgTable(
	"gmb_posts",
	{
		id: text("id").primaryKey().notNull().default(sql`uuid_base62('')`),
		gmbId: text("gmb_id").notNull().references(() => gmb.id, { onDelete: "cascade" }),
		status: text("status").$type<GMBPostStatus>().notNull().default("scheduled"),
		summary: text("summary").notNull(),
		callToAction: jsonb("call_to_action").$type<GMBPostCallToAction>(),
		/** Every post has a photo. */
		photoUrl: text("photo_url").notNull(),
		photoSource: text("photo_source").$type<GMBPostPhotoSource>().notNull(),
		/**
		 * Which photo. upload: `gmb_post_photos.id`; review: `<review name>#<media index>`; profile: Google's media name;
		 * quote: the quoted review's name. Published posts are the record of used photos and quotes.
		 */
		photoRef: text("photo_ref").notNull(),
		scheduledFor: timestamp("scheduled_for", { withTimezone: true }).notNull(),
		publishedAt: timestamp("published_at", { withTimezone: true }),
		/** Google's `accounts/../locations/../localPosts/..` name once published. */
		googlePostName: text("google_post_name"),
		/** Why the post failed or was canceled. */
		error: text("error"),
		created: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
		updated: timestamp("updated_at", { withTimezone: true }),
	},
	(t) => [
		index("gmb_posts_gmb_scheduled_idx").on(t.gmbId, t.scheduledFor),
		uniqueIndex("gmb_posts_one_open_uidx")
			.on(t.gmbId)
			.where(sql`status = 'scheduled'`),
		check(
			"gmb_posts_status",
			sql`${t.status} in ('scheduled', 'published', 'failed', 'canceled')`,
		),
		check("gmb_posts_photo_source", sql`${t.photoSource} in ('upload', 'review', 'profile', 'quote')`),
	],
);

/**
 * One weekly report per profile (Pro). Workers scan every keyword on Monday and save the report on Sunday.
 * TEMPORARY: the shape may change once plans and gating settle (which profiles get reports, keyword limits).
 */
export const gmbReports = pgTable(
	"gmb_reports",
	{
		id: text("id").primaryKey().notNull().default(sql`uuid_base62('')`),
		gmbId: text("gmb_id").notNull().references(() => gmb.id, { onDelete: "cascade" }),
		/** Monday of the report's week, in the location's time zone (`yyyy-MM-dd`). */
		weekStart: date("week_start").notNull(),
		/** Map Pack numbers from the profile's keyword scans. */
		mapPack: jsonb("map_pack").$type<GMBReportMapPack>().notNull(),
		/** The other report parts (Google profile, website, AI engines); a missing part is hidden on the report. */
		parts: jsonb("parts").$type<GMBReportParts>().notNull().default(sql`'{}'::jsonb`),
		/** Weighted mean of the parts the report has (citations left out for now). */
		score: doublePrecision("score"),
		created: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
		updated: timestamp("updated_at", { withTimezone: true }),
	},
	(t) => [uniqueIndex("gmb_reports_gmb_week_uidx").on(t.gmbId, t.weekStart)],
);

/**
 * One AI engine's answer for a weekly report (Pro): workers ask the question on Monday and read the answer later.
 * TEMPORARY: the shape may change once plans and gating settle.
 */
export const gmbAeoAnswers = pgTable(
	"gmb_aeo_answers",
	{
		id: text("id").primaryKey().notNull().default(sql`uuid_base62('')`),
		gmbId: text("gmb_id").notNull().references(() => gmb.id, { onDelete: "cascade" }),
		engine: text("engine").$type<GMBAeoEngine>().notNull(),
		/** The keyword the question was written for. */
		keyword: text("keyword").notNull(),
		question: text("question").notNull(),
		status: text("status").$type<GMBAeoStatus>().notNull().default("pending"),
		/** DataForSEO AI Optimization task id, set once the question is posted. */
		taskId: text("task_id"),
		/** The businesses the answer names, in order. */
		mentions: jsonb("mentions").$type<GMBAeoMention[]>().notNull().default(sql`'[]'::jsonb`),
		error: text("error"),
		created: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
		completedAt: timestamp("completed_at", { withTimezone: true }),
	},
	(t) => [
		index("gmb_aeo_answers_gmb_created_idx").on(t.gmbId, t.created.desc()),
		check("gmb_aeo_answers_engine", sql`${t.engine} in ('chatgpt', 'gemini', 'claude')`),
		check("gmb_aeo_answers_status", sql`${t.status} in ('pending', 'completed', 'failed')`),
	],
);
