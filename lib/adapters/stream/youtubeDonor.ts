import { StreamDonor } from "@/lib/contracts/adapters";

export const youtubeDonor: StreamDonor = {
    donor: "youtube",
    async resolve() {
        const streamUrl = process.env.YOUTUBE_DONOR_STREAM_URL;
        if (!streamUrl) return null;

        return {
            provider: "youtube",
            streamType: "youtube_extract",
            streamUrl,
            expiresAt: new Date(Date.now() + 60 * 1000).toISOString(),
        };
    },
};
