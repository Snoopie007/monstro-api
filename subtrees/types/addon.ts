import type { locationAddons } from "../schemas/addons";


export enum AddonType {
    GMB = "gmb",
}

export enum AddonStatus {
    INCOMPLETE = "incomplete",
    ACTIVE = "active",
    PAST_DUE = "past_due",
    CANCELED = "canceled",
}

/** GMB plans, numbered after the Monstro plans (`location_state.plan_id`). */
export enum AddonPlan {
    FREE = 5,
    PRO = 6,
}

/**
 * Whether a GMB seat gets Pro: active and on the Pro plan. Every profile has a seat and a free one is active too,
 * so the plan decides. The vendor app, workers and the onboarding script all ask this.
 */
export function isGMBPro(addon: { status: string; plan: number } | null | undefined) {
    return addon?.status === AddonStatus.ACTIVE && addon.plan === AddonPlan.PRO;
}


export type Addon = typeof locationAddons.$inferSelect & {
    type: AddonType;
    status: AddonStatus;
};

