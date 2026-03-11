import { StreamDonor } from "@/lib/contracts/adapters";

export const soundcloudDonor: StreamDonor = {
    donor: "soundcloud",
    async resolve() {
        const streamUrl = process.env.SOUNDCLOUD_DONOR_STREAM_URL;
        if (!streamUrl) return null;

        return {
            provider: "soundcloud",
            streamType: "soundcloud_extract",
            streamUrl,
            expiresAt: new Date(Date.now() + 60 * 1000).toISOString(),
        };
    },
};
